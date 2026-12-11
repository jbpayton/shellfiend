"""What the view of one store asks for: the overview, the graph, the pages, the recall log, and the changes that the
user makes there. Reads go through ``observe`` on short read-only connections. Each change goes through a method of
``Store`` that writes it to the journal with its reason and a way back."""
from __future__ import annotations

from pathlib import Path
from typing import Any, Callable, Dict, List, Optional
from urllib.parse import unquote

from . import observe as O
from .config import load_config
from .engine import default_db_path
from .store import Store


class Refused(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def _number(query: Dict[str, str], name: str, default: int, most: int) -> int:
    try:
        return max(1, min(int(float(query.get(name, default))), most))
    except (TypeError, ValueError):
        return default


def _change(path: Path, work: Callable[[Store], Any]) -> Any:
    store = Store(path)
    try:
        return work(store), store.last_journal_id
    finally:
        store.close()


def answer(home: str, method: str, route: str, query: Dict[str, str], body: Dict[str, Any]) -> Any:
    """The answer to one request of the view for the store in ``home``. ``route`` is the path after ``view/``."""
    cfg, path = load_config(home), default_db_path(home)
    if not path.exists():
        raise Refused(404, "this store has nothing in it")
    part, _, rest = route.strip("/").partition("/")
    rest = unquote(rest)
    if method == "GET":
        if part == "now":
            return O.now_state(path, cfg)
        if part == "overview":
            return {**O.overview(path, cfg), "user": cfg.get("user_name"), "agent": cfg.get("agent_name")}
        if part == "queue":
            return O.queue(path, cfg, plans=_number(query, "plans", 12, 200))
        if part == "journal":
            return O.journal(path, query.get("night") or None, _number(query, "limit", 200, 1000))
        if part == "graph":
            return O.graph(path, cfg)
        if part == "entities":
            return O.entities(path, cfg, query.get("q", ""))
        if part == "entity" and rest:
            found = O.entity(path, cfg, rest)
            if found is None:
                raise Refused(404, f"there is no page {rest!r}")
            return found
        if part == "pictures":
            return O.pictures(path)
        if part == "recall" and not rest:
            before = query.get("before")
            return O.recall_list(path, cfg, _number(query, "limit", 60, 500), float(before) if before else None)
        if part == "recall":
            found = O.recall_detail(path, cfg, rest)
            if found is None:
                raise Refused(404, "there is no such recall")
            return found
    if method == "POST":
        reason = str(body.get("reason") or "")
        if part == "undo":
            what, _ = _change(path, lambda s: s.undo_journal(int(body.get("journal_id") or 0), by="the user"))
            if not what:
                raise Refused(409, "there is nothing to undo, or it was undone before")
            return {"ok": True, "undone": what}
        if part == "plan":
            if body.get("outcome") not in ("happened", "didnt"):
                raise Refused(400, "outcome must be 'happened' or 'didnt'")
            changed, journal = _change(path, lambda s: s.resolve_plan(str(body.get("fact_id") or ""), body["outcome"], reason, by="the user"))
            return {"ok": changed, "journal_id": journal if changed else None}
        if part == "review":
            item = str(body.get("item") or "")
            if ":" not in item:
                raise Refused(400, "item must look like 'j:<id>' or 'f:<id>'")
            _, journal = _change(path, lambda s: s.mark_reviewed(item, str(body.get("note") or ""), by="the user"))
            return {"ok": True, "journal_id": journal}
        if part == "correct":
            if not reason.strip():
                raise Refused(400, "give a reason for the correction")
            action, to = body.get("action"), str(body.get("to") or "").strip()
            ids: List[str] = O.window_ref(path, body["window_id"]) if body.get("window_id") else []
            if action == "relabel":
                if not ids or not to:
                    raise Refused(400, "relabel needs window_id and to")
                work = lambda s: s.relabel_speaker(ids, to, reason, by="the user")
            elif action == "drop":
                if not ids:
                    raise Refused(400, "drop needs window_id")
                work = lambda s: s.drop_windows(ids, reason, by="the user")
            elif action == "retract":
                if not body.get("fact_id"):
                    raise Refused(400, "retract needs fact_id")
                work = lambda s: int(s.retract_fact(body["fact_id"], reason, by="the user"))
            else:
                raise Refused(400, "action must be relabel, drop or retract")
            n, journal = _change(path, work)
            return {"ok": bool(n), "changed": n, "journal_id": journal if n else None}
    raise Refused(404, "the view has no such part")
