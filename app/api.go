package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"net/http"
	"strings"
	"sync"
	"time"
)

// api holds the whole app: storage, the live relay connections, active
// calls, ringing, and the per-user change streams the phone listens to.
type api struct {
	db        *sql.DB
	store     *store
	push      *pusher
	dg        *deepgram
	publicURL string

	mu          sync.Mutex
	relays      map[int64]*relayConn
	waiters     map[string]chan relayMsg
	calls       map[int64]*call
	rings       map[int64]*ringing
	lastCallEnd map[int64]time.Time
	subs        map[int64]map[chan struct{}]struct{}
	finding     map[int64]*finding // people waiting for the relay to spot their setup message
	linked      map[string]linked  // recently used Mac codes, so the Mac page can show progress
	tries       map[string][]time.Time
	seenDay     string          // today's date for visitor de-duplication
	seen        map[string]bool // hashed visitors already counted today
}

func newAPI(db *sql.DB, push *pusher, dg *deepgram, publicURL string) *api {
	return &api{db: db, store: &store{db: db}, push: push, dg: dg, publicURL: publicURL,
		relays: map[int64]*relayConn{}, waiters: map[string]chan relayMsg{}, calls: map[int64]*call{},
		rings: map[int64]*ringing{}, lastCallEnd: map[int64]time.Time{}, subs: map[int64]map[chan struct{}]struct{}{}, finding: map[int64]*finding{}, linked: map[string]linked{}, tries: map[string][]time.Time{}}
}

func randID(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// ---- live updates for the signed-in phone --------------------------------------------------

func (a *api) changed(uid int64) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for c := range a.subs[uid] {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

func (a *api) events(w http.ResponseWriter, r *http.Request, uid int64) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	c := make(chan struct{}, 1)
	a.mu.Lock()
	if a.subs[uid] == nil {
		a.subs[uid] = map[chan struct{}]struct{}{}
	}
	a.subs[uid][c] = struct{}{}
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		delete(a.subs[uid], c)
		a.mu.Unlock()
	}()
	w.Write([]byte("event: changed\ndata: {}\n\n"))
	fl.Flush()
	t := time.NewTicker(20 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-c:
			w.Write([]byte("event: changed\ndata: {}\n\n"))
		case <-t.C:
			w.Write([]byte(": keepalive\n\n"))
		}
		fl.Flush()
	}
}

// ---- state ---------------------------------------------------------------------------------

type callRow struct {
	ID          string  `json:"id"`
	Agent       string  `json:"agent"`
	Direction   string  `json:"direction"`
	Status      string  `json:"status"`
	Preview     string  `json:"preview"`
	Mode        string  `json:"mode"`
	CreatedAt   string  `json:"created_at"`
	ConnectedAt *string `json:"connected_at"`
	EndedAt     *string `json:"ended_at"`
}

// me is everything the phone needs to draw itself; signed_in false when not.
func (a *api) me(w http.ResponseWriter, r *http.Request) {
	uid := a.store.sessionUser(r)
	if uid == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"signed_in": false})
		return
	}
	u, err := a.store.userByID(uid)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"signed_in": false})
		return
	}
	ag, _ := a.store.agentOf(uid)

	calls := []callRow{}
	rows, err := a.db.QueryContext(r.Context(), `SELECT id, agent, direction, status, preview, mode, created_at, connected_at, ended_at
		FROM calls WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`, uid)
	if err == nil {
		for rows.Next() {
			var c callRow
			if rows.Scan(&c.ID, &c.Agent, &c.Direction, &c.Status, &c.Preview, &c.Mode, &c.CreatedAt, &c.ConnectedAt, &c.EndedAt) == nil {
				calls = append(calls, c)
			}
		}
		rows.Close()
	}
	a.mu.Lock()
	var ring *ringing
	if rg := a.rings[uid]; rg != nil {
		cp := *rg
		ring = &cp
	}
	var active map[string]string
	if c := a.calls[uid]; c != nil {
		active = map[string]string{"id": c.ID, "mode": c.Mode}
	}
	a.mu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"signed_in":   true,
		"user":        u,
		"agent":       ag,
		"agents":      a.store.agentsOf(uid),
		"rules_ok":    ag != nil && ag.RulesVersion == rulesVersion,
		"relay":       a.relayStatusOf(uid),
		"ringing":     ring,
		"active_call": active,
		"calls":       calls,
		"push_key":    a.push.publicKey,
		"fast_ready":  a.dg.enabled(),
	})
}

// ---- your agent and settings ------------------------------------------------------------------

var agentKinds = map[string]string{"instinct": "Instinct", "dots": "Dots", "muse": "Muse", "other": "My agent"}

