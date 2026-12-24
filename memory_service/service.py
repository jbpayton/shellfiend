"""The part of the Demiurge that runs the associative memory stores.

The engine of these stores is Python (the package ``associative_memory`` beside this file), so the Demiurge starts
this program as a child of itself and the two speak over its standard input and output: one line of JSON for each
request and each answer. It has no port and no socket, so nothing but the Demiurge can reach it. The engine has no
model server of its own. A call to a model goes back to the Demiurge over the same two pipes, and the Demiurge sends
it to a model endpoint that the user configured.

  from the Demiurge:  {"id": 7, "do": "status", "store": "ms_…", …}      answered with  {"id": 7, "ok": …}
                                                                           or with        {"id": 7, "error": "…", "status": 404}
  to the Demiurge:    {"ask": 3, "kind": "embed" | "write" | "choose" | "health", "store": "ms_…", …}
                                                                           answered with  {"answer": 3, "ok": …} or {"answer": 3, "error": "…"}

Each store is one directory under the root:
  settings.json                     the store's settings
  plugin-data/sophia/sophia.db      the store itself (SQLite; not kept in Git)
  plugin-data/sophia/images/        images the store keeps
  in-git/                           the store written out as text, which the control plane keeps in Git
"""
import argparse
import base64
import itertools
import json
import os
import re
import shutil
import sqlite3
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))
from associative_memory import observe, view                                      # noqa: E402
from associative_memory.capture import Capture                                    # noqa: E402
from associative_memory.config import config_schema, load_config, read_settings, write_settings   # noqa: E402
from associative_memory.engine import Engine, default_db_path                     # noqa: E402
from associative_memory.models_of_the_demiurge import ModelError                  # noqa: E402
from associative_memory.view import Refused                                       # noqa: E402

ROOT = Path(".")
ROWS_IN_ONE_FILE = 500          # a change to one row rewrites one small file, so Git keeps little for each change
STORE_ID = re.compile(r"^ms_[a-z0-9]{6,40}$")


# ---- one store, opened once and used by many callers ------------------------------------------------------------------

class ManyReadersOrOneWriter:
    """Calls on a store run together. Putting the store back to an earlier state runs alone."""

    def __init__(self):
        self._condition = threading.Condition()
        self._users = 0
        self._alone = False

    @contextmanager
    def together(self):
        with self._condition:
            while self._alone:
                self._condition.wait()
            self._users += 1
        try:
            yield
        finally:
            with self._condition:
                self._users -= 1
                self._condition.notify_all()

    @contextmanager
    def alone(self):
        with self._condition:
            while self._alone:
                self._condition.wait()
            self._alone = True
            while self._users:
                self._condition.wait()
        try:
            yield
        finally:
            with self._condition:
                self._alone = False
                self._condition.notify_all()


class EngineUnderAnotherAgentName:
    """The same engine and the same store, with the lines of the agent labelled with the name of one workcell."""

    def __init__(self, engine: Engine, agent_name: str):
        self._engine = engine
        self.cfg = dict(engine.cfg, agent_name=agent_name)

    def __getattr__(self, name: str):
        return getattr(self._engine, name)


class OpenStore:
    def __init__(self, store_id: str):
        self.id = store_id
        self.home = ROOT / store_id
        self.gate = ManyReadersOrOneWriter()
        self.opening = threading.Lock()
        self.engine: Optional[Engine] = None
        self.captures: Dict[str, Capture] = {}
        self.consolidation: Dict[str, Any] = {"running": False, "last": None}

    @property
    def db(self) -> Path:
        return default_db_path(str(self.home))

    def open(self) -> Engine:
        with self.opening:
            if self.engine is None:
                self.db.parent.mkdir(parents=True, exist_ok=True)
                self.engine = Engine.for_home(str(self.home), lambda kind, payload, timeout: ask_the_demiurge(kind, {**payload, "store": self.id}, timeout))
            return self.engine

    def close(self) -> None:
        with self.opening:
            if self.engine is not None:
                self.engine.close()
            self.engine, self.captures = None, {}

    def capture_as(self, agent_name: str) -> Capture:
        engine = self.open()
        if not agent_name or agent_name == engine.cfg["agent_name"]:
            return engine.capture
        if agent_name not in self.captures:
            self.captures[agent_name] = Capture(EngineUnderAnotherAgentName(engine, agent_name))
        return self.captures[agent_name]


