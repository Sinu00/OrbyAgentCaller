package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"
)

// The relay is the small program on each user's Mac that sends and reads
// iMessages for them (docs/RELAY_PROTOCOL.md). One per user.

type relayMsg struct {
	Type      string `json:"type"`
	RequestID string `json:"request_id,omitempty"`

	// server -> relay
	AgentHandle  string   `json:"agent_handle,omitempty"`
	AgentName    string   `json:"agent_name,omitempty"`
	AgentHandles []string `json:"agent_handles,omitempty"` // config: every agent's chat to watch
	WavB64       string   `json:"wav_b64,omitempty"`
	Code         string   `json:"code,omitempty"`    // find_agent: the setup code to look for ("" stops)
	Handles      []string `json:"handles,omitempty"` // check_handles / handles_found: known agents' numbers

	// both directions
	Text *string `json:"text,omitempty"`

	// relay -> server
	Version        string   `json:"version,omitempty"`
	Hostname       string   `json:"hostname,omitempty"`
	MessagesAccess *bool    `json:"messages_access,omitempty"`
	ChatFound      *bool    `json:"chat_found,omitempty"`
	MessageCount   *int     `json:"message_count,omitempty"`
	Error          string   `json:"error,omitempty"`
	OK             *bool    `json:"ok,omitempty"`
	RowID          int64    `json:"rowid,omitempty"`
	Reaction       *string  `json:"reaction,omitempty"`
	AudioB64       *string  `json:"audio_b64,omitempty"`
	AudioMime      string   `json:"audio_mime,omitempty"`
	AudioName      string   `json:"audio_name,omitempty"`
	LastSentAgeS   *float64 `json:"last_sent_age_s,omitempty"`
	At             string   `json:"at,omitempty"`
	Handle         string   `json:"handle,omitempty"` // which agent: agent_found, incoming, and the target of send_*
}

type relayStatus struct {
	Paired         bool      `json:"paired"`
	Connected      bool      `json:"connected"`
	Hostname       string    `json:"hostname"`
	Version        string    `json:"version"`
	MessagesAccess bool      `json:"messages_access"`
	ChatFound      bool      `json:"chat_found"`
	MessageCount   int       `json:"message_count"`
	Error          string    `json:"error"`
	StatusAt       time.Time `json:"status_at"`
	Known          []string  `json:"known"` // known agents (kinds) whose chat is on this Mac
}

type relayConn struct {
	out    chan relayMsg
	status relayStatus
}

var errRelayOffline = errors.New("your Mac relay is offline. Make sure your Mac is on and awake")

func hashToken(t string) string {
	h := sha256.Sum256([]byte(t))
	return hex.EncodeToString(h[:])
}

// ---- pairing ----------------------------------------------------------------------------

const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // no 0/O/1/I

func newPairCode() string {
	b := make([]byte, 4) // short enough to type on a Mac; single use, 15 minutes, rate limited
	for i := range b {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(codeAlphabet))))
		b[i] = codeAlphabet[n.Int64()]
	}
	return string(b)
}

// pairCode gives the signed-in user a fresh one-time code and the install command.
func (a *api) pairCode(w http.ResponseWriter, r *http.Request, uid int64) {
	a.db.Exec(`DELETE FROM pair_codes WHERE user_id = ? OR expires_at < ?`, uid, time.Now().Unix())
	code := newPairCode()
	if _, err := a.db.Exec(`INSERT INTO pair_codes (code, user_id, expires_at) VALUES (?, ?, ?)`,
		code, uid, time.Now().Add(15*time.Minute).Unix()); err != nil {
		errJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"code":    code,
		"command": a.installCommand(code),
		"mac_url": a.publicURL + "/mac",
	})
}

// relayPair exchanges a pair code (from the install command) for a relay token.
func (a *api) relayPair(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code     string `json:"code"`
		Hostname string `json:"hostname"`
	}
	if readJSON(r, &in) != nil || in.Code == "" {
		errJSON(w, http.StatusBadRequest, "missing code")
		return
	}
	if !a.allow(r) {
		errJSON(w, http.StatusTooManyRequests, "Too many tries. Wait a few minutes.")
		return
	}
	var uid int64
	err := a.db.QueryRow(`DELETE FROM pair_codes WHERE code = ? AND expires_at >= ? RETURNING user_id`,
		strings.ToUpper(strings.TrimSpace(in.Code)), time.Now().Unix()).Scan(&uid)
	if err != nil {
		errJSON(w, http.StatusNotFound, "That code has expired or was already used. Get a new command in the app.")
		return
	}
	token := "rt_" + randID(32)
	if _, err := a.db.Exec(`INSERT INTO relays (user_id, token_hash, hostname) VALUES (?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, hostname = excluded.hostname,
		paired_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`, uid, hashToken(token), in.Hostname); err != nil {
		errJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	// a previous relay for this user is no longer valid
	a.mu.Lock()
	if old := a.relays[uid]; old != nil {
		close(old.out)
		delete(a.relays, uid)
	}
	a.mu.Unlock()
	a.mu.Lock()
	a.linked[strings.ToUpper(strings.TrimSpace(in.Code))] = linked{uid: uid, at: time.Now()}
	a.mu.Unlock()
	log.Printf("user %d paired a relay (%s)", uid, in.Hostname)
	a.changed(uid)
	writeJSON(w, http.StatusOK, map[string]string{"token": token})
}

// ---- the relay's websocket ----------------------------------------------------------------

