package main

import (
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"strings"
	"time"
)

// Simple, cookie-free counts: unique landing visitors per day (by a hash of
// the address, kept in memory only), "Try Orby" clicks, and how many people
// set Orby up and called. GET /api/stats shows the totals.

var countable = map[string]bool{"visit": true, "try": true}

func (a *api) hit(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	if readJSON(r, &in) != nil || !countable[in.Name] {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	day := time.Now().UTC().Format("2006-01-02")
	sum := sha256.Sum256([]byte(day + in.Name + clientIP(r) + r.UserAgent()))
	key := hex.EncodeToString(sum[:8])
	a.mu.Lock()
	if a.seenDay != day {
		a.seenDay, a.seen = day, map[string]bool{}
	}
	dup := a.seen[key]
	a.seen[key] = true
	a.mu.Unlock()
	if !dup {
		a.db.Exec(`INSERT INTO daily_counts (day, name, n) VALUES (?, ?, 1)
			ON CONFLICT(day, name) DO UPDATE SET n = n + 1`, day, in.Name)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) stats(w http.ResponseWriter, r *http.Request) {
	count := func(q string, args ...any) int {
		var n int
		a.db.QueryRow(q, args...).Scan(&n)
		return n
	}
	week := time.Now().UTC().AddDate(0, 0, -6).Format("2006-01-02")
	writeJSON(w, http.StatusOK, map[string]int{
		"visitors":          count(`SELECT COALESCE(SUM(n), 0) FROM daily_counts WHERE name = 'visit'`),
		"visitors_7d":       count(`SELECT COALESCE(SUM(n), 0) FROM daily_counts WHERE name = 'visit' AND day >= ?`, week),
		"tried":             count(`SELECT COALESCE(SUM(n), 0) FROM daily_counts WHERE name = 'try'`),
		"started":           count(`SELECT COUNT(*) FROM users`),
		"macs_connected":    count(`SELECT COUNT(*) FROM relays`),
		"agents_connected":  count(`SELECT COUNT(*) FROM agents`),
		"people_who_called": count(`SELECT COUNT(DISTINCT user_id) FROM calls WHERE connected_at IS NOT NULL AND connected_at != ''`),
		"calls":             count(`SELECT COUNT(*) FROM calls WHERE connected_at IS NOT NULL AND connected_at != ''`),
	})
}

// noIndex keeps the app itself out of search results; only the landing page is indexed.
func noIndex(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if strings.HasPrefix(p, "/app") || p == "/mac" || strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/auth/") || p == "/install.sh" {
			w.Header().Set("X-Robots-Tag", "noindex")
		}
		next.ServeHTTP(w, r)
	})
}

// clientIP is the visitor's address: CraftIt's proxy puts it first in
// X-Forwarded-For; locally it's the connection's address without the port.
func clientIP(r *http.Request) string {
	if ip := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-For"), ",")[0]); ip != "" {
		return ip
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}
