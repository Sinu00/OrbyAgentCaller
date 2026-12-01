package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"

	webpush "github.com/SherClockHolmes/webpush-go"
)

// pusher sends Web Push notifications ("Instinct is calling") to every phone
// that enabled them. The VAPID key pair is made once and kept in the database.
type pusher struct {
	db         *sql.DB
	publicKey  string
	privateKey string
	subscriber string // https URL of this app, sent in the VAPID token
}

func newPusher(db *sql.DB, subscriber string) (*pusher, error) {
	p := &pusher{db: db, subscriber: subscriber}
	err := db.QueryRow(`SELECT v FROM kv WHERE k = 'vapid_public'`).Scan(&p.publicKey)
	if err == sql.ErrNoRows {
		priv, pub, err := webpush.GenerateVAPIDKeys()
		if err != nil {
			return nil, err
		}
		if _, err := db.Exec(`INSERT INTO kv (k, v) VALUES ('vapid_public', ?), ('vapid_private', ?)`, pub, priv); err != nil {
			return nil, err
		}
		p.publicKey, p.privateKey = pub, priv
		return p, nil
	} else if err != nil {
		return nil, err
	}
	err = db.QueryRow(`SELECT v FROM kv WHERE k = 'vapid_private'`).Scan(&p.privateKey)
	return p, err
}

func (p *pusher) subscribe(uid int64, raw []byte) error {
	var s webpush.Subscription
	if err := json.Unmarshal(raw, &s); err != nil {
		return err
	}
	if s.Endpoint == "" {
		return errors.New("no endpoint")
	}
	_, err := p.db.Exec(`INSERT INTO push_subs (endpoint, sub, user_id) VALUES (?, ?, ?)
		ON CONFLICT(endpoint) DO UPDATE SET sub = excluded.sub, user_id = excluded.user_id`, s.Endpoint, string(raw), uid)
	return err
}

// sendTo notifies every phone of one user; returns how many accepted it.
func (p *pusher) sendTo(uid int64, payload map[string]any) int {
	body, _ := json.Marshal(payload)
	type sub struct{ endpoint, raw string }
	var subs []sub
	rows, err := p.db.Query(`SELECT endpoint, sub FROM push_subs WHERE user_id = ?`, uid)
	if err != nil {
		log.Printf("push: %v", err)
		return 0
	}
	for rows.Next() {
		var s sub
		if rows.Scan(&s.endpoint, &s.raw) == nil {
			subs = append(subs, s)
		}
	}
	rows.Close()

	sent := 0
	for _, s := range subs {
		var ws webpush.Subscription
		if json.Unmarshal([]byte(s.raw), &ws) != nil {
			continue
		}
		resp, err := webpush.SendNotification(body, &ws, &webpush.Options{
			Subscriber:      p.subscriber,
			VAPIDPublicKey:  p.publicKey,
			VAPIDPrivateKey: p.privateKey,
			TTL:             60,
			Urgency:         webpush.UrgencyHigh,
			Topic:           "incoming-call",
		})
		if err != nil {
			log.Printf("push to %.40s...: %v", s.endpoint, err)
			continue
		}
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		resp.Body.Close()
		switch {
		case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
			p.db.Exec(`DELETE FROM push_subs WHERE endpoint = ?`, s.endpoint) // the phone unsubscribed
		case resp.StatusCode >= 300:
			log.Printf("push to %.40s...: %d %s", s.endpoint, resp.StatusCode, msg)
		default:
			sent++
		}
	}
	return sent
}
