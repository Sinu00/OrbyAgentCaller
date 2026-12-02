package main

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// typedstream builds a minimal attributedBody blob around s.
func typedstream(s string) []byte {
	var b bytes.Buffer
	b.Write([]byte{0x04, 0x0b})
	b.WriteString("streamtyped")
	b.Write([]byte{0x81, 0xe8, 0x03, 0x84, 0x01, 0x40, 0x84, 0x84, 0x84})
	b.WriteString("NSAttributedString")
	b.Write([]byte{0x00, 0x84, 0x84})
	b.WriteString("NSObject")
	b.Write([]byte{0x00, 0x85, 0x92, 0x84, 0x84, 0x84})
	b.WriteString("NSString")
	b.Write([]byte{0x01, 0x94, 0x84, 0x01, 0x2b})
	n := len(s)
	switch {
	case n < 0x80:
		b.WriteByte(byte(n))
	case n <= 0xffff:
		b.WriteByte(0x81)
		binary.Write(&b, binary.LittleEndian, uint16(n))
	default:
		b.WriteByte(0x82)
		binary.Write(&b, binary.LittleEndian, uint32(n))
	}
	b.WriteString(s)
	b.Write([]byte{0x86, 0x84, 0x02, 0x69, 0x49, 0x01})
	return b.Bytes()
}

func TestDecodeAttributedBody(t *testing.T) {
	long := strings.Repeat("héllo wörld ", 40) // > 255 bytes → 0x81 + uint16
	huge := strings.Repeat("x", 70000)         // > 65535 → 0x82 + uint32
	for name, s := range map[string]string{"short": "Hi there 👋", "0x81": long, "0x82": huge} {
		if got := decodeAttributedBody(typedstream(s)); got != s {
			t.Errorf("%s: got %d bytes %q…, want %d bytes", name, len(got), trunc(got), len(s))
		}
	}
	if len(long) < 256 {
		t.Fatal("long test string too short to need 0x81")
	}
	if got := decodeAttributedBody([]byte("no marker here")); got != "" {
		t.Errorf("no marker: got %q", got)
	}
	if got := decodeAttributedBody(nil); got != "" {
		t.Errorf("nil: got %q", got)
	}
	// Truncated blob must not panic.
	blob := typedstream(long)
	_ = decodeAttributedBody(blob[:bytes.Index(blob, []byte("NSString"))+15])
}

func trunc(s string) string {
	if len(s) > 20 {
		return s[:20]
	}
	return s
}

// ---- fixture chat.db ------------------------------------------------------

const fixtureSchema = `
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, service TEXT);
CREATE TABLE message (
	ROWID INTEGER PRIMARY KEY AUTOINCREMENT,
	text TEXT,
	attributedBody BLOB,
	handle_id INTEGER DEFAULT 0,
	is_from_me INTEGER DEFAULT 0,
	date INTEGER DEFAULT 0,
	associated_message_type INTEGER DEFAULT 0
);
CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, filename TEXT, mime_type TEXT, transfer_state INTEGER DEFAULT 0);
CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
CREATE TABLE chat (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, chat_identifier TEXT, style INTEGER);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
`

const agentHandle = "+15555550100"

type fixture struct {
	t      *testing.T
	path   string
	db     *sql.DB
	agent  int64
	other  int64
	dir    string
	chatDB ChatDB
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "chat.db")
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)") // WAL like the real chat.db
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if _, err := db.Exec(fixtureSchema); err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, path: path, db: db, dir: dir, chatDB: ChatDB{Path: path}}
	f.agent = f.exec("INSERT INTO handle (id, service) VALUES (?, 'iMessage')", agentHandle)
	f.other = f.exec("INSERT INTO handle (id, service) VALUES ('someone@example.com', 'iMessage')")
	return f
}

