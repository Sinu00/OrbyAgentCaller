"""A voice call with an agent you only reach by iMessage (Instinct, Dots, ...).

  you (browser mic) -> Silero VAD -> Deepgram STT -> AgentCallBridge -> Deepgram TTS -> you
                                                        |  ^
                                    iMessage to the agent  |  its text / voice-note replies

The agent thinks for 10-20 s per reply, so the call works in turns: you say
your piece, a soft tick plays while the agent thinks, then its answer plays.
At the start a ringback tone plays until the agent's first reply: it "picks up".

Run (dev, prebuilt test page at http://localhost:7860/client):
  .venv/bin/python bridge/call_bot.py -t webrtc
"""

from __future__ import annotations

import asyncio
import io
import math
import re
import secrets
import wave
from dataclasses import dataclass
import os
import struct
import subprocess
import sys
import time
from pathlib import Path

import aiohttp
from dotenv import load_dotenv
from loguru import logger

from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    CancelFrame,
    EndFrame,
    Frame,
    OutputAudioRawFrame,
    OutputTransportMessageUrgentFrame,
    SpeechOutputAudioRawFrame,
    StartFrame,
    TranscriptionFrame,
    TTSSpeakFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.audio.vad_processor import VADProcessor
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.runner.types import RunnerArguments, SmallWebRTCRunnerArguments
from pipecat.frames.frames import DataFrame, ErrorFrame
from pipecat.services.settings import STTSettings
from pipecat.services.stt_service import SegmentedSTTService
from pipecat.transcriptions.language import Language
from pipecat.utils.time import time_now_iso8601
from pipecat.services.deepgram.tts import DeepgramHttpTTSService
from pipecat.transports.base_transport import TransportParams
from pipecat.transports.smallwebrtc.transport import SmallWebRTCTransport
from pipecat.workers.runner import WorkerRunner

sys.path.insert(0, str(Path(__file__).parent))
from imessage import AgentChat, EchoChat, Incoming  # noqa: E402

load_dotenv(Path(__file__).parent.parent / ".env")

OUT_RATE = 24000
AGENT_NAME = os.getenv("AGENT_NAME", "Instinct")
AGENT_HANDLE = os.getenv("AGENT_HANDLE", "")
INPUT_MODE = os.getenv("INPUT_MODE", "voice")  # voice: send your recorded speech; text: send a transcript
REPLY_MODE = os.getenv("REPLY_MODE", "voice")  # voice: ask for voice notes; text: speak its text with our TTS
TURN_PAUSE_S = float(os.getenv("TURN_PAUSE_S", "1.6"))  # silence after you stop before your words are sent

# The call protocol. The agent learns the rules from the opening message of its
# first call (and again whenever RULES_VERSION changes); every other call just
# starts and ends with a keyword plus a one-line reminder.
CALL_STARTED = "📞 CALL STARTED"
CALL_ENDED = "📞 CALL ENDED"
CALL_END = CALL_ENDED
RULES_VERSION = 2  # bump when the rules below change, so agents get them again


def rules() -> str:
    you = ("I'll talk to you in voice notes, in English or Malayalam, recorded straight from the call."
           if INPUT_MODE == "voice" else
           "My messages are my speech, transcribed automatically, so expect small mistakes.")
    reply = ("reply only with short voice notes (1-3 sentences), conversational, in the language I'm speaking, "
             "no lists or links." if REPLY_MODE == "voice" else
             "your replies are read aloud to me, so keep them short (1-3 sentences) and conversational, "
             "no lists or links.")
    return (
        f"1. When I send \"{CALL_STARTED}\", we're on a live voice call. {you}\n"
        f"2. During a call, {reply}\n"
        "3. If you couldn't hear or understand something, ask me to repeat it, like you would on a phone call.\n"
        f"4. The call lasts until I send \"{CALL_ENDED}\". After that, go back to texting normally.\n"
        "5. If you ever want to call me (a reminder, something urgent, or something easier to say than type), "
        "start your message with 📞 and my phone will ring."
    )


