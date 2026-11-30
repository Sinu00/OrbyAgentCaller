# Agent Call: the web app

Go + SQLite server with the React (Vite) phone app embedded, deployed to CraftIt. See the [project README](../README.md) for how it fits with the Mac bridge.

```sh
make api       # Go server on :3000 (set ACCESS_CODE, BRIDGE_TOKEN; PUBLIC_URL for push)
make web-dev   # Vite on :5173, forwards /api to :3000
```

| File | What |
|---|---|
| `hub.go` | The bridge websocket, WebRTC offer/answer relay, ringing state, live updates (SSE), teaching the agent the call protocol |
| `api.go` | Access-code sign-in, app state, place/answer/decline calls, push subscriptions |
| `push.go` | Web Push (VAPID) for "Instinct is calling" |
| `icons.go` | Home-screen icons drawn at runtime |
| `web/src/` | The app: home, incoming call, in-call screens and the glass-orb avatars |

`AGENTS.md` is the CraftIt runtime contract.
