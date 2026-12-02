"""Warm, persistent local faster-whisper worker for Hermes Mesh (JSON-lines over stdin/stdout)."""

import json
import os
from pathlib import Path
import subprocess
import sys
import time

os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "4")

SAMPLE_RATE = 16000
MAX_SECONDS = 60

# Common Whisper hallucinations on pure silence / background noise.
NON_SPEECH_PHRASES = frozenset({
    "you", "thank you", "thank you very much", "thanks for watching",
    "thank you for watching", "thank you so much for watching",
    "thanks for listening", "please subscribe",
    "subtitles by the amara org community", "music",
})


def _non_speech_only(text):
    words = "".join(ch if ch.isalnum() or ch == " " else " " for ch in text.lower()).split()
    return not words or " ".join(words) in NON_SPEECH_PHRASES


def _decode_audio(path):
    import numpy as np
    raw = subprocess.run(
        [
            "ffmpeg", "-nostdin", "-v", "error", "-i", str(path),
            "-f", "f32le", "-acodec", "pcm_f32le",
            "-ar", str(SAMPLE_RATE), "-ac", "1", "-t", str(MAX_SECONDS), "pipe:1",
        ],
        check=True, stdout=subprocess.PIPE, timeout=30,
    ).stdout
    audio = np.frombuffer(raw, dtype=np.float32)
    if not len(audio) or not np.isfinite(audio).all():
        raise ValueError("Invalid audio recording.")
    return audio


def _load_model(model_arg):
    from faster_whisper import WhisperModel
    target = Path(model_arg)
    if target.is_dir():
        return WhisperModel(str(target), device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True)
    return WhisperModel(model_arg or "small", device="cpu", compute_type="int8", cpu_threads=4)


def main():
    model_arg = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("DESK_WHISPER_MODEL", "small")
    model = _load_model(model_arg)
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if req.get("cmd") == "quit":
                break
            path = req.get("path", "")
            started = time.monotonic()
            audio = _decode_audio(path)
            segments, _ = model.transcribe(
                audio,
                beam_size=3,
                condition_on_previous_text=False,
                vad_filter=False,
            )
            text = " ".join(
                seg.text.strip() for seg in segments
                if getattr(seg, "no_speech_prob", 0.0) < 0.72 and seg.text.strip()
            ).strip()
            if _non_speech_only(text):
                text = ""
            print(json.dumps({"ok": True, "text": text, "ms": int((time.monotonic() - started) * 1000)}), flush=True)
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)[:300]}), flush=True)


if __name__ == "__main__":
    main()
