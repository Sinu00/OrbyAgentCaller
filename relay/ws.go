package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

// ErrRevoked means the server answered 401: the relay token is no longer valid.
var ErrRevoked = errors.New("relay token revoked")

const revokedMessage = "This relay was disconnected from your account. Run the install command again."

// Client keeps one websocket connection to the Orby server alive and
// bridges it to Messages.
type Client struct {
	Server   string
	Token    string
	Hostname string
	Version  string
	DB       ChatDB
	Sender   Sender
	Logger   *log.Logger

	PollInterval   time.Duration // chat.db poll (300 ms)
	StatusInterval time.Duration // periodic status (60 s)
	AttachmentWait time.Duration // wait for attachment downloads (15 s)
	MinBackoff     time.Duration // reconnect backoff start (1 s)
	MaxBackoff     time.Duration // reconnect backoff cap (30 s)
	OnStatus       func(Status)  // called whenever a status is computed

	incoming chan Incoming

	mu        sync.Mutex
	handle    string // the selected agent: default target for sends, and the one status reports on
	watchKey  string // the set of handles being watched
	stopWatch context.CancelFunc
	watchDone chan struct{}
	unsent    []Incoming // incoming taken off the queue but not delivered before a disconnect
}

// Frames from the server.
type serverMsg struct {
	Type         string          `json:"type"`
	AgentHandle  string          `json:"agent_handle"`
	AgentName    string          `json:"agent_name"`
	AgentHandles []string        `json:"agent_handles"`
	Handle       string          `json:"handle"` // send target
	RequestID    json.RawMessage `json:"request_id"`
	Text         string          `json:"text"`
	WavB64       string          `json:"wav_b64"`
	Code         string          `json:"code"`
	Handles      []string        `json:"handles"`
}

type handlesFoundMsg struct {
	Type    string   `json:"type"`
	Handles []string `json:"handles"`
}

type agentFoundMsg struct {
	Type   string `json:"type"`
	Handle string `json:"handle"`
}

type helloMsg struct {
	Type     string `json:"type"`
	Version  string `json:"version"`
	Hostname string `json:"hostname"`
}

type statusMsg struct {
	Type string `json:"type"`
	Status
}

type sentMsg struct {
	Type      string          `json:"type"`
	RequestID json.RawMessage `json:"request_id"`
	OK        bool            `json:"ok"`
	Error     string          `json:"error"`
}

type sendJob struct {
	handle    string
	requestID json.RawMessage
	audio     bool
	text      string
	wavB64    string
}

func (c *Client) defaults() {
	if c.PollInterval == 0 {
		c.PollInterval = 300 * time.Millisecond
	}
	if c.StatusInterval == 0 {
		c.StatusInterval = 60 * time.Second
	}
	if c.AttachmentWait == 0 {
		c.AttachmentWait = 15 * time.Second
	}
	if c.MinBackoff == 0 {
		c.MinBackoff = time.Second
	}
	if c.MaxBackoff == 0 {
		c.MaxBackoff = 30 * time.Second
	}
	if c.Logger == nil {
		c.Logger = log.Default()
	}
	if c.Version == "" {
		c.Version = version
	}
	if c.incoming == nil {
		c.incoming = make(chan Incoming, 64)
	}
}

func (c *Client) logf(format string, args ...any) { c.Logger.Printf(format, args...) }

func (c *Client) wsURL() string {
	return strings.TrimRight(c.Server, "/") + "/relay/ws"
}

// Run connects and reconnects (backoff 1 s → 30 s) until ctx is done or the
// token is revoked (ErrRevoked).
func (c *Client) Run(ctx context.Context) error {
	c.defaults()
	defer c.setHandle("")
	backoff := c.MinBackoff
	for {
		connected, err := c.session(ctx)
		if errors.Is(err, ErrRevoked) {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if connected {
			backoff = c.MinBackoff
			c.logf("disconnected: %v", err)
		} else {
			c.logf("connect failed: %v", err)
		}
		c.logf("reconnecting in %s", backoff)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff):
		}
		if !connected {
			backoff = min(backoff*2, c.MaxBackoff)
		}
	}
}

