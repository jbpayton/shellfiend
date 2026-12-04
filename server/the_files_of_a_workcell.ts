// The files of a workcell, for the user to look through from the cockpit. Each read is made inside the machine as the
// Unix user of the workcell, so the user sees what the agent can see and no more. Nothing here writes.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { extname, posix } from "node:path";
import type { ServerResponse } from "node:http";
import { execIn } from "./docker.ts";
import { cells, machines } from "./registry.ts";
import { workFolderOf } from "./machines.ts";
import type { Cell } from "./types.ts";

/** The most characters of one file that the cockpit shows as text. A larger file is cut, and the user can download it. */
const MOST_TEXT_BYTES = 600_000;
const MOST_ENTRIES = 2000;

export interface FileEntry { name: string; kind: "folder" | "file" | "link" | "other"; size: number; changed_at: string; /** For a link: where it goes, and if that is a folder. */ link_to?: string; to_a_folder?: boolean }
export interface FolderOfAWorkcell { path: string; home: string; work_folder: string; entries: FileEntry[]; not_shown: number }
export interface FileOfAWorkcell { path: string; size: number; changed_at: string; kind: "text" | "image" | "binary"; text?: string; cut?: boolean }

const LIST = `
import json, os, stat, sys, time
path = os.path.realpath(sys.argv[1])
most = int(sys.argv[2])
try:
    names = sorted(os.listdir(path), key=lambda n: (not os.path.isdir(os.path.join(path, n)), n.lower()))
except OSError as e:
    print(json.dumps({"error": e.strerror or str(e), "path": path})); sys.exit(0)
entries = []
for name in names[:most]:
    full = os.path.join(path, name)
    try:
        s = os.lstat(full)
    except OSError:
        continue
    kind = "link" if stat.S_ISLNK(s.st_mode) else "folder" if stat.S_ISDIR(s.st_mode) else "file" if stat.S_ISREG(s.st_mode) else "other"
    entry = {"name": name, "kind": kind, "size": s.st_size, "changed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(s.st_mtime))}
    if kind == "link":
        entry["link_to"] = os.readlink(full); entry["to_a_folder"] = os.path.isdir(full)
    entries.append(entry)
print(json.dumps({"path": path, "entries": entries, "not_shown": max(0, len(names) - most)}))
`;

const READ = `
import json, os, sys, time
path = os.path.realpath(sys.argv[1])
most = int(sys.argv[2])
try:
    s = os.stat(path)
    if not os.path.isfile(path):
        print(json.dumps({"error": "this is not a file", "path": path})); sys.exit(0)
    with open(path, "rb") as f:
        data = f.read(most + 1)
except OSError as e:
    print(json.dumps({"error": e.strerror or str(e), "path": path})); sys.exit(0)
out = {"path": path, "size": s.st_size, "changed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(s.st_mtime))}
if b"\\0" in data[:8000]:
    out["kind"] = "binary"
else:
    out["kind"] = "text"; out["cut"] = len(data) > most; out["text"] = data[:most].decode("utf-8", "replace")
print(json.dumps(out))
`;

const IMAGES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

function placeOf(cell: Cell): { container: string; user: string } {
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") throw new Error("the machine of this workcell does not run, so its files cannot be read");
  return { container: machine.container, user: cell.unix_user };
}

/** A path that the user gave: absolute, or from the work folder. An empty one is the work folder. */
const pathIn = (cell: Cell, given: string | null | undefined): string => {
  const asked = String(given ?? "").trim();
  return posix.normalize(asked.startsWith("/") ? asked : posix.join(workFolderOf(cell), asked));
};

async function ask<T>(cell: Cell, script: string, path: string, most: number): Promise<T> {
  const { container, user } = placeOf(cell);
  const ran = await execIn(container, ["python3", "-c", script, path, String(most)], { user, timeout_ms: 20_000, max_output_bytes: 8 * 1024 * 1024 });
  let answer: any;
  try { answer = JSON.parse(ran.output); } catch { throw new Error(`the machine did not give a list of files: ${ran.output.trim().slice(0, 200) || `exit ${ran.code}`}`); }
  if (answer.error) throw new Error(`${answer.path}: ${answer.error}`);
  return answer as T;
}

export async function folderOfAWorkcell(cell: Cell, given: string | null): Promise<FolderOfAWorkcell> {
  const folder = await ask<Omit<FolderOfAWorkcell, "home" | "work_folder">>(cell, LIST, pathIn(cell, given), MOST_ENTRIES);
  return { ...folder, home: `/home/${cell.unix_user}`, work_folder: workFolderOf(cell) };
}

export async function fileOfAWorkcell(cell: Cell, given: string | null): Promise<FileOfAWorkcell> {
  const path = pathIn(cell, given);
  const file = await ask<FileOfAWorkcell>(cell, READ, path, MOST_TEXT_BYTES);
  return file.kind === "binary" && IMAGES[extname(file.path).toLowerCase()] ? { ...file, kind: "image" } : file;
}

/**
 * Send the bytes of one file, or a folder as a .tar.gz archive. The content was written by an agent, so the browser is
 * told not to run it: only the usual kinds of picture are shown in the page, and all other files are a download.
 */
