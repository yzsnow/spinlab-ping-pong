#!/usr/bin/env python3
"""Generate compact, offline English table-tennis umpire MP3 clips.

Uses edge-tts (en-GB-RyanNeural, rate -4%) and ffmpeg silence-trimming to produce
45 crisp mono 24 kHz 40 kbps MP3 files under public/audio/referee/.
"""

import asyncio
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

VOICE = "en-GB-RyanNeural"
RATE = "-4%"
MIN_FILE_BYTES = 800
FFMPEG_FILTER = (
    "silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB:detection=peak,"
    "areverse,"
    "silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB:detection=peak,"
    "areverse,"
    "apad=pad_dur=0.02"
)

CLIPS: dict[str, str] = {
    # Numbers (24 clips)
    "0": "Love",
    "1": "One",
    "2": "Two",
    "3": "Three",
    "4": "Four",
    "5": "Five",
    "6": "Six",
    "7": "Seven",
    "8": "Eight",
    "9": "Nine",
    "10": "Ten",
    "11": "Eleven",
    "12": "Twelve",
    "13": "Thirteen",
    "14": "Fourteen",
    "15": "Fifteen",
    "16": "Sixteen",
    "17": "Seventeen",
    "18": "Eighteen",
    "19": "Nineteen",
    "20": "Twenty",
    "30": "Thirty",
    "40": "Forty",
    "50": "Fifty",
    # Calls (6 clips)
    "deuce": "Deuce",
    "let": "Let",
    "game_point": "Game point",
    "match_point": "Match point",
    "game": "Game",
    "game_and_match": "Game and match",
    # Winner labels (15 clips)
    "player": "Player",
    "player_one": "Player one",
    "player_two": "Player two",
    "opponent": "Opponent",
    "silent_lin": "Silent Lin",
    "mima": "Mima",
    "iron_chopper": "Iron Chopper",
    "hex_wizard": "Hex Wizard",
    "french_flash": "French Flash",
    "silver_fox": "Silver Fox",
    "moto_kid": "Moto Kid",
    "the_python": "The Python",
    "the_mastiff": "The Mastiff",
    "power_panda": "Power Panda",
    "captain_dragon": "Captain Dragon",
}


async def synth_one(
    clip_id: str,
    text: str,
    raw_path: Path,
    out_path: Path,
    ffmpeg_bin: str,
    sem: asyncio.Semaphore,
) -> int:
    import edge_tts

    async with sem:
        last_err: Exception | None = None
        for attempt in range(1, 4):
            try:
                comm = edge_tts.Communicate(text=text, voice=VOICE, rate=RATE)
                await comm.save(str(raw_path))
                proc = subprocess.run(
                    [
                        ffmpeg_bin,
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-i",
                        str(raw_path),
                        "-af",
                        FFMPEG_FILTER,
                        "-ar",
                        "24000",
                        "-ac",
                        "1",
                        "-b:a",
                        "40k",
                        "-y",
                        str(out_path),
                    ],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                if proc.returncode != 0:
                    raise RuntimeError(f"ffmpeg failed for {clip_id}: {proc.stderr.strip()}")
                size = out_path.stat().st_size if out_path.exists() else 0
                if size <= MIN_FILE_BYTES:
                    raise RuntimeError(f"Generated file too small for {clip_id}: {size} bytes")
                print(f"  [OK] {clip_id}.mp3 ({size / 1024:.1f} KB) <- {text!r}")
                return size
            except Exception as exc:
                last_err = exc
                print(f"  [RETRY {attempt}/3] {clip_id}: {exc}", file=sys.stderr)
                await asyncio.sleep(1.0 * attempt)
        raise RuntimeError(f"Failed to generate {clip_id}: {last_err}")


async def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    out_dir = repo_root / "public" / "audio" / "referee"
    out_dir.mkdir(parents=True, exist_ok=True)

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg not found on PATH")

    sem = asyncio.Semaphore(3)
    with tempfile.TemporaryDirectory(prefix="spinlab-referee-") as tmp:
        tmp_dir = Path(tmp)
        tasks = [
            synth_one(
                clip_id=clip_id,
                text=text,
                raw_path=tmp_dir / f"{clip_id}_raw.mp3",
                out_path=out_dir / f"{clip_id}.mp3",
                ffmpeg_bin=ffmpeg_bin,
                sem=sem,
            )
            for clip_id, text in CLIPS.items()
        ]
        sizes = await asyncio.gather(*tasks)

    total_bytes = sum(sizes)
    print(f"\nGenerated {len(sizes)} clips into {out_dir} (total {total_bytes / 1024:.1f} KB)")


if __name__ == "__main__":
    asyncio.run(main())
