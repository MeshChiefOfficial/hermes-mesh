"""Persistent local Kokoro-82M neural TTS worker for Hermes Mesh.

JSON lines in ({"text": "...", "voice": "af_heart"}), JSON lines out with base64 WAV.
Uses Apache-2.0 Kokoro-82M via kokoro-onnx on CPU; idle-stop releases RSS cleanly.
"""
import os

os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MALLOC_ARENA_MAX", "2")

import base64
import io
import json
import sys
import time
import wave
from pathlib import Path

import numpy as np
import onnxruntime as ort
from kokoro_onnx import Kokoro

VOICE_LANGUAGES = {
    "af_heart": "en-us",
    "am_michael": "en-us",
    "bf_emma": "en-gb",
}


class TypedSession:
    """Match speed tensor dtype to the exported ONNX graph."""

    def __init__(self, session):
        self.session = session
        self._model_path = session._model_path
        self.speed_type = next(i.type for i in session.get_inputs() if i.name == "speed")

    def get_inputs(self):
        return self.session.get_inputs()

    def run(self, output_names, inputs):
        dtype = np.float32 if self.speed_type == "tensor(float)" else np.int32
        inputs["speed"] = np.asarray(inputs["speed"], dtype=dtype)
        return self.session.run(output_names, inputs)


def pcm_wav(samples, sample_rate):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(sample_rate)
        out.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return buf.getvalue()


def main():
    started = time.monotonic()
    tts_dir = Path(os.environ.get("DESK_TTS_DIR", "")).expanduser()
    model_path = tts_dir / os.environ.get("DESK_TTS_MODEL", "kokoro-v1.0.onnx")
    voices_path = tts_dir / os.environ.get("DESK_TTS_VOICES", "voices-v1.0.bin")
    if not model_path.is_file() or not voices_path.is_file():
        print(json.dumps({"ready": False, "error": "Missing Kokoro model or voices file."}), flush=True)
        return

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = int(os.environ.get("DESK_TTS_THREADS", "4"))
    opts.inter_op_num_threads = 1
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opts.enable_cpu_mem_arena = True
    opts.log_severity_level = 3

    session = ort.InferenceSession(str(model_path), sess_options=opts, providers=["CPUExecutionProvider"])
    kokoro = Kokoro.from_session(TypedSession(session), str(voices_path))
    kokoro.create("Ready.", voice="af_heart", speed=1.0, lang="en-us", trim=False)
    print(json.dumps({"ready": True, "load_ms": round((time.monotonic() - started) * 1000, 1)}), flush=True)

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if req.get("cmd") == "quit":
                break
            text = str(req.get("text") or "").strip()
            voice = str(req.get("voice") or "af_heart")
            if not text or len(text) > 600 or voice not in VOICE_LANGUAGES:
                raise ValueError("Invalid speech request")
            t0 = time.monotonic()
            samples, rate = kokoro.create(text, voice=voice, speed=1.0, lang=VOICE_LANGUAGES[voice], trim=False)
            wav = pcm_wav(samples, rate)
            print(
                json.dumps(
                    {
                        "ok": True,
                        "wav": base64.b64encode(wav).decode("ascii"),
                        "ms": round((time.monotonic() - t0) * 1000, 1),
                    }
                ),
                flush=True,
            )
        except Exception as exc:
            print(json.dumps({"ok": False, "error": type(exc).__name__}), flush=True)


if __name__ == "__main__":
    main()
