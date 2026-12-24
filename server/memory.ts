// Durable memory: notes that workcells and the user leave for later workcells. It is a git repository in the data
// directory, held by the control plane. A workcell writes without asking; what keeps that safe is not a gate but
// the history: every change is a commit that names who made it, and any change can be undone. No machine can reach
// the repository, so no agent can rewrite what it or another agent wrote before.
//
// Memory is not one pool. A scope is a directory: one per repository, one that only the user writes ("user"), and
// named ones. Each workcell has a list of scopes it reads and a list it may write.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DATA_DIR, emit, list, remove } from "./store.ts";
import { announceChange } from "./registry.ts";
import { keepTheSourceOf } from "./a_workcell_that_read_untrusted_data.ts";
import type { Cell } from "./types.ts";

const MEMORY_DIR = join(DATA_DIR, "memory");
export const USER_SCOPE = "user";
/** Where a workcell with no repository writes, so that such workcells do not write into the user's own notes. */
export const GENERAL_SCOPE = "general";
const MAX_NOTE_CHARACTERS = 4000;
const MAX_NOTES_PER_SCOPE = 300;

export interface MemoryNote { scope: string; name: string; text: string; written_by: string; updated_at: string }
export interface MemoryChange {
  commit: string; time: string; by: string; cell_id: string | null; summary: string;
  notes: { scope: string; name: string; change: "added" | "changed" | "removed" }[];
  /** The change this one took back, and the change that took this one back, if any. */
  undoes: string | null; undone_by: string | null;
}
export type Writer = Cell | "user";

let repositoryExists = false;
/** The repository is created the first time anything touches it. */
function ensureRepository(): void {
  if (repositoryExists) return;
  repositoryExists = true;
  if (existsSync(join(MEMORY_DIR, ".git"))) return;
  mkdirSync(MEMORY_DIR, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", MEMORY_DIR]);
  git(["commit", "-q", "--allow-empty", "-m", "Memory starts here"]);
}

function git(args: string[], author?: Writer): string {
  ensureRepository();
  const name = !author ? "the Demiurge" : author === "user" ? "the user" : `agent ${author.name}`;
  const email = !author ? "control-plane@shellfiend.invalid" : author === "user" ? "user@shellfiend.invalid" : `${author.id}@workcell.shellfiend.invalid`;
  return execFileSync("git", ["-C", MEMORY_DIR, "-c", "commit.gpgsign=false", "-c", "core.quotepath=false", ...args], {
    encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH ?? "", HOME: MEMORY_DIR, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: "Shellfiend", GIT_COMMITTER_EMAIL: "control-plane@shellfiend.invalid" },
  });
}

// ---- scopes -----------------------------------------------------------------------------------------------------------

export const scopeOfRepository = (repoPath: string): string => `repo:${repoPath}`;

/** What a new workcell reads and writes unless the spawn says otherwise. */
export function defaultMemory(repoPath?: string | null): Cell["memory"] {
  return repoPath ? { reads: [scopeOfRepository(repoPath), USER_SCOPE], writes: [scopeOfRepository(repoPath)] } : { reads: [GENERAL_SCOPE, USER_SCOPE], writes: [GENERAL_SCOPE] };
}

export function checkScope(scope: unknown): string {
  const text = String(scope ?? "");
  if (text === USER_SCOPE || /^repo:\/[^\0\n]{1,400}$/.test(text) || /^[a-z0-9][a-z0-9-]{0,39}$/.test(text)) return text;
  throw new Error(`"${text.slice(0, 80)}" is not a memory scope. A scope is "user", "repo:<path of a repository>", or a short name in lower-case letters, digits and dashes.`);
}

/** In words, for sentences shown to the user and to agents. */
export function scopeInWords(scope: string): string {
  return scope === USER_SCOPE ? "the user's own notes" : scope.startsWith("repo:") ? `the notes of the repository ${basename(scope.slice(5))}` : `the notes named "${scope}"`;
}

function directoryOf(scope: string): string {
  if (scope === USER_SCOPE) return "user";
  if (scope.startsWith("repo:")) {
    const path = scope.slice(5);
    return `repositories/${basename(path).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "repository"}-${createHash("sha256").update(path).digest("hex").slice(0, 8)}`;
  }
  return `named/${scope}`;
}

/** Directory in the memory repository to scope name, read from the marker file each scope directory carries. */
function scopesByDirectory(): Map<string, string> {
  const found = new Map<string, string>();
  const look = (directory: string) => { const marker = join(MEMORY_DIR, directory, ".scope"); if (existsSync(marker)) found.set(directory, readFileSync(marker, "utf8").trim()); };
  look("user");
  for (const group of ["repositories", "named"]) {
    if (existsSync(join(MEMORY_DIR, group))) for (const entry of readdirSync(join(MEMORY_DIR, group))) look(`${group}/${entry}`);
  }
  return found;
}

