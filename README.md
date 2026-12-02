<p align="center">
  <img src="docs/assets/orby-logo.svg" width="120" alt="Orby, a glass orb with two eyes" />
</p>

<h1 align="center">Orby</h1>

<p align="center">
  <b>Call the AI agents you text.</b><br />
  Talk to Instinct, Dots and other iMessage agents out loud, in any language, and let them ring you back.
</p>

<p align="center">
  <a href="https://orby.craftit.here"><b>Try Orby</b></a> ·
  <a href="https://orby.craftit.here/call-instinct">How to call Instinct</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#run-it-yourself">Run it yourself</a>
</p>

<p align="center">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-f08f52?style=flat-square" />
  <img alt="Works on iPhone and Mac" src="https://img.shields.io/badge/works%20on-iPhone%20%2B%20Mac-5a2a1c?style=flat-square&logo=apple&logoColor=white" />
  <img alt="Go" src="https://img.shields.io/badge/Go-server%20%2B%20relay-00ADD8?style=flat-square&logo=go&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-phone%20app-61DAFB?style=flat-square&logo=react&logoColor=black" />
</p>

<p align="center">
  <img src="docs/assets/landing.jpg" alt="Orby's landing page: You already text Instinct. Now call it." width="900" />
</p>

## Why I built it

I talk to my AI agent, Instinct, every day on iMessage. Texts, voice notes, sometimes in English, sometimes in Malayalam. One night I asked it if I could just call it. It said it can't take calls.

So I built the phone line myself. **Orby turns the chat you already have into a phone call.** Tap *Call Instinct*, talk, and Instinct answers in its own voice. When it has something for you, your phone rings.

<p align="center">
  <img src="docs/assets/phone-welcome.jpg" width="250" alt="Orby welcome screen: Hi, I'm Orby" />
  &nbsp;
  <img src="docs/assets/phone-call.jpg" width="250" alt="On a call with Instinct, live captions" />
  &nbsp;
  <img src="docs/assets/phone-ringing.jpg" width="250" alt="Lock screen: Instinct is calling" />
</p>

## What it does

- **Call your agent.** Talk like you would on the phone. Your voice reaches the agent as a voice note in your usual chat, and the reply plays back in the agent's own voice, with live captions.
- **Your agent can call you.** A message from the agent that starts with 📞 rings your phone: *“📞 Instinct is calling.”* Tap it and the agent tells you out loud.
- **Any language.** Natural mode sends your real voice, so English, Malayalam or a mix all work.
- **Two speeds.** *Natural* trades voice notes both ways. *Fast* sends your words as text and reads the reply aloud, about twice as quick.
- **It's still your agent.** Same chat, same history. Calls open with the agent picking up from what you talked about last.
- **All your agents in one place.** Add Instinct, Dots or any iMessage agent, tap to switch, and any of them can ring you. Muse (on WhatsApp) shows as *coming soon*.
- **Setup in about two minutes, no forms.** No sign-up. Your phone shows a 4-letter code; type it on your Mac, paste one line, and Orby finds your Instinct chat by itself.

## How it works

Agents like Instinct live in a chat and have no calling API, so Orby uses the chat itself as the phone line.

```mermaid
flowchart LR
  P["📱 Orby on your iPhone"] -- "your voice" --> S["☁️ Orby server"]
  S -- "voice note" --> R["💻 Relay on your Mac"]
  R -- "iMessage" --> A["🤖 Your agent"]
  A -- "reply, in its voice" --> R
  R --> S
  S -- "plays on the call" --> P
```

- **Your phone** records each thing you say (it notices when you stop) and plays the replies.
- **The relay on your Mac** is a tiny helper that sends and reads messages in your agent's chat through Messages. iMessage only runs on Apple hardware, signed in as you, which is how the agent knows it's you.
- **Calls are turn-based,** like a walkie-talkie: agents think for 10 to 25 seconds before answering. Orby fills the wait with a thinking orb, ticks, and a 👀 when the agent has heard you.
- **The first call teaches the agent the call rules** in its opening message (`📞 CALL STARTED`, short replies, ask to repeat if unclear, `📞 CALL ENDED`, start a message with 📞 to call me). Every call after that starts with a short hello.

