"""Offline CPU voice worker. Input and audio travel only through private pipes."""

import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sys
import wave

os.environ["OMP_NUM_THREADS"] = "4"
os.environ["OPENBLAS_NUM_THREADS"] = "1"

ROOT = Path(__file__).resolve().parent.parent / ".data" / "neural-voice"
LANGUAGES = {"af_heart": "en-us", "am_michael": "en-us", "bf_emma": "en-gb"}


def verified(name, expected):
    path = ROOT / name
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected:
            raise RuntimeError("Voice asset integrity check failed")
    return str(path)


model = verified("kokoro-v1.0.int8.onnx",
                 "6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb")
voices = verified("voices-v1.0.bin",
                  "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d")

import numpy as np
import onnxruntime as ort
from kokoro_onnx import Kokoro

options = ort.SessionOptions()
options.intra_op_num_threads = 4
options.inter_op_num_threads = 1
options.add_session_config_entry("session.intra_op.allow_spinning", "0")
session = ort.InferenceSession(model, options, providers=["CPUExecutionProvider"])
engine = Kokoro.from_session(session, voices)

# Signal readiness only to hosts that requested the startup handshake.
if "--ready" in sys.argv:
    print("READY", flush=True)


def render(request):
    text, voice = request["text"], request["voice"]
    if voice not in LANGUAGES or not 0 < len(text) <= 240 or not text.strip():
        raise ValueError("Invalid speech phrase")
    text = re.sub(r"\bLaserLab\b", "Laser Lab", " ".join(text.split()), flags=re.I)
    phonemes = engine.tokenizer.phonemize(text, LANGUAGES[voice])
    if not phonemes or len(phonemes) > 510:
        raise ValueError("Invalid phoneme count")
    samples, rate = engine.create(phonemes, voice, is_phonemes=True)
    if rate != 24000 or not 0 < samples.size <= rate * 60 or not np.isfinite(samples).all():
        raise ValueError("Invalid waveform")
    samples = samples.ravel()
    peak = float(np.max(np.abs(samples)))
    if peak < 1e-5:
        raise ValueError("Empty waveform")
    # Leave headroom and keep quieter speakers audible on small devices.
    pcm = np.round(samples * min(2.0, 0.92 / peak) * 32767).astype("<i2")
    out = io.BytesIO()
    with wave.open(out, "wb") as writer:
        writer.setparams((1, 2, rate, 0, "NONE", ""))
        writer.writeframes(pcm.tobytes())
    return base64.b64encode(out.getvalue())


for line in sys.stdin.buffer:
    try:
        reply = render(json.loads(line))
    except Exception:
        reply = b"ERROR"
    try:
        sys.stdout.buffer.write(reply + b"\n")
        sys.stdout.buffer.flush()
    except BrokenPipeError:
        break
    finally:
        del line, reply