function noteFilesOf(scope: string): string[] {
  const directory = join(MEMORY_DIR, directoryOf(scope));
  return existsSync(directory) ? readdirSync(directory).filter((file) => file.endsWith(".md")).sort() : [];
}

export function listScopes(): { scope: string; in_words: string; notes: number }[] {
  return [...new Set([USER_SCOPE, ...scopesByDirectory().values()])].map((scope) => ({ scope, in_words: scopeInWords(scope), notes: noteFilesOf(scope).length }))
    .sort((a, b) => a.scope.localeCompare(b.scope));
}

// ---- start-up ---------------------------------------------------------------------------------------------------------

/** At start-up: carry over notes kept by the earlier design (records that waited for approval one by one). */
export function openMemory(): void {
  ensureRepository();
  const old = list<{ id: string; scope: string; text: string; status: string }>("memory");
  for (const item of old) {
    if (item.status === "approved") { try { writeNote({ scope: item.scope, text: item.text }, "user", "moved from the earlier notes"); } catch { /* a note that no longer fits is left behind */ } }
    remove("memory", item.id);
  }
}

// ---- reading ----------------------------------------------------------------------------------------------------------

/** Who last changed each note file, from one walk of the history. */
function lastWriters(): Map<string, { by: string; at: string }> {
  const last = new Map<string, { by: string; at: string }>();
  for (const record of git(["log", "--format=%x1e%an%x1f%aI%x1f", "--name-only"]).split("\x1e").slice(1)) {
    const [by, at, files = ""] = record.split("\x1f");
    for (const file of files.split("\n").map((line) => line.trim()).filter(Boolean)) if (!last.has(file)) last.set(file, { by, at });
  }
  return last;
}

export function readNotes(scopes: string[]): MemoryNote[] {
  const writers = lastWriters();
  return [...new Set(scopes)].flatMap((scope) => noteFilesOf(scope).map((file) => {
    const path = `${directoryOf(scope)}/${file}`, writer = writers.get(path);
    return { scope, name: file.slice(0, -3), text: readFileSync(join(MEMORY_DIR, path), "utf8").trimEnd(), written_by: writer?.by ?? "unknown", updated_at: writer?.at ?? "" };
  }));
}

// ---- writing ----------------------------------------------------------------------------------------------------------

/** The name that a note gets in its store: lower-case letters, digits and dashes. */
export const nameOfANote = (text: string): string => slug(text);
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
// A change with no writer is a change by the Demiurge itself.
const where = (by: Writer | undefined) => (!by || by === "user" ? {} : { machine_id: by.machine_id, cell_id: by.id });
const who = (by: Writer | undefined) => (!by ? "The Demiurge" : by === "user" ? "The user" : by.name);

let head = "";
/** The newest change, so that whoever shows memory knows when to read it again. */
export function memoryHead(): string {
  return head ||= git(["rev-parse", "HEAD"]).trim();
}

function commit(message: string, by: Writer | undefined, trailers: string[] = []): string {
  const full = [message, "", ...(!by || by === "user" ? [] : [`Workcell: ${by.id}`]), ...trailers].join("\n").trimEnd();
  git(["commit", "-q", "-m", full], by);
  head = git(["rev-parse", "HEAD"]).trim();
  announceChange("memory", "notes");
  return head;
}

/** The name under which the source of a note is kept. */
export const placeOfANote = (scope: string, name: string): string => `note:${scope}/${name}`;

