package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// The bridge is the Python process on the owner's Mac that talks to the agents
// over iMessage and runs the call audio. It holds one websocket to this app;
// the app relays WebRTC offers/answers between the phone and the bridge, and
// turns the bridge's "incoming" messages into ringing + push notifications.

type agentInfo struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Connected bool   `json:"connected"`
	RulesSent bool   `json:"rules_sent"` // the agent has learned the call rules
}

type bridgeMsg struct {
	Type       string      `json:"type"`
	CallID     string      `json:"call_id,omitempty"`
	Agent      string      `json:"agent,omitempty"`
	SDP        string      `json:"sdp,omitempty"`
	SDPType    string      `json:"sdp_type,omitempty"`
	IncomingID string      `json:"incoming_id,omitempty"`
	Preview    string      `json:"preview,omitempty"`
	Error      string      `json:"error,omitempty"`
	Agents     []agentInfo `json:"agents,omitempty"`
	RequestID  string      `json:"request_id,omitempty"`
	Text       string      `json:"text,omitempty"`
	Voice      bool        `json:"voice,omitempty"`
}

type ringing struct {
	ID      string    `json:"id"`
	Agent   string    `json:"agent"`
	Preview string    `json:"preview"`
	At      time.Time `json:"at"`
}

const ringFor = 60 * time.Second

type hub struct {
	db    *sql.DB
	push  *pusher
	token string // BRIDGE_TOKEN

	mu       sync.Mutex
	bridge   chan bridgeMsg // outbox of the connected bridge, nil when offline
	agents   []agentInfo
	waiters  map[string]chan bridgeMsg // call_id -> answer from the bridge
	ring     *ringing
	subs     map[chan struct{}]struct{} // open /api/events streams
	teaching map[string]*teachStatus    // agent -> latest "teach" attempt
}

type teachStatus struct {
	State string    `json:"state"` // waiting | done | error
	Text  string    `json:"text,omitempty"`
	Voice bool      `json:"voice,omitempty"`
	Error string    `json:"error,omitempty"`
	At    time.Time `json:"at"`
}

func newHub(db *sql.DB, push *pusher, token string) *hub {
	return &hub{db: db, push: push, token: token,
		waiters: map[string]chan bridgeMsg{}, subs: map[chan struct{}]struct{}{}, teaching: map[string]*teachStatus{}}
}

func randID(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// ---- change notifications to open apps --------------------------------------

func (h *hub) changed() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.subs {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

func (h *hub) events(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	c := make(chan struct{}, 1)
	h.mu.Lock()
	h.subs[c] = struct{}{}
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.subs, c)
		h.mu.Unlock()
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

// ---- state for the app ----------------------------------------------------------

type callRow struct {
	ID          string  `json:"id"`
	Agent       string  `json:"agent"`
	Direction   string  `json:"direction"`
	Status      string  `json:"status"`
	Preview     string  `json:"preview"`
	CreatedAt   string  `json:"created_at"`
	ConnectedAt *string `json:"connected_at"`
	EndedAt     *string `json:"ended_at"`
}

func (h *hub) state(ctx context.Context) map[string]any {
	h.mu.Lock()
	online := h.bridge != nil
	agents := append([]agentInfo(nil), h.agents...)
	var ring *ringing
	if h.ring != nil {
		cp := *h.ring
		ring = &cp
	}
	teaching := map[string]teachStatus{}
	for k, v := range h.teaching {
		teaching[k] = *v
	}
	h.mu.Unlock()

	calls := []callRow{}
	rows, err := h.db.QueryContext(ctx, `SELECT id, agent, direction, status, preview, created_at, connected_at, ended_at
		FROM calls ORDER BY created_at DESC LIMIT 20`)
	if err == nil {
		for rows.Next() {
			var c callRow
			if rows.Scan(&c.ID, &c.Agent, &c.Direction, &c.Status, &c.Preview, &c.CreatedAt, &c.ConnectedAt, &c.EndedAt) == nil {
				calls = append(calls, c)
			}
		}
		rows.Close()
	}
	taught := map[string]string{}
	if rows, err := h.db.QueryContext(ctx, `SELECT substr(k, 8), v FROM kv WHERE k LIKE 'taught:%'`); err == nil {
		for rows.Next() {
			var k, v string
			if rows.Scan(&k, &v) == nil {
				taught[k] = v
			}
		}
		rows.Close()
	}
	return map[string]any{
		"taught":        taught,
		"teaching":      teaching,
		"bridge_online": online,
		"agents":        agents,
		"ringing":       ring,
		"calls":         calls,
		"push_key":      h.push.publicKey,
	}
}

// ---- the bridge's websocket -------------------------------------------------------

func (h *hub) bridgeWS(w http.ResponseWriter, r *http.Request) {
	got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if h.token == "" || subtle.ConstantTimeCompare([]byte(got), []byte(h.token)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	c.SetReadLimit(1 << 20)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	out := make(chan bridgeMsg, 16)
	h.mu.Lock()
	if h.bridge != nil {
		close(h.bridge) // a newer bridge replaces the old one
	}
	h.bridge = out
	h.mu.Unlock()
	log.Printf("bridge connected from %s", r.Header.Get("X-Forwarded-For"))
	h.changed()

	defer func() {
		h.mu.Lock()
		if h.bridge == out {
			h.bridge = nil
			h.agents = nil
		}
		h.mu.Unlock()
		log.Printf("bridge disconnected")
		h.changed()
	}()

	// writer + keepalive
	go func() {
		t := time.NewTicker(20 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case m, ok := <-out:
				if !ok {
					c.Close(websocket.StatusGoingAway, "replaced by a newer bridge")
					cancel()
					return
				}
				b, _ := json.Marshal(m)
				wctx, wc := context.WithTimeout(ctx, 10*time.Second)
				err := c.Write(wctx, websocket.MessageText, b)
				wc()
				if err != nil {
					cancel()
					return
				}
			case <-t.C:
				pctx, pc := context.WithTimeout(ctx, 10*time.Second)
				err := c.Ping(pctx)
				pc()
				if err != nil {
					cancel()
					return
				}
			}
		}
	}()

	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			return
		}
		var m bridgeMsg
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		h.fromBridge(m)
	}
}

