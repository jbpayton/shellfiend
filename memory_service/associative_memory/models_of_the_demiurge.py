"""The models that the engine uses: embeddings, text, and one-token answers with their probabilities.

The engine has no model server of its own. Each call goes to the Demiurge, which sends it to one of the model
endpoints that the user configured, in the same line of requests as the agents."""
from __future__ import annotations

import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

_THINK = re.compile(r"<think>.*?</think>\s*", re.S)


class ModelError(RuntimeError):
    pass


class ModelsOfTheDemiurge:
    """``ask(kind, payload, timeout)`` sends one call to the Demiurge and gives its answer, or raises ModelError.
    ``cfg`` is the settings of the store: the Demiurge reads from them which endpoint does which work."""

    api = "demiurge"
    base_url = ""

    def __init__(self, ask: Callable[[str, Dict[str, Any], float], Any], cfg: Dict[str, Any]):
        self._ask = ask
        self.cfg = cfg

    def embed(self, texts: Sequence[str], model: str, kind: str = "document", timeout: float = 10.0,
              batch: int = 64) -> np.ndarray:
        """L2-normalized float32 matrix. nomic models need a prefix that says what the text is for; other models
        read it as a part of the text, the same for each line, so it does no harm there."""
        prefix = "search_query: " if kind == "query" else "search_document: "
        out: List[List[float]] = []
        for i in range(0, len(texts), batch):
            chunk = [prefix + (t or " ") for t in texts[i:i + batch]]
            got = self._ask("embed", {"endpoint": self.cfg.get("embed_endpoint", ""), "model": model, "input": chunk}, timeout)
            if not isinstance(got, list) or len(got) != len(chunk):
                raise ModelError(f"the embeddings model gave {len(got) if isinstance(got, list) else 'no'} vectors for {len(chunk)} lines")
            out.extend(got)
        if not out:
            return np.zeros((0, 0), dtype=np.float32)
        m = np.asarray(out, dtype=np.float32)
        n = np.linalg.norm(m, axis=1, keepdims=True)
        n[n == 0] = 1.0
        return m / n

    def chat(self, model: str, prompt: str, max_tokens: int = 1024, temperature: float = 0.0,
             timeout: float = 120.0, system: Optional[str] = None) -> str:
        text = self._ask("write", {"endpoint": model, "prompt": prompt, "system": system or "", "max_tokens": max_tokens,
                                   "temperature": temperature}, timeout)
        return _THINK.sub("", str(text or "")).strip()

    def first_token_logprobs(self, model: str, prompt: str, top_logprobs: int = 10,
                             timeout: float = 30.0) -> Tuple[str, List[Tuple[str, float]]]:
        """(first token, [(token, logprob), ...]) for an answer of one token."""
        got = self._ask("choose", {"endpoint": model, "prompt": prompt, "top_logprobs": top_logprobs}, timeout)
        tops = [(str(t), float(lp)) for t, lp in (got or [])]
        if not tops:
            raise ModelError("the model gave no answer")
        return tops[0][0], tops

    # The Demiurge keeps the line of requests, so the engine does not look for a free moment itself.
    def server_busy(self, timeout: float = 5.0, model: Optional[str] = None) -> Optional[bool]:
        return None

    def model_status(self) -> Optional[Dict[str, str]]:
        return None
