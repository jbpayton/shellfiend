"""Text to speech for Shellfiend with tiny-voca: an endpoint in the OpenAI format that runs the tiny-voca model
(4.5 million parameters, Apache 2.0, https://huggingface.co/n4ze3m/tiny-voca) on the CPU. The model is 21 MB and it
makes speech many times faster than it is spoken, so it fits a small computer. It has two voices, F2 and M2, in
American English only. For more voices and languages, use the Kokoro server (text_to_speech_server.py).

    POST /v1/audio/speech   JSON: input (the text), voice (F2 or M2, default F2), speed (0.5 to 2, default 1),
                            response_format (wav; nothing else)        -> audio/wav, 24 kHz, 16 bit, one channel
    GET  /v1/audio/voices   {"voices": ["F2", "M2"]}
    GET  /health            {"ok": true, "model": ...}

The model (21 MB) and the data of its phonemizer (5 MB) download into --model-dir at the first start.

It needs two packages: onnxruntime, and dizione (the phonemizer of tiny-voca):

    pip install onnxruntime numpy git+https://github.com/n4ze3m/dizione
    python text_to_speech_server_with_tiny_voca.py --port 8093

Then set its address in "Demiurge settings", in "Models and speech": http://127.0.0.1:8093/v1/audio/speech
"""
import argparse
import json
import os
import re
import struct
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MODEL_NAME = "tiny-voca"
SOURCE = "https://huggingface.co/n4ze3m/tiny-voca/resolve/main/"
FILES = ["onnx/model.onnx", "phonemizer/align.json", "phonemizer/g2p.json", "phonemizer/g2p.npz", "phonemizer/homographs.json",
         "phonemizer/lexicon.json", "phonemizer/lexicon.tsv", "phonemizer/sources.json"]
VOICES = ["F2", "M2"]
MOST_CHARACTERS = 4000
RATE = 24000

parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8093)))
parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
parser.add_argument("--model-dir", default=str(Path(os.environ.get("SPEECH_MODELS", Path.home() / ".cache/shellfiend-speech")) / MODEL_NAME))
parser.add_argument("--voice", default=os.environ.get("VOICE", "F2"), help="the voice when a request names none")
args = parser.parse_args()

started = time.time()
model_dir = Path(args.model_dir)
for name in FILES:
    if not (model_dir / name).exists():
        print(f"downloading {name}", flush=True)
        (model_dir / name).parent.mkdir(parents=True, exist_ok=True)
        part = model_dir / (name + ".part")
        urllib.request.urlretrieve(SOURCE + name, part)
        part.rename(model_dir / name)
os.environ["DIZIONE_DATA"] = str(model_dir / "phonemizer")

import numpy as np  # noqa: E402
import onnxruntime  # noqa: E402
import dizione  # noqa: E402

session = onnxruntime.InferenceSession(str(model_dir / "onnx/model.onnx"), providers=["CPUExecutionProvider"])
one_at_a_time = threading.Lock()


class BadRequest(Exception):
    pass


def speak(text: str, voice: str, speed: float) -> bytes:
    """The speech of a text as a WAV file. The model reads one sentence at a time, with a short pause between two."""
    parts, pause = [], np.zeros(int(RATE * 0.16), dtype=np.float32)
    one = lambda value: np.array([value], dtype=np.float32)  # noqa: E731
    for sentence in [part.strip() for part in re.split(r"(?<=[.!?;:])\s+|\n+", text) if part.strip()]:
        phones = dizione.phonemize(sentence)
        if not len(phones.ids):
            continue
        audio = session.run(None, {
            "tokens": np.array([phones.ids], dtype=np.int64), "stress": np.array([phones.stress], dtype=np.int64),
            "voice": np.array([VOICES.index(voice)], dtype=np.int64), "speed": one(speed), "pitch_shift": one(0.0), "pitch_range": one(1.0),
        })[0][0]
        peak = float(np.abs(audio).max()) if audio.size else 0.0
        parts += [audio * min(1.0, 0.99 / peak) if peak else audio, pause]
    samples = np.concatenate(parts[:-1]) if parts else np.zeros(int(RATE * 0.1), dtype=np.float32)
    data = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
    return b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, RATE, RATE * 2, 2, 16) + b"data" + struct.pack("<I", len(data)) + data


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def answer(self, status: int, body, content_type="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.answer(200, {"ok": True, "model": MODEL_NAME, "voices": len(VOICES), "seconds_to_start": round(started_in, 1)})
        elif self.path == "/v1/audio/voices":
            self.answer(200, {"voices": VOICES})
        else:
            self.answer(404, {"error": f"there is nothing at GET {self.path}"})

    def do_POST(self):
        if self.path != "/v1/audio/speech":
            self.answer(404, {"error": f"there is nothing at POST {self.path}"})
            return
        try:
            try:
                asked = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            except ValueError:
                raise BadRequest("the body is not JSON")
            text = str(asked.get("input") or "").strip()
            if not text:
                raise BadRequest('"input" has no text')
            if len(text) > MOST_CHARACTERS:
                raise BadRequest(f"the text is longer than {MOST_CHARACTERS} characters")
            if asked.get("response_format") not in (None, "wav"):
                raise BadRequest("this server gives wav only")
            # A voice of a different server (for example a Kokoro name) is not a fault: this server has its own two.
            voice = asked.get("voice") if asked.get("voice") in VOICES else args.voice
            speed = min(2.0, max(0.5, float(asked.get("speed") or 1)))
            with one_at_a_time:
                audio = speak(text, voice, speed)
            self.answer(200, audio, "audio/wav")
        except BadRequest as error:
            self.answer(400, {"error": str(error)})
        except Exception as error:  # noqa: BLE001
            self.answer(500, {"error": f"the text could not be spoken: {error}"})


speak("Ready.", args.voice, 1.0)
started_in = time.time() - started
print(f"text to speech ({MODEL_NAME}, {len(VOICES)} voices) answers on http://{args.host}:{args.port} after {started_in:.1f} s", flush=True)
ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()
