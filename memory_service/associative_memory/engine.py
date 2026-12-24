"""The engine of one associative memory store."""
from __future__ import annotations

import json
import logging
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from . import text as T
from .capture import Capture
from .config import ROLES, load_config
from .decider import Decider
from .models_of_the_demiurge import ModelsOfTheDemiurge
from .recall import Recall
from .store import Store
from .tools import Tools

logger = logging.getLogger(__name__)


def default_db_path(hermes_home: str) -> Path:
    return Path(hermes_home) / "plugin-data" / "sophia" / "sophia.db"


class Engine:
    def __init__(self, cfg: Dict[str, Any], db_path: str | Path, client: ModelsOfTheDemiurge):
        self.cfg = cfg
        self.store = Store(db_path)
        self.clients = {role: client for role in ROLES}     # one client: the Demiurge sends each call to its endpoint
        cal = self.store.get_meta("calibration", {}) or {}
        self.decider = Decider(self.clients["decider"], cfg["decider_model"], permutations=1,
                               timeout=cfg["decider_timeout"], temperatures=cal.get("temperatures"),
                               log=self._log_decision)
        self.capture = Capture(self)
        self.recall = Recall(self)
        self.tools = Tools(self)
        self.last_injection: Dict[str, str] = {}
        self.last_injection_shingles: Dict[str, set] = {}
        self.last_injection_text: Dict[str, str] = {}
        self.last_prefetch: Dict[str, Dict[str, Any]] = {}
        self._degraded: Dict[str, Any] = dict(self.store.get_meta("degraded", {}) or {})     # so that a call that works clears it
        self.now_override: Optional[float] = None       # replaying another date (benchmarks); None = the clock

    @classmethod
    def for_home(cls, home: str, ask) -> "Engine":
        """The engine of the store in the directory ``home``. ``ask`` sends a model call to the Demiurge."""
        cfg = load_config(home)
        return cls(cfg, default_db_path(home), ModelsOfTheDemiurge(ask, cfg))

    def now(self) -> float:
        return self.now_override or time.time()

    def morning_note(self, now: Optional[float] = None, within_h: float = 36) -> str:
        """What the last night did, in a line, for the first sessions after it: so a quiet morning or 200 new facts
        aren't a surprise. Empty when no night has run lately."""
        last = self.store.get_meta("last_sleep") or {}
        fin = last.get("finished")
        if not fin or (now or time.time()) - fin > within_h * 3600:
            return ""
        when = time.strftime("%Y-%m-%d %H:%M", time.localtime(fin))
        st, status = last.get("stats") or {}, str(last.get("status") or "")
        if status.startswith("yielded"):
            return (f"Last memory night ({when}) was deferred: {status.split(':', 1)[-1].strip()}. It picks up where it "
                    "left off at the next run.")
        got = [f"{st.get('relate', {}).get('new_facts', 0)} new facts",
               f"{st.get('tasks', {}).get('tasks', 0)} task cards",
               f"{st.get('integrate', {}).get('superseded', 0)} facts marked as changed"]
        head = "complete" if status == "complete" else status
        return (f"Last memory night ({when}): {head} — {', '.join(got)}. The Memory page lists what it changed; "
                "anything marked undoable can be reverted there.")

    # ---------------------------------------------------------------- models
    def embed(self, texts: Sequence[str], kind: str = "document"):
        cap = self.cfg["embed_max_chars"]             # the vector only; the stored text is never cut
        return self.clients["embed"].embed([(t or "")[:cap] for t in texts], self.cfg["embed_model"], kind,
                                           self.cfg["embed_timeout"])

    def _log_decision(self, rec: Dict[str, Any]) -> None:
        self.store.x("""INSERT OR IGNORE INTO decisions(id,ts,model,type,state_sha,instructions,options,probabilities,raw,flip)
                        VALUES(?,?,?,?,?,?,?,?,?,?)""",
                     (rec["id"], rec["ts"], rec["model"], rec["type"], rec["state_sha"], rec["instructions"],
                      json.dumps(rec["options"]), json.dumps(rec["probabilities"]), json.dumps(rec["raw"]), rec["flip"]))

    # -------------------------------------------------------------- degraded
    def set_degraded(self, name: str, why: str) -> None:
        first = name not in self._degraded
        self._degraded[name] = {"since": self._degraded.get(name, {}).get("since", time.time()), "why": why[:300]}
        if first:
            logger.warning("memory store degraded: %s (%s)", name, why[:200])
            self.store.set_meta("degraded", self._degraded)

    def clear_degraded(self, name: str) -> None:
        if name in self._degraded:
            self._degraded.pop(name)
            self.store.set_meta("degraded", self._degraded)

    # ----------------------------------------------------------------- awake
    def note_injection(self, session_id: str, inj_id: str, items: List[Dict[str, Any]]) -> None:
        self.last_injection[session_id] = inj_id
        sh = set()
        for it in items:
            sh |= T.shingles(it.get("text", ""))
        self.last_injection_shingles[session_id] = sh

    def prefetch(self, query: str, session_id: str, with_info: bool = False):
        text, info = self.recall.prefetch(query, session_id)
        self.last_prefetch[session_id] = info
        self.last_injection_text[session_id] = text
        return (text, info) if with_info else text

    def capture_turn(self, session_id: str, user: str, assistant: str,
                     messages: Optional[Sequence[Dict[str, Any]]] = None, agent_context: str = "primary") -> Dict[str, int]:
        msgs = list(messages) if messages else [{"role": "user", "content": user}, {"role": "assistant", "content": assistant}]
        stats = self.capture.process_messages(session_id, msgs, agent_context=agent_context,
                                              ground=session_id in self.last_injection_text)
        inj = self.last_injection.pop(session_id, None)
        if inj:
            self.store.x("UPDATE injections SET response_text=? WHERE id=?", (T.redact(assistant or "")[0][:8000], inj))
        self.last_injection_shingles.pop(session_id, None)
        self.last_injection_text.pop(session_id, None)
        return stats

    def mark_compacted(self, session_id: str, messages: Sequence[Dict[str, Any]]) -> int:
        """Windows of messages that compression is about to drop become retrievable in their own session."""
        from .capture import message_hash
        refs = [f"hermes:{session_id}:{message_hash(session_id, m)[:12]}" for m in messages]
        for i in range(0, len(refs), 400):
            part = refs[i:i + 400]
            self.store.x(f"""UPDATE windows SET flags=trim(flags||' compacted') WHERE ref IN ({','.join('?' * len(part))})
                            AND flags NOT LIKE '%compacted%'""", part)
        return len(refs)

    # ---------------------------------------------------------------- status
    def status(self) -> Dict[str, Any]:
        s = self.store
        return {"db": str(s.path), "counts": s.counts(),
                "short_term_windows": int(s.one("SELECT COUNT(*) AS n FROM windows WHERE said > ?",
                                                (s.get_meta("last_sleep_ts", 0) or 0,))["n"]),
                "missing_vectors": int(s.one("""SELECT COUNT(*) AS n FROM windows w WHERE NOT EXISTS (SELECT 1 FROM vectors v
                                               WHERE v.kind='window' AND v.item_id=w.id AND v.model=?)""",
                                             (self.cfg["embed_model"],))["n"]),
                "last_sleep": s.get_meta("last_sleep", None), "degraded": s.get_meta("degraded", {}) or {},
                "calibration": s.get_meta("calibration", None),
                "models": {role: {"model": self.cfg[f"{role}_model"]} for role in ROLES}}

    def close(self) -> None:
        self.store.close()
