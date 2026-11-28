// The service for associative memory stores: a Python process that the control plane starts beside itself the first
// time a store of that kind is used. The engine of those stores (hermes-sophia) is a Python library, so it runs there.
// The two speak over a Unix socket in the data directory that only this user can open. It has no port, so no machine
// and no workcell can reach it. A workcell uses a store only through the broker, as it uses everything else.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR } from "./store.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVICE_FILE = join(HERE, "..", "memory_service", "service.py");
const PYTHON = process.env.SHELLFIEND_PYTHON_FOR_ASSOCIATIVE_MEMORY || join(HERE, "..", "memory_service", ".venv", "bin", "python");
const SOCKET = join(DATA_DIR, "run", "memory.sock");
/** One directory for each memory store that is not notes. For an associative store it is the engine's home and a git repository of the control plane. */
export const MEMORY_STORES_DIR = join(DATA_DIR, "memory-stores");

let child: ChildProcess | null = null;
let starting: Promise<void> | null = null;
let lastFailure = "";
let lastLines: string[] = [];

/** Whether stores of this kind can be used on this computer, and if not, why, in words for the user. */
export function associativeMemoryIsAvailable(): { available: boolean; why_not: string } {
  if (!existsSync(PYTHON)) return { available: false, why_not: `The Python environment for this kind of store is not installed (${PYTHON} does not exist). Run memory_service/set_up.sh in the Shellfiend directory. Then try again.` };
  if (!child && lastFailure) return { available: false, why_not: `The service for this kind of store did not start: ${lastFailure}` };
  return { available: true, why_not: "" };
}

function raw(method: string, path: string, body: unknown, timeoutSeconds: number): Promise<{ status: number; type: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const outgoing = request({ socketPath: SOCKET, method, path, headers: text === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, type: String(response.headers["content-type"] ?? ""), body: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    outgoing.setTimeout(timeoutSeconds * 1000, () => outgoing.destroy(new Error(`the memory service did not answer in ${timeoutSeconds} seconds`)));
    outgoing.on("error", reject);
    outgoing.end(text);
  });
}

async function start(): Promise<void> {
  const can = existsSync(PYTHON);
  if (!can) throw new Error(associativeMemoryIsAvailable().why_not);
  mkdirSync(dirname(SOCKET), { recursive: true });
  mkdirSync(MEMORY_STORES_DIR, { recursive: true, mode: 0o700 });
  lastLines = [];
  // The service stops when its standard input closes, which is when this process ends, however it ends.
  const started = spawn(PYTHON, [SERVICE_FILE, "--root", MEMORY_STORES_DIR, "--socket", SOCKET, "--stop-when-standard-input-closes"], { stdio: ["pipe", "pipe", "pipe"] });
  child = started;
  const keep = (chunk: Buffer) => { lastLines = [...lastLines, ...chunk.toString("utf8").split("\n").filter(Boolean)].slice(-30); };
  started.stdout!.on("data", keep);
  started.stderr!.on("data", keep);
  const ended = new Promise<never>((_, reject) => {
    started.once("exit", (code) => {
      if (child === started) child = null;
      lastFailure = lastLines.slice(-3).join(" | ").slice(0, 400) || `it stopped with exit code ${code}`;
      reject(new Error(`the memory service stopped: ${lastFailure}`));
    });
    started.once("error", (error) => { if (child === started) child = null; lastFailure = error.message; reject(error); });
  });
  ended.catch(() => { /* reported to whoever waits; nobody may be waiting later */ });
  const answers = (async () => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (child !== started) return;
      if (existsSync(SOCKET)) { try { if ((await raw("GET", "/health", undefined, 5)).status === 200) { lastFailure = ""; return; } } catch { /* not yet */ } }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    started.kill();
    throw new Error("the memory service did not start in 30 seconds");
  })();
  await Promise.race([answers, ended]);
}

async function ensureStarted(): Promise<void> {
  if (child) { if (starting) await starting; return; }
  starting = start().finally(() => { starting = null; });
  await starting;
}

/** Ask the service. The answer is the JSON it gives; a refusal comes back as an Error with the service's own words. */
export async function askTheMemoryService<T = any>(method: "GET" | "POST", path: string, body?: unknown, timeoutSeconds = 60): Promise<T> {
  await ensureStarted();
  const answer = await raw(method, path, body, timeoutSeconds);
  let value: any = null;
  try { value = JSON.parse(answer.body.toString("utf8") || "null"); } catch { /* not JSON */ }
  if (answer.status >= 400) throw new Error(typeof value?.detail === "string" ? value.detail : value?.detail ? JSON.stringify(value.detail).slice(0, 300) : `the memory service answered ${answer.status}`);
  return value as T;
}

/** A file of the engine's visualizer, as text. */
export async function textFromTheMemoryService(path: string): Promise<string> {
  await ensureStarted();
  const answer = await raw("GET", path, undefined, 30);
  if (answer.status !== 200) throw new Error(`the memory service answered ${answer.status}`);
  return answer.body.toString("utf8");
}

export function stopTheMemoryService(): void {
  child?.kill();
  child = null;
}
process.once("exit", stopTheMemoryService);
