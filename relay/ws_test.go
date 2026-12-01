package main

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type fakeSender struct {
	mu    sync.Mutex
	texts []string
	audio [][]byte
	fail  error
}

func (s *fakeSender) SendText(_ context.Context, handle, text string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.texts = append(s.texts, handle+"|"+text)
	return s.fail
}

func (s *fakeSender) SendAudio(_ context.Context, handle string, wav []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.audio = append(s.audio, wav)
	return s.fail
}

// testServer hands each accepted relay connection to the test.
type testServer struct {
	*httptest.Server
	conns chan *websocket.Conn
	auth  chan string
}

func newTestServer(t *testing.T, status int) *testServer {
	ts := &testServer{conns: make(chan *websocket.Conn, 4), auth: make(chan string, 4)}
	ts.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/relay/ws" {
			http.NotFound(w, r)
			return
		}
		ts.auth <- r.Header.Get("Authorization")
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		ts.conns <- c
		<-r.Context().Done()
	}))
	t.Cleanup(ts.Close)
	return ts
}

func (ts *testServer) next(t *testing.T) *websocket.Conn {
	t.Helper()
	select {
	case c := <-ts.conns:
		t.Cleanup(func() { c.CloseNow() })
		return c
	case <-time.After(5 * time.Second):
		t.Fatal("relay did not connect")
		return nil
	}
}

// expect reads frames until one of type typ arrives (skipping periodic status).
func expect(t *testing.T, c *websocket.Conn, typ string) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		var m map[string]any
		if err := wsjson.Read(ctx, c, &m); err != nil {
			t.Fatalf("waiting for %s: %v", typ, err)
		}
		if m["type"] == typ {
			return m
		}
		if m["type"] != "status" {
			t.Fatalf("waiting for %s, got %v", typ, m)
		}
	}
}

func write(t *testing.T, c *websocket.Conn, v any) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := wsjson.Write(ctx, c, v); err != nil {
		t.Fatal(err)
	}
}

func newTestClient(f *fixture, ts *testServer, sender Sender) *Client {
	return &Client{
		Server:         ts.URL,
		Token:          "tok123",
		Hostname:       "test-mac",
		Version:        "test",
		DB:             f.chatDB,
		Sender:         sender,
		Logger:         log.New(io.Discard, "", 0),
		PollInterval:   20 * time.Millisecond,
		AttachmentWait: time.Second,
		MinBackoff:     20 * time.Millisecond,
		MaxBackoff:     100 * time.Millisecond,
	}
}

func runClient(t *testing.T, c *Client) (cancel func(), done chan error) {
	ctx, cancel := context.WithCancel(context.Background())
	done = make(chan error, 1)
	go func() { done <- c.Run(ctx) }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("client did not stop")
		}
	})
	return cancel, done
}

