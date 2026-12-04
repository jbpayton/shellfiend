"""Speech to text for Shellfiend: an endpoint in the OpenAI format that runs NVIDIA's Parakeet TDT 0.6B v3
(CC-BY-4.0; the int8 ONNX export by istupakov) on the CPU through onnx-asr. It needs no GPU.

    POST /v1/audio/transcriptions   multipart form: file, model (ignored), response_format (json, verbose_json, text)
    GET  /health                    {"ok": true, "model": ...}

The file can be a WAV. Other formats (webm, ogg, mp3: what a browser records) go through ffmpeg. One request is
recognized at a time. The model (640 MB) downloads into --model-dir at the first start.

This part is optional. Shellfiend works with no speech server, and any server with this endpoint can take its place:
set its address in "Demiurge settings". This file came from the Worlds by Wire project of the same author.
"""
import argparse
import json
import os
import re
import shutil
import struct
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

os.environ["CUDA_VISIBLE_DEVICES"] = ""  # CPU only

import numpy as np  # noqa: E402
import onnx_asr  # noqa: E402
import onnxruntime as rt  # noqa: E402

RATE = 16000
MODEL = "nemo-parakeet-tdt-0.6b-v3"
MODEL_NAME = "parakeet-tdt-0.6b-v3-int8"
MAX_BYTES = 64 << 20

parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8091)))
parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
parser.add_argument("--model-dir", default=str(Path(os.environ.get("SPEECH_MODELS", Path.home() / ".cache/shellfiend-speech")) / MODEL_NAME))
parser.add_argument("--threads", type=int, default=8, help="onnxruntime threads (0: one per core; no faster)")
parser.add_argument("--max-seconds", type=float, default=120, help="longest audio accepted")
args = parser.parse_args()


class BadRequest(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def form_fields(content_type, body):
    """multipart/form-data -> {name: bytes}."""
    boundary = re.search(r'boundary="?([^";]+)"?', content_type or "")
    if not content_type.startswith("multipart/form-data") or not boundary:
        raise BadRequest("expected multipart/form-data")
    fields = {}
    for part in body.split(b"--" + boundary.group(1).encode())[1:]:
        if part.startswith(b"--"):
            break
        head, _, value = part.partition(b"\r\n\r\n")
        name = re.search(rb'[; ]name="([^"]*)"', head)
        if name:
            fields[name.group(1).decode()] = value[:-2] if value.endswith(b"\r\n") else value
    return fields


def read_wav(data):
    """WAV bytes -> (float32 samples, channels, rate), or None if it is not a WAV."""
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return None
    pos, fmt = 12, None
    while pos + 8 <= len(data):
        chunk, size = data[pos:pos + 4], int.from_bytes(data[pos + 4:pos + 8], "little")
        if chunk == b"fmt ":
            if size < 16 or len(data) < pos + 24:
                raise BadRequest("WAV fmt chunk is too short")
            tag, channels, rate, _, _, bits = struct.unpack("<HHIIHH", data[pos + 8:pos + 24])
            if tag == 0xFFFE:  # WAVE_FORMAT_EXTENSIBLE: the real tag opens the subformat GUID
                tag = int.from_bytes(data[pos + 32:pos + 34], "little")
            if channels < 1 or bits < 8 or rate < 1:
                raise BadRequest(f"WAV says {channels} channels of {bits}-bit audio at {rate} Hz")
            fmt = tag, channels, rate, bits // 8
        elif chunk == b"data":
            if fmt is None:
                raise BadRequest("WAV has no fmt chunk before its data")
            tag, channels, rate, width = fmt
            pcm = data[pos + 8:] if size in (0, 0xFFFFFFFF) else data[pos + 8:pos + 8 + size]  # streamed WAVs
            pcm = pcm[:len(pcm) - len(pcm) % (width * channels)]
            if tag == 3 and width in (4, 8):
                x = np.frombuffer(pcm, f"<f{width}").astype(np.float32)
            elif tag == 1 and width == 1:
                x = np.frombuffer(pcm, "u1").astype(np.float32) / 128 - 1
            elif tag == 1 and width == 3:
                b = np.frombuffer(pcm, "u1").reshape(-1, 3).astype(np.int32)
                x = ((b[:, 0] | b[:, 1] << 8 | b[:, 2] << 16) << 8 >> 8).astype(np.float32) / 2**23  # sign-extend
            elif tag == 1 and width in (2, 4):
                x = np.frombuffer(pcm, f"<i{width}").astype(np.float32) / 2 ** (8 * width - 1)
            else:
                raise BadRequest(f"unsupported WAV encoding (format {tag}, {8 * width}-bit)", 415)
            return x, channels, rate
        pos += 8 + size + (size & 1)
    raise BadRequest("WAV has no data chunk")


def decode_audio(data):
    """Uploaded file -> mono float32 at 16 kHz."""
    wav = read_wav(data)
    if wav is None:
        if not shutil.which("ffmpeg"):
            raise BadRequest("not a WAV, and ffmpeg is not installed to convert it", 415)
        run = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le",
                              "-ac", "1", "-ar", str(RATE), "pipe:1"], input=data, capture_output=True)
        if run.returncode != 0:
            raise BadRequest(f"could not decode the audio: {' '.join(run.stderr.decode(errors='replace').split())[-300:]}", 415)
        return np.frombuffer(run.stdout, "<i2").astype(np.float32) / 32768
    x, channels, rate = wav
    x = x.reshape(-1, channels).mean(axis=1)
    if rate != RATE and len(x):  # band-limited resampling through the spectrum
        m = round(len(x) * RATE / rate)
        x = np.fft.irfft(np.fft.rfft(x), m) * (m / len(x))
    return x.astype(np.float32)


