package main

import (
	"context"
	"encoding/base64"
	"log"
	"net/http"
	"strings"
	"time"
)

// When the agent messages you while no call is on, it may ring your phone:
// a message starting with 📞 always does; any other message does when it's
// the agent reaching out (you haven't texted it in the last few minutes).

const (
	ringFor           = 60 * time.Second
	afterCallQuiet    = 90 * time.Second // replies right after a call (to "Call ended") don't ring
	afterCallQuietMk  = 45 * time.Second // ...not even 📞 ones ("📞 Talk soon!")
	recentChatSeconds = 180.0            // you texted it lately: its message is a reply, not a call
)

type ringing struct {
	ID      string     `json:"id"`
	AgentID int64      `json:"agent_id"`
	Agent   string     `json:"agent"`
	Name    string     `json:"name"`
	Preview string     `json:"preview"`
	At      time.Time  `json:"at"`
	Pending []relayMsg `json:"-"`
}

// incoming handles a message from the user's agent, reported by their relay.
func (a *api) incoming(uid int64, m relayMsg) {
	kind := "text"
	if m.Reaction != nil {
		kind = "reaction"
	} else if m.AudioB64 != nil {
		kind = "voice note"
	}
	a.mu.Lock()
	c := a.calls[uid]
	a.mu.Unlock()
	log.Printf("user %d: agent sent a %s (#%d)%s", uid, kind, m.RowID, map[bool]string{true: " during a call", false: ""}[c != nil])
	if c != nil {
		if m.Handle == "" || m.Handle == c.Handle {
			a.deliver(c, m)
		}
		return // another agent's message during a call doesn't interrupt it
	}
	if m.Reaction != nil {
		return
	}
	text := ""
	if m.Text != nil {
		text = strings.TrimSpace(*m.Text)
	}
	marked := strings.HasPrefix(text, callMark)
	a.mu.Lock()
	sinceCall := time.Since(a.lastCallEnd[uid])
	if rg := a.rings[uid]; rg != nil { // already ringing: add it to the same call
		rg.Pending = append(rg.Pending, m)
		a.mu.Unlock()
		return
	}
	a.mu.Unlock()
	if sinceCall < afterCallQuietMk || (!marked && sinceCall < afterCallQuiet) {
		return
	}
	if !marked && m.LastSentAgeS != nil && *m.LastSentAgeS >= 0 && *m.LastSentAgeS < recentChatSeconds {
		return
	}
	go a.ring(uid, m)
}

func (a *api) ring(uid int64, m relayMsg) {
	ag := a.store.agentByHandle(uid, m.Handle)
	if ag == nil {
		ag, _ = a.store.agentOf(uid)
	}
	if ag == nil {
		return
	}
	preview := a.previewOf(m)
	rg := &ringing{ID: randID(8), AgentID: ag.ID, Agent: ag.Kind, Name: ag.Name, Preview: preview, At: time.Now().UTC(), Pending: []relayMsg{m}}
	a.mu.Lock()
	if a.rings[uid] != nil || a.calls[uid] != nil {
		a.mu.Unlock()
		return
	}
	a.rings[uid] = rg
	a.mu.Unlock()
	a.db.Exec(`INSERT INTO calls (id, user_id, agent, direction, status, preview) VALUES (?, ?, ?, 'incoming', 'ringing', ?)`,
		rg.ID, uid, ag.Kind, preview)
	log.Printf("user %d: %s is calling", uid, ag.Name)
	a.changed(uid)
	go a.push.sendTo(uid, map[string]any{
		"title": "📞 " + ag.Name + " is calling",
		"body":  firstNonEmpty(preview, "Tap to answer"),
		"url":   "/app?incoming=" + rg.ID,
		"tag":   "incoming-call",
	})
	time.Sleep(ringFor)
	a.mu.Lock()
	still := a.rings[uid] == rg
	if still {
		delete(a.rings, uid)
	}
	a.mu.Unlock()
	if still {
		a.db.Exec(`UPDATE calls SET status = 'missed' WHERE id = ? AND status = 'ringing'`, rg.ID)
		a.changed(uid)
	}
}

func (a *api) previewOf(m relayMsg) string {
	if m.Text != nil && strings.TrimSpace(*m.Text) != "" {
		t := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(*m.Text), callMark))
		return truncate(t, 140)
	}
	if m.AudioB64 != nil {
		if b, err := base64.StdEncoding.DecodeString(*m.AudioB64); err == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if said, err := a.dg.transcribe(ctx, b, firstNonEmpty(m.AudioMime, "audio/mp4")); err == nil && said != "" {
				return "🎙 " + truncate(said, 130)
			}
		}
		return "🎙 Voice note"
	}
	return ""
}

func (a *api) decline(w http.ResponseWriter, r *http.Request, uid int64) {
	id := r.PathValue("id")
	a.mu.Lock()
	if rg := a.rings[uid]; rg != nil && rg.ID == id {
		delete(a.rings, uid)
	}
	a.mu.Unlock()
	a.db.Exec(`UPDATE calls SET status = 'declined' WHERE id = ? AND user_id = ? AND status = 'ringing'`, id, uid)
	a.changed(uid)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}

func firstNonEmpty(s ...string) string {
	for _, v := range s {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
