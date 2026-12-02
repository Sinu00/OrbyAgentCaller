// Command app is Orby: a phone web app for voice calls with the AI agents
// people text (Instinct, Dots...). It runs the calls, talks to each user's Mac
// relay (which sends and reads their iMessages), and rings their phone when
// their agent reaches out.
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
	"strings"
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
	// Rings and calls don't survive a restart.
	db.Exec(`UPDATE calls SET status = 'missed' WHERE status = 'ringing'`)
	db.Exec(`UPDATE calls SET status = 'failed' WHERE status = 'connecting'`)
	db.Exec(`UPDATE calls SET status = 'ended', ended_at = COALESCE(ended_at, connected_at) WHERE status = 'connected'`)

	publicURL := env("PUBLIC_URL", "https://orby.craftit.here")
	push, err := newPusher(db, publicURL)
	if err != nil {
		log.Fatal(err)
	}
	a := newAPI(db, push, newDeepgram(os.Getenv("DEEPGRAM_API_KEY")), publicURL)

	// sign-in (Google through CraftIt)
	mux.HandleFunc("GET /auth/{provider}", startSignIn)
	mux.HandleFunc("GET /auth/callback", a.authCallback)
	mux.HandleFunc("POST /api/guest", a.startGuest)
	mux.HandleFunc("POST /api/signout", a.signOut)
	if os.Getenv("DEV_LOGIN") == "1" {
		mux.HandleFunc("GET /auth/dev", a.devSignIn)
	}

	// the phone
	mux.HandleFunc("GET /api/me", a.me)
	mux.HandleFunc("GET /api/events", a.auth(a.events))
	mux.HandleFunc("PUT /api/agent", a.auth(a.saveAgent))
	mux.HandleFunc("POST /api/agent/find", a.auth(a.findAgent))
	mux.HandleFunc("POST /api/agents/{id}/select", a.auth(a.selectAgent))
	mux.HandleFunc("DELETE /api/agents/{id}", a.auth(a.removeAgent))
	mux.HandleFunc("POST /api/agent/resend-rules", a.auth(a.resendRules))
	mux.HandleFunc("PUT /api/settings", a.auth(a.saveSettings))
	mux.HandleFunc("POST /api/relay/code", a.auth(a.pairCode))
	mux.HandleFunc("DELETE /api/relay", a.auth(a.relayUnpair))
	mux.HandleFunc("POST /api/calls", a.auth(a.startCall))
	mux.HandleFunc("GET /api/calls/{id}/events", a.auth(a.callEvents))
	mux.HandleFunc("POST /api/calls/{id}/turn", a.auth(a.turn))
	mux.HandleFunc("POST /api/calls/{id}/end", a.auth(a.hangUp))
	mux.HandleFunc("GET /api/calls/{id}/audio/{aid}", a.auth(a.callAudio))
	mux.HandleFunc("POST /api/incoming/{id}/decline", a.auth(a.decline))
	mux.HandleFunc("POST /api/push/subscribe", a.auth(a.subscribe))
	mux.HandleFunc("POST /api/push/test", a.auth(a.testPush))

	// the Mac relay
	mux.HandleFunc("GET /install.sh", a.installSh)
	mux.HandleFunc("GET /download/{name}", serveRelay)
	mux.HandleFunc("POST /api/relay/pair", a.relayPair)
	mux.HandleFunc("GET /api/mac/{code}", a.macStatus)
	mux.HandleFunc("POST /api/hit", a.hit)
	mux.HandleFunc("GET /api/stats", a.stats)
	mux.HandleFunc("GET /relay/ws", a.relayWS)

	mux.HandleFunc("GET /icons/{name}", serveIcon)
	mux.HandleFunc("POST /_jobs/{name}", jobHandler(db))
	mux.Handle("/", frontend(webDist, publicURL))

	// 127.0.0.1 only: CraftIt's proxy is the public entry point.
	srv := &http.Server{Addr: "127.0.0.1:" + port, Handler: redirectTo(os.Getenv("REDIRECT_TO"), noIndex(mux)), ReadHeaderTimeout: 10 * time.Second}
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

// redirectTo sends every request on to another address (the app moved there),
// keeping the path. The health check still answers here. Off when to is "".
func redirectTo(to string, next http.Handler) http.Handler {
	if to == "" {
		return next
	}
	to = strings.TrimSuffix(to, "/")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			next.ServeHTTP(w, r)
			return
		}
		http.Redirect(w, r, to+r.URL.RequestURI(), http.StatusPermanentRedirect)
	})
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