stores: Dict[str, OpenStore] = {}
stores_lock = threading.Lock()


def store(store_id: str, must_exist: bool = True) -> OpenStore:
    if not STORE_ID.match(store_id):
        raise Refused(400, f"{store_id!r} is not the id of a memory store")
    with stores_lock:
        if store_id not in stores:
            stores[store_id] = OpenStore(store_id)
        found = stores[store_id]
    if must_exist and not exists(found.home):
        raise Refused(404, f"there is no memory store {store_id}")
    return found


# ---- settings ---------------------------------------------------------------------------------------------------------

def exists(home: Path) -> bool:
    return (home / "settings.json").exists() or (home / "config.yaml").exists()


def fields_of_settings(home: Path) -> List[Dict[str, Any]]:
    """The engine's list of settings, in the form that the Settings view reads."""
    fields = []
    for raw in config_schema(load_config(str(home))):
        choices = raw.get("choices") or raw.get("options") or []
        default = raw.get("default", "")
        hint = str(raw.get("kind") or raw.get("type") or "").lower()
        kind = ("secret" if raw.get("secret") else "select" if choices
                else "boolean" if hint in ("bool", "boolean") or isinstance(default, bool)
                else "integer" if hint in ("int", "integer") or isinstance(default, int)
                else "number" if hint in ("float", "number") or isinstance(default, float) else "text")
        value: Any = "" if kind == "secret" else bool(default) if kind == "boolean" else str(default)
        fields.append({
            "key": raw["key"], "label": str(raw.get("label") or raw["key"]), "kind": kind, "value": value, "default": default,
            "description": str(raw.get("description") or ""), "placeholder": str(raw.get("placeholder") or ""),
            "required": bool(raw.get("required", False)), "url": str(raw.get("url") or ""),
            "options": [{"value": str(c), "label": str(c), "description": ""} for c in choices],
            "when": raw.get("when") if isinstance(raw.get("when"), dict) else None, "endpoints": raw.get("endpoints"),
            "minimum": raw.get("minimum"), "maximum": raw.get("maximum"), "step": raw.get("step"),
        })
    return fields


# ---- the store as text, for Git -----------------------------------------------------------------------------------------

def _cell(value: Any) -> Any:
    return {"$bytes": base64.b64encode(value).decode("ascii")} if isinstance(value, (bytes, memoryview)) else value


def _value(cell: Any) -> Any:
    return base64.b64decode(cell["$bytes"]) if isinstance(cell, dict) and "$bytes" in cell else cell


def write_store_as_text(db: Path, out: Path) -> Dict[str, int]:
    """Write every row of the store into small text files. The same store gives the same files, so Git keeps only
    what changed. The derived tables of the full-text index are left out; reading the text back builds them again."""
    work = out.with_name(out.name + ".new")
    shutil.rmtree(work, ignore_errors=True)
    (work / "tables").mkdir(parents=True)
    connection = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        connection.execute("BEGIN")         # one view of the store for all the tables
        objects = connection.execute("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").fetchall()
        virtual = [name for kind, name, _, sql in objects if kind == "table" and sql.upper().startswith("CREATE VIRTUAL")]
        derived = lambda name: any(name.startswith(v + "_") for v in virtual)
        schema = [sql.strip() + ";" for kind, name, table, sql in objects if not derived(name) and not derived(table) and not name.startswith("sqlite_")]
        (work / "schema.sql").write_text("\n".join(schema) + "\n", encoding="utf-8")
        tables = [name for kind, name, _, _ in objects if kind == "table" and not derived(name)]
        rows_written = 0
        for table in tables:
            columns = [row[1] for row in connection.execute(f'PRAGMA table_xinfo("{table}")') if not row[6]]
            directory = work / "tables" / table
            directory.mkdir()
            (directory / "columns.json").write_text(json.dumps(columns) + "\n", encoding="utf-8")
            select = f'SELECT rowid, {", ".join(chr(34) + c + chr(34) for c in columns)} FROM "{table}" ORDER BY rowid'
            handle, part = None, -1
            for row in connection.execute(select):
                if row[0] // ROWS_IN_ONE_FILE != part:
                    if handle:
                        handle.close()
                    part = row[0] // ROWS_IN_ONE_FILE
                    handle = open(directory / f"{part:08d}.jsonl", "w", encoding="utf-8")
                handle.write(json.dumps([_cell(v) for v in row], ensure_ascii=False, separators=(",", ":")) + "\n")
                rows_written += 1
            if handle:
                handle.close()
    finally:
        connection.close()
    shutil.rmtree(out, ignore_errors=True)
    work.rename(out)
    return {"tables": len(tables), "rows": rows_written}


