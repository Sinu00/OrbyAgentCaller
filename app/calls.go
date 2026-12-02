package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A call lives here, in the app. The phone records each of your turns and
// uploads it; we send it to the agent through your Mac relay (as a voice note
// in natural mode, as transcribed text in fast mode). The agent's replies come
// back from the relay and stream to the phone as events.

type callEvent struct {
	Seq   int    `json:"seq"`
	Type  string `json:"type"`            // state | you | agent | heard | error | ended
	State string `json:"state,omitempty"` // ringing | listening | thinking | speaking | ended
	Text  string `json:"text,omitempty"`
	Audio string `json:"audio,omitempty"` // URL of the agent's voice note
}

type call struct {
	ID       string
	UserID   int64
	Mode     string
	Incoming bool
	AgentID  int64  // who this call is with
	Handle   string // their chat

	mu       sync.Mutex
	state    string
	pickedUp bool
	ended    bool
	events   []callEvent
	subs     map[chan struct{}]struct{}
	audio    map[string][]byte
	mime     map[string]string
	lastSeen time.Time // last time a phone was listening to the events
}

func (c *call) emit(e callEvent) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e.Type == "state" {
		if c.state == e.State {
			return
		}
		c.state = e.State
	}
	e.Seq = len(c.events)
	c.events = append(c.events, e)
	for ch := range c.subs {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

func (c *call) setState(s string) { c.emit(callEvent{Type: "state", State: s}) }

// ---- starting, answering, ending ---------------------------------------------------------

func (a *api) startCall(w http.ResponseWriter, r *http.Request, uid int64) {
	var in struct {
		IncomingID string `json:"incoming_id"`
	}
	readJSON(r, &in)
	u, err := a.store.userByID(uid)
	if err != nil {
		errJSON(w, http.StatusUnauthorized, "sign in again")
		return
	}
	// answering a ring: the call is with whoever rang
	if in.IncomingID != "" {
		a.mu.Lock()
		rg := a.rings[uid]
		a.mu.Unlock()
		if rg != nil && rg.ID == in.IncomingID && rg.AgentID != 0 {
			a.db.Exec(`UPDATE users SET agent_id = ? WHERE id = ?`, rg.AgentID, uid)
		}
	}
	ag, _ := a.store.agentOf(uid)
	if ag == nil {
		errJSON(w, http.StatusBadRequest, "Pick the agent you want to call first.")
		return
	}
	if !a.relayStatusOf(uid).Connected {
		errJSON(w, http.StatusServiceUnavailable, errRelayOffline.Error())
		return
	}

	// one call at a time
	a.mu.Lock()
	old := a.calls[uid]
	a.mu.Unlock()
	if old != nil {
		a.endCall(old, false)
	}

	c := &call{ID: randID(8), UserID: uid, Mode: u.Mode, AgentID: ag.ID, Handle: ag.Handle, subs: map[chan struct{}]struct{}{},
		audio: map[string][]byte{}, mime: map[string]string{}, lastSeen: time.Now()}
	var pending []relayMsg
	if in.IncomingID != "" {
		a.mu.Lock()
		if rg := a.rings[uid]; rg != nil && rg.ID == in.IncomingID {
			pending = rg.Pending
			delete(a.rings, uid)
		}
		a.mu.Unlock()
		c.ID, c.Incoming = in.IncomingID, true
		a.db.Exec(`UPDATE calls SET status = 'connected', mode = ?, connected_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`, c.Mode, c.ID)
	} else {
		a.db.Exec(`INSERT INTO calls (id, user_id, agent, direction, status, mode, connected_at)
			VALUES (?, ?, ?, 'outgoing', 'connected', ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`, c.ID, uid, ag.Kind, c.Mode)
	}
	a.mu.Lock()
	a.calls[uid] = c
	a.mu.Unlock()

	withRules := ag.RulesVersion != rulesVersion
	if c.Incoming {
		c.pickedUp = true
		c.setState("listening")
		for _, m := range pending {
			a.deliver(c, m)
		}
	} else {
		c.setState("ringing")
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
		defer cancel()
		if err := a.relaySend(ctx, uid, c.Handle, opening(c.Mode, c.Incoming, withRules), nil); err != nil {
			c.emit(callEvent{Type: "error", Text: "Couldn't reach " + ag.Name + ": " + err.Error()})
			return
		}
		if withRules {
			a.db.Exec(`UPDATE agents SET rules_version = ? WHERE id = ?`, rulesVersion, c.AgentID)
			log.Printf("user %d: taught %s the call rules v%d", uid, ag.Name, rulesVersion)
		}
	}()
	go a.watchCall(c)
	a.changed(uid)
	writeJSON(w, http.StatusOK, map[string]any{"id": c.ID, "mode": c.Mode, "agent": ag})
}

func (a *api) endCall(c *call, tellAgent bool) {
	c.mu.Lock()
	if c.ended {
		c.mu.Unlock()
		return
	}
	c.ended = true
	c.mu.Unlock()
	c.setState("ended")
	c.emit(callEvent{Type: "ended"})
	a.mu.Lock()
	if a.calls[c.UserID] == c {
		delete(a.calls, c.UserID)
	}
	a.lastCallEnd[c.UserID] = time.Now()
	a.mu.Unlock()
	a.db.Exec(`UPDATE calls SET status = 'ended', ended_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`, c.ID)
	if tellAgent {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
			defer cancel()
			a.relaySend(ctx, c.UserID, c.Handle, callEnded, nil)
		}()
	}
	a.changed(c.UserID)
}