// session runs one connection. connected reports whether the dial succeeded.
func (c *Client) session(parent context.Context) (connected bool, err error) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()

	dctx, dcancel := context.WithTimeout(ctx, 20*time.Second)
	conn, resp, err := websocket.Dial(dctx, c.wsURL(), &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + c.Token}},
	})
	dcancel()
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusUnauthorized {
			return false, ErrRevoked
		}
		return false, err
	}
	defer conn.CloseNow()
	conn.SetReadLimit(8 << 20)
	c.logf("connected to %s", c.Server)

	out := make(chan any, 32)
	jobs := make(chan sendJob, 32)
	configured := make(chan struct{})
	var configOnce sync.Once
	send := func(v any) {
		select {
		case out <- v:
		case <-ctx.Done():
		}
	}

	var wg sync.WaitGroup
	defer wg.Wait()
	defer cancel()

	wg.Add(4)
	go func() { defer wg.Done(); defer cancel(); c.writer(ctx, conn, out, configured) }()
	go func() { defer wg.Done(); c.sendWorker(ctx, jobs, send) }()
	go func() { defer wg.Done(); c.statusLoop(ctx, configured, send) }()
	go func() { defer wg.Done(); defer cancel(); pinger(ctx, conn) }()

	send(helloMsg{Type: "hello", Version: c.Version, Hostname: c.Hostname})
	stopFind := context.CancelFunc(func() {})
	defer func() { stopFind() }()

	for {
		var m serverMsg
		_, data, err := conn.Read(ctx)
		if err != nil {
			if ctx.Err() != nil && parent.Err() == nil {
				err = errors.New("connection lost")
			}
			return true, err
		}
		if err := json.Unmarshal(data, &m); err != nil {
			c.logf("bad frame: %v", err)
			continue
		}
		c.logf("received %s", m.Type)
		switch m.Type {
		case "config":
			c.setHandles(m.AgentHandle, m.AgentHandles)
			if m.AgentHandle == "" {
				c.logf("config: no agent handle, watching nothing")
			} else {
				c.logf("config: calling %s (%s), watching %d agent(s)", m.AgentHandle, m.AgentName, max(1, len(m.AgentHandles)))
			}
			configOnce.Do(func() { close(configured) })
			send(c.statusFrame())
		case "status_request":
			send(c.statusFrame())
		case "check_handles":
			wg.Add(1)
			go func(hs []string) { defer wg.Done(); c.checkHandles(ctx, hs, send) }(m.Handles)
		case "find_agent":
			stopFind()
			if m.Code != "" {
				fctx, fcancel := context.WithCancel(ctx)
				stopFind = fcancel
				wg.Add(1)
				go func() { defer wg.Done(); c.findAgent(fctx, m.Code, send) }()
			}
		case "send_text":
			select {
			case jobs <- sendJob{handle: m.Handle, requestID: m.RequestID, text: m.Text}:
			case <-ctx.Done():
			}
		case "send_audio":
			select {
			case jobs <- sendJob{handle: m.Handle, requestID: m.RequestID, audio: true, wavB64: m.WavB64}:
			case <-ctx.Done():
			}
		default:
			c.logf("ignoring unknown frame type %q", m.Type)
		}
	}
}

// writer is the only goroutine that writes to the connection. Incoming
// messages flow only once this connection has received its config.
func (c *Client) writer(ctx context.Context, conn *websocket.Conn, out <-chan any, configured <-chan struct{}) {
	write := func(v any) error {
		wctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		return wsjson.Write(wctx, conn, v)
	}
	var inc <-chan Incoming
	cfg := configured
	for {
		select {
		case <-ctx.Done():
			return
		case <-cfg:
			cfg = nil
			inc = c.incoming
			for {
				m, ok := c.takeUnsent()
				if !ok {
					break
				}
				if err := write(m); err != nil {
					c.putUnsent(m)
					c.logf("write failed: %v", err)
					return
				}
				c.logf("incoming %s (rowid %d)", m.Kind(), m.RowID)
			}
		case v := <-out:
			if err := write(v); err != nil {
				c.logf("write failed: %v", err)
				return
			}
		case m := <-inc:
			if err := write(m); err != nil {
				c.putUnsent(m)
				c.logf("write failed: %v", err)
				return
			}
			c.logf("incoming %s (rowid %d)", m.Kind(), m.RowID)
		}
	}
}

func (c *Client) sendWorker(ctx context.Context, jobs <-chan sendJob, send func(any)) {
	for {
		var j sendJob
		select {
		case <-ctx.Done():
			return
		case j = <-jobs:
		}
		handle := j.handle
		if handle == "" {
			handle = c.currentHandle()
		}
		kind := "text"
		var err error
		if j.audio {
			kind = "audio"
			var wav []byte
			wav, err = base64.StdEncoding.DecodeString(j.wavB64)
			if err != nil {
				err = fmt.Errorf("bad wav_b64: %v", err)
			} else {
				err = c.Sender.SendAudio(ctx, handle, wav)
			}
		} else {
			err = c.Sender.SendText(ctx, handle, j.text)
		}
		reply := sentMsg{Type: "sent", RequestID: j.requestID, OK: err == nil}
		if len(reply.RequestID) == 0 {
			reply.RequestID = json.RawMessage("null")
		}
		if err != nil {
			reply.Error = err.Error()
			c.logf("send %s %s: failed: %v", kind, reply.RequestID, err)
		} else {
			c.logf("send %s %s: ok", kind, reply.RequestID)
		}
		send(reply)
	}
}