def opening(incoming: bool, with_rules: bool) -> str:
    """The message that starts a call."""
    note = "voice note" if REPLY_MODE == "voice" else "sentence"
    reminder = ("(I'll talk in voice notes; reply with short voice notes; ask me to repeat if unclear)"
                if REPLY_MODE == "voice" else "(short spoken-style replies; ask me to repeat if unclear)")
    if not with_rules:
        return (f"{CALL_STARTED} I answered your call. {reminder}" if incoming
                else f"{CALL_STARTED} {reminder} Say hi to pick up.")
    head = f"{CALL_STARTED} I answered your call." if incoming else CALL_STARTED
    pick_up = (f"Now carry on with what you were calling me about, in a short {note}. "
               "Don't confirm or repeat these rules and don't say \"got it\"." if incoming else
               f"Now pick up: greet me with a short {note}, the way you'd answer a phone call. "
               "Don't confirm or repeat these rules and don't say \"got it\". Just say hi.")
    return (f"{head}\n\nThis is the first call from my call app, so here's how our calls work "
            f"(remember it for every future call):\n\n{rules()}\n\n{pick_up}")


# ---- tones -----------------------------------------------------------------------

def _tone(freqs: list[float], secs: float, volume: float = 0.12, fade: float = 0.02) -> bytes:
    n = int(OUT_RATE * secs)
    f = int(OUT_RATE * fade)
    out = bytearray()
    for i in range(n):
        env = min(1.0, i / f if f else 1, (n - i) / f if f else 1)
        v = sum(math.sin(2 * math.pi * fr * i / OUT_RATE) for fr in freqs) / len(freqs)
        out += struct.pack("<h", int(v * env * volume * 32767))
    return bytes(out)


def _silence(secs: float) -> bytes:
    return b"\x00\x00" * int(OUT_RATE * secs)


RINGBACK = _tone([440, 480], 2.0) + _silence(4.0)       # one ring cycle, US style
THINKING_TICK = _tone([660], 0.09, volume=0.06) + _silence(0.12) + _tone([880], 0.07, volume=0.05)


_EMOJI = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u200D]")
_URL = re.compile(r"https?://\S+")


def _speakable(text: str) -> str:
    """What the TTS should say: no emoji, links read as 'a link', no markdown marks."""
    t = _URL.sub("a link", text)
    t = _EMOJI.sub("", t)
    t = re.sub(r"[*_`#>]+", "", t)
    return re.sub(r"\s+", " ", t).strip()


def decode_to_pcm(path: Path) -> bytes:
    """Any audio file (m4a, caf, ...) -> 24 kHz mono 16-bit PCM."""
    r = subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", str(OUT_RATE), "-"],
        capture_output=True,
    )
    if r.returncode != 0:
        raise RuntimeError(r.stderr.decode(errors="replace")[:300])
    return r.stdout


# ---- speech to text: one request per sentence ----------------------------------------

class DeepgramSegmentedSTT(SegmentedSTTService):
    """Transcribes each finished utterance (VAD start to stop) with one HTTPS
    request to Deepgram. Slower by a fraction of a second than streaming, but
    there is no long-lived socket to drop mid-call and nothing gets replayed
    after a reconnect. Calls are turn-based anyway."""

    def __init__(self, *, api_key: str, session: aiohttp.ClientSession, keyterms: list[str] | None = None, **kwargs) -> None:
        kwargs.setdefault("settings", STTSettings(model="nova-3", language=Language.EN))
        kwargs.setdefault("ttfs_p99_latency", 2.0)
        super().__init__(**kwargs)
        self._key = api_key
        self._http = session
        self._params = [("model", "nova-3"), ("smart_format", "true"), ("punctuate", "true")]
        self._params += [("keyterm", k) for k in (keyterms or [])]

    def can_generate_metrics(self) -> bool:
        return False

    async def _post(self, session: aiohttp.ClientSession, audio: bytes) -> str:
        async with session.post(
            "https://api.deepgram.com/v1/listen",
            params=self._params,
            data=audio,
            headers={"Authorization": f"Token {self._key}", "Content-Type": "audio/wav"},
            timeout=aiohttp.ClientTimeout(total=12),
        ) as r:
            data = await r.json()
            if r.status != 200:
                raise RuntimeError(f"Deepgram {r.status}: {str(data)[:200]}")
        return data["results"]["channels"][0]["alternatives"][0]["transcript"].strip()

    async def run_stt(self, audio: bytes):
        last: Exception | None = None
        for attempt in range(3):
            try:
                if attempt == 0:
                    text = await self._post(self._http, audio)  # reuse the warm connection
                else:
                    # The pooled connection may have gone stale ("broken pipe"):
                    # retry on a brand-new one.
                    async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(force_close=True)) as fresh:
                        text = await self._post(fresh, audio)
                if text:
                    yield TranscriptionFrame(text, self._user_id, time_now_iso8601())
                return
            except Exception as e:
                last = e
                logger.warning(f"transcription attempt {attempt + 1} failed: {e}")
                await asyncio.sleep(0.3)
        logger.error(f"transcription failed: {last}")
        # Say so on the call instead of losing the words silently.
        yield TTSSpeakFrame("Sorry, I didn't catch that. Could you say it again?")


