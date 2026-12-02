package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// appleEpoch is 2001-01-01T00:00:00Z as a Unix timestamp.
const appleEpoch = 978307200

const accessHelp = "The relay can't read your Messages. Open System Settings → Privacy & Security → Full Disk Access, click +, and add ~/.agent-call/agent-call-relay."

// ChatDB reads ~/Library/Messages/chat.db. Every operation opens a fresh
// read-only connection and closes it when done: a long-lived connection goes
// stale while Messages rewrites the WAL.
type ChatDB struct{ Path string }

func (c ChatDB) open() (*sql.DB, error) {
	dsn := "file:" + (&url.URL{Path: c.Path}).EscapedPath() + "?mode=ro&_pragma=busy_timeout(2000)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	var one int
	if err := db.QueryRow("SELECT 1 FROM message LIMIT 1").Scan(&one); err != nil && err != sql.ErrNoRows {
		db.Close()
		return nil, err
	}
	return db, nil
}

// Readable reports whether this process can open and query chat.db.
func (c ChatDB) Readable() error {
	db, err := c.open()
	if err != nil {
		return err
	}
	return db.Close()
}

// Status is the `status` frame payload.
type Status struct {
	MessagesAccess bool   `json:"messages_access"`
	ChatFound      bool   `json:"chat_found"`
	MessageCount   int    `json:"message_count"`
	Error          string `json:"error"`
}

func (c ChatDB) Status(handle string) Status {
	db, err := c.open()
	if err != nil {
		return Status{Error: accessHelp}
	}
	defer db.Close()
	st := Status{MessagesAccess: true}
	if handle == "" {
		return st
	}
	var handles int
	if err := db.QueryRow("SELECT COUNT(*) FROM handle WHERE id = ?", handle).Scan(&handles); err != nil {
		st.Error = "Reading Messages failed: " + err.Error()
		return st
	}
	st.ChatFound = handles > 0
	if err := db.QueryRow(
		"SELECT COUNT(*) FROM message m JOIN handle h ON h.ROWID = m.handle_id WHERE h.id = ?", handle,
	).Scan(&st.MessageCount); err != nil {
		st.Error = "Reading Messages failed: " + err.Error()
		return st
	}
	if !st.ChatFound {
		st.Error = fmt.Sprintf("No Messages conversation with %s on this Mac yet. Send it a message from the Messages app first.", handle)
	}
	return st
}

// appleTime converts message.date (nanoseconds since 2001 on modern macOS,
// seconds on old ones) to a time.Time.
func appleTime(d int64) time.Time {
	if d > 1e12 {
		return time.Unix(appleEpoch, 0).Add(time.Duration(d))
	}
	return time.Unix(appleEpoch+d, 0)
}

// decodeAttributedBody pulls the plain string out of a typedstream
// attributedBody blob: it follows the "NSString" class marker, after 5 bytes,
// as a length-prefixed UTF-8 string (1 byte, or 0x81 + uint16 LE, or 0x82 +
// uint32 LE).
func decodeAttributedBody(blob []byte) string {
	i := bytes.Index(blob, []byte("NSString"))
	if i < 0 {
		return ""
	}
	rest := blob[i+len("NSString"):]
	if len(rest) <= 5 {
		return ""
	}
	rest = rest[5:]
	var n, start int
	switch rest[0] {
	case 0x81:
		if len(rest) < 3 {
			return ""
		}
		n, start = int(binary.LittleEndian.Uint16(rest[1:3])), 3
	case 0x82:
		if len(rest) < 5 {
			return ""
		}
		n, start = int(binary.LittleEndian.Uint32(rest[1:5])), 5
	default:
		n, start = int(rest[0]), 1
	}
	end := start + n
	if end > len(rest) || end < start {
		end = len(rest)
	}
	return strings.ToValidUTF8(string(rest[start:end]), "�")
}

// cleanText strips the attachment placeholder (U+FFFC) and whitespace;
// empty becomes nil.
func cleanText(s string) *string {
	s = strings.TrimSpace(strings.ReplaceAll(s, "￼", ""))
	if s == "" {
		return nil
	}
	return &s
}

// audioExts maps audio file extensions to the MIME type reported when
// attachment.mime_type is empty.
var audioExts = map[string]string{
	".caf": "audio/x-caf", ".m4a": "audio/mp4", ".amr": "audio/amr", ".mp3": "audio/mpeg",
	".wav": "audio/wav", ".ogg": "audio/ogg", ".opus": "audio/opus",
}

func isAudio(path, mimeType string) bool {
	return strings.HasPrefix(mimeType, "audio/") || audioExts[strings.ToLower(filepath.Ext(path))] != ""
}

