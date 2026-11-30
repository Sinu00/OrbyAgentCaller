"""Phase 1 check: is the iMessage pipe to the agent working?

  python3 bridge/try_pipe.py --check  +14155550123   # can we read the chat? (no message sent)
  python3 bridge/try_pipe.py          +14155550123   # type lines; they go to the agent,
                                                     # its replies print and voice notes play
"""

from __future__ import annotations

import argparse
import asyncio
import subprocess
import sys
import time

from imessage import AgentChat, PermissionError_


async def chat(agent: AgentChat) -> None:
    sent_at: float | None = None

    async def listen() -> None:
        nonlocal sent_at
        async for msg in agent.replies():
            lag = f"{time.monotonic() - sent_at:.1f}s after your message" if sent_at else ""
            if msg.text:
                print(f"\n< {msg.text}   [{lag}]")
            if msg.audio_path:
                print(f"\n< (voice note {msg.audio_path.name})   [{lag}] playing...")
                await asyncio.to_thread(subprocess.run, ["afplay", str(msg.audio_path)])
            for f in msg.other_files:
                print(f"\n< (file {f.name})")
            print("> ", end="", flush=True)

    listener = asyncio.create_task(listen())
    print("Type a message and press Enter. Ctrl+C to stop.")
    try:
        while True:
            line = await asyncio.to_thread(input, "> ")
            if line.strip():
                await agent.send_text(line.strip())
                sent_at = time.monotonic()
    finally:
        listener.cancel()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("handle", help="the agent's iMessage number or email, e.g. +14155550123")
    ap.add_argument("--check", action="store_true", help="only check that the chat can be read")
    a = ap.parse_args()
    agent = AgentChat(a.handle)
    try:
        n = agent.check_access()
    except PermissionError_ as e:
        sys.exit(str(e))
    print(f"Messages database readable. {n} messages found with {a.handle}.")
    if n == 0:
        print("No messages with that handle yet: check the number/email matches exactly how it shows in Messages.")
    if a.check:
        return
    try:
        asyncio.run(chat(agent))
    except KeyboardInterrupt:
        print()


if __name__ == "__main__":
    main()