/** Write one note. With the name of an existing note this replaces it; that is how a note is corrected. */
export function writeNote(note: { scope: string; name?: string; text: string }, by: Writer | undefined, why = ""): { scope: string; name: string; commit: string; replaced: boolean } {
  const scope = checkScope(note.scope);
  const text = String(note.text ?? "").trim();
  if (!text) throw new Error("a note needs a text");
  if (text.length > MAX_NOTE_CHARACTERS) throw new Error(`a note has a maximum of ${MAX_NOTE_CHARACTERS} characters. This note has ${text.length}. Keep one fact in each note.`);
  const existing = noteFilesOf(scope).map((file) => file.slice(0, -3));
  let name = slug(String(note.name ?? ""));
  if (!name) {
    // No name given: one is made from the first words, and never one that would replace another note by accident.
    const stem = slug(text.split(/\s+/).slice(0, 7).join(" ")) || "note";
    name = stem;
    for (let n = 2; existing.includes(name); n++) name = `${stem.slice(0, 56)}-${n}`;
  }
  const replaced = existing.includes(name);
  if (!replaced && existing.length >= MAX_NOTES_PER_SCOPE) throw new Error(`${scopeInWords(scope)} hold ${MAX_NOTES_PER_SCOPE} notes already. Remove or merge some notes before you add more.`);
  const directory = directoryOf(scope);
  mkdirSync(join(MEMORY_DIR, directory), { recursive: true });
  if (!existsSync(join(MEMORY_DIR, directory, ".scope"))) writeFileSync(join(MEMORY_DIR, directory, ".scope"), scope + "\n");
  const path = join(MEMORY_DIR, directory, `${name}.md`);
  if (replaced && readFileSync(path, "utf8").trimEnd() === text) return { scope, name, commit: git(["rev-parse", "HEAD"]).trim(), replaced: false };
  writeFileSync(path, text + "\n");
  git(["add", "-A", "--", directory]);
  keepTheSourceOf(placeOfANote(scope, name), by);
  const made = commit(`${who(by)} ${replaced ? "changed" : "wrote"} the note "${name}" in ${scopeInWords(scope)}${why ? ` (${why})` : ""}`, by);
  emit("memory.written", `${who(by)} ${replaced ? "changed" : "wrote"} the note "${name}" in ${scopeInWords(scope)}`, where(by), { scope, name, commit: made, replaced, text: text.slice(0, 600) });
  return { scope, name, commit: made, replaced };
}

/** Make a named scope that holds no notes yet, so that it can be shown and attached to workcells before the first note. */
export function createScope(scopeName: string, by: Writer = "user"): { scope: string; commit: string } {
  const scope = checkScope(scopeName);
  if (scope === USER_SCOPE || scope.startsWith("repo:")) throw new Error("a new store of notes needs a short name in lower-case letters, digits and dashes");
  const directory = directoryOf(scope);
  if (existsSync(join(MEMORY_DIR, directory, ".scope"))) throw new Error(`there are notes named "${scope}" already`);
  mkdirSync(join(MEMORY_DIR, directory), { recursive: true });
  writeFileSync(join(MEMORY_DIR, directory, ".scope"), scope + "\n");
  git(["add", "-A", "--", directory]);
  const made = commit(`${who(by)} made ${scopeInWords(scope)}`, by);
  emit("memory.scope_made", `${who(by)} made ${scopeInWords(scope)}`, where(by), { scope, commit: made });
  return { scope, commit: made };
}

/** Remove a named scope and its notes. The notes stay in the history, so the scope can be put back from there. */
export function removeScope(scopeName: string, by: Writer = "user"): { scope: string; commit: string } {
  const scope = checkScope(scopeName);
  if (scope === USER_SCOPE || scope.startsWith("repo:")) throw new Error("only a store of notes that has a name can be removed");
  const directory = directoryOf(scope);
  if (!existsSync(join(MEMORY_DIR, directory))) throw new Error(`there are no notes named "${scope}"`);
  git(["rm", "-rq", "--", directory]);
  rmSync(join(MEMORY_DIR, directory), { recursive: true, force: true });
  const made = commit(`${who(by)} removed ${scopeInWords(scope)}`, by);
  emit("memory.scope_removed", `${who(by)} removed ${scopeInWords(scope)}`, where(by), { scope, commit: made });
  return { scope, commit: made };
}

export function removeNote(scopeName: string, noteName: string, by: Writer | undefined): { scope: string; name: string; commit: string } {
  const scope = checkScope(scopeName), name = slug(String(noteName ?? ""));
  const file = `${directoryOf(scope)}/${name}.md`;
  if (!name || !existsSync(join(MEMORY_DIR, file))) throw new Error(`there is no note "${String(noteName)}" in ${scopeInWords(scope)}`);
  git(["rm", "-q", "--", file]);
  const made = commit(`${who(by)} removed the note "${name}" from ${scopeInWords(scope)}`, by);
  emit("memory.removed", `${who(by)} removed the note "${name}" from ${scopeInWords(scope)}`, where(by), { scope, name, commit: made });
  return { scope, name, commit: made };
}

// ---- history and undo -------------------------------------------------------------------------------------------------

