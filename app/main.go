// Command app is Agent Call: a phone web app for voice calls with AI agents the
// owner texts (Instinct, ...). It serves the React app, relays call setup
// between the phone and the bridge on the owner's Mac, and sends "is calling"
// push notifications.
package main

import (
	"context"
	"embed"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

//go:embed all:web/dist
var webDist embed.FS

func main() {
	// CraftIt sets these. The fallbacks are for running locally.
	port := env("PORT", "3000")
	dataDir := env("DATA_DIR", "data")
	dbPath := env("DATABASE_PATH", filepath.Join(dataDir, "app.db"))

	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		log.Fatal(err)
	}
	db, err := openDB(dbPath)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := db.PingContext(r.Context()); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Write([]byte("ok"))
	})
	// Rings and call setups don't survive a restart.
	db.Exec(`UPDATE calls SET status = 'missed' WHERE status = 'ringing'`)
	db.Exec(`UPDATE calls SET status = 'failed' WHERE status = 'connecting'`)
	db.Exec(`UPDATE calls SET status = 'ended', ended_at = COALESCE(ended_at, connected_at) WHERE status = 'connected'`)

	push, err := newPusher(db, env("PUBLIC_URL", "https://agent-call.craftit.here"))
	if err != nil {
		log.Fatal(err)
	}
	h := newHub(db, push, os.Getenv("BRIDGE_TOKEN"))
	a := &api{db: db, hub: h, accessCode: os.Getenv("ACCESS_CODE"), fails: map[string][]time.Time{}}

	mux.HandleFunc("GET /bridge/ws", h.bridgeWS)
	mux.HandleFunc("POST /api/login", a.login)
	mux.HandleFunc("GET /api/me", a.me)
	mux.HandleFunc("GET /api/state", a.auth(a.state))
	mux.HandleFunc("GET /api/events", a.auth(h.events))
	mux.HandleFunc("POST /api/call", a.auth(a.call))
	mux.HandleFunc("POST /api/incoming/{id}/decline", a.auth(a.decline))
	mux.HandleFunc("POST /api/agents/{id}/teach", a.auth(a.teach))
	mux.HandleFunc("POST /api/push/subscribe", a.auth(a.subscribe))
	mux.HandleFunc("POST /api/push/test", a.auth(a.testPush))
	mux.HandleFunc("GET /icons/{name}", serveIcon)
	mux.HandleFunc("POST /_jobs/{name}", jobHandler(db))
	mux.Handle("/", frontend(webDist))

	// 127.0.0.1 only: CraftIt's proxy is the public entry point.
	srv := &http.Server{Addr: "127.0.0.1:" + port, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		log.Printf("listening on http://%s", srv.Addr)
		if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()

	// CraftIt sends SIGTERM when a new release takes over. Finish in-flight
	// requests, then exit.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	srv.Shutdown(shutdownCtx)
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
