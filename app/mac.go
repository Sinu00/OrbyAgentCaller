package main

import (
	"net/http"
	"strings"
	"time"
)

// The Mac page (orby.craftit.here/mac): you type the short code your phone
// shows, and the page gives you the install command and walks you through
// Messages access, so nothing has to be copied between devices.

type linked struct {
	uid int64
	at  time.Time
}

// Agents we can recognise from their number, so most people never type one.
var knownAgents = map[string][]string{
	"instinct": {"+16505056934"},
}

func knownHandleList() []string {
	var out []string
	for _, hs := range knownAgents {
		out = append(out, hs...)
	}
	return out
}

func knownKinds(found []string) []string {
	kinds := []string{}
	for kind, hs := range knownAgents {
		for _, h := range hs {
			for _, f := range found {
				if f == h {
					kinds = append(kinds, kind)
				}
			}
		}
	}
	return kinds
}

func (a *api) installCommand(code string) string {
	return "curl -fsSL " + a.publicURL + "/install.sh | sh -s -- " + code
}

// allow is a small per-address rate limit for anything that takes a code.
func (a *api) allow(r *http.Request) bool {
	ip := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-For"), ",")[0])
	if ip == "" {
		ip = r.RemoteAddr
	}
	now := time.Now()
	a.mu.Lock()
	defer a.mu.Unlock()
	recent := a.tries[ip][:0]
	for _, t := range a.tries[ip] {
		if now.Sub(t) < 10*time.Minute {
			recent = append(recent, t)
		}
	}
	if len(recent) >= 30 {
		a.tries[ip] = recent
		return false
	}
	a.tries[ip] = append(recent, now)
	return true
}

// macStatus tells the Mac page whether a code is good and how setup is going.
func (a *api) macStatus(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(r.PathValue("code")))
	a.mu.Lock()
	l, ok := a.linked[code]
	if ok && time.Since(l.at) > time.Hour {
		delete(a.linked, code)
		ok = false
	}
	a.mu.Unlock()
	if ok {
		st := a.relayStatusOf(l.uid)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "paired": true, "connected": st.Connected, "messages_access": st.Connected && st.MessagesAccess, "hostname": st.Hostname,
		})
		return
	}
	if !a.allow(r) {
		errJSON(w, http.StatusTooManyRequests, "Too many tries. Wait a few minutes.")
		return
	}
	var n int
	a.db.QueryRow(`SELECT COUNT(*) FROM pair_codes WHERE code = ? AND expires_at >= ?`, code, time.Now().Unix()).Scan(&n)
	if n == 0 {
		errJSON(w, http.StatusNotFound, "That code doesn't match. Check the code on your phone.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "paired": false, "command": a.installCommand(code)})
}
