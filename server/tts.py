import asyncio
import json
import os
import sys
import tempfile

import edge_tts

async def main():
    request = json.load(sys.stdin)
    text = str(request.get("text", "")).strip()[:4000]
    if not text:
        raise ValueError("empty text")
    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as media:
        filename = media.name
    try:
        voice = str(request.get("voice", "sw-TZ-RehemaNeural"))
        await edge_tts.Communicate(text=text, voice=voice, rate="+0%", pitch="+0Hz").save(filename)
        with open(filename, "rb") as audio:
            sys.stdout.buffer.write(audio.read())
    finally:
        try:
            os.remove(filename)
        except OSError:
            pass

try:
    asyncio.run(main())
except Exception:
    sys.exit(1)