// Incoming is the `incoming` frame: one new message from the agent.
type Incoming struct {
	Type         string  `json:"type"`
	RowID        int64   `json:"rowid"`
	Handle       string  `json:"handle"` // which agent sent it
	Text         *string `json:"text"`
	Reaction     *string `json:"reaction"`
	AudioB64     *string `json:"audio_b64"`
	AudioMime    string  `json:"audio_mime"`
	AudioName    string  `json:"audio_name"`
	LastSentAgeS float64 `json:"last_sent_age_s"`
	At           string  `json:"at"`
}

// Kind is a short label for logs (never the contents).
func (m Incoming) Kind() string {
	switch {
	case m.Reaction != nil:
		return "reaction"
	case m.AudioB64 != nil:
		return "audio"
	case m.Text != nil:
		return "text"
	}
	return "empty"
}

// Watcher reports new messages from the agents' handles, starting at the
// newest message.ROWID that existed when it started.
type Watcher struct {
	DB      ChatDB
	Handle  string           // one agent (older setups)
	Handles []string         // or several
	MaxWait time.Duration    // how long to wait for an attachment file to appear (15 s)
	Now     func() time.Time // for tests

	started    bool
	last       int64
	waitingRow int64
	waitSince  time.Time
}

func (w *Watcher) now() time.Time {
	if w.Now != nil {
		return w.Now()
	}
	return time.Now()
}

// Start records MAX(message.ROWID) as the starting point.
func (w *Watcher) Start() error {
	db, err := w.DB.open()
	if err != nil {
		return err
	}
	defer db.Close()
	var mx int64
	if err := db.QueryRow("SELECT COALESCE(MAX(ROWID), 0) FROM message").Scan(&mx); err != nil {
		return err
	}
	w.last, w.started = mx, true
	return nil
}

func (w *Watcher) handles() []string {
	if len(w.Handles) > 0 {
		return w.Handles
	}
	return []string{w.Handle}
}

type msgRow struct {
	rowid  int64
	handle string
	text   sql.NullString
	body   []byte
	assoc  int64
	date   int64
}

type attRow struct {
	path, mime string
}

