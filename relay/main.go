// Command agent-call-relay bridges the Agent Call web app to iMessage on the
// user's Mac. See docs/RELAY_PROTOCOL.md.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

var version = "dev"

const usage = `agent-call-relay connects the Agent Call app to Messages on this Mac.

Usage:
  agent-call-relay setup <CODE> [--server URL]   pair this Mac and start the background relay
  agent-call-relay run                           run in the foreground (what the background relay runs)
  agent-call-relay status                        show settings and whether Messages is readable
  agent-call-relay uninstall                     stop the background relay and remove ~/.agent-call
  agent-call-relay version                       print the version
`

func main() {
	if len(os.Args) < 2 {
		fmt.Print(usage)
		os.Exit(2)
	}
	args := os.Args[2:]
	var code int
	switch os.Args[1] {
	case "setup":
		code = cmdSetup(args)
	case "run":
		code = cmdRun()
	case "status":
		code = cmdStatus()
	case "uninstall":
		code = cmdUninstall()
	case "check-access": // hidden: read-only check, prints only counts
		code = cmdCheckAccess(args)
	case "version", "--version", "-v":
		fmt.Println(version)
	case "help", "--help", "-h":
		fmt.Print(usage)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n%s", os.Args[1], usage)
		code = 2
	}
	os.Exit(code)
}

func hostname() string {
	if out, err := exec.Command("/usr/sbin/scutil", "--get", "ComputerName").Output(); err == nil {
		if s := strings.TrimSpace(string(out)); s != "" {
			return s
		}
	}
	h, _ := os.Hostname()
	return h
}

func executablePath() string {
	p, err := os.Executable()
	if err != nil {
		return filepath.Join(appDir(), "agent-call-relay")
	}
	if r, err := filepath.EvalSymlinks(p); err == nil {
		p = r
	}
	return p
}

// ---- run ---------------------------------------------------------------

func cmdRun() int {
	logger := log.New(os.Stdout, "", log.LstdFlags)
	cfg, err := loadConfig()
	if err != nil {
		logger.Printf("not set up (%v). Run the install command from the Agent Call app.", err)
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	logger.Printf("agent-call-relay %s starting", version)
	c := &Client{
		Server:   cfg.Server,
		Token:    cfg.Token,
		Hostname: hostname(),
		Version:  version,
		DB:       ChatDB{Path: chatDBPath()},
		Sender:   newMessagesSender(),
		Logger:   logger,
		OnStatus: writeAccessFile,
	}
	err = c.Run(ctx)
	if errors.Is(err, ErrRevoked) {
		logger.Print(revokedMessage)
		if underLaunchd() {
			// KeepAlive would restart us into the same 401 forever: stay idle
			// until the install command replaces this LaunchAgent.
			<-ctx.Done()
		}
		return 1
	}
	logger.Printf("stopped")
	return 0
}

// writeAccessFile records whether the background relay can read chat.db, so
// `setup` (running from Terminal, with Terminal's permissions) can tell.
func writeAccessFile(st Status) {
	b, _ := json.Marshal(map[string]any{"messages_access": st.MessagesAccess, "at": time.Now().UTC().Format(time.RFC3339)})
	tmp := accessPath() + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		os.Rename(tmp, accessPath())
	}
}

// backgroundAccess returns what the background relay last reported, if it
// reported after `since`.
func backgroundAccess(since time.Time) (access, reported bool) {
	info, err := os.Stat(accessPath())
	if err != nil || info.ModTime().Before(since) {
		return false, false
	}
	b, err := os.ReadFile(accessPath())
	if err != nil {
		return false, false
	}
	var v struct {
		MessagesAccess bool `json:"messages_access"`
	}
	if json.Unmarshal(b, &v) != nil {
		return false, false
	}
	return v.MessagesAccess, true
}

// ---- setup -------------------------------------------------------------

func cmdSetup(args []string) int {
	server, code := defaultServer, ""
	for i := 0; i < len(args); i++ {
		switch a := args[i]; {
		case a == "--server" && i+1 < len(args):
			server = args[i+1]
			i++
		case strings.HasPrefix(a, "--server="):
			server = strings.TrimPrefix(a, "--server=")
		case code == "" && !strings.HasPrefix(a, "-"):
			code = a
		default:
			fmt.Fprintf(os.Stderr, "unexpected argument %q\n\n%s", a, usage)
			return 2
		}
	}
	if code == "" {
		fmt.Fprint(os.Stderr, "Missing pair code.\n\n"+usage)
		return 2
	}
	server = strings.TrimRight(server, "/")

	fmt.Printf("Agent Call relay %s\n\n", version)
	host := hostname()
	token, err := pair(server, code, host)
	if err != nil {
		fmt.Printf("✗ Pairing failed: %v\n", err)
		return 1
	}
	fmt.Printf("✓ Paired this Mac (%s) with your Agent Call account\n", host)

	if err := saveConfig(Config{Server: server, Token: token}); err != nil {
		fmt.Printf("✗ Couldn't save settings: %v\n", err)
		return 1
	}
	fmt.Println("✓ Saved settings in ~/.agent-call/config.json")

	bin := executablePath()
	start := time.Now()
	if err := installLaunchAgent(bin); err != nil {
		fmt.Printf("✗ Couldn't start the background relay: %v\n", err)
		return 1
	}
	fmt.Println("✓ Background relay started (it also starts when you log in)")

	if waitForAccess(bin, start) {
		fmt.Println("✓ The relay can read Messages")
		fmt.Println("\nAll set. Go back to the Agent Call app.")
		fmt.Println("The first message the relay sends makes macOS ask to let it control Messages: click OK.")
		return 0
	}
	fmt.Println("\n! The relay still can't read Messages.")
	fmt.Println("  Add ~/.agent-call/agent-call-relay under Full Disk Access; the Agent Call app shows when it works.")
	return 0
}

