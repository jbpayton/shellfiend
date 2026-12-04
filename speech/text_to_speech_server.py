"""Text to speech for Shellfiend: an endpoint in the OpenAI format that runs Kokoro 82M v1.0 (Apache 2.0; the ONNX
export of the kokoro-onnx project) on the CPU. It needs no GPU. The full-size export is used and not the int8 one:
on a desktop CPU it made speech 5 times faster than it is spoken, and the int8 one was slower than speech.

    POST /v1/audio/speech   JSON: input (the text), voice (default af_heart), speed (0.5 to 2, default 1),
                            response_format (wav; nothing else)        -> audio/wav, 24 kHz, 16 bit, one channel
    GET  /v1/audio/voices   {"voices": [...]}
    GET  /health            {"ok": true, "model": ...}

One text is spoken at a time. The model (310 MB) and the voices (28 MB) download into --model-dir at the first start.

This part is optional. Shellfiend works with no speech server (the cockpit then uses the voice of the browser), and
any server with this endpoint can take its place: set its address in "Demiurge settings".
"""
import argparse
import json
import os
import struct
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

os.environ["CUDA_VISIBLE_DEVICES"] = ""  # CPU only

import numpy as np  # noqa: E402
from kokoro_onnx import Kokoro  # noqa: E402

MODEL_NAME = "kokoro-v1.0"
FILES = {
    "kokoro-v1.0.onnx": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
    "voices-v1.0.bin": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
}
MOST_CHARACTERS = 4000

parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8092)))
parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
parser.add_argument("--model-dir", default=str(Path(os.environ.get("SPEECH_MODELS", Path.home() / ".cache/shellfiend-speech")) / MODEL_NAME))
parser.add_argument("--voice", default=os.environ.get("VOICE", "af_heart"), help="the voice when a request names none")
args = parser.parse_args()

started = time.time()
model_dir = Path(args.model_dir)
model_dir.mkdir(parents=True, exist_ok=True)
for name, url in FILES.items():
    if not (model_dir / name).exists():
        print(f"downloading {name}", flush=True)
        part = model_dir / (name + ".part")
        urllib.request.urlretrieve(url, part)
        part.rename(model_dir / name)
kokoro = Kokoro(str(model_dir / "kokoro-v1.0.onnx"), str(model_dir / "voices-v1.0.bin"))
VOICES = sorted(kokoro.get_voices())
one_at_a_time = threading.Lock()
# The first letter of a voice name is its language: a and b are American and British English.
LANGUAGE = {"a": "en-us", "b": "en-gb", "e": "es", "f": "fr-fr", "h": "hi", "i": "it", "p": "pt-br", "j": "ja", "z": "cmn"}


class BadRequest(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def wav(samples, rate):
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
    return b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16) + b"data" + struct.pack("<I", len(pcm)) + pcm


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def send(self, status, body, content_type="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.send(200, {"ok": True, "model": MODEL_NAME, "voice": args.voice})
        elif self.path == "/v1/audio/voices":
            self.send(200, {"voices": VOICES})
        else:
            self.send(404, {"error": {"message": "there is nothing here", "type": "not_found"}})

    def do_POST(self):
        began = time.time()
        try:
            if self.path != "/v1/audio/speech":
                raise BadRequest("there is nothing here", 404)
            try:
                asked = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            except ValueError:
                raise BadRequest("the body is not JSON")
            text = " ".join(str(asked.get("input") or "").split())
            if not text:
                raise BadRequest('"input" has no text')
            if len(text) > MOST_CHARACTERS:
                raise BadRequest(f'"input" is longer than {MOST_CHARACTERS} characters', 413)
            voice = str(asked.get("voice") or args.voice)
            if voice not in VOICES:
                voice = args.voice  # a client made for a different server names voices that this model does not have
            if str(asked.get("response_format") or "wav") != "wav":
                raise BadRequest('this server gives "wav" only', 415)
            speed = min(2.0, max(0.5, float(asked.get("speed") or 1.0)))
            with one_at_a_time:
                samples, rate = kokoro.create(text, voice=voice, speed=speed, lang=LANGUAGE.get(voice[0], "en-us"))
            print(f"spoke {len(text)} characters as {len(samples) / rate:.1f}s of audio in {time.time() - began:.1f}s ({voice})", flush=True)
            self.send(200, wav(samples, rate), "audio/wav")
        except BadRequest as error:
            self.send(error.status, {"error": {"message": str(error), "type": "invalid_request_error"}})
        except Exception as error:  # noqa: BLE001
            print(f"failed: {error!r}", flush=True)
            self.send(500, {"error": {"message": f"the speech could not be made: {error}", "type": "server_error"}})


server = ThreadingHTTPServer((args.host, args.port), Handler)
server.daemon_threads = True
print(f"{MODEL_NAME} on the CPU, {len(VOICES)} voices, ready in {time.time() - started:.1f}s: http://{args.host}:{args.port}", flush=True)
server.serve_forever()
