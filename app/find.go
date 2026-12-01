package main

import (
	"crypto/rand"
	"log"
	"math/big"
	"net/http"
	"strings"
)

// Setting up your agent without typing its number: the phone shows a short
// message with a setup code, you send it to your agent, and the relay on your
// Mac spots it in Messages and tells us who you sent it to.

type finding struct {
	Kind, Name, Code string
}

func newSetupCode() string {
	b := make([]byte, 4)
	for i := range b {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(codeAlphabet))))
		b[i] = codeAlphabet[n.Int64()]
	}
	return "ORBY-" + string(b)
}

// findAgent starts (or keeps) the search and returns the code to send.
func (a *api) findAgent(w http.ResponseWriter, r *http.Request, uid int64) {
	var in struct {
		Kind string `json:"kind"`
		Name string `json:"name"`
	}
	if readJSON(r, &in) != nil {
		errJSON(w, http.StatusBadRequest, "bad request")
		return
	}
	if _, ok := agentKinds[in.Kind]; !ok {
		errJSON(w, http.StatusBadRequest, "Pick an agent.")
		return
	}
	a.mu.Lock()
	f := a.finding[uid]
	if f == nil {
		f = &finding{Code: newSetupCode()}
		a.finding[uid] = f
	}
	f.Kind, f.Name = in.Kind, truncate(strings.TrimSpace(in.Name), 40)
	code := f.Code
	a.mu.Unlock()
	a.toRelay(uid, relayMsg{Type: "find_agent", Code: code}) // offline is fine: it resumes on connect
	writeJSON(w, http.StatusOK, map[string]string{"code": code})
}

// resumeFind re-sends a pending search to a relay that just connected.
func (a *api) resumeFind(uid int64) {
	a.mu.Lock()
	f := a.finding[uid]
	a.mu.Unlock()
	if f != nil {
		a.toRelay(uid, relayMsg{Type: "find_agent", Code: f.Code})
	}
}

// agentFound saves the agent the setup message went to.
func (a *api) agentFound(uid int64, raw string) {
	a.mu.Lock()
	f := a.finding[uid]
	delete(a.finding, uid)
	a.mu.Unlock()
	if f == nil || raw == "" {
		return
	}
	handle := normalizeHandle(raw)
	if handle == "" {
		handle = strings.TrimSpace(raw)
	}
	if err := a.setAgent(uid, f.Kind, f.Name, handle); err != nil {
		log.Printf("user %d: saving found agent: %v", uid, err)
		return
	}
	log.Printf("user %d: found their agent from the setup message", uid)
	a.toRelay(uid, relayMsg{Type: "find_agent"}) // stop looking
}
