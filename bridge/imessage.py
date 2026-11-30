"""iMessage pipe to an agent (Instinct, Dots, ...) that you already chat with.

Sending goes through the Messages app with AppleScript. Receiving reads
~/Library/Messages/chat.db read-only and only ever looks at the one handle
you point it at, so nothing else in your Messages history is touched.

macOS permissions needed by the app that runs this (Terminal, iTerm, ...):
  - Full Disk Access          (to read chat.db)
  - Automation -> Messages    (macOS asks the first time a message is sent)
"""

from __future__ import annotations

import asyncio
import os
from contextlib import closing
import sqlite3
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import AsyncIterator

CHAT_DB = Path.home() / "Library" / "Messages" / "chat.db"

_SEND_TEXT = """
on run argv
    set theHandle to item 1 of argv
    set theText to item 2 of argv
    tell application "Messages"
        set theService to 1st account whose service type = iMessage
        send theText to participant theHandle of theService
    end tell
end run
"""

_SEND_FILE = """
on run argv
    set theHandle to item 1 of argv
    set theFile to POSIX file (item 2 of argv)
    tell application "Messages"
        set theService to 1st account whose service type = iMessage
        send theFile to participant theHandle of theService
    end tell
end run
"""


@dataclass
class Incoming:
    rowid: int
    text: str | None          # message text, if any
    audio_path: Path | None   # voice note / audio attachment, if any
    other_files: list[Path]   # images and other attachments
    reaction: str | None = None  # a tapback ("Reacted 👀 to an audio message"), not a real message


class PermissionError_(RuntimeError):
    pass


def _osascript(script: str, *args: str) -> None:
    r = subprocess.run(["osascript", "-e", script, *args], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"Messages refused to send: {r.stderr.strip()}")


def _decode_attributed_body(blob: bytes | None) -> str | None:
    """Newer macOS leaves message.text NULL and keeps the text in a typedstream
    blob. The string follows the 'NSString' class marker, length-prefixed."""
    if not blob or b"NSString" not in blob:
        return None
    rest = blob.split(b"NSString", 1)[1][5:]
    if not rest:
        return None
    if rest[0] == 0x81:
        n = int.from_bytes(rest[1:3], "little")
        raw = rest[3 : 3 + n]
    elif rest[0] == 0x82:
        n = int.from_bytes(rest[1:5], "little")
        raw = rest[5 : 5 + n]
    else:
        n = rest[0]
        raw = rest[1 : 1 + n]
    return raw.decode("utf-8", errors="replace") or None