def load():
    rt.set_default_logger_severity(3)  # quiet onnxruntime's GPU discovery warnings
    options = rt.SessionOptions()
    if args.threads:
        options.intra_op_num_threads = args.threads
    model = onnx_asr.load_model(MODEL, args.model_dir, quantization="int8", sess_options=options,
                                providers=["CPUExecutionProvider"]).with_timestamps()
    # Note each emitted token's TDT duration (in encoder frames) to time the ends of words.
    asr, durations = model.asr, []
    decode = getattr(asr, "_decode", None)
    if decode is not None and hasattr(asr, "_blank_idx"):
        def decode_noting_durations(tokens, state, encoded):
            logits, step, state = decode(tokens, state, encoded)
            if logits.argmax() != asr._blank_idx:
                durations.append(step)
            return logits, step, state
        asr._decode = decode_noting_durations
    frame = getattr(asr, "window_step", 0.01) * getattr(asr, "_subsampling_factor", 8)
    return model, durations, frame


def words_of(result, durations, frame):
    """Sub-word tokens -> [{"word", "start", "end"}]; a token opening with a space starts a word."""
    if not result.tokens or not result.timestamps:
        return []
    if len(durations) != len(result.tokens):
        durations = [1] * len(result.tokens)
    words = []
    for token, start, steps in zip(result.tokens, result.timestamps, durations):
        if not re.search(r"\w", token):
            continue  # punctuation is not timed
        end = start + max(steps, 1) * frame
        if token.startswith(" ") or not words:
            words.append({"word": token.strip(), "start": start, "end": end})
        else:
            words[-1]["word"] += token
            words[-1]["end"] = end
    for w in words:
        w["word"] = re.sub(r"^\W+|\W+$", "", w["word"])
        w["start"], w["end"] = round(w["start"], 2), round(w["end"], 2)
    return [w for w in words if w["word"]]


started = time.time()
model, durations, frame = load()
lock = threading.Lock()


def transcribe(audio):
    with lock:
        durations.clear()
        result = model.recognize(audio, sample_rate=RATE)
        return result, list(durations)


transcribe(np.zeros(RATE, np.float32))  # warm up


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def reply(self, status, body, content_type="application/json"):
        data = body.encode() if isinstance(body, str) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def fail(self, status, message):
        print(f"{self.command} {self.path} {status}: {message}", flush=True)
        kind = "server_error" if status >= 500 else "invalid_request_error"
        self.reply(status, {"error": {"message": message, "type": kind}})

    def read_body(self):
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            body = b""
            while size := int(self.rfile.readline().split(b";")[0], 16):
                body += self.rfile.read(size)
                self.rfile.readline()
                if len(body) > MAX_BYTES:
                    raise BadRequest("upload too large", 413)
            while self.rfile.readline() not in (b"\r\n", b"\n", b""):
                pass  # trailers
            return body
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BYTES:
            raise BadRequest("upload too large", 413)
        return self.rfile.read(length)

    def do_GET(self):
        if self.path.split("?")[0] == "/health":
            self.reply(200, {"ok": True, "model": MODEL_NAME})
        else:
            self.fail(404, f"no route {self.path}")

    def do_POST(self):
        if self.path.split("?")[0] != "/v1/audio/transcriptions":
            self.close_connection = True
            return self.fail(404, f"no route {self.path}")
        try:
            self.transcription()
        except BadRequest as e:
            self.close_connection = True
            self.fail(e.status, str(e))
        except (ValueError, struct.error) as e:
            self.close_connection = True
            self.fail(400, f"malformed request: {e}")
        except Exception as e:  # still answer, in one line
            self.close_connection = True
            self.fail(500, f"{type(e).__name__}: {e}")

    def transcription(self):
        fields = form_fields(self.headers.get("Content-Type", ""), self.read_body())
        if "file" not in fields:
            raise BadRequest("missing form field 'file'")
        fmt = fields.get("response_format", b"json").decode().strip() or "json"
        if fmt not in ("json", "verbose_json", "text"):
            raise BadRequest(f"response_format must be json, verbose_json or text, not {fmt!r}")
        audio = decode_audio(fields["file"])
        seconds = len(audio) / RATE
        if seconds > args.max_seconds:
            raise BadRequest(f"{seconds:.0f} s of audio is over the {args.max_seconds:.0f} s limit", 413)
        took = time.time()
        result, steps = transcribe(audio) if seconds >= 0.1 else (None, [])
        took = time.time() - took
        text = result.text.strip() if result else ""
        print(f"{seconds:.2f}s audio in {took:.3f}s: {text!r}", flush=True)
        if fmt == "text":
            return self.reply(200, text, "text/plain")
        body = {"text": text}
        if fmt == "verbose_json":
            body["duration"] = round(seconds, 3)
            body["words"] = words_of(result, steps, frame) if result else []
        self.reply(200, body)

    def log_message(self, *_):
        pass  # one line per request comes from do_POST


server = ThreadingHTTPServer((args.host, args.port), Handler)
server.daemon_threads = True
print(f"{MODEL_NAME} on the CPU, ready in {time.time() - started:.1f}s: http://{args.host}:{args.port}", flush=True)
server.serve_forever()