// statusLoop sends a status every StatusInterval after config, and right away
// when Messages access is granted while the relay is running.
func (c *Client) statusLoop(ctx context.Context, configured <-chan struct{}, send func(any)) {
	select {
	case <-ctx.Done():
		return
	case <-configured:
	}
	last := time.Now()
	access := c.DB.Readable() == nil
	t := time.NewTicker(min(2*time.Second, c.StatusInterval))
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		if !access && c.DB.Readable() == nil {
			c.logf("Messages access granted")
			access = true
			send(c.statusFrame())
			last = time.Now()
			continue
		}
		if time.Since(last) >= c.StatusInterval {
			st := c.statusFrame()
			access = st.MessagesAccess
			send(st)
			last = time.Now()
		}
	}
}

// checkHandles reports which known agents have a chat on this Mac, once
// Messages can be read (it waits for Full Disk Access if needed).
func (c *Client) checkHandles(ctx context.Context, handles []string, send func(any)) {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		if found, err := c.DB.HasHandles(handles); err == nil {
			send(handlesFoundMsg{Type: "handles_found", Handles: found})
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// findAgent watches Messages for the setup message you send your agent and
// reports who it went to. It looks back an hour, in case you sent it first.
func (c *Client) findAgent(ctx context.Context, code string, send func(any)) {
	c.logf("looking for the setup message %s", code)
	since := time.Now().Add(-time.Hour)
	t := time.NewTicker(1500 * time.Millisecond)
	defer t.Stop()
	for {
		who, err := c.DB.FindSent(code, since)
		if err == nil && who != "" {
			c.logf("setup message found")
			send(agentFoundMsg{Type: "agent_found", Handle: who})
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func pinger(ctx context.Context, conn *websocket.Conn) {
	t := time.NewTicker(30 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		pctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		err := conn.Ping(pctx)
		cancel()
		if err != nil {
			return
		}
	}
}

func (c *Client) statusFrame() statusMsg {
	st := c.DB.Status(c.currentHandle())
	if c.OnStatus != nil {
		c.OnStatus(st)
	}
	if !st.MessagesAccess {
		c.logf("status: no Messages access")
	}
	return statusMsg{Type: "status", Status: st}
}

func (c *Client) currentHandle() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.handle
}

// setHandle watches a single agent (older servers).
func (c *Client) setHandle(handle string) { c.setHandles(handle, nil) }

// setHandles makes primary the agent to call and watches every agent in all,
// replacing the previous watcher. The same set keeps its watcher, so messages
// that arrived while reconnecting are not lost.
func (c *Client) setHandles(primary string, all []string) {
	list := []string{}
	seen := map[string]bool{}
	for _, h := range append([]string{primary}, all...) {
		if h != "" && !seen[h] {
			seen[h] = true
			list = append(list, h)
		}
	}
	key := strings.Join(list, "\n")
	c.mu.Lock()
	c.handle = primary
	if key == c.watchKey && (c.stopWatch != nil || key == "") {
		c.mu.Unlock()
		return
	}
	stop, done := c.stopWatch, c.watchDone
	c.stopWatch, c.watchDone = nil, nil
	c.watchKey = key
	c.unsent = nil
	c.mu.Unlock()
	handle := primary

	if stop != nil {
		stop()
		<-done
	}
	for drained := false; !drained; { // drop queued messages of the old handle
		select {
		case <-c.incoming:
		default:
			drained = true
		}
	}
	if handle == "" {
		return
	}

	ctx, cancel := context.WithCancel(context.Background())
	done = make(chan struct{})
	w := &Watcher{DB: c.DB, Handle: handle, Handles: list, MaxWait: c.AttachmentWait}
	if err := w.Start(); err != nil {
		c.logf("watch: can't read Messages yet (%v); will start once it can", err)
	}
	c.mu.Lock()
	c.stopWatch, c.watchDone = cancel, done
	c.mu.Unlock()
	go func() {
		defer close(done)
		w.Run(ctx, c.PollInterval, func(ctx context.Context, m Incoming) error {
			select {
			case c.incoming <- m:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}, c.logf)
	}()
}

func (c *Client) takeUnsent() (Incoming, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.unsent) == 0 {
		return Incoming{}, false
	}
	m := c.unsent[0]
	c.unsent = c.unsent[1:]
	return m, true
}

func (c *Client) putUnsent(m Incoming) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.unsent = append([]Incoming{m}, c.unsent...)
}