func (f *fixture) exec(q string, args ...any) int64 {
	f.t.Helper()
	r, err := f.db.Exec(q, args...)
	if err != nil {
		f.t.Fatal(err)
	}
	id, _ := r.LastInsertId()
	return id
}

func appleNanos(t time.Time) int64 { return t.Sub(time.Unix(appleEpoch, 0)).Nanoseconds() }

// msg inserts a message; text may be nil (then body is used).
func (f *fixture) msg(handleID int64, fromMe bool, text any, body []byte, assoc int) int64 {
	me := 0
	if fromMe {
		me = 1
	}
	return f.exec(`INSERT INTO message (text, attributedBody, handle_id, is_from_me, date, associated_message_type)
		VALUES (?, ?, ?, ?, ?, ?)`, text, body, handleID, me, appleNanos(time.Now()), assoc)
}

func (f *fixture) attach(msgID int64, filename, mimeType string) {
	a := f.exec("INSERT INTO attachment (filename, mime_type) VALUES (?, ?)", filename, mimeType)
	f.exec("INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (?, ?)", msgID, a)
}

func (f *fixture) watcher() *Watcher {
	f.t.Helper()
	w := &Watcher{DB: f.chatDB, Handle: agentHandle, MaxWait: 15 * time.Second}
	if err := w.Start(); err != nil {
		f.t.Fatal(err)
	}
	return w
}

