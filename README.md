# Orby

**Phone calls with the AI agents you text.** I talk to my agent (Instinct) in a chat, with texts and voice notes. I wanted to just call it, in my own language, and have it ring me back, so I built a call app on top of the chat itself. Tap **Call Instinct** and talk out loud, or let it ring your phone when it has something to tell you. It works with any agent that texts you on iMessage.

**Try it:** [orby.craftit.here](https://orby.craftit.here) (the app itself is at `/app`).

```
 your phone ──── turns (audio) ───▶ Orby app (Go, CraftIt) ──── iMessage jobs ───▶ relay on your Mac ──▶ Messages ──▶ agent
            ◀── replies, live ────                                 ◀── agent's replies ──                  ◀──          ◀──
```

The agents have no calling API, so their own chat is the pipe. Your phone records each thing you say; the app sends it to the agent through a tiny relay on your Mac (iMessage only runs on Apple hardware, signed in as you, which is how the agent knows it's you); the agent's reply streams back to your phone and plays. Calls are turn-based, like a walkie-talkie: agents take 10 to 25 seconds to think.

## What it does

- **Two ways to talk.**
  - **Natural:** your voice goes to the agent as a voice note and it answers in its own voice. Any language (tested in English and Malayalam).
  - **Fast:** your speech is transcribed and sent as text, and your phone reads the text reply aloud. About twice as quick.
- **Your agent calls you.** When it messages you on its own (a reminder, something urgent), your phone shows "📞 Instinct is calling". Answer and the call opens with what it said.
- **The first call teaches the agent the protocol.** Its opening message carries the rules: `📞 CALL STARTED`, voice or text mode, ask to repeat if unclear, `📞 CALL ENDED`, start a message with 📞 to call me. It ends with "just say hi" so the agent picks up like a person. Later calls send a short opener.
- **Onboarding in a few taps.** No sign-in (save the account with Google later if you like). The phone shows a 4-letter code; on your Mac you open `orby.craftit.here/mac`, type it, and paste one command, so nothing is copied between devices. The Mac page walks you through Messages access. Instinct is recognised in your Messages automatically; for other agents you send a short hello with a setup code and Orby finds the chat.

## Layout

| Folder | What | Runs |
|---|---|---|
| `app/` | Go + SQLite server with the React (Vite) phone app embedded. A landing page at `/` (`Landing.tsx`), the app at `/app`, Google sign-in, onboarding, the call engine (`calls.go`), ringing and Web Push (`ring.go`, `push.go`), the relay hub (`relay.go`), Fast-mode transcription (`deepgram.go`), and the install script that serves the relay. | [CraftIt](https://craftit.here), deployed from GitHub Actions on every push to `main` |
| `relay/` | The Mac relay, in Go: reads the agent's conversation from `~/Library/Messages/chat.db` (read-only), sends texts and voice notes through Messages with AppleScript, converts audio with macOS's built-in `afconvert`. Installed as a LaunchAgent. | Your Mac |
| `docs/RELAY_PROTOCOL.md` | The contract between the two. | |

Notable details:
- **Turns are recorded in the browser.** An adaptive voice detector cuts the mic into turns (speech, then 1.3 s of quiet). It pauses while the agent talks, so the agent never hears itself. No live audio connection is needed, which also makes it work on mobile data.
- **Messages only attaches files from certain folders**, so the relay sends voice notes from `~/Pictures/AgentCall`.
- **Tapbacks are signals, not messages.** The agent's 👀 shows as "heard you" on the call and never rings your phone.
- **Ringing rules.** A message starting with 📞 always rings. Any other message rings only if you haven't texted the agent in the last 3 minutes and no call ended in the last 90 seconds.

## Run it

**App:** `cd app && make api` (Go on :3000) and `make web-dev` (Vite on :5173). Environment: `PUBLIC_URL`, `DEEPGRAM_API_KEY` (Fast mode and voice-note previews), and `DEV_LOGIN=1` locally to sign in without Google at `/auth/dev`.

**Relay:** `cd relay && go test ./... && go build -o agent-call-relay .`. Users install it from the app's onboarding (`curl -fsSL <app>/install.sh | sh -s -- <code>`). Run `agent-call-relay status` or `uninstall` any time.

## Status

An experiment built in public. It works today for anyone with a Mac. Reaching people without a Mac needs a hosted iMessage identity (for example a group chat with the agent and a bot number) or the agent platforms opening a real voice connection.

## License

[MIT](LICENSE)