# ---- your voice as audio messages (no transcription) -----------------------------------

# Messages can only attach files from folders it may read, and ~/Pictures is one.
VOICE_DIR = Path(os.getenv("VOICE_DIR", str(Path.home() / "Pictures" / "AgentCall")))


@dataclass
class VoiceSegmentFrame(DataFrame):
    """One stretch of your speech (VAD start to stop), as a WAV file's bytes."""

    wav: bytes = b""


class VoiceSegmenter(SegmentedSTTService):
    """Uses the segmented-STT machinery (VAD-bounded segments with pre-roll and
    a little trailing silence) but passes the audio on instead of text."""

    def __init__(self, **kwargs) -> None:
        kwargs.setdefault("settings", STTSettings(model="passthrough", language=None))
        kwargs.setdefault("ttfs_p99_latency", 0.2)
        super().__init__(**kwargs)

    def can_generate_metrics(self) -> bool:
        return False

    async def run_stt(self, audio: bytes):
        yield VoiceSegmentFrame(wav=audio)


def build_voice_note(segments: list[bytes]) -> tuple[Path, float]:
    """Joins WAV segments (with a short gap) into one AAC .m4a in VOICE_DIR."""
    VOICE_DIR.mkdir(parents=True, exist_ok=True)
    pcm, rate = bytearray(), 16000
    for i, seg in enumerate(segments):
        with wave.open(io.BytesIO(seg)) as w:
            rate = w.getframerate()
            if i:
                pcm += b"\x00\x00" * int(rate * 0.25)
            pcm += w.readframes(w.getnframes())
    secs = len(pcm) / 2 / rate
    out = VOICE_DIR / f"call-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(2)}.m4a"
    r = subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "s16le", "-ar", str(rate), "-ac", "1", "-i", "-",
         "-c:a", "aac", "-b:a", "48k", str(out)],
        input=bytes(pcm), capture_output=True,
    )
    if r.returncode != 0:
        raise RuntimeError(r.stderr.decode(errors="replace")[:300])
    # keep the folder small: Messages has its own copy once sent
    for old in sorted(VOICE_DIR.glob("call-*.m4a"))[:-30]:
        old.unlink(missing_ok=True)
    return out, secs


# ---- the bridge ------------------------------------------------------------------

