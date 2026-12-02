package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
)

// Accounts: people sign in with Google through CraftIt. Each user has one
// agent (the one they call), one Mac relay, and their own calls and phones.

const sessionCookie = "ac_session"

type user struct {
	ID        int64  `json:"id"`
	Email     string `json:"email"`
	Name      string `json:"name"`
	Avatar    string `json:"avatar"`
	Mode      string `json:"mode"`
	Onboarded bool   `json:"onboarded"`
	Guest     bool   `json:"guest"` // started without signing in; can save the account with Google later
}

type agent struct {
	ID           int64  `json:"id"`
	Kind         string `json:"kind"`
	Name         string `json:"name"`
	Handle       string `json:"handle"`
	RulesVersion int    `json:"rules_version"`
}

type store struct{ db *sql.DB }

func (s *store) userByID(id int64) (*user, error) {
	u := &user{}
	var onboarded int
	var provider string
	err := s.db.QueryRow(`SELECT id, email, name, avatar, mode, onboarded, provider FROM users WHERE id = ?`, id).
		Scan(&u.ID, &u.Email, &u.Name, &u.Avatar, &u.Mode, &onboarded, &provider)
	u.Onboarded = onboarded == 1
	u.Guest = provider == "guest"
	return u, err
}

// agentOf is the agent the person has selected (or their first one).
func (s *store) agentOf(userID int64) (*agent, error) {
	a := &agent{}
	err := s.db.QueryRow(`SELECT a.id, a.kind, a.name, a.handle, a.rules_version FROM agents a JOIN users u ON u.id = a.user_id
		WHERE a.user_id = ? ORDER BY (a.id = u.agent_id) DESC, a.id LIMIT 1`, userID).
		Scan(&a.ID, &a.Kind, &a.Name, &a.Handle, &a.RulesVersion)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return a, err
}

// agentsOf lists all of a person's agents, oldest first.
func (s *store) agentsOf(userID int64) []agent {
	out := []agent{}
	rows, err := s.db.Query(`SELECT id, kind, name, handle, rules_version FROM agents WHERE user_id = ? ORDER BY id`, userID)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var a agent
		if rows.Scan(&a.ID, &a.Kind, &a.Name, &a.Handle, &a.RulesVersion) == nil {
			out = append(out, a)
		}
	}
	return out
}

func (s *store) agentByHandle(userID int64, handle string) *agent {
	for _, a := range s.agentsOf(userID) {
		if a.Handle == handle {
			return &a
		}
	}
	return nil
}

// sessionUser returns the signed-in user's id, or 0.
func (s *store) sessionUser(r *http.Request) int64 {
	c, err := r.Cookie(sessionCookie)
	if err != nil || c.Value == "" {
		return 0
	}
	var id sql.NullInt64
	if s.db.QueryRowContext(r.Context(), `SELECT user_id FROM sessions WHERE token = ?`, c.Value).Scan(&id) != nil {
		return 0
	}
	return id.Int64
}

func setSession(w http.ResponseWriter, r *http.Request, token string, maxAge int) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: token, Path: "/", MaxAge: maxAge,
		HttpOnly: true, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https", SameSite: http.SameSiteLaxMode})
}

// ---- sign in --------------------------------------------------------------------------

func (a *api) authCallback(w http.ResponseWriter, r *http.Request) {
	who, err := finishSignIn(w, r)
	if err != nil {
		log.Printf("sign-in failed: %v", err)
		http.Redirect(w, r, "/app?signin_error="+url.QueryEscape(err.Error()), http.StatusFound)
		return
	}
	var id int64
	// A guest saving their account: their calls, agent and Mac move with them,
	// unless this Google account already has its own Orby account.
	if gid := a.store.sessionUser(r); gid != 0 {
		var taken int
		a.db.QueryRow(`SELECT COUNT(*) FROM users WHERE provider = ? AND provider_id = ?`, who.Provider, who.ID).Scan(&taken)
		if taken == 0 {
			res, _ := a.db.Exec(`UPDATE users SET provider = ?, provider_id = ?, email = ?, name = ?, avatar = ? WHERE id = ? AND provider = 'guest'`,
				who.Provider, who.ID, who.Email, who.Name, who.AvatarURL, gid)
			if n, _ := res.RowsAffected(); n == 1 {
				a.changed(gid)
				http.Redirect(w, r, "/app", http.StatusFound)
				return
			}
		}
	}
	err = a.db.QueryRow(`INSERT INTO users (provider, provider_id, email, name, avatar) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(provider, provider_id) DO UPDATE SET email = excluded.email, name = excluded.name, avatar = excluded.avatar
		RETURNING id`, who.Provider, who.ID, who.Email, who.Name, who.AvatarURL).Scan(&id)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	token := randID(32)
	if _, err := a.db.Exec(`INSERT INTO sessions (token, user_id) VALUES (?, ?)`, token, id); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	setSession(w, r, token, 400*24*3600)
	http.Redirect(w, r, "/app", http.StatusFound)
}

// startGuest gives this phone an account without signing in, so people can
// set up in seconds. They can save it with Google later.
func (a *api) startGuest(w http.ResponseWriter, r *http.Request) {
	if a.store.sessionUser(r) != 0 {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	var id int64
	if err := a.db.QueryRow(`INSERT INTO users (provider, provider_id, email, name) VALUES ('guest', ?, '', '') RETURNING id`,
		randID(16)).Scan(&id); err != nil {
		errJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	token := randID(32)
	if _, err := a.db.Exec(`INSERT INTO sessions (token, user_id) VALUES (?, ?)`, token, id); err != nil {
		errJSON(w, http.StatusInternalServerError, err.Error())
		return
	}
	setSession(w, r, token, 400*24*3600)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// devSignIn signs in a fake user, only when DEV_LOGIN=1 (local development).
func (a *api) devSignIn(w http.ResponseWriter, r *http.Request) {
	var id int64
	if err := a.db.QueryRow(`INSERT INTO users (provider, provider_id, email, name) VALUES ('dev', 'dev', 'dev@example.com', 'Dev User')
		ON CONFLICT(provider, provider_id) DO UPDATE SET name = excluded.name RETURNING id`).Scan(&id); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	token := randID(32)
	a.db.Exec(`INSERT INTO sessions (token, user_id) VALUES (?, ?)`, token, id)
	setSession(w, r, token, 3600)
	http.Redirect(w, r, "/app", http.StatusFound)
}

func (a *api) signOut(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil {
		a.db.Exec(`DELETE FROM sessions WHERE token = ?`, c.Value)
	}
	setSession(w, r, "", -1)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---- middleware -------------------------------------------------------------------------

type userHandler func(w http.ResponseWriter, r *http.Request, uid int64)

func (a *api) auth(next userHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid := a.store.sessionUser(r)
		if uid == 0 {
			errJSON(w, http.StatusUnauthorized, "sign in first")
			return
		}
		next(w, r, uid)
	}
}

// ---- helpers ------------------------------------------------------------------------------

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