// watchCall ends a call whose phone went away without hanging up.
func (a *api) watchCall(c *call) {
	for {
		time.Sleep(10 * time.Second)
		c.mu.Lock()
		ended, listeners, idle := c.ended, len(c.subs), time.Since(c.lastSeen)
		c.mu.Unlock()
		if ended {
			return
		}
		if listeners == 0 && idle > 45*time.Second {
			log.Printf("call %s: phone gone, ending", c.ID)
			a.endCall(c, true)
			return
		}
	}
}

func (a *api) callFor(uid int64, id string) *call {
	a.mu.Lock()
	defer a.mu.Unlock()
	if c := a.calls[uid]; c != nil && c.ID == id {
		return c
	}
	return nil
}

func (a *api) hangUp(w http.ResponseWriter, r *http.Request, uid int64) {
	if c := a.callFor(uid, r.PathValue("id")); c != nil {
		a.endCall(c, true)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---- your turns -----------------------------------------------------------------------------

func (a *api) turn(w http.ResponseWriter, r *http.Request, uid int64) {
	c := a.callFor(uid, r.PathValue("id"))
	if c == nil {
		errJSON(w, http.StatusNotFound, "That call has ended.")
		return
	}
	wav, err := io.ReadAll(io.LimitReader(r.Body, 6<<20))
	if err != nil || len(wav) < 1000 {
		errJSON(w, http.StatusBadRequest, "no audio")
		return
	}
	secs, _ := strconv.ParseFloat(r.URL.Query().Get("secs"), 64)
	writeJSON(w, http.StatusAccepted, map[string]bool{"ok": true})

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		if c.Mode == "fast" {
			text, err := a.dg.transcribe(ctx, wav, "audio/wav")
			if err != nil {
				log.Printf("call %s: transcription failed: %v", c.ID, err)
				c.emit(callEvent{Type: "error", Text: "missed"})
				return
			}
			if strings.TrimSpace(text) == "" {
				c.emit(callEvent{Type: "error", Text: "missed"})
				return
			}
			c.emit(callEvent{Type: "you", Text: text})
			if c.pickedUp {
				c.setState("thinking")
			}
			if err := a.relaySend(ctx, uid, c.Handle, text, nil); err != nil {
				c.emit(callEvent{Type: "error", Text: err.Error()})
			}
			return
		}
		c.emit(callEvent{Type: "you", Text: fmt.Sprintf("🎙 Voice message · %d:%02d", int(secs)/60, int(secs)%60)})
		if c.pickedUp {
			c.setState("thinking")
		}
		if err := a.relaySend(ctx, uid, c.Handle, "", wav); err != nil {
			c.emit(callEvent{Type: "error", Text: err.Error()})
		}
	}()
}

// ---- the agent's replies ----------------------------------------------------------------------

// deliver puts a message from the agent onto the call.
func (a *api) deliver(c *call, m relayMsg) {
	if m.Reaction != nil {
		c.emit(callEvent{Type: "heard", Text: *m.Reaction})
		return
	}
	text := ""
	if m.Text != nil {
		text = strings.TrimSpace(*m.Text)
	}
	var audioURL string
	if m.AudioB64 != nil {
		if b, err := base64.StdEncoding.DecodeString(*m.AudioB64); err == nil && len(b) > 0 {
			id := randID(6)
			c.mu.Lock()
			c.audio[id] = b
			c.mime[id] = firstNonEmpty(m.AudioMime, "audio/mp4")
			c.mu.Unlock()
			audioURL = fmt.Sprintf("/api/calls/%s/audio/%s", c.ID, id)
		}
	}
	if text == "" && audioURL == "" {
		return
	}
	c.mu.Lock()
	c.pickedUp = true
	c.mu.Unlock()
	c.setState("speaking")
	c.emit(callEvent{Type: "agent", Text: text, Audio: audioURL})
}

func (a *api) callAudio(w http.ResponseWriter, r *http.Request, uid int64) {
	c := a.callFor(uid, r.PathValue("id"))
	if c == nil {
		http.NotFound(w, r)
		return
	}
	c.mu.Lock()
	b, mime := c.audio[r.PathValue("aid")], c.mime[r.PathValue("aid")]
	c.mu.Unlock()
	if b == nil {
		http.NotFound(w, r)
		return
	}
	if strings.Contains(mime, "m4a") || mime == "audio/x-m4a" {
		mime = "audio/mp4"
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "private, max-age=3600")
	http.ServeContent(w, r, "voice.m4a", time.Now(), bytes.NewReader(b))
}

// callEvents streams a call's events to the phone (Server-Sent Events). The
// browser reconnects with Last-Event-ID and gets what it missed.
func (a *api) callEvents(w http.ResponseWriter, r *http.Request, uid int64) {
	c := a.callFor(uid, r.PathValue("id"))
	if c == nil {
		errJSON(w, http.StatusNotFound, "That call has ended.")
		return
	}
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	next := 0
	if v, err := strconv.Atoi(r.Header.Get("Last-Event-ID")); err == nil {
		next = v + 1
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")

	ch := make(chan struct{}, 1)
	c.mu.Lock()
	c.subs[ch] = struct{}{}
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.subs, ch)
		c.lastSeen = time.Now()
		c.mu.Unlock()
	}()
	t := time.NewTicker(15 * time.Second)
	defer t.Stop()
	for {
		c.mu.Lock()
		pending := append([]callEvent(nil), c.events[min(next, len(c.events)):]...)
		c.lastSeen = time.Now()
		c.mu.Unlock()
		for _, e := range pending {
			b, _ := jsonMarshal(e)
			fmt.Fprintf(w, "id: %d\ndata: %s\n\n", e.Seq, b)
			next = e.Seq + 1
			if e.Type == "ended" {
				fl.Flush()
				return
			}
		}
		fl.Flush()
		select {
		case <-r.Context().Done():
			return
		case <-ch:
		case <-t.C:
			w.Write([]byte(": keepalive\n\n"))
		}
	}
}
