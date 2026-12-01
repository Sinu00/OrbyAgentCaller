package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

const defaultServer = "https://agent-call.craftit.here"

// Config is what `setup` stores in ~/.agent-call/config.json.
type Config struct {
	Server string `json:"server"`
	Token  string `json:"token"`
}

func homeDir() string {
	h, err := os.UserHomeDir()
	if err != nil || h == "" {
		return "/"
	}
	return h
}

func appDir() string      { return filepath.Join(homeDir(), ".agent-call") }
func configPath() string  { return filepath.Join(appDir(), "config.json") }
func accessPath() string  { return filepath.Join(appDir(), "access.json") }
func logPath() string     { return filepath.Join(appDir(), "relay.log") }
func chatDBPath() string  { return filepath.Join(homeDir(), "Library", "Messages", "chat.db") }
func picturesDir() string { return filepath.Join(homeDir(), "Pictures", "AgentCall") }

// expandHome turns a leading "~" into the home directory (attachment.filename
// in chat.db is stored as "~/Library/Messages/Attachments/...").
func expandHome(p string) string {
	if p == "~" {
		return homeDir()
	}
	if len(p) > 1 && p[0] == '~' && p[1] == '/' {
		return filepath.Join(homeDir(), p[2:])
	}
	return p
}

func loadConfig() (Config, error) {
	var c Config
	b, err := os.ReadFile(configPath())
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, err
	}
	if c.Server == "" || c.Token == "" {
		return c, errors.New("config is missing server or token")
	}
	return c, nil
}

func saveConfig(c Config) error {
	if err := os.MkdirAll(appDir(), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp := configPath() + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, configPath())
}
