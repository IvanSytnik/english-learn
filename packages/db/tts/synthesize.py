"""Offline vocabulary audio with Kokoro-82M (B6.4b, B6-SPEC V2-8 / V2-25).

Reads the jobs file written by `pnpm vocab:tts-jobs` (one JSON object per
line: {"hash", "text", "phonemes"?}) and writes one MP3 per job to
<cache>/mp3/<hash>.mp3, plus a line per clip to <cache>/clips.jsonl
({"hash", "durationMs", "bytes"}). A job whose MP3 is already listed there is
skipped, so the run resumes after a stop.

Every clip: silence trimmed (50 ms kept on each side), RMS gain to
-20 dBFS with the peak held under -1 dBFS, MP3 mono 64 kbps at 24 kHz
(ffmpeg + libmp3lame). The model, voice and weights revision are pinned here
and named in TTS_TOOLCHAIN (src/vocab/audio.ts): change one, change both, and
every hash changes with it.

espeak-ng (GPLv3) is only the fallback phonemizer for words outside misaki's
dictionary; it runs here and nothing of it is distributed.

Usage (from packages/db):
  pnpm vocab:tts                 # all pending jobs
  pnpm vocab:tts --limit 50      # a sample
  pnpm vocab:tts --shard 1/3     # and 2/3, 3/3 in two more shells: ~3x faster
"""

import argparse
import hashlib
import json
import os
import platform
import re
import subprocess
import sys
import time
from pathlib import Path

# The weights: Kokoro-82M v1.0 (Apache-2.0), one Hugging Face revision.
REPO_ID = "hexgrad/Kokoro-82M"
REVISION = "f3ff3571791e39611d31c381e3a41a3af07b4987"
MODEL_FILE = "kokoro-v1_0.pth"
MODEL_SHA256 = "496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4"
VOICE = "af_heart"
VOICE_SHA256 = "0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff"

SAMPLE_RATE = 24_000
TRIM_THRESHOLD = 10 ** (-45 / 20)  # -45 dBFS
PAD_SECONDS = 0.05
TARGET_RMS = 10 ** (-20 / 20)  # -20 dBFS
PEAK_CEILING = 10 ** (-1 / 20)  # -1 dBFS
BITRATE = "64k"

# misaki reads `[word](/phonemes/)` as a pronunciation; plain text must not.
MARKDOWN_LINK = re.compile(r"\[[^\]]*\]\(")


def use_system_espeak() -> None:
    """The espeak-ng the `espeakng-loader` wheel bundles looks for its data at
    a path from its build machine (pitfall); point it at a local install."""
    lib = os.environ.get("ESPEAK_NG_LIB")
    data = os.environ.get("ESPEAK_NG_DATA")
    if not lib and platform.system() == "Darwin":
        lib, data = "/opt/homebrew/lib/libespeak-ng.dylib", "/opt/homebrew/share/espeak-ng-data"
    if not lib or not Path(lib).exists() or not data or not Path(data).is_dir():
        sys.exit(
            "espeak-ng not found: `brew install espeak-ng`, or set ESPEAK_NG_LIB and ESPEAK_NG_DATA"
        )
    import espeakng_loader

    espeakng_loader.get_library_path = lambda: lib
    espeakng_loader.get_data_path = lambda: data


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def pinned(filename: str, expected: str) -> str:
    from huggingface_hub import hf_hub_download

    path = hf_hub_download(repo_id=REPO_ID, filename=filename, revision=REVISION)
    actual = sha256(path)
    if actual != expected:
        sys.exit(f"{filename}: sha256 {actual}, expected {expected}")
    return path


def spoken(job: dict) -> str:
    text = job["text"]
    if MARKDOWN_LINK.search(text):
        sys.exit(f"job {job['hash']}: text looks like a pronunciation link: {text!r}")
    phonemes = job.get("phonemes")
    if phonemes is None:
        return text
    if "/" in phonemes or "]" in text:
        sys.exit(f"job {job['hash']}: cannot embed {text!r} /{phonemes}/")
    return f"[{text}](/{phonemes}/)"