func pair(server, code, host string) (string, error) {
	body, _ := json.Marshal(map[string]string{"code": code, "hostname": host})
	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Post(server+"/api/relay/pair", "application/json", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var v struct {
		Token string `json:"token"`
		Error string `json:"error"`
	}
	_ = json.Unmarshal(b, &v)
	if resp.StatusCode != http.StatusOK {
		if v.Error != "" {
			return "", errors.New(v.Error)
		}
		return "", fmt.Errorf("server answered %s", resp.Status)
	}
	if v.Token == "" {
		return "", errors.New("server sent no token")
	}
	return v.Token, nil
}

// waitForAccess checks whether chat.db is readable. The background relay's own
// report wins (it runs with its own permissions, not Terminal's); until it
// reports, this process's view is used.
func waitForAccess(bin string, since time.Time) bool {
	db := ChatDB{Path: chatDBPath()}
	check := func() bool {
		if ok, reported := backgroundAccess(since); reported {
			return ok
		}
		return db.Readable() == nil
	}
	// Give the background relay a moment to connect and report.
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(time.Second) {
		if _, reported := backgroundAccess(since); reported {
			break
		}
	}
	if check() {
		return true
	}

	fmt.Println()
	fmt.Println("One more step: let the relay read your Messages.")
	fmt.Println("  1. Open System Settings → Privacy & Security → Full Disk Access")
	fmt.Println("  2. Click +, and add ~/.agent-call/agent-call-relay")
	fmt.Println("     (a Finder window shows it: drag it into the list, or press ⌘⇧G in the file picker and paste ~/.agent-call)")
	fmt.Println("  3. Make sure its switch is on")
	exec.Command("/usr/bin/open", "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles").Run()
	exec.Command("/usr/bin/open", "-R", bin).Run()
	fmt.Println("\nWaiting for access (up to 5 minutes, Ctrl-C to stop)…")
	for deadline := time.Now().Add(5 * time.Minute); time.Now().Before(deadline); {
		time.Sleep(2 * time.Second)
		if check() {
			return true
		}
	}
	return false
}

// ---- status / uninstall / check-access ----------------------------------

func mark(ok bool) string {
	if ok {
		return "✓"
	}
	return "✗"
}

func cmdStatus() int {
	fmt.Printf("Agent Call relay %s (%s)\n\n", version, executablePath())
	cfg, err := loadConfig()
	if err != nil {
		fmt.Printf("✗ Not set up: %v\n", err)
	} else {
		tok := cfg.Token
		if len(tok) > 6 {
			tok = tok[:6] + "…"
		}
		fmt.Printf("✓ Server: %s (token %s)\n", cfg.Server, tok)
	}
	loaded := launchAgentLoaded()
	fmt.Printf("%s Background relay loaded (%s)\n", mark(loaded), launchLabel)
	readErr := ChatDB{Path: chatDBPath()}.Readable()
	fmt.Printf("%s Messages readable from this terminal\n", mark(readErr == nil))
	if ok, reported := backgroundAccess(time.Time{}); reported {
		fmt.Printf("%s Messages readable by the background relay (last report)\n", mark(ok))
	}
	fmt.Printf("\nLog: %s\n", logPath())
	if err != nil {
		return 1
	}
	return 0
}

func cmdUninstall() int {
	if err := uninstallLaunchAgent(); err != nil {
		fmt.Printf("✗ Couldn't remove the background relay: %v\n", err)
		return 1
	}
	fmt.Println("✓ Background relay stopped and removed")
	if err := os.RemoveAll(appDir()); err != nil {
		fmt.Printf("✗ Couldn't remove ~/.agent-call: %v\n", err)
		return 1
	}
	fmt.Println("✓ Removed ~/.agent-call")
	return 0
}

func cmdCheckAccess(args []string) int {
	handle := ""
	for i := 0; i < len(args); i++ {
		if args[i] == "--handle" && i+1 < len(args) {
			handle = args[i+1]
			i++
		} else if strings.HasPrefix(args[i], "--handle=") {
			handle = strings.TrimPrefix(args[i], "--handle=")
		}
	}
	st := ChatDB{Path: chatDBPath()}.Status(handle)
	fmt.Printf("messages_access=%v chat_found=%v message_count=%d\n", st.MessagesAccess, st.ChatFound, st.MessageCount)
	if !st.MessagesAccess {
		return 1
	}
	return 0
}