func (h *hub) toBridge(m bridgeMsg) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.bridge == nil {
		return errBridgeOffline
	}
	select {
	case h.bridge <- m:
		return nil
	default:
		return errors.New("bridge is busy")
	}
}

var errBridgeOffline = errors.New("your Mac bridge is offline")

func (h *hub) fromBridge(m bridgeMsg) {
	switch m.Type {
	case "hello":
		h.mu.Lock()
		h.agents = m.Agents
		h.mu.Unlock()
		h.changed()
	case "answer", "error", "taught":
		key := m.CallID
		if m.Type == "taught" {
			key = "teach:" + m.RequestID
		}
		h.mu.Lock()
		ch := h.waiters[key]
		h.mu.Unlock()
		if ch != nil {
			select {
			case ch <- m:
			default:
			}
		}
	case "incoming":
		h.startRinging(m)
	case "call_ended":
		h.db.Exec(`UPDATE calls SET status = 'ended', ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
			WHERE id = ? AND ended_at IS NULL`, m.CallID)
		h.changed()
	}
}

// ---- incoming calls -----------------------------------------------------------------

func (h *hub) agentName(id string) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, a := range h.agents {
		if a.ID == id {
			return a.Name
		}
	}
	if id == "" {
		return "Your agent"
	}
	return strings.ToUpper(id[:1]) + id[1:]
}

func (h *hub) startRinging(m bridgeMsg) {
	r := &ringing{ID: m.IncomingID, Agent: m.Agent, Preview: m.Preview, At: time.Now().UTC()}
	h.mu.Lock()
	if h.ring != nil { // a newer ring replaces an older one
		h.db.Exec(`UPDATE calls SET status = 'missed' WHERE id = ? AND status = 'ringing'`, h.ring.ID)
	}
	h.ring = r
	h.mu.Unlock()
	h.db.Exec(`INSERT OR IGNORE INTO calls (id, agent, direction, status, preview) VALUES (?, ?, 'incoming', 'ringing', ?)`,
		r.ID, r.Agent, r.Preview)
	h.changed()

	name := h.agentName(r.Agent)
	go h.push.sendAll(map[string]any{
		"title": "📞 " + name + " is calling",
		"body":  firstNonEmpty(r.Preview, "Tap to answer"),
		"url":   "/?incoming=" + r.ID,
		"tag":   "incoming-call",
	})

	go func() {
		time.Sleep(ringFor)
		h.mu.Lock()
		still := h.ring != nil && h.ring.ID == r.ID
		if still {
			h.ring = nil
		}
		h.mu.Unlock()
		if still {
			h.db.Exec(`UPDATE calls SET status = 'missed' WHERE id = ? AND status = 'ringing'`, r.ID)
			h.toBridge(bridgeMsg{Type: "declined", IncomingID: r.ID})
			h.changed()
		}
	}()
}

