package main

import (
	"embed"
	"io/fs"
	"net/http"
	"strings"
)

// The Mac relay is built by CI (relay/) into relaybin/ and embedded here, so
// the install command always gets the relay that matches this release.
//
//go:embed all:relaybin
var relayBin embed.FS

const installScript = `#!/bin/sh
# Agent Call: installs the small relay that lets your calls reach your agent
# through Messages on this Mac. https://github.com/Sinu00/agent-call
set -e
CODE="$1"
SERVER="{{SERVER}}"
if [ -z "$CODE" ]; then
  echo "Run the command from the Agent Call app: it includes your one-time code."
  exit 1
fi
if [ "$(uname -s)" != "Darwin" ]; then
  echo "The Agent Call relay runs on a Mac (it needs the Messages app)."
  exit 1
fi
case "$(uname -m)" in
  arm64) ARCH=arm64 ;;
  x86_64) ARCH=amd64 ;;
  *) echo "Unsupported Mac: $(uname -m)"; exit 1 ;;
esac
DIR="$HOME/.agent-call"
mkdir -p "$DIR"
echo "→ Downloading the Agent Call relay..."
curl -fsSL "$SERVER/download/agent-call-relay-darwin-$ARCH" -o "$DIR/agent-call-relay.new"
chmod +x "$DIR/agent-call-relay.new"
mv "$DIR/agent-call-relay.new" "$DIR/agent-call-relay"
exec "$DIR/agent-call-relay" setup "$CODE" --server "$SERVER"
`

func (a *api) installSh(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(strings.ReplaceAll(installScript, "{{SERVER}}", a.publicURL)))
}

func serveRelay(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name != "agent-call-relay-darwin-arm64" && name != "agent-call-relay-darwin-amd64" {
		http.NotFound(w, r)
		return
	}
	b, err := fs.ReadFile(relayBin, "relaybin/"+name)
	if err != nil {
		http.Error(w, "This release was built without the relay.", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", `attachment; filename="agent-call-relay"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}