def read_store_from_text(source: Path, db: Path) -> Dict[str, int]:
    """Build a store file from the text. The result holds the same rows, with the same row numbers."""
    db.parent.mkdir(parents=True, exist_ok=True)
    for leftover in (db, Path(str(db) + "-wal"), Path(str(db) + "-shm")):
        leftover.unlink(missing_ok=True)
    connection = sqlite3.connect(db)
    rows_read = 0
    try:
        connection.executescript((source / "schema.sql").read_text(encoding="utf-8"))
        tables = sorted(p.name for p in (source / "tables").iterdir() if p.is_dir())
        for table in [t for t in tables if t != "sqlite_sequence"] + [t for t in tables if t == "sqlite_sequence"]:
            directory = source / "tables" / table
            columns = json.loads((directory / "columns.json").read_text(encoding="utf-8"))
            if table == "sqlite_sequence":
                connection.execute("DELETE FROM sqlite_sequence")
            # Where a column is the row number under another name, the row number comes with that column.
            keys = [row for row in connection.execute(f'PRAGMA table_xinfo("{table}")') if row[5]]
            own_number = len(keys) == 1 and str(keys[0][2]).upper() == "INTEGER"
            named = columns if own_number else ["rowid"] + columns
            insert = (f'INSERT INTO "{table}"({", ".join(chr(34) + c + chr(34) for c in named)}) '
                      f'VALUES({", ".join("?" * len(named))})')
            for part in sorted(directory.glob("*.jsonl")):
                with open(part, encoding="utf-8") as handle:
                    batch = [[_value(v) for v in json.loads(line)][1 if own_number else 0:] for line in handle if line.strip()]
                connection.executemany(insert, batch)
                rows_read += len(batch)
        connection.commit()
        connection.execute("PRAGMA journal_mode=WAL")
    finally:
        connection.close()
    return {"tables": len(tables), "rows": rows_read}


def last_change_of(db: Path) -> float:
    return max((p.stat().st_mtime for p in (db, Path(str(db) + "-wal")) if p.exists()), default=0.0)


# ---- the two pipes ------------------------------------------------------------------------------------------------------

to_the_demiurge = sys.stdout.buffer
write_lock = threading.Lock()
asked: Dict[int, Dict[str, Any]] = {}
numbers = itertools.count(1)


def send(message: Dict[str, Any]) -> None:
    line = (json.dumps(message, ensure_ascii=False, separators=(",", ":"), default=str) + "\n").encode("utf-8")
    with write_lock:
        to_the_demiurge.write(line)
        to_the_demiurge.flush()


def ask_the_demiurge(kind: str, payload: Dict[str, Any], timeout: float) -> Any:
    """One call to a model, or one question about the models. The Demiurge keeps the line of requests to each
    endpoint, so the wait for a turn in that line is not part of the time limit of the call: the Demiurge ends a call
    that is too long, and the limit here is only for a Demiurge that does not answer at all."""
    number = next(numbers)
    waits = {"done": threading.Event(), "answer": None}
    asked[number] = waits
    send({"ask": number, "kind": kind, "timeout": timeout, **payload})
    if not waits["done"].wait(timeout + 3600):
        asked.pop(number, None)
        raise ModelError("the Demiurge did not answer the call to the model")
    answer = waits["answer"] or {}
    if "error" in answer:
        raise ModelError(str(answer["error"]))
    return answer.get("ok")


