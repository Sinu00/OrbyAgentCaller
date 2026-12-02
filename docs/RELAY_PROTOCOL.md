# Relay protocol (v1)

The **relay** is a small Go program that runs on the user's Mac. Its only job is iMessage: send what the app asks it to send to the user's agent (Instinct, Dots…), and report what the agent sends back. Everything else (calls, turns, transcription, ringing) happens in the Orby app on CraftIt.

```
phone ⇄ Orby app (CraftIt, Go) ⇄ relay on the user's Mac ⇄ Messages.app ⇄ agent
```

## Pairing

1. The signed-in user's onboarding screen shows a one-line command containing a short **pair code** (8 chars, valid 15 minutes, single use):
   `curl -fsSL https://orby.craftit.here/install.sh | sh -s -- <CODE>`
2. `install.sh` downloads the right relay binary to `~/.agent-call/agent-call-relay` and runs `agent-call-relay setup <CODE> --server https://orby.craftit.here`.
3. `setup` calls `POST {server}/api/relay/pair` with JSON `{"code":"<CODE>","hostname":"<mac name>"}`. Response `200 {"token":"<relay token>"}`. Errors: `400/404 {"error":"..."}` (show it, exit 1).
4. The relay stores `{"server":..., "token":...}` in `~/.agent-call/config.json` (mode 0600).

## Connection

`GET {server}/relay/ws` upgraded to a websocket, header `Authorization: Bearer <relay token>`. 401 means the token was revoked: print "This relay was disconnected from your account. Run the install command again." and exit 1 (don't loop). Other failures: reconnect with backoff 1 s → 30 s. JSON text frames only. Read limit 8 MB.

### Server → relay

| type | fields | relay does |
|---|---|---|
| `config` | `agent_handle` (e.g. `+16505056934` or an email), `agent_name` | Start/restart watching that conversation. Sent right after connect and whenever it changes. Empty handle = watch nothing. |
| `send_text` | `request_id`, `text` | Send the text to `agent_handle` via Messages. Reply `sent`. |
| `send_audio` | `request_id`, `wav_b64` (16-bit PCM WAV) | Convert to AAC `.m4a` with `/usr/bin/afconvert -f m4af -d aac <in.wav> <out.m4a>`, write it in `~/Pictures/AgentCall/` (Messages refuses attachments from most other folders), send it as a file. Reply `sent`. Keep at most the 30 newest files there. |
| `status_request` | | Reply with a fresh `status`. |

### Relay → server

| type | fields | when |
|---|---|---|
| `hello` | `version` (relay version string), `hostname` | First frame after connecting. |
| `status` | `messages_access` (bool: chat.db readable), `chat_found` (bool), `message_count` (int: messages with the handle), `error` (string, human-readable, empty if fine) | After `config`, on `status_request`, and every 60 s. |
| `sent` | `request_id`, `ok` (bool), `error` | After each `send_text` / `send_audio`. |
| `incoming` | `rowid` (int), `text` (string or null), `reaction` (string or null), `audio_b64` (string or null), `audio_mime` (string), `audio_name` (string), `last_sent_age_s` (number: seconds since *any* message from the user to this handle, -1 if never), `at` (RFC 3339 UTC) | Each new message *from the agent* (is_from_me = 0) in the watched conversation, oldest first, starting from the moment watching began (never replay history). |

## Reading Messages

- Database: `~/Library/Messages/chat.db`, opened **read-only** (`file:...?mode=ro`), a fresh connection per poll that is closed after the poll. Poll every 300 ms. Only rows joined to the configured handle (`handle.id = agent_handle`).
- Text: `message.text`, or when NULL decode `message.attributedBody` (typedstream: the string follows the `NSString` marker; skip 5 bytes; a length byte, or `0x81` + 2-byte little-endian length, or `0x82` + 4-byte length). Strip U+FFFC (attachment placeholder); empty → null.
- Tapbacks: `message.associated_message_type != 0` → send as `reaction` (its text, e.g. "Reacted 👀 to an audio message"), no audio.
- Audio: attachments via `message_attachment_join` → `attachment.filename` (expand leading `~`), `mime_type`. Audio = mime starting `audio/` or extension caf/m4a/amr/mp3/wav/ogg/opus. If a file doesn't exist yet (still downloading), wait (re-poll) up to 15 s before giving up on that file. Send the file bytes base64 in `audio_b64`.
- `last_sent_age_s`: from `MAX(message.date)` where `is_from_me = 1` for the handle. `date` is nanoseconds since 2001-01-01 on modern macOS (seconds if < 1e12).
- Without Full Disk Access the open/query fails: report `messages_access: false` with an `error` that explains how to grant it.

## Sending

AppleScript through `/usr/bin/osascript`, with the handle and the text/path passed as `argv` (never interpolated into the script):

```applescript
on run argv
    tell application "Messages"
        set theService to 1st account whose service type = iMessage
        send (item 2 of argv) to participant (item 1 of argv) of theService
    end tell
end run
```

For files, `send (POSIX file (item 2 of argv))`. The first send triggers macOS's "allow to control Messages" prompt.

## Commands

- `agent-call-relay setup <CODE> [--server URL]`: pair, check Messages access (if missing, open the Full Disk Access settings pane and reveal the binary in Finder so the user can add it), install and start the LaunchAgent, print clear next steps.
- `agent-call-relay run`: run in the foreground (what the LaunchAgent runs).
- `agent-call-relay status`: show config, whether the LaunchAgent is loaded, and whether chat.db is readable.
- `agent-call-relay uninstall`: stop and remove the LaunchAgent and `~/.agent-call`.

LaunchAgent: `~/Library/LaunchAgents/here.craftit.agentcall.relay.plist`, `ProgramArguments` = [binary, `run`], `RunAtLoad` and `KeepAlive` true, logs to `~/.agent-call/relay.log`. Load with `launchctl bootstrap gui/$(id -u) <plist>` (bootout first if already loaded).

## Finding the agent from a setup message

So nobody has to type their agent's number, onboarding shows a short message with a setup code (`ORBY-XXXX`) that the user sends to their agent from their iPhone or Mac.

| Direction | Frame | Meaning |
|---|---|---|
| server → relay | `find_agent{code}` | Watch Messages for a message *you sent* (in a one-to-one chat, within the last hour) that contains `code`. An empty `code` stops looking. Sent again whenever the relay reconnects while a search is pending. |
| relay → server | `agent_found{handle}` | The handle (phone number or email) that message went to. The server saves it as the user's agent and sends a new `config`. |
| server → relay | `check_handles{handles}` | Report which of these known agents' numbers have a conversation on this Mac (waits for Messages access). Reads nothing else. |
| relay → server | `handles_found{handles}` | The ones that do. The phone then offers "I found Instinct in your Messages". |

Pairing codes are 4 characters, single use, valid for 15 minutes, and rate limited. The Mac page (`/mac`) checks a code with `GET /api/mac/{code}` and follows setup progress through the same endpoint.

## Several agents

People can have more than one agent (Instinct, Dots, …), with one selected.

- `config` also carries `agent_handles`: every agent's handle. The relay watches all of them; `agent_handle` stays the selected one, so an older relay keeps working for that agent alone.
- `incoming` carries `handle`: which agent sent the message. A 📞 from any agent rings the phone as that agent, and answering selects it.
- `send_text` / `send_audio` carry `handle`: the agent to send to (the selected one when empty).