func poll(t *testing.T, w *Watcher) []Incoming {
	t.Helper()
	got, err := w.Poll()
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func str(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}

func TestWatcherOnlyNewRows(t *testing.T) {
	f := newFixture(t)
	f.msg(f.agent, false, "old one", nil, 0)
	f.msg(f.agent, false, "old two", nil, 0)
	w := f.watcher()
	if got := poll(t, w); len(got) != 0 {
		t.Fatalf("history replayed: %d messages", len(got))
	}
	f.msg(f.other, false, "someone else", nil, 0)
	f.msg(f.agent, true, "from me", nil, 0)
	id := f.msg(f.agent, false, "new ￼ reply ", nil, 0)
	f.msg(f.agent, false, nil, typedstream("decoded body"), 0)

	got := poll(t, w)
	if len(got) != 2 {
		t.Fatalf("want 2 new messages, got %d", len(got))
	}
	if got[0].RowID != id || str(got[0].Text) != "new  reply" {
		t.Errorf("first: rowid %d text %q", got[0].RowID, str(got[0].Text))
	}
	if str(got[1].Text) != "decoded body" || got[1].Reaction != nil || got[1].AudioB64 != nil {
		t.Errorf("second: %+v", got[1])
	}
	if _, err := time.Parse(time.RFC3339, got[0].At); err != nil || !strings.HasSuffix(got[0].At, "Z") {
		t.Errorf("at %q not RFC 3339 UTC", got[0].At)
	}
	if got := poll(t, w); len(got) != 0 {
		t.Fatalf("repeated: %d", len(got))
	}
}

func TestWatcherTapback(t *testing.T) {
	f := newFixture(t)
	w := f.watcher()
	f.msg(f.agent, false, "Reacted 👀 to an audio message", nil, 2000)
	f.msg(f.agent, false, nil, nil, 3001) // removed tapback without text
	got := poll(t, w)
	if len(got) != 2 {
		t.Fatalf("got %d", len(got))
	}
	if str(got[0].Reaction) != "Reacted 👀 to an audio message" || got[0].Text != nil || got[0].AudioB64 != nil {
		t.Errorf("tapback: %+v", got[0])
	}
	if str(got[1].Reaction) != "reacted" {
		t.Errorf("empty tapback: %q", str(got[1].Reaction))
	}
}

func TestWatcherWaitsForAttachment(t *testing.T) {
	f := newFixture(t)
	t.Setenv("HOME", f.dir)
	w := f.watcher()

	id := f.msg(f.agent, false, "￼", nil, 0)
	f.attach(id, "~/Attachments/Audio Message.caf", "")
	after := f.msg(f.agent, false, "after the voice note", nil, 0)

	for i := 0; i < 3; i++ {
		if got := poll(t, w); len(got) != 0 {
			t.Fatalf("poll %d: delivered before the file exists: %+v", i, got)
		}
	}
	audio := []byte("fake caf bytes")
	if err := os.MkdirAll(filepath.Join(f.dir, "Attachments"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dir, "Attachments", "Audio Message.caf"), audio, 0o644); err != nil {
		t.Fatal(err)
	}
	got := poll(t, w)
	if len(got) != 2 {
		t.Fatalf("want 2, got %d", len(got))
	}
	m := got[0]
	if m.RowID != id || m.Text != nil || str(m.AudioB64) != base64.StdEncoding.EncodeToString(audio) {
		t.Errorf("audio message: rowid %d text %q audio %q", m.RowID, str(m.Text), str(m.AudioB64))
	}
	if m.AudioName != "Audio Message.caf" || m.AudioMime == "" {
		t.Errorf("name %q mime %q", m.AudioName, m.AudioMime)
	}
	if got[1].RowID != after {
		t.Errorf("order: %d", got[1].RowID)
	}
}

func TestWatcherGivesUpOnMissingAttachment(t *testing.T) {
	f := newFixture(t)
	now := time.Now()
	w := f.watcher()
	w.Now = func() time.Time { return now }
	id := f.msg(f.agent, false, "see attached", nil, 0)
	f.attach(id, filepath.Join(f.dir, "never.m4a"), "audio/x-m4a")
	if got := poll(t, w); len(got) != 0 {
		t.Fatal("delivered too early")
	}
	now = now.Add(16 * time.Second)
	got := poll(t, w)
	if len(got) != 1 || got[0].AudioB64 != nil || str(got[0].Text) != "see attached" {
		t.Fatalf("after timeout: %+v", got)
	}
}

func TestLastSentAge(t *testing.T) {
	f := newFixture(t)
	w := f.watcher()
	f.msg(f.agent, false, "hello", nil, 0)
	got := poll(t, w)
	if len(got) != 1 || got[0].LastSentAgeS != -1 {
		t.Fatalf("never sent: %+v", got)
	}

	// A reply sent 120 s ago (nanoseconds), plus an older one in seconds format.
	f.exec("INSERT INTO message (text, handle_id, is_from_me, date) VALUES ('mine', ?, 1, ?)", f.agent, appleNanos(time.Now().Add(-120*time.Second)))
	f.exec("INSERT INTO message (text, handle_id, is_from_me, date) VALUES ('old', ?, 1, ?)", f.agent, int64(time.Now().Add(-3600*time.Second).Unix()-appleEpoch))
	f.exec("INSERT INTO message (text, handle_id, is_from_me, date) VALUES ('other', ?, 1, ?)", f.other, appleNanos(time.Now()))
	f.msg(f.agent, false, "hi again", nil, 0)
	got = poll(t, w)
	if len(got) != 1 || got[0].LastSentAgeS < 119 || got[0].LastSentAgeS > 125 {
		t.Fatalf("want ~120 s, got %+v", got)
	}

	if a := appleTime(int64(600)); a.Unix() != appleEpoch+600 {
		t.Errorf("seconds format: %v", a)
	}
}

func TestStatus(t *testing.T) {
	f := newFixture(t)
	f.msg(f.agent, false, "a", nil, 0)
	f.msg(f.agent, true, "b", nil, 0)
	f.msg(f.other, false, "c", nil, 0)
	st := f.chatDB.Status(agentHandle)
	if !st.MessagesAccess || !st.ChatFound || st.MessageCount != 2 || st.Error != "" {
		t.Errorf("status: %+v", st)
	}
	st = f.chatDB.Status("+19999999999")
	if !st.MessagesAccess || st.ChatFound || st.MessageCount != 0 || st.Error == "" {
		t.Errorf("unknown handle: %+v", st)
	}
	st = ChatDB{Path: filepath.Join(f.dir, "missing.db")}.Status(agentHandle)
	if st.MessagesAccess || st.Error == "" {
		t.Errorf("missing db: %+v", st)
	}
	if _, err := os.Stat(filepath.Join(f.dir, "missing.db")); err == nil {
		t.Error("read-only open created the database file")
	}
}

func TestPruneAudio(t *testing.T) {
	dir := t.TempDir()
	base := time.Now().Add(-time.Hour)
	for i := 0; i < 35; i++ {
		p := filepath.Join(dir, "agentcall-"+string(rune('a'+i))+".m4a")
		os.WriteFile(p, []byte("x"), 0o644)
		os.Chtimes(p, base.Add(time.Duration(i)*time.Second), base.Add(time.Duration(i)*time.Second))
	}
	os.WriteFile(filepath.Join(dir, "keep.png"), []byte("x"), 0o644)
	pruneAudio(dir, 30)
	entries, _ := os.ReadDir(dir)
	if len(entries) != 31 {
		t.Fatalf("want 30 m4a + 1 png, got %d", len(entries))
	}
	if _, err := os.Stat(filepath.Join(dir, "agentcall-a.m4a")); err == nil {
		t.Error("oldest file kept")
	}
	if _, err := os.Stat(filepath.Join(dir, "agentcall-"+string(rune('a'+34))+".m4a")); err != nil {
		t.Error("newest file removed")
	}
}

func TestFindSent(t *testing.T) {
	f := newFixture(t)
	group := f.exec("INSERT INTO chat (chat_identifier, style) VALUES ('chat123', 43)")
	since := time.Now().Add(-time.Minute)

	// not yet sent
	if who, err := f.chatDB.FindSent("ORBY-AB12", since); err != nil || who != "" {
		t.Fatalf("before sending: %q, %v", who, err)
	}
	// the code coming *from* someone, or sent to a group, doesn't count
	f.msg(f.other, false, "ORBY-AB12", nil, 0)
	m := f.msg(0, true, "hey all ORBY-AB12", nil, 0)
	f.exec("INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)", group, m)
	if who, _ := f.chatDB.FindSent("ORBY-AB12", since); who != "" {
		t.Fatalf("matched a message it shouldn't: %q", who)
	}
	// sent to the agent, text only in attributedBody, any case
	f.msg(f.agent, true, nil, typedstream("Hey Instinct! (setup code orby-ab12)"), 0)
	who, err := f.chatDB.FindSent("ORBY-AB12", since)
	if err != nil || who != agentHandle {
		t.Fatalf("FindSent = %q, %v; want %s", who, err, agentHandle)
	}
	// too old
	if who, _ := f.chatDB.FindSent("ORBY-AB12", time.Now().Add(time.Minute)); who != "" {
		t.Fatalf("matched a message older than since: %q", who)
	}
}

func TestHasHandles(t *testing.T) {
	f := newFixture(t)
	got, err := f.chatDB.HasHandles([]string{"+16505056934", agentHandle})
	if err != nil || len(got) != 1 || got[0] != agentHandle {
		t.Fatalf("HasHandles = %v, %v", got, err)
	}
}

func TestWatcherSeveralAgents(t *testing.T) {
	f := newFixture(t)
	w := &Watcher{DB: f.chatDB, Handles: []string{agentHandle, "someone@example.com"}, MaxWait: time.Second}
	poll(t, w) // start
	f.msg(f.agent, false, "from the first agent", nil, 0)
	f.msg(f.other, false, "from the second agent", nil, 0)
	got := poll(t, w)
	if len(got) != 2 || got[0].Handle != agentHandle || got[1].Handle != "someone@example.com" {
		t.Fatalf("got %+v", got)
	}
	if str(got[1].Text) != "from the second agent" {
		t.Fatalf("text %q", str(got[1].Text))
	}
}