## Set it up

1. **On your iPhone,** open [orby.craftit.here](https://orby.craftit.here), tap **Try Orby** and add it to your Home Screen.
2. **On your Mac,** open [orby.craftit.here/mac](https://orby.craftit.here/mac), type the code from your phone, paste one line in Terminal, and allow Messages access. The page shows you where to click.
3. **Tap Call Instinct.**

<p align="center">
  <img src="docs/assets/mac-page.jpg" width="720" alt="The Mac setup page: Enter the code from your phone" />
</p>

There's a step-by-step guide at [orby.craftit.here/call-instinct](https://orby.craftit.here/call-instinct).

## Privacy

- **Everything goes through your own chat.** Orby doesn't get its own access to your agent; calls are messages in the conversation you already have.
- **The relay only touches your agent's chat.** It reads Messages read-only, and to find Instinct it only checks whether Instinct's number has a chat on your Mac. Remove it any time with `~/.agent-call/agent-call-relay uninstall`.
- **No account needed.** You start as a guest. Saving your setup with Google is optional.
- **Fast mode** turns your speech into text with [Deepgram](https://deepgram.com). Natural mode sends your voice straight to your agent as a voice note.
- **Counts, not tracking.** The landing page counts visits and setups without cookies. Totals are public at [/api/stats](https://orby.craftit.here/api/stats).

## Run it yourself

| Folder | What | Runs |
|---|---|---|
| [`app/`](app) | Go + SQLite server with the React (Vite) phone app embedded: the landing page (`/`), the app (`/app`), the Mac setup page (`/mac`), guest and Google sign-in, the call engine (`calls.go`), ringing and Web Push (`ring.go`, `push.go`), the relay hub (`relay.go`), Fast-mode transcription (`deepgram.go`) and the relay installer. | [CraftIt](https://craftit.here), deployed by GitHub Actions on every push to `main` |
| [`relay/`](relay) | The Mac relay, in Go. Reads the agent's conversation from `~/Library/Messages/chat.db` (read-only), sends texts and voice notes through Messages with AppleScript, converts audio with macOS's `afconvert`. Runs as a LaunchAgent. | Your Mac |
| [`docs/RELAY_PROTOCOL.md`](docs/RELAY_PROTOCOL.md) | The contract between the two. | |

**App:** `cd app && make api` (Go on :3000) and `make web-dev` (Vite on :5173). Environment: `PUBLIC_URL`, `DEEPGRAM_API_KEY` (Fast mode and voice-note previews), and `DEV_LOGIN=1` locally to sign in at `/auth/dev`.

**Relay:** `cd relay && go test ./... && go build -o agent-call-relay .`. People install it from the Mac page; `agent-call-relay status` and `uninstall` work any time.

<details>
<summary><b>Details worth knowing</b></summary>

- **Turns are recorded in the browser.** An adaptive voice detector cuts the mic into turns (speech, then 1.3 s of quiet) and pauses while the agent talks, so the agent never hears itself. No live audio connection is needed, which also makes it work on mobile data.
- **Messages only attaches files from certain folders,** so the relay sends voice notes from `~/Pictures/AgentCall`.
- **Tapbacks are signals, not messages.** The agent's 👀 shows as "heard you" on the call and never rings your phone.
- **Ringing rules.** A message starting with 📞 always rings. Any other message rings only if you haven't texted the agent in the last 3 minutes and no call ended in the last 90 seconds.
- **Linking the Mac** uses single-use 4-character codes that last 15 minutes and are rate limited.

</details>

## Status

Built in public, and it works today with an iPhone and a Mac. Next up: Muse (on WhatsApp), Android, and shorter waits between turns. Ideas and pull requests are welcome.

---

<p align="center">
  <sub>Orby is an independent project and isn't affiliated with or endorsed by Instinct or any other agent maker.<br />
  Built in public by <a href="https://www.linkedin.com/in/muhammedsinanms">Muhammed Sinan</a> · <a href="LICENSE">MIT License</a></sub>
</p>