class AgentChat:
    """One iMessage conversation with one agent, identified by its handle
    (the phone number or email the agent texts you from, e.g. '+14155550123')."""

    def __init__(self, handle: str, poll_s: float = 0.3) -> None:
        self.handle = handle
        self.poll_s = poll_s
        self._last_rowid: int | None = None
        self._waits: dict[int, int] = {}

    # ---- sending -------------------------------------------------------------

    async def send_text(self, text: str) -> None:
        await asyncio.to_thread(_osascript, _SEND_TEXT, self.handle, text)

    async def send_file(self, path: Path) -> None:
        await asyncio.to_thread(_osascript, _SEND_FILE, self.handle, str(path.resolve()))

    # ---- receiving -----------------------------------------------------------

    def _connect(self) -> sqlite3.Connection:
        try:
            db = sqlite3.connect(f"file:{CHAT_DB}?mode=ro", uri=True, timeout=2)
            db.execute("SELECT 1 FROM message LIMIT 1")
            return db
        except sqlite3.DatabaseError as e:
            raise PermissionError_(
                "Can't read the Messages database. Give your terminal app Full Disk Access: "
                "System Settings > Privacy & Security > Full Disk Access, then restart the terminal."
            ) from e

    def check_access(self) -> int:
        """Returns how many messages exist with this handle (proves access and the handle)."""
        with closing(self._connect()) as db:
            (n,) = db.execute(
                "SELECT COUNT(*) FROM message m JOIN handle h ON h.ROWID = m.handle_id WHERE h.id = ?",
                (self.handle,),
            ).fetchone()
            return n

    def last_sent_age_s(self) -> float:
        """Seconds since you last sent this agent a message (inf if never)."""
        with closing(self._connect()) as db:
            (d,) = db.execute(
                """SELECT MAX(m.date) FROM message m JOIN handle h ON h.ROWID = m.handle_id
                   WHERE h.id = ? AND m.is_from_me = 1""",
                (self.handle,),
            ).fetchone()
        if not d:
            return float("inf")
        secs = d / 1e9 if d > 1e12 else d  # nanoseconds since 2001 on modern macOS
        return time.time() - (secs + 978307200)

    def _fetch_new(self) -> list[Incoming]:
        with closing(self._connect()) as db:
            if self._last_rowid is None:
                (mx,) = db.execute("SELECT COALESCE(MAX(ROWID), 0) FROM message").fetchone()
                self._last_rowid = mx
                return []
            rows = db.execute(
                """SELECT m.ROWID, m.text, m.attributedBody, m.associated_message_type
                   FROM message m JOIN handle h ON h.ROWID = m.handle_id
                   WHERE h.id = ? AND m.is_from_me = 0 AND m.ROWID > ?
                   ORDER BY m.ROWID""",
                (self.handle, self._last_rowid),
            ).fetchall()
            out: list[Incoming] = []
            for rowid, text, body, assoc in rows:
                if assoc:  # tapback reaction: report it, but it's not a message to play
                    out.append(Incoming(rowid, None, None, [], reaction=text or _decode_attributed_body(body) or "reacted"))
                    self._last_rowid = rowid
                    continue
                files = db.execute(
                    """SELECT a.filename, COALESCE(a.mime_type, ''), a.transfer_state
                       FROM message_attachment_join j JOIN attachment a ON a.ROWID = j.attachment_id
                       WHERE j.message_id = ?""",
                    (rowid,),
                ).fetchall()
                paths = [(Path(f.replace("~", str(Path.home()), 1)), mime) for f, mime, _ in files if f]
                # An attachment row can appear before the file finishes downloading.
                # Wait up to ~15 s for it, then pass the message on without it.
                missing = [p for p, _ in paths if not p.exists()]
                if missing:
                    self._waits[rowid] = self._waits.get(rowid, 0) + 1
                    if self._waits[rowid] * self.poll_s < 15:
                        break
                    paths = [(p, m) for p, m in paths if p.exists()]
                audio = next((p for p, mime in paths if mime.startswith("audio/") or p.suffix.lower() in (".caf", ".m4a", ".amr", ".mp3", ".wav", ".ogg", ".opus")), None)
                txt = text or _decode_attributed_body(body)
                if txt:
                    txt = txt.replace("￼", "").strip() or None  # attachment placeholder char
                out.append(Incoming(rowid, txt, audio, [p for p, _ in paths if p != audio]))
                self._last_rowid = rowid
            return out

    async def replies(self) -> AsyncIterator[Incoming]:
        """Yields each new message the agent sends, starting from now."""
        await asyncio.to_thread(self._fetch_new)  # sets the starting point
        while True:
            try:
                batch = await asyncio.to_thread(self._fetch_new)
            except sqlite3.Error as e:
                # Messages can hold a lock for a moment while it saves an
                # incoming voice note. Try again rather than stop listening.
                print(f"[imessage] read failed, retrying: {e}", file=sys.stderr, flush=True)
                batch = []
            for msg in batch:
                yield msg
            await asyncio.sleep(self.poll_s)


class EchoChat:
    """Stand-in agent for testing without messaging the real one: replies
    'Got it: ...' two seconds after each message. Readers poll it from a worker
    thread every poll_s, exactly like AgentChat polls chat.db."""

    def __init__(self, handle: str = "echo", poll_s: float = 0.3) -> None:
        self.handle = handle
        self.poll_s = poll_s
        self._log: list[Incoming] = []
        self._sent_at = 0.0

    def _add(self, text: str) -> None:
        self._log.append(Incoming(len(self._log) + 1, text, None, []))

    async def send_text(self, text: str) -> None:
        self._sent_at = time.time()

        async def later() -> None:
            await asyncio.sleep(2)
            note = os.getenv("ECHO_VOICE_NOTE")  # reply with this audio file instead of text
            if note:
                self._log.append(Incoming(len(self._log) + 1, None, Path(note), []))
            else:
                self._add(f"Got it: {' '.join(text.split()[:6])}")

        asyncio.get_running_loop().create_task(later())

    async def send_file(self, path: Path) -> None:
        await self.send_text(f"voice note {path.name}")

    def check_access(self) -> int:
        return 0

    def last_sent_age_s(self) -> float:
        return time.time() - self._sent_at if self._sent_at else float("inf")

    async def inject(self, text: str) -> None:
        """Pretend the agent messaged you on its own (e.g. a reminder)."""
        self._add(text)

    async def replies(self) -> AsyncIterator[Incoming]:
        seen = len(self._log)
        while True:
            batch = await asyncio.to_thread(lambda: self._log[seen:])
            for msg in batch:
                seen += 1
                yield msg
            await asyncio.sleep(self.poll_s)