def master(audio):
    import numpy as np

    loud = np.flatnonzero(np.abs(audio) > TRIM_THRESHOLD)
    if loud.size == 0:
        return None
    pad = int(SAMPLE_RATE * PAD_SECONDS)
    audio = audio[max(0, loud[0] - pad) : min(audio.size, loud[-1] + 1 + pad)]
    voiced = audio[np.abs(audio) > TRIM_THRESHOLD]
    rms = float(np.sqrt(np.mean(np.square(voiced))))
    peak = float(np.max(np.abs(audio)))
    gain = min(TARGET_RMS / rms, PEAK_CEILING / peak)
    return (audio * gain).astype(np.float32)


def encode(audio, out: Path) -> None:
    tmp = out.with_suffix(".tmp")
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-f", "f32le", "-ar", str(SAMPLE_RATE), "-ac", "1", "-i", "pipe:0",
            "-c:a", "libmp3lame", "-b:a", BITRATE, "-ac", "1",
            "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
            "-f", "mp3", str(tmp),
        ],
        input=audio.tobytes(),
        check=True,
    )
    os.replace(tmp, out)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", help="the cache folder (jobs.jsonl in, mp3/ and clips.jsonl out)")
    parser.add_argument("--limit", type=int, default=0, help="at most this many new clips")
    parser.add_argument("--device", default="cpu", help="torch device: cpu (default) or mps")
    parser.add_argument(
        "--shard", default="1/1", help="K/N: only the jobs of shard K of N, for N parallel runs"
    )
    args = parser.parse_args()
    k, n = (int(x) for x in args.shard.split("/"))
    if not 1 <= k <= n:
        sys.exit(f"--shard {args.shard}: K must be in 1..N")

    cache = Path(args.cache)
    jobs = [json.loads(line) for line in (cache / "jobs.jsonl").read_text().splitlines() if line]
    clips_file = cache / "clips.jsonl"
    done = set()
    if clips_file.exists():
        done = {json.loads(line)["hash"] for line in clips_file.read_text().splitlines() if line}
    mp3_dir = cache / "mp3"
    mp3_dir.mkdir(parents=True, exist_ok=True)
    pending = [j for j in jobs if j["hash"] not in done or not (mp3_dir / f"{j['hash']}.mp3").exists()]
    # Shards by hash, so N runs split the jobs without overlap; each appends
    # whole lines to clips.jsonl (O_APPEND).
    pending = [j for j in pending if int(j["hash"][:8], 16) % n == k - 1]
    if args.limit:
        pending = pending[: args.limit]
    print(
        f"{len(jobs)} jobs, {len(done)} clips logged; shard {k}/{n}: {len(pending)} to synthesize",
        flush=True,
    )
    if not pending:
        return

    use_system_espeak()
    import numpy as np
    import torch

    if n > 1:
        torch.set_num_threads(max(1, (os.cpu_count() or n) // n))
    from kokoro import KModel, KPipeline

    model = KModel(
        repo_id=REPO_ID,
        config=pinned("config.json", "5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f"),
        model=pinned(MODEL_FILE, MODEL_SHA256),
    ).to(args.device).eval()
    voice = pinned(f"voices/{VOICE}.pt", VOICE_SHA256)
    pipeline = KPipeline(lang_code="a", repo_id=REPO_ID, model=model)

    started = time.monotonic()
    with clips_file.open("a") as log:
        for n, job in enumerate(pending, 1):
            parts = [r.audio for r in pipeline(spoken(job), voice=voice) if r.audio is not None]
            if not parts:
                print(f"  no audio: {job['hash']} {job['text']!r}", flush=True)
                continue
            audio = master(np.concatenate([p.numpy() for p in parts]))
            if audio is None:
                print(f"  silent: {job['hash']} {job['text']!r}", flush=True)
                continue
            out = mp3_dir / f"{job['hash']}.mp3"
            encode(audio, out)
            log.write(
                json.dumps(
                    {
                        "hash": job["hash"],
                        "durationMs": round(audio.size * 1000 / SAMPLE_RATE),
                        "bytes": out.stat().st_size,
                    }
                )
                + "\n"
            )
            log.flush()
            if n % 200 == 0 or n == len(pending):
                rate = n / (time.monotonic() - started)
                eta = (len(pending) - n) / rate / 60
                print(f"  {n}/{len(pending)} · {rate:.1f} clips/s · ~{eta:.0f} min left", flush=True)


if __name__ == "__main__":
    main()