func (a *api) relayWS(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	var uid int64
	if token == "" || a.db.QueryRow(`SELECT user_id FROM relays WHERE token_hash = ?`, hashToken(token)).Scan(&uid) != nil {
		http.Error(w, "unknown relay", http.StatusUnauthorized)
		return
	}
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	c.SetReadLimit(8 << 20)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	rc := &relayConn{out: make(chan relayMsg, 32), status: relayStatus{Paired: true, Connected: true}}
	a.mu.Lock()
	if old := a.relays[uid]; old != nil {
		close(old.out) // a newer connection from this user's relay wins
	}
	a.relays[uid] = rc
	a.mu.Unlock()
	log.Printf("relay for user %d connected", uid)
	a.sendConfig(uid)
	a.resumeFind(uid)
	a.toRelay(uid, relayMsg{Type: "check_handles", Handles: knownHandleList()})
	a.changed(uid)

	defer func() {
		a.mu.Lock()
		if a.relays[uid] == rc {
			delete(a.relays, uid)
		}
		a.mu.Unlock()
		log.Printf("relay for user %d disconnected", uid)
		a.changed(uid)
	}()

	go func() {
		t := time.NewTicker(20 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case m, ok := <-rc.out:
				if !ok {
					c.Close(websocket.StatusGoingAway, "replaced")
					cancel()
					return
				}
				b, _ := json.Marshal(m)
				wctx, wc := context.WithTimeout(ctx, 20*time.Second)
				err := c.Write(wctx, websocket.MessageText, b)
				wc()
				if err != nil {
					cancel()
					return
				}
			case <-t.C:
				pctx, pc := context.WithTimeout(ctx, 15*time.Second)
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
		var m relayMsg
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		a.fromRelay(uid, rc, m)
	}
}

func (a *api) fromRelay(uid int64, rc *relayConn, m relayMsg) {
	switch m.Type {
	case "hello":
		a.mu.Lock()
		rc.status.Version, rc.status.Hostname = m.Version, m.Hostname
		a.mu.Unlock()
		a.changed(uid)
	case "status":
		a.mu.Lock()
		if m.MessagesAccess != nil {
			rc.status.MessagesAccess = *m.MessagesAccess
		}
		if m.ChatFound != nil {
			rc.status.ChatFound = *m.ChatFound
		}
		if m.MessageCount != nil {
			rc.status.MessageCount = *m.MessageCount
		}
		rc.status.Error = m.Error
		rc.status.StatusAt = time.Now().UTC()
		a.mu.Unlock()
		a.changed(uid)
	case "sent":
		a.mu.Lock()
		ch := a.waiters[m.RequestID]
		a.mu.Unlock()
		if ch != nil {
			select {
			case ch <- m:
			default:
			}
		}
	case "incoming":
		a.incoming(uid, m)
	case "agent_found":
		a.agentFound(uid, m.Handle)
	case "handles_found":
		a.mu.Lock()
		rc.status.Known = knownKinds(m.Handles)
		a.mu.Unlock()
		a.changed(uid)
	}
}

func (a *api) relayStatusOf(uid int64) relayStatus {
	a.mu.Lock()
	defer a.mu.Unlock()
	if rc := a.relays[uid]; rc != nil {
		return rc.status
	}
	var n int
	a.db.QueryRow(`SELECT COUNT(*) FROM relays WHERE user_id = ?`, uid).Scan(&n)
	return relayStatus{Paired: n > 0}
}

func (a *api) toRelay(uid int64, m relayMsg) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	rc := a.relays[uid]
	if rc == nil {
		return errRelayOffline
	}
	select {
	case rc.out <- m:
		return nil
	default:
		return errors.New("your Mac relay is busy, try again")
	}
}

// sendConfig tells the user's relay which conversations to watch: the
// selected agent first (older relays watch only that one), then the rest.
func (a *api) sendConfig(uid int64) {
	ag, _ := a.store.agentOf(uid)
	m := relayMsg{Type: "config"}
	if ag != nil {
		m.AgentHandle, m.AgentName = ag.Handle, ag.Name
		for _, x := range a.store.agentsOf(uid) {
			m.AgentHandles = append(m.AgentHandles, x.Handle)
		}
	}
	a.toRelay(uid, m)
	a.toRelay(uid, relayMsg{Type: "status_request"})
}

// relaySend sends text or audio to the agent through the relay and waits for
// Messages to accept it.
func (a *api) relaySend(ctx context.Context, uid int64, handle, text string, wav []byte) error {
	id := randID(8)
	m := relayMsg{Type: "send_text", RequestID: id, Text: &text, Handle: handle}
	if wav != nil {
		m = relayMsg{Type: "send_audio", RequestID: id, WavB64: base64.StdEncoding.EncodeToString(wav), Handle: handle}
	}
	ch := make(chan relayMsg, 1)
	a.mu.Lock()
	a.waiters[id] = ch
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		delete(a.waiters, id)
		a.mu.Unlock()
	}()
	if err := a.toRelay(uid, m); err != nil {
		return err
	}
	select {
	case res := <-ch:
		if res.OK != nil && !*res.OK {
			return errors.New("Messages couldn't send it: " + res.Error)
		}
		return nil
	case <-time.After(30 * time.Second):
		return errors.New("your Mac didn't confirm the message was sent")
	case <-ctx.Done():
		return ctx.Err()
	}
}

// relayUnpair disconnects the user's Mac.
func (a *api) relayUnpair(w http.ResponseWriter, r *http.Request, uid int64) {
	a.db.Exec(`DELETE FROM relays WHERE user_id = ?`, uid)
	a.mu.Lock()
	if rc := a.relays[uid]; rc != nil {
		close(rc.out)
		delete(a.relays, uid)
	}
	a.mu.Unlock()
	a.changed(uid)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
