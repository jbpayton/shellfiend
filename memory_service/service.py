"""The service for associative memory stores.

The control plane starts this beside itself and speaks to it over a Unix socket that only the control plane's user can
open, so no machine and no workcell can reach it. Each store is one directory under the root. The engine (hermes-sophia)
is used as the library it is: the directory is given to it as its home, so the engine, its settings and its visualizer
find the store the same way they do inside Hermes, with no Hermes here.

What is in one store's directory:
  config.yaml                       the store's settings, under memory.sophia
  plugin-data/sophia/sophia.db      the store itself (SQLite; not kept in Git)
  plugin-data/sophia/images/        images the store keeps
  in-git/                           the store written out as text, which the control plane keeps in Git
"""
import argparse
import base64
import contextvars
import importlib.util
import json
import os
import re
import shutil
import socket
import sqlite3
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

import uvicorn
import yaml
from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

import hermes_sophia
from hermes_sophia.capture import Capture
from hermes_sophia.config import config_schema, load_config
from hermes_sophia.engine import Engine, default_db_path

ROOT = Path(".")
ENGINE_DIRECTORY = Path(hermes_sophia.__file__).resolve().parent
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
                self.engine = Engine.for_home(str(self.home))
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
        raise HTTPException(400, f"{store_id!r} is not the id of a memory store")
    with stores_lock:
        if store_id not in stores:
            stores[store_id] = OpenStore(store_id)
        found = stores[store_id]
    if must_exist and not (found.home / "config.yaml").exists():
        raise HTTPException(404, f"there is no memory store {store_id}")
    return found


# ---- settings ---------------------------------------------------------------------------------------------------------

def read_settings(home: Path) -> Dict[str, Any]:
    try:
        root = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8")) or {}
    except FileNotFoundError:
        root = {}
    return dict(((root.get("memory") or {}).get("sophia") or {}))


def write_settings(home: Path, values: Dict[str, Any]) -> None:
    home.mkdir(parents=True, exist_ok=True)
    text = yaml.safe_dump({"memory": {"sophia": values}}, sort_keys=True, allow_unicode=True, default_flow_style=False)
    (home / "config.yaml").write_text(text, encoding="utf-8")


def fields_of_settings(home: Path) -> List[Dict[str, Any]]:
    """The engine's own list of settings, in the form its visualizer reads (the form Hermes gives it)."""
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
            "when": raw.get("when") if isinstance(raw.get("when"), dict) else None,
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


# ---- the service ------------------------------------------------------------------------------------------------------

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


class Create(BaseModel):
    settings: Dict[str, Any] = {}


class ToolCall(BaseModel):
    name: str
    arguments: Dict[str, Any] = {}


class CaptureRequest(BaseModel):
    session_id: str
    messages: List[Dict[str, Any]]      # each one can say its place in the session, as "seq"
    agent_name: str = ""


class Prefetch(BaseModel):
    query: str
    session_id: str


class Settings(BaseModel):
    values: Dict[str, Any]


@app.get("/health")
def health() -> Dict[str, Any]:
    return {"ok": True, "engine": str(ENGINE_DIRECTORY), "root": str(ROOT)}


@app.post("/stores/{store_id}/create")
def create(store_id: str, body: Create) -> Dict[str, Any]:
    s = store(store_id, must_exist=False)
    if (s.home / "config.yaml").exists():
        raise HTTPException(409, f"the memory store {store_id} exists already")
    write_settings(s.home, body.settings)
    s.open()
    return {"ok": True, "counts": s.open().store.counts()}


@app.get("/stores/{store_id}/status")
def status(store_id: str) -> Dict[str, Any]:
    s = store(store_id)
    with s.gate.together():
        engine = s.open()
        size = sum(p.stat().st_size for p in (s.db, Path(str(s.db) + "-wal")) if p.exists())
        return {**engine.status(), "bytes": size, "consolidation": s.consolidation,
                "user_name": engine.cfg["user_name"], "agent_name": engine.cfg["agent_name"]}


@app.post("/stores/{store_id}/tool")
def tool(store_id: str, body: ToolCall) -> Dict[str, Any]:
    s = store(store_id)
    with s.gate.together():
        return {"result": json.loads(s.open().tools.dispatch(body.name, body.arguments))}


@app.post("/stores/{store_id}/capture")
def capture(store_id: str, body: CaptureRequest) -> Dict[str, Any]:
    s = store(store_id)
    # The engine reads the place of a message in its session from its place in the list. The caller sends only the
    # messages that are new and the ones they depend on, so the places between them are filled with empty messages,
    # which the engine reads and keeps nothing of.
    messages: List[Dict[str, Any]] = []
    for message in body.messages:
        place = message.pop("seq", None)
        if isinstance(place, int) and place > len(messages):
            messages.extend({} for _ in range(place - len(messages)))
        messages.append(message)
    with s.gate.together():
        return {"stored": s.capture_as(body.agent_name).process_messages(body.session_id, messages)}


