package main

import (
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const sessionCookie = "ac_session"

type api struct {
	db         *sql.DB
	hub        *hub
	accessCode string

	failMu sync.Mutex
	fails  map[string][]time.Time // ip -> recent failed logins
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func errJSON(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func readJSON(r *http.Request, v any) error {
	b, err := io.ReadAll(io.LimitReader(r.Body, 256<<10))
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

func clientIP(r *http.Request) string {
	if v := r.Header.Get("X-Forwarded-For"); v != "" {
		return strings.TrimSpace(strings.Split(v, ",")[0])
	}
	return r.RemoteAddr
}

// ---- sign-in: one access code for the owner --------------------------------------
// A home-screen web app on iPhone keeps its own cookies apart from Safari, so a
// code typed into the app works where a magic link opened in Safari would not.

func (a *api) signedIn(r *http.Request) bool {
	c, err := r.Cookie(sessionCookie)
	if err != nil || c.Value == "" {
		return false
	}
	var one int
	return a.db.QueryRowContext(r.Context(), `SELECT 1 FROM sessions WHERE token = ?`, c.Value).Scan(&one) == nil
}

func (a *api) auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.signedIn(r) {
			errJSON(w, http.StatusUnauthorized, "sign in first")
			return
		}
		next(w, r)
	}
}

func (a *api) tooManyFails(ip string) bool {
	a.failMu.Lock()
	defer a.failMu.Unlock()
	cut := time.Now().Add(-15 * time.Minute)
	keep := a.fails[ip][:0]
	for _, t := range a.fails[ip] {
		if t.After(cut) {
			keep = append(keep, t)
		}
	}
	a.fails[ip] = keep
	return len(keep) >= 8
}

func (a *api) login(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if a.tooManyFails(ip) {
		errJSON(w, http.StatusTooManyRequests, "Too many tries. Wait 15 minutes.")
		return
	}
	var in struct {
		Code string `json:"code"`
	}
	readJSON(r, &in)
	code := strings.ToLower(strings.TrimSpace(in.Code))
	if a.accessCode == "" || subtle.ConstantTimeCompare([]byte(code), []byte(strings.ToLower(a.accessCode))) != 1 {
		a.failMu.Lock()
		a.fails[ip] = append(a.fails[ip], time.Now())
		a.failMu.Unlock()
		time.Sleep(400 * time.Millisecond)
		errJSON(w, http.StatusUnauthorized, "That code isn't right.")
		return
	}
	token := randID(32)
	if _, err := a.db.Exec(`INSERT INTO sessions (token) VALUES (?)`, token); err != nil {
		errJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: token, Path: "/", MaxAge: 400 * 24 * 3600,
		HttpOnly: true, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https", SameSite: http.SameSiteLaxMode})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *api) me(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"signed_in": a.signedIn(r)})
}

// ---- app state, calls, push -------------------------------------------------------------

func (a *api) state(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, a.hub.state(r.Context()))
}

func (a *api) call(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Agent      string `json:"agent"`
		SDP        string `json:"sdp"`
		Type       string `json:"type"`
		IncomingID string `json:"incoming_id"`
	}
	if err := readJSON(r, &in); err != nil || in.SDP == "" || in.Agent == "" {
		errJSON(w, http.StatusBadRequest, "agent and sdp are required")
		return
	}
	m, err := a.hub.call(r.Context(), in.Agent, in.SDP, in.Type, in.IncomingID)
	if err != nil {
		status := http.StatusBadGateway
		if err == errBridgeOffline {
			status = http.StatusServiceUnavailable
		}
		errJSON(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"call_id": m.CallID, "sdp": m.SDP, "type": m.SDPType})
}

func (a *api) teach(w http.ResponseWriter, r *http.Request) {
	if err := a.hub.startTeach(r.PathValue("id")); err != nil {
		errJSON(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]bool{"ok": true})
}

func (a *api) decline(w http.ResponseWriter, r *http.Request) {
	a.hub.decline(r.PathValue("id"))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *api) subscribe(w http.ResponseWriter, r *http.Request) {
	b, _ := io.ReadAll(io.LimitReader(r.Body, 16<<10))
	if err := a.hub.push.subscribe(b); err != nil {
		errJSON(w, http.StatusBadRequest, "bad subscription")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *api) testPush(w http.ResponseWriter, r *http.Request) {
	n := a.hub.push.sendAll(map[string]any{
		"title": "Notifications are on",
		"body":  "When an agent calls you, it shows up like this.",
		"url":   "/",
		"tag":   "test",
	})
	writeJSON(w, http.StatusOK, map[string]int{"sent": n})
}