class AgentCallBridge(FrameProcessor):
    """Sits where an LLM would: turns your finished turns into iMessages to the
    agent, and the agent's replies into audio on the call."""

    def __init__(self, chat: AgentChat | EchoChat, *, agent_name: str = AGENT_NAME, mode: str = "outgoing",
                 pending: list[Incoming] | None = None, inbox: asyncio.Queue | None = None,
                 send_rules: bool = False, on_rules_sent=None, **kwargs) -> None:
        super().__init__(**kwargs)
        self.chat = chat
        self.inbox = inbox  # the bridge daemon's single chat reader feeds this; None = read the chat ourselves
        self.send_rules = send_rules  # first call (or new rules): the opening message teaches the protocol
        self.on_rules_sent = on_rules_sent
        self.agent_name = agent_name
        self.mode = mode                    # outgoing: you called; incoming: the agent called you
        self.pending = list(pending or [])  # what the agent sent that made the phone ring
        self._listening_task: asyncio.Task | None = None
        self._buffer: list[str] = []
        self._voice: list[bytes] = []  # recorded speech segments waiting to be sent
        self._flush_task: asyncio.Task | None = None
        self._listen_task: asyncio.Task | None = None
        self._ambient_task: asyncio.Task | None = None  # ringback or thinking ticks
        self._bot_speaking = False
        self._user_speaking = False
        self._segment_echo = False  # the current speech segment began while the agent was playing
        self._stopped_at = 0.0      # when you last stopped speaking (monotonic)
        self._playing_until = 0.0  # voice-note playback end (monotonic)
        self._picked_up = False
        self._started = False
        self._pending_text: tuple[str, asyncio.Task] | None = None
        self.state = ""

    # ---- lifecycle ----

    async def begin_call(self) -> None:
        """Called when the caller's browser connects."""
        if self._started:
            return
        self._started = True
        self._listen_task = self.create_task(self._listen(), "agent-replies")
        if self.mode == "incoming":
            # The agent rang us: play what it said right away, then tell it we're on.
            self._picked_up = True
            await self._send_opening(incoming=True)
            logger.info(f"answered {self.agent_name}'s call; playing {len(self.pending)} waiting message(s)")
            for msg in self.pending:
                await self._on_reply(msg, immediate=True)
            self.pending.clear()
            if self.state != "speaking":
                await self._set_state("listening")
            return
        await self._set_state("ringing")
        self._start_ambient(RINGBACK, every=6.0, limit_s=90)
        await self._send_opening(incoming=False)
        logger.info(f"call started; asked {self.agent_name} to pick up")

    async def _send_opening(self, incoming: bool) -> None:
        await self.chat.send_text(opening(incoming, self.send_rules))
        if self.send_rules:
            logger.info(f"taught {self.agent_name} the call rules (v{RULES_VERSION}) in the opening message")
            if self.on_rules_sent:
                self.on_rules_sent()

    async def end_call(self) -> None:
        if not self._started:
            return
        self._started = False
        await self._stop_ambient()
        if self._pending_text:
            self._pending_text[1].cancel()
            self._pending_text = None
        for t in (self._flush_task, self._listen_task, self._listening_task):
            if t and not t.done():
                await self.cancel_task(t)
        try:
            await self.chat.send_text(CALL_END)
        except Exception as e:
            logger.warning(f"could not send call-ended note: {e}")
        logger.info("call ended")

    async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
        await super().process_frame(frame, direction)

        if isinstance(frame, (EndFrame, CancelFrame)):
            await self.end_call()
        elif isinstance(frame, BotStartedSpeakingFrame):
            self._bot_speaking = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._bot_speaking = False
            if self.state == "speaking" and time.monotonic() >= self._playing_until - 0.6:
                await self._set_state("listening")
        elif isinstance(frame, VoiceSegmentFrame):
            if self._is_echo() or self._segment_echo:
                logger.debug(f"ignored {self.agent_name}'s own voice")
            elif len(frame.wav) > 16000 * 2 * 0.35:  # skip blips shorter than ~0.35 s
                self._voice.append(frame.wav)
                if not self._user_speaking:
                    self._schedule_flush()
            return
        elif isinstance(frame, TranscriptionFrame):
            if self._is_echo() or self._segment_echo:
                logger.debug(f"ignored while {self.agent_name} speaks: {frame.text}")
            elif frame.text.strip():
                self._buffer.append(frame.text.strip())
                logger.info(f"you: {frame.text.strip()}")
                if (self._flush_task and not self._flush_task.done()) or not self._user_speaking:
                    # The transcript lands a second or two after you stop talking.
                    # If you've already paused long enough, send it right away.
                    waited = time.monotonic() - self._stopped_at
                    self._schedule_flush(0.3 if not self._user_speaking and waited >= TURN_PAUSE_S else None)
            return  # transcripts stop here; the TTS must not read them back
        elif isinstance(frame, VADUserStartedSpeakingFrame):
            self._user_speaking = True
            self._segment_echo = self._is_echo()
            if self._flush_task and not self._flush_task.done():
                await self.cancel_task(self._flush_task)
                self._flush_task = None
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            self._user_speaking = False
            self._stopped_at = time.monotonic()
            if not self._is_echo():
                self._schedule_flush()

        await self.push_frame(frame, direction)

    # ---- your side: speech -> iMessage ----

    def _is_echo(self) -> bool:
        return self._bot_speaking or time.monotonic() < self._playing_until

    def _schedule_flush(self, delay: float | None = None) -> None:
        if self._flush_task and not self._flush_task.done():
            self._flush_task.cancel()
        self._flush_task = self.create_task(self._flush_after_pause(TURN_PAUSE_S if delay is None else delay), "flush-turn")

    async def _flush_after_pause(self, delay: float) -> None:
        await asyncio.sleep(delay)
        if self._voice:
            segments, self._voice = self._voice, []
            try:
                path, secs = await asyncio.to_thread(build_voice_note, segments)
                await self.chat.send_file(path)
            except Exception as e:
                logger.error(f"voice note send failed: {e}")
                await self._say(f"Sorry, I couldn't reach {self.agent_name}.")
                return
            logger.info(f"-> {self.agent_name}: voice note ({secs:.1f}s) {path.name}")
            await self._app_message({"type": "you", "text": f"🎙 Voice message · {int(secs) // 60}:{int(secs) % 60:02d}"})
        elif self._buffer:
            text = " ".join(self._buffer)
            self._buffer.clear()
            try:
                await self.chat.send_text(text)
            except Exception as e:
                logger.error(f"send failed: {e}")
                await self._say(f"Sorry, I couldn't reach {self.agent_name}.")
                return
            logger.info(f"-> {self.agent_name}: {text}")
            await self._app_message({"type": "you", "text": text})
        else:
            return
        if self._picked_up:
            await self._set_state("thinking")
            self._start_ambient(THINKING_TICK, every=3.0, limit_s=120)

    # ---- agent side: iMessage -> audio ----

    async def _messages(self):
        if self.inbox is not None:
            while True:
                yield await self.inbox.get()
        else:
            async for msg in self.chat.replies():
                yield msg

    async def _listen(self) -> None:
        while True:  # never stop listening for the agent while the call is on
            try:
                async for msg in self._messages():
                    try:
                        await self._on_reply(msg)
                    except Exception as e:
                        logger.exception(f"reply handling failed: {e}")
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.exception(f"reply listener stopped ({e}); restarting")
                await asyncio.sleep(1)

    async def _on_reply(self, msg: Incoming, immediate: bool = False) -> None:
        if msg.reaction:
            logger.info(f"{self.agent_name} reacted: {msg.reaction}")
            await self._app_message({"type": "heard", "text": msg.reaction})
            return
        await self._stop_ambient()
        if not self._picked_up:
            self._picked_up = True
            logger.info(f"{self.agent_name} picked up")
        await self._set_state("speaking")
        if self._listening_task and not self._listening_task.done():
            self._listening_task.cancel()

        if msg.audio_path:
            if self._pending_text:  # its voice note replaces the text it sent just before
                self._pending_text[1].cancel()
                self._pending_text = None
            await self._play_file(msg.audio_path)
            await self._app_message({"type": "agent", "audio": msg.audio_path.name, "text": msg.text or ""})
        elif msg.text:
            await self._app_message({"type": "agent", "text": msg.text})
            if REPLY_MODE == "voice" and not immediate:
                # It may send text first and a voice note right after: give the note 6 s.
                text = msg.text
                task = self.create_task(self._say_later(text, 6.0), "pending-text")
                self._pending_text = (text, task)
            else:
                await self._say(msg.text)
        # "listening" comes from BotStoppedSpeakingFrame (TTS) or when the voice note ends.

    async def _say_later(self, text: str, delay: float) -> None:
        await asyncio.sleep(delay)
        self._pending_text = None
        await self._say(text)

    async def _say(self, text: str) -> None:
        spoken = _speakable(text)
        if not spoken:
            return
        logger.info(f"<- {self.agent_name} (tts): {spoken}")
        await self.push_frame(TTSSpeakFrame(spoken))

    async def _play_file(self, path: Path) -> None:
        pcm = await asyncio.to_thread(decode_to_pcm, path)
        secs = len(pcm) / 2 / OUT_RATE
        logger.info(f"<- {self.agent_name} (voice note, {secs:.1f}s): {path.name}")
        self._playing_until = max(time.monotonic(), self._playing_until) + secs + 1.0
        await self.push_frame(SpeechOutputAudioRawFrame(audio=pcm, sample_rate=OUT_RATE, num_channels=1))
        self._listening_task = self.create_task(self._listening_after(self._playing_until), "listening-after")

    async def _listening_after(self, until: float) -> None:
        await asyncio.sleep(max(0.0, until - time.monotonic()))
        if self.state == "speaking":
            await self._set_state("listening")

    # ---- ringback / thinking sounds ----

    def _start_ambient(self, sound: bytes, every: float, limit_s: float) -> None:
        if self._ambient_task and not self._ambient_task.done():
            self._ambient_task.cancel()
        self._ambient_task = self.create_task(self._ambient(sound, every, limit_s), "ambient")

    async def _ambient(self, sound: bytes, every: float, limit_s: float) -> None:
        t0 = time.monotonic()
        while time.monotonic() - t0 < limit_s:
            await self.push_frame(OutputAudioRawFrame(audio=sound, sample_rate=OUT_RATE, num_channels=1))
            await asyncio.sleep(every)
        if not self._picked_up:
            await self._say(f"{self.agent_name} didn't pick up. Try again in a bit.")

    async def _stop_ambient(self) -> None:
        if self._ambient_task and not self._ambient_task.done():
            await self.cancel_task(self._ambient_task)
        self._ambient_task = None

    # ---- UI hints (state + transcript) for the client ----

    async def _set_state(self, state: str) -> None:
        if state != self.state:
            self.state = state
            logger.info(f"state: {state}")
            await self._app_message({"type": "state", "state": state})

    async def _app_message(self, data: dict) -> None:
        await self.push_frame(OutputTransportMessageUrgentFrame(message={"agent_call": data}))