func (h *hub) decline(id string) {
	h.mu.Lock()
	if h.ring != nil && h.ring.ID == id {
		h.ring = nil
	}
	h.mu.Unlock()
	h.db.Exec(`UPDATE calls SET status = 'declined' WHERE id = ? AND status = 'ringing'`, id)
	h.toBridge(bridgeMsg{Type: "declined", IncomingID: id})
	h.changed()
}

func firstNonEmpty(s ...string) string {
	for _, v := range s {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// ---- placing a call: phone offer -> bridge -> answer ------------------------------------

func (h *hub) call(ctx context.Context, agent, sdp, sdpType, incomingID string) (bridgeMsg, error) {
	callID := randID(8)
	if incomingID != "" {
		callID = incomingID
	}
	ch := make(chan bridgeMsg, 1)
	h.mu.Lock()
	h.waiters[callID] = ch
	if incomingID != "" && h.ring != nil && h.ring.ID == incomingID {
		h.ring = nil
	}
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.waiters, callID)
		h.mu.Unlock()
	}()

	if err := h.toBridge(bridgeMsg{Type: "offer", CallID: callID, Agent: agent, SDP: sdp, SDPType: sdpType, IncomingID: incomingID}); err != nil {
		return bridgeMsg{}, err
	}
	if incomingID == "" {
		h.db.Exec(`INSERT INTO calls (id, agent, direction, status) VALUES (?, ?, 'outgoing', 'connecting')`, callID, agent)
	}
	select {
	case m := <-ch:
		if m.Type == "error" {
			h.db.Exec(`UPDATE calls SET status = 'failed', ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`, callID)
			h.changed()
			return m, errors.New(firstNonEmpty(m.Error, "the bridge could not start the call"))
		}
		h.db.Exec(`UPDATE calls SET status = 'connected', connected_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`, callID)
		h.changed()
		m.CallID = callID
		return m, nil
	case <-time.After(25 * time.Second):
		h.db.Exec(`UPDATE calls SET status = 'failed', ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`, callID)
		h.changed()
		return bridgeMsg{}, errors.New("your Mac bridge didn't answer in time")
	case <-ctx.Done():
		return bridgeMsg{}, ctx.Err()
	}
}

// ---- teaching an agent the call protocol (onboarding) ---------------------------------------

// teach asks the bridge to send the agent the call rules over iMessage and
// waits for the agent's confirmation, which can take a minute or two.
func (h *hub) teach(ctx context.Context, agent string) (bridgeMsg, error) {
	reqID := randID(8)
	key := "teach:" + reqID
	ch := make(chan bridgeMsg, 1)
	h.mu.Lock()
	h.waiters[key] = ch
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.waiters, key)
		h.mu.Unlock()
	}()
	if err := h.toBridge(bridgeMsg{Type: "teach", Agent: agent, RequestID: reqID}); err != nil {
		return bridgeMsg{}, err
	}
	select {
	case m := <-ch:
		if m.Error != "" {
			return m, errors.New(m.Error)
		}
		h.db.Exec(`INSERT INTO kv (k, v) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
			ON CONFLICT(k) DO UPDATE SET v = excluded.v`, "taught:"+agent)
		h.changed()
		return m, nil
	case <-time.After(170 * time.Second):
		return bridgeMsg{}, errors.New("no reply yet. The rules were sent; check Messages for the answer")
	case <-ctx.Done():
		return bridgeMsg{}, ctx.Err()
	}
}

// startTeach runs teach in the background and reports progress through the
// app state, so the phone never holds a request open for minutes.
func (h *hub) startTeach(agent string) error {
	h.mu.Lock()
	online := h.bridge != nil
	if cur := h.teaching[agent]; online && cur != nil && cur.State == "waiting" && time.Since(cur.At) < 3*time.Minute {
		h.mu.Unlock()
		return nil // already waiting for this agent
	}
	if online {
		h.teaching[agent] = &teachStatus{State: "waiting", At: time.Now().UTC()}
	}
	h.mu.Unlock()
	if !online {
		return errBridgeOffline
	}
	h.changed()
	go func() {
		m, err := h.teach(context.Background(), agent)
		st := &teachStatus{State: "done", Text: m.Text, Voice: m.Voice, At: time.Now().UTC()}
		if err != nil {
			st = &teachStatus{State: "error", Error: err.Error(), At: time.Now().UTC()}
		}
		h.mu.Lock()
		h.teaching[agent] = st
		h.mu.Unlock()
		h.changed()
	}()
	return nil
}
