# Agent Call

**Phone calls with the AI agents you text.** You can message agents like Instinct, send them voice notes, and get voice notes back, but you can't call them, and they can't call you. Agent Call fixes that: tap **Call Instinct** and talk out loud, or let Instinct ring your phone when it has something to tell you.

```
 iPhone (web app)  ⇄  Agent Call app (Go, on CraftIt)  ⇄  bridge on your Mac  ⇄  iMessage  ⇄  Instinct
     live audio          call setup, notifications           speech ⇄ text          the agent's own chat
```

The agents have no calling API, so the chat is the pipe. What you say is recorded and sent to the agent as a voice message from your own Mac (in any language: English, Malayalam, a mix), and its reply (a voice note in its own voice, or text read aloud) plays on the call. It's turn-based, like a walkie-talkie: the agent takes 10 to 20 seconds to think, and the call shows that while you wait.

## What it does

- **Call your agent.** A warm, frosted-glass phone app with a living orb for each agent that blinks, listens, thinks and speaks.
- **Your agent calls you.** When the agent messages you on its own (a reminder, an update), your phone gets "📞 Instinct is calling". Answer and the call opens with what it said.
- **The first call teaches the agent the protocol.** Its opening message carries the rules (`📞 CALL STARTED` means a live voice call, reply only with short voice notes in my language, ask to repeat if unclear, `📞 CALL ENDED` goes back to texting, start a message with 📞 to call me) and asks the agent to just say hi. Later calls only send the short opener; when the rules change, the next call teaches them again.

## How it's built

| Part | What | Where |
|---|---|---|
| `app/` | Go server + SQLite + React (Vite) web app, installable to the iPhone home screen. Access-code sign-in, WebRTC call setup relayed to the bridge, Web Push for incoming calls, call history. | Deployed to [CraftIt](https://craftit.here) from GitHub Actions on every push to `main`. |
| `bridge/` | Python + [Pipecat](https://github.com/pipecat-ai/pipecat). Answers the phone's WebRTC call, records each turn of your speech and sends it to the agent as an iMessage voice message, and plays the agent's voice notes (or reads its text with Deepgram TTS) back into the call. Watches the chat to ring your phone when the agent reaches out. | Runs on your Mac (it needs Messages). |

Notable details:

- **iMessage as a transport.** `bridge/imessage.py` sends with AppleScript and reads replies from `~/Library/Messages/chat.db` (read-only, one conversation only), including voice-note attachments and the `attributedBody` text newer macOS stores.
- **Your voice, not a transcript.** Silero VAD finds where you start and stop; each turn becomes an AAC voice message (sent via `~/Pictures/AgentCall`, a folder Messages may attach from). The agent hears your tone and your language. Its 👀 tapback shows as "heard you" on the call. (`INPUT_MODE=text` switches back to Deepgram transcription.)
- **Turn-taking for a slow agent.** Your turn is sent after a short pause. A ringback tone plays until the agent's first reply ("picks up") and soft ticks play while it thinks.
- **Echo protection.** Speech that starts while the agent's voice is playing is ignored, so the agent never hears itself.

## Run it

**Bridge (on the Mac that has Messages):**

```sh
python3.13 -m venv .venv
.venv/bin/pip install "pipecat-ai[deepgram,silero,webrtc,runner]==1.14.0" python-dotenv
# give your terminal Full Disk Access (System Settings > Privacy & Security) so it can read Messages
cat > .env <<'ENV'
DEEPGRAM_API_KEY=...
AGENT_ID=instinct
AGENT_NAME=Instinct
AGENT_HANDLE=+1XXXXXXXXXX        # the number or email the agent texts you from
REPLY_MODE=voice                 # voice: agent answers with voice notes; text: its text is read aloud
HUB_URL=https://<your-app>.craftit.here
BRIDGE_TOKEN=...                 # same value as the app's BRIDGE_TOKEN
ENV
.venv/bin/python bridge/daemon.py
```

Handy checks: `python3 bridge/try_pipe.py <handle>` chats with the agent from the terminal, and `DRY_RUN=1 .venv/bin/python bridge/daemon.py --ring-test "Reminder"` uses an echo agent instead of the real one.

**App:** see `app/AGENTS.md`. Environment: `ACCESS_CODE`, `BRIDGE_TOKEN`, `PUBLIC_URL`.

## Status

An experiment built in public. It works for one person with a Mac today. Getting it to people without a Mac needs either a hosted relay (for example a group chat with the agent and a bot account) or the agent platforms opening a real voice connection.
