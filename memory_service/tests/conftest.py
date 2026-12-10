import re
import sys
import zlib
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from associative_memory.config import DEFAULTS  # noqa: E402
from associative_memory.engine import Engine  # noqa: E402


class FakeLMS:
    """A stand-in for the models that the Demiurge gives the engine: vectors from hashed words, and scripted answers."""

    def __init__(self):
        self.readout = lambda prompt: [("B", -0.05), ("A", -3.0)]   # default: 'true' for a noul
        self.chat_fn = lambda prompt: ""
        self.calls = {"embed": 0, "readout": 0, "chat": 0}
        self.status = {"qwen/qwen3.8-27b": "idle"}
        self.base_url, self.api = "fake://lms", "lmstudio"

    def embed(self, texts, model, kind="document", timeout=10.0, batch=64):
        self.calls["embed"] += 1
        out = np.zeros((len(texts), 256), dtype=np.float32)
        for i, t in enumerate(texts):
            for tok in re.findall(r"[a-z0-9]+", t.lower()):
                if len(tok) > 2:
                    out[i, zlib.crc32(tok.encode()) % 256] += 1.0
        n = np.linalg.norm(out, axis=1, keepdims=True)
        n[n == 0] = 1
        return out / n

    def says(self, answer: bool):
        """Answer every yes/no question by meaning ("true"/"false" option), whatever order the options are in."""
        want = "true:" if answer else "false:"

        def readout(prompt):
            opts = dict(re.findall(r"^([A-Z])\) (.*)$", prompt, re.M))
            pick = next((l for l, d in opts.items() if d.startswith(want)), next(iter(opts), "A"))
            return [(pick, -0.05)] + [(l, -3.0) for l in opts if l != pick]
        self.readout = readout

    def first_token_logprobs(self, model, prompt, top_logprobs=10, timeout=30.0):
        self.calls["readout"] += 1
        tops = self.readout(prompt)
        return tops[0][0], tops

    def chat(self, model, prompt, max_tokens=1024, temperature=0.0, timeout=120.0, system=None):
        self.calls["chat"] += 1
        return self.chat_fn(prompt)

    def model_status(self):
        return self.status

    def server_busy(self, model=None):
        return None


@pytest.fixture
def fake():
    return FakeLMS()


@pytest.fixture
def engine(tmp_path, fake):
    cfg = dict(DEFAULTS, user_name="Joey", agent_name="Hermes", junk_floor=0.05, skip_gate=0.99, gate_floor=0.05)
    e = Engine(cfg, tmp_path / "sophia.db", client=fake)
    yield e
    e.close()


def facts_of(it):
    """The facts a recall candidate carries: its own (facts_as=items) or those pointing at its window (keys)."""
    own = [{"fact": it["fact"], "via": it.get("via")}] if it.get("kind") == "fact" else []
    return own + [dict(f, via=it.get("via")) for f in it.get("facts", [])]