func (a *api) saveAgent(w http.ResponseWriter, r *http.Request, uid int64) {
	var in struct {
		Kind   string `json:"kind"`
		Name   string `json:"name"`
		Handle string `json:"handle"`
	}
	if readJSON(r, &in) != nil {
		errJSON(w, http.StatusBadRequest, "bad request")
		return
	}
	if _, ok := agentKinds[in.Kind]; !ok {
		errJSON(w, http.StatusBadRequest, "Pick an agent.")
		return
	}
	handle := normalizeHandle(in.Handle)
	if handle == "" {
		errJSON(w, http.StatusBadRequest, "Enter the number or email your agent texts you from.")
		return
	}
	if err := a.setAgent(uid, in.Kind, in.Name, handle); err != nil {
		errJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// setAgent saves who the user calls and points their relay at that chat.
func (a *api) setAgent(uid int64, kind, name, handle string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		name = agentKinds[kind]
	}
	// adds the agent (or updates the one with this number) and selects it
	_, err := a.db.Exec(`INSERT INTO agents (user_id, kind, name, handle) VALUES (?, ?, ?, ?)
		ON CONFLICT(user_id, handle) DO UPDATE SET kind = excluded.kind, name = excluded.name`, uid, kind, truncate(name, 40), handle)
	if err != nil {
		return err
	}
	a.db.Exec(`UPDATE users SET agent_id = (SELECT id FROM agents WHERE user_id = ? AND handle = ?) WHERE id = ?`, uid, handle, uid)
	a.sendConfig(uid)
	a.changed(uid)
	return nil
}

// normalizeHandle keeps emails as they are and turns phone numbers into
// +digits, the way Messages stores them.
func normalizeHandle(s string) string {
	s = strings.TrimSpace(s)
	if strings.Contains(s, "@") {
		return strings.ToLower(s)
	}
	var b strings.Builder
	for i, r := range s {
		if r >= '0' && r <= '9' || (r == '+' && i == 0) {
			b.WriteRune(r)
		}
	}
	out := b.String()
	if len(strings.TrimPrefix(out, "+")) < 6 {
		return ""
	}
	if !strings.HasPrefix(out, "+") {
		out = "+" + out
	}
	return out
}

func (a *api) saveSettings(w http.ResponseWriter, r *http.Request, uid int64) {
	var in struct {
		Mode      *string `json:"mode"`
		Onboarded *bool   `json:"onboarded"`
	}
	if readJSON(r, &in) != nil {
		errJSON(w, http.StatusBadRequest, "bad request")
		return
	}
	if in.Mode != nil {
		if *in.Mode != "natural" && *in.Mode != "fast" {
			errJSON(w, http.StatusBadRequest, "mode is natural or fast")
			return
		}
		a.db.Exec(`UPDATE users SET mode = ? WHERE id = ?`, *in.Mode, uid)
	}
	if in.Onboarded != nil {
		v := 0
		if *in.Onboarded {
			v = 1
		}
		a.db.Exec(`UPDATE users SET onboarded = ? WHERE id = ?`, v, uid)
	}
	a.changed(uid)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// selectAgent makes one of your agents the one you call.
func (a *api) selectAgent(w http.ResponseWriter, r *http.Request, uid int64) {
	res, _ := a.db.Exec(`UPDATE users SET agent_id = ? WHERE id = ? AND EXISTS (SELECT 1 FROM agents WHERE id = ? AND user_id = ?)`,
		r.PathValue("id"), uid, r.PathValue("id"), uid)
	if n, _ := res.RowsAffected(); n == 0 {
		errJSON(w, http.StatusNotFound, "That agent isn't in your list.")
		return
	}
	a.sendConfig(uid)
	a.changed(uid)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// removeAgent takes an agent off your list.
func (a *api) removeAgent(w http.ResponseWriter, r *http.Request, uid int64) {
	a.db.Exec(`DELETE FROM agents WHERE id = ? AND user_id = ?`, r.PathValue("id"), uid)
	a.db.Exec(`UPDATE users SET agent_id = (SELECT id FROM agents WHERE user_id = ? ORDER BY id LIMIT 1)
		WHERE id = ? AND (agent_id IS NULL OR agent_id NOT IN (SELECT id FROM agents WHERE user_id = ?))`, uid, uid, uid)
	a.sendConfig(uid)
	a.changed(uid)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *api) resendRules(w http.ResponseWriter, r *http.Request, uid int64) {
	a.db.Exec(`UPDATE agents SET rules_version = 0 WHERE user_id = ?`, uid)
	a.changed(uid)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---- push ------------------------------------------------------------------------------------

func (a *api) subscribe(w http.ResponseWriter, r *http.Request, uid int64) {
	b := make([]byte, 0, 4096)
	buf := make([]byte, 4096)
	for len(b) < 16<<10 {
		n, err := r.Body.Read(buf)
		b = append(b, buf[:n]...)
		if err != nil {
			break
		}
	}
	if err := a.push.subscribe(uid, b); err != nil {
		errJSON(w, http.StatusBadRequest, "bad subscription")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *api) testPush(w http.ResponseWriter, r *http.Request, uid int64) {
	n := a.push.sendTo(uid, map[string]any{
		"title": "You're all set",
		"body":  "When your agent calls you, it shows up like this.",
		"url":   "/app",
		"tag":   "test",
	})
	writeJSON(w, http.StatusOK, map[string]int{"sent": n})
}