export function sendFileOfAWorkcell(cell: Cell, given: string | null, asArchive: boolean, response: ServerResponse): void {
  const { container, user } = placeOf(cell);
  const path = pathIn(cell, given), name = posix.basename(path) || "files";
  const image = !asArchive ? IMAGES[extname(path).toLowerCase()] : undefined;
  const command = asArchive ? ["tar", "-czf", "-", "-C", posix.dirname(path), "--", name] : ["cat", "--", path];
  const child = spawn("docker", ["exec", "-u", user, container, ...command], { stdio: ["ignore", "pipe", "pipe"] });
  let started = false, said = "";
  const start = () => {
    if (started) return;
    started = true;
    const fileName = (asArchive ? `${name}.tar.gz` : name).replace(/[^\w.\-]+/g, "_");
    response.writeHead(200, {
      "Content-Type": image ?? (asArchive ? "application/gzip" : "application/octet-stream"), "Content-Disposition": `${image ? "inline" : "attachment"}; filename="${fileName}"`,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'",
    });
  };
  child.stderr.on("data", (chunk: Buffer) => { if (said.length < 400) said += chunk.toString("utf8"); });
  child.stdout.on("data", (chunk: Buffer) => { start(); response.write(chunk); });
  child.on("error", () => { if (!started) { response.writeHead(500, { "Content-Type": "application/json" }); response.end(JSON.stringify({ error: "the Demiurge could not start the read in the machine" })); } else response.end(); });
  child.on("close", (code) => {
    if (!started && code !== 0) { response.writeHead(404, { "Content-Type": "application/json", "Cache-Control": "no-store" }); response.end(JSON.stringify({ error: said.trim().slice(0, 300) || "the file could not be read" })); return; }
    start();
    response.end();
  });
  response.on("close", () => { if (child.exitCode === null) child.kill(); });
}

// ---- a page as it looks ---------------------------------------------------------------------------------------------
// An HTML file of a workcell, shown in a frame of the cockpit with the pictures and the style sheets that it names.
// An agent wrote the page, so it is shown as a still picture of itself: no script runs, it cannot send or get anything
// from other places, and it is a place of its own that cannot read the cockpit. The frame cannot send the session token,
// so each view has an address with a random name in it, which stops working after a time.

const VIEW_LASTS_MS = 30 * 60_000;
const views = new Map<string, { cell_id: string; root: string; at: number }>();
const TYPES_IN_A_PAGE: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ...IMAGES,
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp4": "video/mp4", ".webm": "video/webm",
};

/** Make an address for one HTML file as it looks. The address is from the folder of the workcell that holds the file, so that "../style.css" in the page is found. */
export function viewOfAPage(cell: Cell, given: string | null): { address: string } {
  placeOf(cell);
  const path = pathIn(cell, given), work = workFolderOf(cell);
  const root = path.startsWith(`${work}/`) ? work : posix.dirname(path);
  for (const [id, view] of views) if (Date.now() - view.at > VIEW_LASTS_MS) views.delete(id);
  const id = randomBytes(18).toString("hex");
  views.set(id, { cell_id: cell.id, root, at: Date.now() });
  return { address: `/api/page-as-it-looks/${id}/${path.slice(root.length + 1).split("/").map(encodeURIComponent).join("/")}` };
}

/** Send one file of a view. `origin` is the address of the cockpit itself: the page gets its pictures and style sheets from there and from no other place. */
export function sendFileOfAView(id: string, relative: string, origin: string, response: ServerResponse): void {
  const refuse = (status: number, why: string) => { response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }); response.end(why); };
  const view = views.get(id), cell = view ? cells.get(view.cell_id) : undefined;
  if (!view || !cell || Date.now() - view.at > VIEW_LASTS_MS) return refuse(404, "This view is no longer there. Open the file again in the cockpit.");
  const inside = posix.normalize(`/${relative}`).slice(1), type = TYPES_IN_A_PAGE[extname(inside).toLowerCase()];
  if (!inside || !type) return refuse(404, "This kind of file is not shown in a page.");
  let place: { container: string; user: string };
  try { place = placeOf(cell); } catch (error) { return refuse(409, String((error as Error).message)); }
  const child = spawn("docker", ["exec", "-u", place.user, place.container, "cat", "--", posix.join(view.root, inside)], { stdio: ["ignore", "pipe", "ignore"] });
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    response.writeHead(200, {
      "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `sandbox; default-src 'none'; img-src ${origin} data:; style-src ${origin} 'unsafe-inline'; font-src ${origin} data:; media-src ${origin}; form-action 'none'; base-uri 'none'`,
    });
  };
  child.stdout.on("data", (chunk: Buffer) => { start(); response.write(chunk); });
  child.on("error", () => { if (!started) refuse(500, "The Demiurge could not start the read in the machine."); else response.end(); });
  child.on("close", (code) => { if (!started && code !== 0) return refuse(404, "The file is not there."); start(); response.end(); });
  response.on("close", () => { if (child.exitCode === null) child.kill(); });
}