# ---- what the Demiurge asks for -------------------------------------------------------------------------------------------

def do_health(_: Dict[str, Any]) -> Dict[str, Any]:
    return {"ok": True, "root": str(ROOT)}


def do_create(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"], must_exist=False)
    if exists(s.home):
        raise Refused(409, f"the memory store {s.id} exists already")
    write_settings(s.home, dict(r.get("settings") or {}))
    return {"ok": True, "counts": s.open().store.counts()}


def do_status(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"])
    with s.gate.together():
        engine = s.open()
        size = sum(p.stat().st_size for p in (s.db, Path(str(s.db) + "-wal")) if p.exists())
        about = engine.status()
        if not s.consolidation.get("last") and about.get("last_sleep"):     # a pass from before this process started
            before = about["last_sleep"]
            s.consolidation = {**s.consolidation, "last": {"status": before.get("status"), "night": before.get("night_id"), "ended": before.get("finished")}}
        return {**about, "bytes": size, "consolidation": s.consolidation,
                "user_name": engine.cfg["user_name"], "agent_name": engine.cfg["agent_name"]}


def who_it_is_from(r: Dict[str, Any]) -> Dict[str, str]:
    return {"source": str(r.get("source") or ""), "source_from": str(r.get("source_from") or "")}


def do_tool(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"])
    with s.gate.together():
        return {"result": json.loads(s.open().tools.dispatch(str(r.get("name") or ""), dict(r.get("arguments") or {}), **who_it_is_from(r)))}


def do_capture(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"])
    # The engine reads the place of a message in its session from its place in the list. The caller sends only the
    # messages that are new and the ones they depend on, so the places between them are filled with empty messages,
    # which the engine reads and keeps nothing of.
    messages: List[Dict[str, Any]] = []
    for message in r.get("messages") or []:
        place = message.pop("seq", None)
        if isinstance(place, int) and place > len(messages):
            messages.extend({} for _ in range(place - len(messages)))
        messages.append(message)
    with s.gate.together():
        return {"stored": s.capture_as(str(r.get("agent_name") or "")).process_messages(str(r["session_id"]), messages)}


def do_keep_picture(r: Dict[str, Any]) -> Dict[str, Any]:
    """Keep a picture that an agent looked at, with what the model said about it."""
    s = store(r["store"])
    with s.gate.together():
        return {"kept": s.capture_as(str(r.get("agent_name") or "")).keep_picture(
            base64.b64decode(str(r.get("data") or "")), str(r.get("name") or "picture"), str(r.get("mime") or ""),
            str(r.get("description") or ""), asked=str(r.get("asked") or ""), looked_by=str(r.get("looked_by") or ""),
            session_id=str(r.get("session_id") or ""), **who_it_is_from(r))}


def do_prefetch(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"])
    with s.gate.together():
        started = time.perf_counter()
        text, info = s.open().prefetch(str(r.get("query") or ""), str(r["session_id"]), True)
        return {"text": text, "from_outside": info.get("outside") or [], "seconds": round(time.perf_counter() - started, 3)}


def do_settings(r: Dict[str, Any]) -> Dict[str, Any]:
    return {"fields": fields_of_settings(store(r["store"]).home)}


def do_save_settings(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"])
    with s.gate.alone():                # the engine reads its settings when it opens, so it opens again
        write_settings(s.home, {**read_settings(s.home), **dict(r.get("values") or {})})
        s.close()
        s.open()
    return {"ok": True}


def do_write_as_text(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"])
    marker = s.home / "in-git" / ".written-at"
    changed = last_change_of(s.db)
    if marker.exists() and float(marker.read_text() or 0) >= changed and not s.consolidation["running"]:
        return {"written": False}
    with s.gate.together():
        s.open()
        counts = write_store_as_text(s.db, s.home / "in-git")
    marker.write_text(repr(changed))
    return {"written": True, **counts}


def do_read_from_text(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"])
    if s.consolidation["running"]:
        raise Refused(409, "the consolidation pass is running; wait until it ends")
    with s.gate.alone():
        s.close()
        building = s.db.with_name(s.db.name + ".building")
        counts = read_store_from_text(s.home / "in-git", building)
        for old in (s.db, Path(str(s.db) + "-wal"), Path(str(s.db) + "-shm")):
            old.unlink(missing_ok=True)
        building.rename(s.db)
        for leftover in (Path(str(building) + "-wal"), Path(str(building) + "-shm")):
            leftover.unlink(missing_ok=True)
        s.open()
        (s.home / "in-git" / ".written-at").write_text(repr(last_change_of(s.db)))
    return {"ok": True, **counts}


def do_consolidate(r: Dict[str, Any]) -> Dict[str, Any]:
    """Start the consolidation pass. It answers at once; the status says when the pass ends."""
    s = store(r["store"])
    if s.consolidation["running"]:
        raise Refused(409, "the consolidation pass is running already")
    from associative_memory.sleep import SleepRunner
    engine = s.open()
    lines: List[str] = []
    s.consolidation = {"running": True, "started": time.time(), "last": s.consolidation.get("last")}

    def run() -> None:
        outcome: Dict[str, Any]
        try:
            with s.gate.together():
                out = SleepRunner(engine, log=lambda line: lines.append(str(line))).run()
            outcome = {"status": out.get("status"), "night": out.get("night")}
        except Exception as error:      # the pass must never take the service down with it
            outcome = {"status": f"failed: {type(error).__name__}: {error}"}
        s.consolidation = {"running": False, "last": {**outcome, "ended": time.time(), "log": lines[-40:]}}

    threading.Thread(target=run, daemon=True, name=f"consolidation-{s.id}").start()
    return {"ok": True}


def do_close(r: Dict[str, Any]) -> Dict[str, Any]:
    s = store(r["store"], must_exist=False)
    with s.gate.alone():
        s.close()
    return {"ok": True}


def do_view(r: Dict[str, Any]) -> Any:
    """One request of the view of a store. The Demiurge says when it starts the next consolidation pass by itself."""
    s = store(r["store"])
    observe.of_this_request.sleeps_at = str(r.get("sleeps_at") or "")
    observe.of_this_request.health = lambda: ask_the_demiurge("health", {"store": s.id}, 10)
    return view.answer(str(s.home), str(r.get("method") or "GET"), str(r.get("route") or ""),
                       dict(r.get("query") or {}), dict(r.get("body") or {}))


WORK = {name[3:]: function for name, function in list(globals().items()) if name.startswith("do_") and callable(function)}


def serve(request: Dict[str, Any]) -> None:
    number = request.get("id")
    try:
        work = WORK.get(str(request.get("do")))
        if not work:
            raise Refused(404, f"the memory service does not know {request.get('do')!r}")
        send({"id": number, "ok": work(request)})
    except Refused as refusal:
        send({"id": number, "error": refusal.detail, "status": refusal.status})
    except Exception as error:          # one request that fails must not stop the others
        send({"id": number, "error": f"{type(error).__name__}: {error}"[:600], "status": 500})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, help="the directory that holds one directory for each store")
    given = parser.parse_args()
    ROOT = Path(given.root).resolve()
    ROOT.mkdir(parents=True, exist_ok=True)
    os.umask(0o077)
    sys.stdout = sys.stderr             # a print of the engine goes to the log of the Demiurge, not into the answers
    workers = ThreadPoolExecutor(max_workers=32, thread_name_prefix="request")
    send({"ready": True})
    for raw in sys.stdin.buffer:        # the pipe closes when the Demiurge ends, however it ends, and this ends with it
        try:
            message = json.loads(raw)
        except ValueError:
            continue
        if "answer" in message:
            waits = asked.pop(message["answer"], None)
            if waits:
                waits["answer"] = message
                waits["done"].set()
        else:
            workers.submit(serve, message)
    os._exit(0)
