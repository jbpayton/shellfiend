// Durable state: one SQLite file. Records are kept as JSON rows; the event log is append-only.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { EventRecord } from "./types.ts";

export const DATA_DIR = process.env.SHELLFIEND_DATA_DIR || join(homedir(), ".local", "share", "shellfiend");
for (const sub of ["", "ca", "run", "landing", "exports"]) mkdirSync(join(DATA_DIR, sub), { recursive: true });
chmodSync(DATA_DIR, 0o700);

const dbPath = join(DATA_DIR, "shellfiend.db");
const fresh = !existsSync(dbPath);
export const db = new DatabaseSync(dbPath);
if (fresh) chmodSync(dbPath, 0o600);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (kind, id));
  CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, machine_id TEXT, cell_id TEXT,
    type TEXT NOT NULL, summary TEXT NOT NULL, details TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS events_by_cell ON events (cell_id, seq);
  CREATE TABLE IF NOT EXISTS transcripts (cell_id TEXT NOT NULL, n INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (cell_id, n));
`);

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(5).toString("hex")}`;
}
export function now(): string {
  return new Date().toISOString();
}

const putStatement = db.prepare("INSERT INTO records (kind, id, json) VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET json = excluded.json");
const getStatement = db.prepare("SELECT json FROM records WHERE kind = ? AND id = ?");
const listStatement = db.prepare("SELECT json FROM records WHERE kind = ?");
const deleteStatement = db.prepare("DELETE FROM records WHERE kind = ? AND id = ?");

export function put<T extends object>(kind: string, id: string, value: T): T {
  putStatement.run(kind, id, JSON.stringify(value));
  return value;
}
export function get<T>(kind: string, id: string): T | null {
  const row = getStatement.get(kind, id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as T) : null;
}
export function list<T>(kind: string): T[] {
  return (listStatement.all(kind) as { json: string }[]).map((row) => JSON.parse(row.json) as T);
}
export function remove(kind: string, id: string): void {
  deleteStatement.run(kind, id);
}

// ---- events -----------------------------------------------------------------------------------------------------

type Listener = (event: EventRecord) => void;
const listeners = new Set<Listener>();
export function onEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const insertEvent = db.prepare("INSERT INTO events (time, machine_id, cell_id, type, summary, details) VALUES (?, ?, ?, ?, ?, ?)");

export function emit(type: string, summary: string, where: { machine_id?: string | null; cell_id?: string | null } = {}, details: Record<string, unknown> = {}): EventRecord {
  const time = now();
  const result = insertEvent.run(time, where.machine_id ?? null, where.cell_id ?? null, type, summary, JSON.stringify(details));
  const event: EventRecord = { seq: Number(result.lastInsertRowid), time, machine_id: where.machine_id ?? null, cell_id: where.cell_id ?? null, type, summary, details };
  for (const listener of listeners) {
    try { listener(event); } catch { /* a broken listener must not stop the log */ }
  }
  return event;
}

function rowToEvent(row: any): EventRecord {
  return { seq: row.seq, time: row.time, machine_id: row.machine_id, cell_id: row.cell_id, type: row.type, summary: row.summary, details: JSON.parse(row.details) };
}

export function eventsFor(filter: { cell_id?: string; machine_id?: string; type_prefix?: string; after?: number; limit?: number; search?: string }): EventRecord[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.cell_id) { where.push("cell_id = ?"); args.push(filter.cell_id); }
  if (filter.machine_id) { where.push("machine_id = ?"); args.push(filter.machine_id); }
  if (filter.type_prefix) { where.push("type LIKE ?"); args.push(filter.type_prefix + "%"); }
  if (filter.after) { where.push("seq > ?"); args.push(filter.after); }
  if (filter.search) { where.push("(summary LIKE ? OR details LIKE ?)"); args.push(`%${filter.search}%`, `%${filter.search}%`); }
  const sql = `SELECT * FROM (SELECT * FROM events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`;
  args.push(filter.limit ?? 500);
  return db.prepare(sql).all(...args).map(rowToEvent);
}

// ---- transcripts: what the agent loop said and ran, one row per message --------------------------------------------

const insertTranscript = db.prepare("INSERT OR REPLACE INTO transcripts (cell_id, n, json) VALUES (?, ?, ?)");
export function saveTranscriptEntry(cellId: string, n: number, entry: object): void {
  insertTranscript.run(cellId, n, JSON.stringify(entry));
}
export function transcriptFor(cellId: string): any[] {
  return (db.prepare("SELECT json FROM transcripts WHERE cell_id = ? ORDER BY n").all(cellId) as { json: string }[]).map((row) => JSON.parse(row.json));
}