func TestProtocol(t *testing.T) {
	f := newFixture(t)
	f.msg(f.agent, false, "history", nil, 0)
	ts := newTestServer(t, 0)
	sender := &fakeSender{}
	runClient(t, newTestClient(f, ts, sender))

	conn := ts.next(t)
	if a := <-ts.auth; a != "Bearer tok123" {
		t.Errorf("auth header %q", a)
	}
	hello := expect(t, conn, "hello")
	if hello["version"] != "test" || hello["hostname"] != "test-mac" {
		t.Errorf("hello: %v", hello)
	}

	// config → status
	write(t, conn, map[string]any{"type": "config", "agent_handle": agentHandle, "agent_name": "Instinct"})
	st := expect(t, conn, "status")
	if st["messages_access"] != true || st["chat_found"] != true || st["message_count"] != float64(1) || st["error"] != "" {
		t.Errorf("status: %v", st)
	}

	// status_request → status
	write(t, conn, map[string]any{"type": "status_request"})
	expect(t, conn, "status")

	// send_text → sent
	write(t, conn, map[string]any{"type": "send_text", "request_id": "r1", "text": "hello agent"})
	sent := expect(t, conn, "sent")
	if sent["request_id"] != "r1" || sent["ok"] != true || sent["error"] != "" {
		t.Errorf("sent: %v", sent)
	}
	sender.mu.Lock()
	if len(sender.texts) != 1 || sender.texts[0] != agentHandle+"|hello agent" {
		t.Errorf("sender got %v", sender.texts)
	}
	sender.mu.Unlock()

	// send_audio → sent, wav decoded
	wav := []byte("RIFF....WAVEfmt fake")
	write(t, conn, map[string]any{"type": "send_audio", "request_id": 7, "wav_b64": base64.StdEncoding.EncodeToString(wav)})
	sent = expect(t, conn, "sent")
	if sent["request_id"] != float64(7) || sent["ok"] != true {
		t.Errorf("sent audio: %v", sent)
	}
	sender.mu.Lock()
	if len(sender.audio) != 1 || string(sender.audio[0]) != string(wav) {
		t.Errorf("sender audio %q", sender.audio)
	}
	sender.mu.Unlock()

	// bad base64 → sent ok=false
	write(t, conn, map[string]any{"type": "send_audio", "request_id": "r3", "wav_b64": "%%%"})
	sent = expect(t, conn, "sent")
	if sent["ok"] != false || sent["error"] == "" {
		t.Errorf("bad audio: %v", sent)
	}

	// failing sender → ok=false with error
	sender.mu.Lock()
	sender.fail = errors.New("Messages refused to send: nope")
	sender.mu.Unlock()
	write(t, conn, map[string]any{"type": "send_text", "request_id": "r4", "text": "x"})
	sent = expect(t, conn, "sent")
	if sent["ok"] != false || sent["error"] != "Messages refused to send: nope" {
		t.Errorf("failed send: %v", sent)
	}

	// new row from the agent → incoming (history is not replayed)
	f.msg(f.agent, true, "my question", nil, 0)
	id := f.msg(f.agent, false, "agent reply", nil, 0)
	in := expect(t, conn, "incoming")
	if in["rowid"] != float64(id) || in["text"] != "agent reply" || in["reaction"] != nil || in["audio_b64"] != nil {
		t.Errorf("incoming: %v", in)
	}
	if age, _ := in["last_sent_age_s"].(float64); age < 0 || age > 10 {
		t.Errorf("last_sent_age_s %v", in["last_sent_age_s"])
	}
	if _, err := time.Parse(time.RFC3339, in["at"].(string)); err != nil {
		t.Errorf("at: %v", err)
	}

	// tapback → incoming with reaction
	f.msg(f.agent, false, "Loved “agent reply”", nil, 2000)
	in = expect(t, conn, "incoming")
	if in["reaction"] != "Loved “agent reply”" || in["text"] != nil {
		t.Errorf("reaction: %v", in)
	}
}

func TestReconnectKeepsWatching(t *testing.T) {
	f := newFixture(t)
	ts := newTestServer(t, 0)
	runClient(t, newTestClient(f, ts, &fakeSender{}))

	conn := ts.next(t)
	<-ts.auth
	expect(t, conn, "hello")
	write(t, conn, map[string]any{"type": "config", "agent_handle": agentHandle, "agent_name": "Instinct"})
	expect(t, conn, "status")
	conn.Close(websocket.StatusGoingAway, "restart")

	// A message that arrives while disconnected is delivered after the new config.
	id := f.msg(f.agent, false, "while you were away", nil, 0)
	conn = ts.next(t)
	<-ts.auth
	expect(t, conn, "hello")
	write(t, conn, map[string]any{"type": "config", "agent_handle": agentHandle, "agent_name": "Instinct"})
	in := expect(t, conn, "incoming")
	if in["rowid"] != float64(id) {
		t.Errorf("incoming after reconnect: %v", in)
	}
}

func TestConfigChangeReplacesWatcher(t *testing.T) {
	f := newFixture(t)
	ts := newTestServer(t, 0)
	runClient(t, newTestClient(f, ts, &fakeSender{}))
	conn := ts.next(t)
	<-ts.auth
	expect(t, conn, "hello")
	write(t, conn, map[string]any{"type": "config", "agent_handle": agentHandle, "agent_name": "A"})
	expect(t, conn, "status")
	write(t, conn, map[string]any{"type": "config", "agent_handle": "someone@example.com", "agent_name": "B"})
	expect(t, conn, "status")
	time.Sleep(100 * time.Millisecond)
	f.msg(f.agent, false, "old agent", nil, 0)
	id := f.msg(f.other, false, "new agent", nil, 0)
	in := expect(t, conn, "incoming")
	if in["rowid"] != float64(id) || in["text"] != "new agent" {
		t.Errorf("incoming: %v", in)
	}
}

func TestRevoked(t *testing.T) {
	f := newFixture(t)
	ts := newTestServer(t, http.StatusUnauthorized)
	_, done := runClient(t, newTestClient(f, ts, &fakeSender{}))
	select {
	case err := <-done:
		if !errors.Is(err, ErrRevoked) {
			t.Fatalf("want ErrRevoked, got %v", err)
		}
		done <- err // let cleanup see it
	case <-time.After(5 * time.Second):
		t.Fatal("client kept retrying after 401")
	}
	if n := len(ts.auth); n != 1 {
		t.Errorf("dialed %d times", n)
	}
}
