"""The Agent Call bridge: runs on your Mac, always on.

  - Holds a websocket to the Agent Call app (HUB_URL) so your phone can reach it.
  - When your phone calls an agent, it answers the WebRTC offer and runs the call
    (call_bot.run_call) with the agent over iMessage.
  - When the agent messages you on its own while no call is on (a reminder, an
    update), it asks the app to ring your phone. If you answer, the call starts
    by playing that message.

  .venv/bin/python bridge/daemon.py                  # real agent over iMessage
  DRY_RUN=1 .venv/bin/python bridge/daemon.py        # echo agent, no iMessages sent
  DRY_RUN=1 .venv/bin/python bridge/daemon.py --ring-test "Reminder: stand-up in 5"
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import sys
import time
from pathlib import Path

import aiohttp
import websockets
from dotenv import load_dotenv
from loguru import logger

sys.path.insert(0, str(Path(__file__).parent))
load_dotenv(Path(__file__).parent.parent / ".env")

from call_bot import RULES_VERSION, run_call  # noqa: E402
from imessage import AgentChat, EchoChat, Incoming  # noqa: E402
from pipecat.transports.smallwebrtc.connection import IceServer  # noqa: E402
from pipecat.transports.smallwebrtc.request_handler import (  # noqa: E402
    SmallWebRTCRequest,
    SmallWebRTCRequestHandler,
)

HUB_URL = os.getenv("HUB_URL", "https://agent-call.craftit.here").rstrip("/")
BRIDGE_TOKEN = os.environ.get("BRIDGE_TOKEN", "")
AGENT_ID = os.getenv("AGENT_ID", "instinct")
AGENT_NAME = os.getenv("AGENT_NAME", "Instinct")
AGENT_HANDLE = os.getenv("AGENT_HANDLE", "")
DRY_RUN = os.getenv("DRY_RUN") == "1"

AFTER_CALL_QUIET_S = 90     # replies right after a call (e.g. to "Call ended") don't ring
MARKED_QUIET_S = 45         # ...not even ones starting with 📞 ("📞 Talk soon!")
STATE_PATH = Path(os.getenv("STATE_PATH", str(Path(__file__).parent.parent / ".state.json")))  # which rules version each agent has
RECENT_CHAT_S = 180         # if you texted it in the last 3 min, its message is a reply, not a call
CALL_MARK = "📞"            # a message starting with this always rings


class Bridge:
    def __init__(self, chat: AgentChat | EchoChat) -> None:
        self.chat = chat
        self.rtc = SmallWebRTCRequestHandler(ice_servers=[IceServer(urls=["stun:stun.l.google.com:19302"])])
        self.ws: websockets.ClientConnection | None = None
        self.active_call: str | None = None
        self.last_call_end = 0.0
        self.pending: dict[str, list[Incoming]] = {}  # incoming_id -> messages that rang
        self.call_tasks: set[asyncio.Task] = set()
        self.quiet_until = 0.0  # no rings before this (monotonic), e.g. while teaching
        self.call_inbox: asyncio.Queue | None = None  # the active call's messages
        self.state = self.load_state()

    # ---- hub connection ----

    async def send(self, msg: dict) -> None:
        if self.ws:
            try:
                await self.ws.send(json.dumps(msg))
            except Exception as e:
                logger.warning(f"could not send {msg.get('type')}: {e}")

    async def run(self) -> None:
        if not BRIDGE_TOKEN:
            sys.exit("BRIDGE_TOKEN is not set in .env")
        url = HUB_URL.replace("https://", "wss://").replace("http://", "ws://") + "/bridge/ws"
        asyncio.create_task(self.watch_agent())
        delay = 1.0
        while True:
            try:
                async with websockets.connect(url, additional_headers={"Authorization": f"Bearer {BRIDGE_TOKEN}"},
                                              ping_interval=20, max_size=1 << 20) as ws:
                    self.ws = ws
                    delay = 1.0
                    logger.info(f"connected to {HUB_URL} as the bridge for {AGENT_NAME}{' (DRY RUN: echo agent)' if DRY_RUN else ''}")
                    await self.send_hello()
                    async for raw in ws:
                        try:
                            await self.on_message(json.loads(raw))
                        except Exception as e:
                            logger.exception(f"message handling failed: {e}")
            except Exception as e:
                logger.warning(f"hub connection lost ({e}); retrying in {delay:.0f}s")
            self.ws = None
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30)

    async def on_message(self, m: dict) -> None:
        t = m.get("type")
        if t == "offer":
            await self.on_offer(m)
        elif t == "teach":
            asyncio.create_task(self.teach(m.get("request_id", "")))
        elif t == "declined":
            if self.pending.pop(m.get("incoming_id", ""), None) is not None:
                logger.info("incoming call declined or missed")

    # ---- calls from the phone ----

    async def on_offer(self, m: dict) -> None:
        call_id = m["call_id"]
        if self.active_call:
            await self.send({"type": "error", "call_id": call_id, "error": "You're already on a call."})
            return
        incoming_id = m.get("incoming_id") or ""
        pending = self.pending.pop(incoming_id, []) if incoming_id else []
        mode = "incoming" if incoming_id else "outgoing"
        self.active_call = call_id
        self.call_inbox = asyncio.Queue()
        logger.info(f"{'answering incoming' if incoming_id else 'outgoing'} call {call_id}")

        async def on_connection(connection) -> None:
            task = asyncio.create_task(self._run(call_id, connection, mode, pending))
            self.call_tasks.add(task)
            task.add_done_callback(self.call_tasks.discard)

        try:
            answer = await self.rtc.handle_web_request(
                SmallWebRTCRequest(sdp=m["sdp"], type=m.get("sdp_type") or "offer"), on_connection
            )
        except Exception as e:
            self.active_call = None
            await self.send({"type": "error", "call_id": call_id, "error": f"Could not set up audio: {e}"})
            return
        await self.send({"type": "answer", "call_id": call_id, "sdp": answer["sdp"], "sdp_type": answer["type"]})

    async def _run(self, call_id: str, connection, mode: str, pending: list[Incoming]) -> None:
        try:
            await run_call(connection, self.chat, agent_name=AGENT_NAME, mode=mode, pending=pending,
                           inbox=self.call_inbox, send_rules=not self.rules_sent(),
                           on_rules_sent=self.mark_rules_sent)
        except Exception as e:
            logger.exception(f"call {call_id} failed: {e}")
        finally:
            self.active_call = None
            self.call_inbox = None
            self.last_call_end = time.monotonic()
            await self.send({"type": "call_ended", "call_id": call_id})
            logger.info(f"call {call_id} ended")

    # ---- the call rules: taught in the first call's opening message ----

    def load_state(self) -> dict:
        try:
            return json.loads(STATE_PATH.read_text())
        except (OSError, ValueError):
            return {}

    def save_state(self) -> None:
        STATE_PATH.write_text(json.dumps(self.state, indent=2))

    def rules_sent(self) -> bool:
        return self.state.get("rules_version", {}).get(AGENT_ID) == RULES_VERSION

    def mark_rules_sent(self) -> None:
        self.state.setdefault("rules_version", {})[AGENT_ID] = RULES_VERSION
        self.save_state()
        asyncio.get_running_loop().create_task(self.send_hello())

    async def send_hello(self) -> None:
        await self.send({"type": "hello", "agents": [
            {"id": AGENT_ID, "name": AGENT_NAME, "connected": True, "rules_sent": self.rules_sent()}]})

    async def teach(self, request_id: str) -> None:
        """'Resend call rules' in the app: forget that the agent has them, so
        the next call's opening message carries them again."""
        self.state.setdefault("rules_version", {}).pop(AGENT_ID, None)
        self.save_state()
        await self.send_hello()
        await self.send({"type": "taught", "request_id": request_id,
                         "text": f"{AGENT_NAME} will get the call rules at the start of your next call."})

    # ---- the agent calling you ----

    async def watch_agent(self) -> None:
        """The one reader of the agent's chat. During a call it hands every
        message to the call; otherwise it decides whether to ring the phone."""
        while True:
            try:
                async for msg in self.chat.replies():
                    kind = "reaction" if msg.reaction else "voice note" if msg.audio_path else "text" if msg.text else "other"
                    logger.info(f"{AGENT_NAME} sent a {kind} (#{msg.rowid}){' during the call' if self.call_inbox else ''}")
                    try:
                        if self.call_inbox is not None:
                            self.call_inbox.put_nowait(msg)
                        else:
                            await self.maybe_ring(msg)
                    except Exception as e:
                        logger.exception(f"handling message #{msg.rowid} failed: {e}")
            except Exception as e:
                logger.exception(f"chat watcher stopped ({e}); restarting")
                await asyncio.sleep(1)

    async def maybe_ring(self, msg: Incoming) -> None:
        if self.active_call or msg.reaction:
            return  # the call itself plays it; reactions never ring
        if time.monotonic() < self.quiet_until:
            return
        marked = bool(msg.text and msg.text.lstrip().startswith(CALL_MARK))
        if marked and time.monotonic() - self.last_call_end < MARKED_QUIET_S:
            return
        if not marked:
            if time.monotonic() - self.last_call_end < AFTER_CALL_QUIET_S:
                return
            if await asyncio.to_thread(self.chat.last_sent_age_s) < RECENT_CHAT_S:
                return  # a normal reply in an ongoing text chat
        # already ringing for an earlier message: add this one to the same call
        if self.pending:
            next(iter(self.pending.values())).append(msg)
            return
        incoming_id = secrets.token_hex(8)
        self.pending[incoming_id] = [msg]
        preview = await self.preview(msg)
        logger.info(f"{AGENT_NAME} is calling you: {preview!r}")
        await self.send({"type": "incoming", "agent": AGENT_ID, "incoming_id": incoming_id, "preview": preview})

    async def preview(self, msg: Incoming) -> str:
        if msg.text:
            text = msg.text.lstrip()
            if text.startswith(CALL_MARK):
                text = text[len(CALL_MARK):].strip()
            return text[:140]
        if msg.audio_path:
            said = await transcribe(msg.audio_path)
            return f"🎙 {said[:130]}" if said else "🎙 Voice note"
        return "Tap to answer"