# ---- running one call --------------------------------------------------------------

async def run_call(connection, chat, *, agent_name: str = AGENT_NAME, mode: str = "outgoing",
                   pending: list[Incoming] | None = None, inbox: asyncio.Queue | None = None,
                   send_rules: bool = False, on_rules_sent=None, handle_sigint: bool = False) -> None:
    """Runs one call on an already-negotiated SmallWebRTC connection until the
    caller hangs up."""
    transport = SmallWebRTCTransport(
        webrtc_connection=connection,
        params=TransportParams(audio_in_enabled=True, audio_out_enabled=True),
    )
    # Speech in both directions goes over short HTTPS requests, not long-lived
    # sockets: a socket that drops mid-call loses or replays audio.
    http = aiohttp.ClientSession()
    if INPUT_MODE == "voice":
        stt = VoiceSegmenter()  # your own voice goes to the agent, in any language
    else:
        stt = DeepgramSegmentedSTT(api_key=os.environ["DEEPGRAM_API_KEY"], session=http, keyterms=[agent_name])
    tts = DeepgramHttpTTSService(
        api_key=os.environ["DEEPGRAM_API_KEY"],
        aiohttp_session=http,
        settings=DeepgramHttpTTSService.Settings(voice=os.getenv("TTS_VOICE", "aura-2-helena-en")),
    )
    bridge = AgentCallBridge(chat, agent_name=agent_name, mode=mode, pending=pending, inbox=inbox,
                             send_rules=send_rules, on_rules_sent=on_rules_sent)

    pipeline = Pipeline([
        transport.input(),
        VADProcessor(vad_analyzer=SileroVADAnalyzer(params=VADParams(stop_secs=0.6))),
        stt,
        bridge,
        tts,
        transport.output(),
    ])
    worker = PipelineWorker(
        pipeline,
        params=PipelineParams(audio_in_sample_rate=16000, audio_out_sample_rate=OUT_RATE),
        idle_timeout_secs=None,
    )

    @transport.event_handler("on_client_connected")
    async def on_connected(_transport, _client):
        await bridge.begin_call()

    @transport.event_handler("on_client_disconnected")
    async def on_disconnected(_transport, _client):
        await bridge.end_call()
        await worker.cancel()

    runner = WorkerRunner(handle_sigint=handle_sigint)
    try:
        await runner.run(worker)
    finally:
        await http.close()


async def bot(runner_args: RunnerArguments) -> None:
    """Entry for the Pipecat dev runner (test page at http://localhost:7860/client)."""
    if not isinstance(runner_args, SmallWebRTCRunnerArguments):
        raise RuntimeError("run with -t webrtc")
    chat = EchoChat() if os.getenv("DRY_RUN") == "1" else AgentChat(AGENT_HANDLE)
    await run_call(runner_args.webrtc_connection, chat, handle_sigint=runner_args.handle_sigint)


if __name__ == "__main__":
    from pipecat.runner.run import main

    main()