export function memoryHistory(filter: { scope?: string; limit?: number } = {}): MemoryChange[] {
  const scopes = scopesByDirectory();
  const only = filter.scope ? ["--", directoryOf(checkScope(filter.scope))] : [];
  const records = git(["log", `-${Math.min(500, filter.limit ?? 100)}`, "--format=%x1e%H%x1f%aI%x1f%an%x1f%ae%x1f%s%x1f%b%x1f", "--name-status", ...only]).split("\x1e").slice(1);
  const changes: MemoryChange[] = records.map((record) => {
    const [commitId, time, by, email, summary, body = "", files = ""] = record.split("\x1f");
    const notes = files.split("\n").map((line) => line.trim().split("\t")).filter(([, path]) => path?.endsWith(".md")).map(([status, path]) => {
      const cut = path.lastIndexOf("/");
      return { scope: scopes.get(path.slice(0, cut)) ?? path.slice(0, cut), name: path.slice(cut + 1, -3), change: status === "A" ? "added" as const : status === "D" ? "removed" as const : "changed" as const };
    });
    return { commit: commitId, time, by, cell_id: /^(wc_\w+)@workcell\./.exec(email)?.[1] ?? null, summary, notes, undoes: /^Undoes: (\w+)$/m.exec(body)?.[1] ?? null, undone_by: null };
  }).filter((change) => change.notes.length > 0);
  // Read from everything, not only this page: the undo of an old change is a recent commit.
  const undone = new Map<string, string>();
  for (const line of git(["log", "--format=%H %(trailers:key=Undoes,valueonly,separator=%x20)"]).split("\n")) {
    const [undoing, target] = line.trim().split(" ");
    if (target && !undone.has(target)) undone.set(target, undoing);
  }
  // An undo that was itself undone no longer counts.
  for (const change of changes) { const by = undone.get(change.commit); change.undone_by = by && !undone.has(by) ? by : null; }
  return changes;
}

export function memoryChange(commitId: string): MemoryChange & { patch: string } {
  const id = checkCommit(commitId);
  const change = memoryHistory({ limit: 500 }).find((c) => c.commit === id);
  if (!change) throw new Error(`there is no memory change ${commitId}`);
  return { ...change, patch: git(["show", "--format=", "--no-color", id, "--", "*.md"]).slice(0, 60_000) };
}

function checkCommit(commitId: unknown): string {
  const text = String(commitId ?? "");
  if (!/^[0-9a-f]{7,40}$/.test(text)) throw new Error(`"${text.slice(0, 50)}" is not a memory change`);
  try { return git(["rev-parse", "--verify", "-q", `${text}^{commit}`]).trim(); } catch { throw new Error(`there is no memory change ${text}`); }
}

/** Take one change back, leaving every other change in place. The undo is itself a change, so it can be undone. */
export function undoMemoryChange(commitId: string, by: Writer = "user"): { commit: string; undid: MemoryChange } {
  const id = checkCommit(commitId);
  const undid = memoryHistory({ limit: 500 }).find((c) => c.commit === id);
  if (!undid) throw new Error(`there is no memory change ${commitId}`);
  if (undid.undone_by) throw new Error("that change was already undone");
  try {
    git(["revert", "--no-commit", id]);
  } catch {
    try { git(["revert", "--abort"]); } catch { git(["reset", "-q", "--hard", "HEAD"]); }
    throw new Error(`"${undid.summary}" cannot be undone alone, because the same note has a later change. Undo the later change first, or put the scope back to how it was before this change.`);
  }
  const made = commit(`${who(by)} undid: ${undid.summary}`, by, [`Undoes: ${id}`]);
  emit("memory.undone", `${who(by)} undid a memory change: ${undid.summary}`, where(by), { commit: made, undid: id, notes: undid.notes });
  return { commit: made, undid };
}

/** Put one scope back to exactly how it was just before a change (or just after it, with `after`), whatever happened since. */
export function restoreScope(scopeName: string, commitId: string, by: Writer = "user", after = false): { commit: string; scope: string } {
  const scope = checkScope(scopeName), id = checkCommit(commitId), directory = directoryOf(scope);
  const state = after ? id : `${id}~1`;
  if (existsSync(join(MEMORY_DIR, directory))) { try { git(["rm", "-rq", "--", directory]); } catch { /* nothing tracked there */ } rmSync(join(MEMORY_DIR, directory), { recursive: true, force: true }); }
  try { git(["checkout", state, "--", directory]); } catch { /* the scope did not exist at that point: it is empty */ }
  if (!git(["status", "--porcelain"]).trim()) throw new Error(`${scopeInWords(scope)} are already as they were then`);
  git(["add", "-A", "--", directory]);
  const made = commit(`${who(by)} put ${scopeInWords(scope)} back to how they were ${after ? "after" : "before"} ${id.slice(0, 10)}`, by);
  emit("memory.restored", `${who(by)} put ${scopeInWords(scope)} back to how they were ${after ? "after" : "before"} the change ${id.slice(0, 10)}`, where(by), { commit: made, scope, state });
  return { commit: made, scope };
}