async def transcribe(path: Path) -> str:
    """Deepgram pre-recorded transcription, for the notification preview of a voice note."""
    key = os.getenv("DEEPGRAM_API_KEY")
    if not key:
        return ""
    try:
        async with aiohttp.ClientSession() as s:
            async with s.post(
                "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true",
                data=path.read_bytes(),
                headers={"Authorization": f"Token {key}", "Content-Type": "audio/mp4"},
                timeout=aiohttp.ClientTimeout(total=15),
            ) as r:
                data = await r.json()
        return data["results"]["channels"][0]["alternatives"][0]["transcript"].strip()
    except Exception as e:
        logger.warning(f"voice note transcription failed: {e}")
        return ""


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ring-test", metavar="TEXT", help="DRY_RUN only: pretend the agent messages you this, 5 s after connecting")
    args = ap.parse_args()

    if DRY_RUN:
        chat: AgentChat | EchoChat = EchoChat()
    else:
        if not AGENT_HANDLE:
            sys.exit("AGENT_HANDLE is not set in .env")
        chat = AgentChat(AGENT_HANDLE)
        chat.check_access()  # fails early with a clear message if Full Disk Access is missing

    bridge = Bridge(chat)
    if args.ring_test:
        if not DRY_RUN:
            sys.exit("--ring-test only works with DRY_RUN=1")

        async def ring_later() -> None:
            await asyncio.sleep(5)
            await chat.inject(args.ring_test)

        asyncio.create_task(ring_later())
    await bridge.run()


if __name__ == "__main__":
    logger.remove()
    logger.add(sys.stderr, level=os.getenv("LOG_LEVEL", "INFO"))
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
