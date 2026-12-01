package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Sender delivers messages to the agent through Messages.app. Tests use a
// fake; the real one shells out to osascript.
type Sender interface {
	SendText(ctx context.Context, handle, text string) error
	SendAudio(ctx context.Context, handle string, wav []byte) error
}

// The handle and the text/path always travel as argv, never inside the script.
const sendTextScript = `on run argv
    set theHandle to item 1 of argv
    set theText to item 2 of argv
    tell application "Messages"
        set theService to 1st account whose service type = iMessage
        send theText to participant theHandle of theService
    end tell
end run`

const sendFileScript = `on run argv
    set theHandle to item 1 of argv
    set theFile to POSIX file (item 2 of argv)
    tell application "Messages"
        set theService to 1st account whose service type = iMessage
        send theFile to participant theHandle of theService
    end tell
end run`

const keepAudioFiles = 30

type messagesSender struct {
	dir string // where voice notes are written: Messages only attaches files from ~/Pictures
}

func newMessagesSender() *messagesSender { return &messagesSender{dir: picturesDir()} }

func osascript(ctx context.Context, script string, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/osascript", append([]string{"-e", script}, args...)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("Messages refused to send: %s", msg)
	}
	return nil
}

func checkHandle(handle string) error {
	if handle == "" {
		return errors.New("no agent handle configured")
	}
	if strings.HasPrefix(handle, "-") {
		return errors.New("invalid agent handle")
	}
	return nil
}

func (s *messagesSender) SendText(ctx context.Context, handle, text string) error {
	if err := checkHandle(handle); err != nil {
		return err
	}
	return osascript(ctx, sendTextScript, handle, text)
}

func (s *messagesSender) SendAudio(ctx context.Context, handle string, wav []byte) error {
	if err := checkHandle(handle); err != nil {
		return err
	}
	if len(wav) == 0 {
		return errors.New("empty audio")
	}
	tmp, err := os.MkdirTemp("", "agentcall-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	in := filepath.Join(tmp, "in.wav")
	if err := os.WriteFile(in, wav, 0o600); err != nil {
		return err
	}
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return err
	}
	out := filepath.Join(s.dir, fmt.Sprintf("agentcall-%d.m4a", time.Now().UnixNano()))
	cctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	if b, err := exec.CommandContext(cctx, "/usr/bin/afconvert", "-f", "m4af", "-d", "aac", in, out).CombinedOutput(); err != nil {
		os.Remove(out)
		return fmt.Errorf("afconvert failed: %s", strings.TrimSpace(string(b)+" "+err.Error()))
	}
	pruneAudio(s.dir, keepAudioFiles)
	return osascript(ctx, sendFileScript, handle, out)
}

// pruneAudio keeps only the newest `keep` .m4a files in dir.
func pruneAudio(dir string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type f struct {
		path string
		mod  time.Time
	}
	var files []f
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".m4a") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		files = append(files, f{filepath.Join(dir, e.Name()), info.ModTime()})
	}
	if len(files) <= keep {
		return
	}
	sort.Slice(files, func(i, j int) bool {
		if files[i].mod.Equal(files[j].mod) {
			return files[i].path > files[j].path
		}
		return files[i].mod.After(files[j].mod)
	})
	for _, x := range files[keep:] {
		os.Remove(x.path)
	}
}