@app.post("/stores/{store_id}/prefetch")
def prefetch(store_id: str, body: Prefetch) -> Dict[str, Any]:
    s = store(store_id)
    with s.gate.together():
        started = time.perf_counter()
        text = s.open().prefetch(body.query, body.session_id)
        return {"text": text, "seconds": round(time.perf_counter() - started, 3)}


@app.get("/stores/{store_id}/settings")
def settings(store_id: str) -> Dict[str, Any]:
    return {"fields": fields_of_settings(store(store_id).home)}


@app.post("/stores/{store_id}/settings")
def save_settings(store_id: str, body: Settings) -> Dict[str, Any]:
    s = store(store_id)
    with s.gate.alone():                # the engine reads its settings when it opens, so it opens again
        write_settings(s.home, {**read_settings(s.home), **body.values})
        s.close()
        s.open()
    return {"ok": True}


@app.post("/stores/{store_id}/write-as-text")
def write_as_text(store_id: str) -> Dict[str, Any]:
    s = store(store_id)
    marker = s.home / "in-git" / ".written-at"
    changed = last_change_of(s.db)
    if marker.exists() and float(marker.read_text() or 0) >= changed and not s.consolidation["running"]:
        return {"written": False}
    with s.gate.together():
        s.open()
        counts = write_store_as_text(s.db, s.home / "in-git")
    marker.write_text(repr(changed))
    return {"written": True, **counts}


@app.post("/stores/{store_id}/read-from-text")
def read_from_text(store_id: str) -> Dict[str, Any]:
    s = store(store_id)
    if s.consolidation["running"]:
        raise HTTPException(409, "the consolidation pass is running; wait until it ends")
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


@app.post("/stores/{store_id}/consolidate")
def consolidate(store_id: str) -> Dict[str, Any]:
    """Start the engine's consolidation pass (the one Hermes runs each night). It answers at once; the status says when
    the pass ends."""
    s = store(store_id)
    if s.consolidation["running"]:
        raise HTTPException(409, "the consolidation pass is running already")
    from hermes_sophia.sleep import SleepRunner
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

    threading.Thread(target=run, daemon=True, name=f"consolidation-{store_id}").start()
    return {"ok": True}


@app.post("/stores/{store_id}/close")
def close(store_id: str) -> Dict[str, Any]:
    s = store(store_id, must_exist=False)
    with s.gate.alone():
        s.close()
    return {"ok": True}


# ---- the engine's own visualizer ----------------------------------------------------------------------------------------
# Its server part is used as it is. It asks "where is the home"; the answer here is the directory of the store in the path.

_spec = importlib.util.spec_from_file_location("the_visualizer_of_the_engine", ENGINE_DIRECTORY / "dashboard" / "plugin_api.py")
visualizer = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(visualizer)
home_of_this_request: contextvars.ContextVar[str] = contextvars.ContextVar("home_of_this_request")
visualizer._home = lambda: Path(home_of_this_request.get())


async def the_store_in_the_path(store_id: str) -> None:
    home_of_this_request.set(str(store(store_id).home))


# Inside Hermes the consolidation pass is a line in the user's crontab and a process of its own. Here the control plane
# starts it and it runs in this process, so the two questions "when is the next one" and "is it running" get the
# answers that are true here. (The visualizer loads the engine a second time under a name of its own; that copy is
# the one that answers.)
visualizer.O.next_sleep = lambda now=None: {"scheduled": False}
_command_line_of = visualizer.O._proc_cmdline
visualizer.O._proc_cmdline = lambda pid: "sophia sleep" if str(pid) == str(os.getpid()) else _command_line_of(pid)

app.include_router(visualizer.router, prefix="/stores/{store_id}/view", dependencies=[Depends(the_store_in_the_path)])


@app.get("/visualizer/{name}")
def visualizer_file(name: str) -> FileResponse:
    if name not in ("index.js", "style.css"):
        raise HTTPException(404, "no such file")
    return FileResponse(ENGINE_DIRECTORY / "dashboard" / "dist" / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, help="the directory that holds one directory for each store")
    parser.add_argument("--socket", required=True, help="the Unix socket to listen on")
    parser.add_argument("--stop-when-standard-input-closes", action="store_true",
                        help="stop when the process that started this one ends, however it ends")
    given = parser.parse_args()
    if given.stop_when_standard_input_closes:
        def stop_with_the_control_plane() -> None:
            sys.stdin.buffer.read()
            os._exit(0)
        threading.Thread(target=stop_with_the_control_plane, daemon=True).start()
    ROOT = Path(given.root).resolve()
    ROOT.mkdir(parents=True, exist_ok=True)
    os.umask(0o077)
    # The socket is made here and not by the web server, which would let every user of this computer open it.
    Path(given.socket).unlink(missing_ok=True)
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.bind(given.socket)
    os.chmod(given.socket, 0o600)
    uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False)).run(sockets=[listener])
