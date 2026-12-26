"""LaserLab's offline English recognizer. One base64 PCM turn per line."""
import base64
import json
import os
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["OMP_NUM_THREADS"] = "3"
import numpy as np
from faster_whisper import WhisperModel

model = WhisperModel("base.en", device="cpu", compute_type="int8",
                     cpu_threads=3, local_files_only=True)


def listen(line):
    audio = np.frombuffer(base64.b64decode(line.strip(), validate=True), dtype="<i2")
    if not 3200 <= len(audio) <= 16000 * 40:
        return ""
    samples = audio.astype(np.float32) / 32768
    segments, _ = model.transcribe(
        samples, language="en", beam_size=3, temperature=0,
        condition_on_previous_text=False, vad_filter=True,
        vad_parameters={"min_speech_duration_ms": 150, "min_silence_duration_ms": 500},
    )
    return " ".join(segment.text.strip() for segment in segments
                    if segment.no_speech_prob < 0.75 or segment.avg_logprob > -0.5).strip()


for line in sys.stdin.buffer:
    try:
        print(json.dumps({"text": listen(line)}), flush=True)
    except Exception:
        print('{"error":true}', flush=True)
    finally:
        del line