// Poll returns the agent's messages newer than the last one reported, oldest
// first. A message whose attachment file is still downloading holds back
// itself and everything after it until the file exists or MaxWait passes.
func (w *Watcher) Poll() ([]Incoming, error) {
	if !w.started {
		if err := w.Start(); err != nil {
			return nil, err
		}
		return nil, nil
	}
	db, err := w.DB.open()
	if err != nil {
		return nil, err
	}
	defer db.Close()

	hs := w.handles()
	args := []any{}
	for _, h := range hs {
		args = append(args, h)
	}
	args = append(args, w.last)
	rows, err := db.Query(`SELECT m.ROWID, h.id, m.text, m.attributedBody,
		COALESCE(m.associated_message_type, 0), COALESCE(m.date, 0)
		FROM message m JOIN handle h ON h.ROWID = m.handle_id
		WHERE h.id IN (?`+strings.Repeat(", ?", len(hs)-1)+`) AND m.is_from_me = 0 AND m.ROWID > ?
		ORDER BY m.ROWID`, args...)
	if err != nil {
		return nil, err
	}
	var batch []msgRow
	for rows.Next() {
		var r msgRow
		if err := rows.Scan(&r.rowid, &r.handle, &r.text, &r.body, &r.assoc, &r.date); err != nil {
			rows.Close()
			return nil, err
		}
		batch = append(batch, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(batch) == 0 {
		return nil, nil
	}

	ages := map[string]float64{}
	var out []Incoming
	for _, r := range batch {
		age, ok := ages[r.handle]
		if !ok {
			if age, err = w.lastSentAge(db, r.handle); err != nil {
				return out, err
			}
			ages[r.handle] = age
		}
		msg := Incoming{Type: "incoming", RowID: r.rowid, Handle: r.handle, LastSentAgeS: age, At: w.at(r.date)}
		text := r.text.String
		if !r.text.Valid || text == "" {
			text = decodeAttributedBody(r.body)
		}
		if r.assoc != 0 { // tapback: report it, but it's not a message to play
			if msg.Reaction = cleanText(text); msg.Reaction == nil {
				s := "reacted"
				msg.Reaction = &s
			}
			out = append(out, msg)
			w.last = r.rowid
			continue
		}

		atts, err := attachments(db, r.rowid)
		if err != nil {
			return out, err
		}
		var present []attRow
		missing := false
		for _, a := range atts {
			if _, err := os.Stat(a.path); err == nil {
				present = append(present, a)
			} else {
				missing = true
			}
		}
		if missing {
			if w.waitingRow != r.rowid {
				w.waitingRow, w.waitSince = r.rowid, w.now()
			}
			if w.now().Sub(w.waitSince) < w.MaxWait {
				break // still downloading: try again next poll, keep order
			}
		}
		for _, a := range present {
			if !isAudio(a.path, a.mime) {
				continue
			}
			data, err := os.ReadFile(a.path)
			if err != nil {
				continue
			}
			b64 := base64.StdEncoding.EncodeToString(data)
			msg.AudioB64 = &b64
			msg.AudioName = filepath.Base(a.path)
			msg.AudioMime = a.mime
			if msg.AudioMime == "" {
				msg.AudioMime = audioExts[strings.ToLower(filepath.Ext(a.path))]
			}
			break
		}
		msg.Text = cleanText(text)
		out = append(out, msg)
		w.last = r.rowid
	}
	return out, nil
}

func (w *Watcher) at(date int64) string {
	t := w.now()
	if date != 0 {
		t = appleTime(date)
	}
	return t.UTC().Format(time.RFC3339)
}

// lastSentAge is the number of seconds since the user last sent anything to
// the handle, or -1 if never.
func (w *Watcher) lastSentAge(db *sql.DB, handle string) (float64, error) {
	var d sql.NullInt64
	if err := db.QueryRow(`SELECT MAX(m.date) FROM message m JOIN handle h ON h.ROWID = m.handle_id
		WHERE h.id = ? AND m.is_from_me = 1`, handle).Scan(&d); err != nil {
		return 0, err
	}
	if !d.Valid || d.Int64 == 0 {
		return -1, nil
	}
	age := w.now().Sub(appleTime(d.Int64)).Seconds()
	if age < 0 {
		age = 0
	}
	return math.Round(age*1000) / 1000, nil
}

func attachments(db *sql.DB, rowid int64) ([]attRow, error) {
	rows, err := db.Query(`SELECT a.filename, COALESCE(a.mime_type, '')
		FROM message_attachment_join j JOIN attachment a ON a.ROWID = j.attachment_id
		WHERE j.message_id = ?`, rowid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []attRow
	for rows.Next() {
		var name sql.NullString
		var a attRow
		if err := rows.Scan(&name, &a.mime); err != nil {
			return nil, err
		}
		if !name.Valid || name.String == "" {
			continue
		}
		a.path = expandHome(name.String)
		out = append(out, a)
	}
	return out, rows.Err()
}

// Run polls until ctx is done, handing each message to emit (which may
// block). Read errors are logged once per distinct error and retried: Messages
// can hold a lock for a moment while it saves a voice note.
func (w *Watcher) Run(ctx context.Context, interval time.Duration, emit func(context.Context, Incoming) error, logf func(string, ...any)) {
	lastErr := ""
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		batch, err := w.Poll()
		if err != nil {
			if err.Error() != lastErr {
				logf("watch: read failed, retrying: %v", err)
				lastErr = err.Error()
			}
		} else {
			if lastErr != "" {
				logf("watch: reading Messages again")
			}
			lastErr = ""
		}
		for _, m := range batch {
			if emit(ctx, m) != nil {
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// FindSent looks for a message you sent since `since` that contains code, in
// a one-to-one chat, and returns who it went to (a phone number or email).
// It's how the app learns your agent's number without you typing it.
func (c ChatDB) FindSent(code string, since time.Time) (string, error) {
	db, err := c.open()
	if err != nil {
		return "", err
	}
	defer db.Close()
	after := since.Add(-time.Unix(appleEpoch, 0).Sub(time.Unix(0, 0))).UnixNano()
	rows, err := db.Query(`SELECT COALESCE(NULLIF(h.id, ''), c.chat_identifier, ''), m.text, m.attributedBody
		FROM message m
		LEFT JOIN handle h ON h.ROWID = m.handle_id
		LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
		LEFT JOIN chat c ON c.ROWID = cmj.chat_id
		WHERE m.is_from_me = 1 AND m.date > ? AND (c.style IS NULL OR c.style = 45)
		ORDER BY m.ROWID DESC LIMIT 500`, after)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	want := strings.ToUpper(code)
	for rows.Next() {
		var who string
		var text sql.NullString
		var body []byte
		if err := rows.Scan(&who, &text, &body); err != nil {
			return "", err
		}
		t := text.String
		if t == "" {
			t = decodeAttributedBody(body)
		}
		if who != "" && strings.Contains(strings.ToUpper(t), want) {
			return who, nil
		}
	}
	return "", rows.Err()
}

// HasHandles returns which of these handles have a conversation on this Mac.
// It only checks the given numbers (known agents) and reads nothing else.
func (c ChatDB) HasHandles(handles []string) ([]string, error) {
	db, err := c.open()
	if err != nil {
		return nil, err
	}
	defer db.Close()
	found := []string{}
	for _, h := range handles {
		var n int
		if err := db.QueryRow("SELECT COUNT(*) FROM handle WHERE id = ?", h).Scan(&n); err != nil {
			return nil, err
		}
		if n > 0 {
			found = append(found, h)
		}
	}
	return found, nil
}
