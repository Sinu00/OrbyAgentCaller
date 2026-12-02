package main

import (
	"database/sql"
	"fmt"

	_ "modernc.org/sqlite" // pure Go, so CGO_ENABLED=0 cross-compiles
)

func openDB(path string) (*sql.DB, error) {
	dsn := "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=synchronous(NORMAL)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	if err := migrate(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate: %w", err)
	}
	return db, nil
}

// migrations run in order, once each. Only ever append to this list: the
// previous release may still be running against the new schema for a few
// seconds during a deploy, and rolling back doesn't undo a migration.
var migrations = []string{
	`CREATE TABLE sessions (
		token TEXT PRIMARY KEY,
		created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
	);
	CREATE TABLE kv (
		k TEXT PRIMARY KEY,
		v TEXT NOT NULL
	);
	CREATE TABLE push_subs (
		endpoint TEXT PRIMARY KEY,
		sub TEXT NOT NULL,
		created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
	);
	CREATE TABLE calls (
		id TEXT PRIMARY KEY,
		agent TEXT NOT NULL,
		direction TEXT NOT NULL,          -- outgoing | incoming
		status TEXT NOT NULL,             -- ringing | connected | ended | missed | declined | failed
		preview TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
		connected_at TEXT,
		ended_at TEXT
	)`,
	// v2: accounts (Google sign-in), one agent and one Mac relay per user, and
	// per-user sessions, calls and push subscriptions. Rows from v1 have no
	// user and are ignored.
	`CREATE TABLE users (
		id INTEGER PRIMARY KEY,
		provider TEXT NOT NULL,
		provider_id TEXT NOT NULL,
		email TEXT NOT NULL DEFAULT '',
		name TEXT NOT NULL DEFAULT '',
		avatar TEXT NOT NULL DEFAULT '',
		mode TEXT NOT NULL DEFAULT 'natural',      -- natural (voice notes) | fast (text both ways)
		onboarded INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
		UNIQUE (provider, provider_id)
	);
	CREATE TABLE agents (
		user_id INTEGER PRIMARY KEY REFERENCES users(id),
		kind TEXT NOT NULL,                        -- instinct | dots | muse | other
		name TEXT NOT NULL,
		handle TEXT NOT NULL,                      -- the number or email it texts you from
		rules_version INTEGER NOT NULL DEFAULT 0,  -- call rules the agent has been taught
		created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
	);
	CREATE TABLE relays (
		user_id INTEGER PRIMARY KEY REFERENCES users(id),
		token_hash TEXT NOT NULL UNIQUE,
		hostname TEXT NOT NULL DEFAULT '',
		paired_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
	);
	CREATE TABLE pair_codes (
		code TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users(id),
		expires_at INTEGER NOT NULL
	);
	ALTER TABLE sessions ADD COLUMN user_id INTEGER;
	ALTER TABLE push_subs ADD COLUMN user_id INTEGER;
	ALTER TABLE calls ADD COLUMN user_id INTEGER;
	ALTER TABLE calls ADD COLUMN mode TEXT NOT NULL DEFAULT 'natural'`,
	// 3: daily counts for the landing page (visitors, Try Orby clicks)
	`CREATE TABLE daily_counts (
		day TEXT NOT NULL,
		name TEXT NOT NULL,
		n INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (day, name)
	)`,
	// 4: several agents per person; users.agent_id is the one selected
	`CREATE TABLE agents_new (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id INTEGER NOT NULL REFERENCES users(id),
		kind TEXT NOT NULL,
		name TEXT NOT NULL,
		handle TEXT NOT NULL,
		rules_version INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
		UNIQUE (user_id, handle)
	);
	INSERT INTO agents_new (user_id, kind, name, handle, rules_version, created_at)
		SELECT user_id, kind, name, handle, rules_version, created_at FROM agents;
	DROP TABLE agents;
	ALTER TABLE agents_new RENAME TO agents;
	ALTER TABLE users ADD COLUMN agent_id INTEGER;
	UPDATE users SET agent_id = (SELECT id FROM agents WHERE agents.user_id = users.id)`,
}

func migrate(db *sql.DB) error {
	var version int
	if err := db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		return err
	}
	for i := version; i < len(migrations); i++ {
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(migrations[i]); err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %d: %w", i+1, err)
		}
		if _, err := tx.Exec(fmt.Sprintf(`PRAGMA user_version = %d`, i+1)); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}
