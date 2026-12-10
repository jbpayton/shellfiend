// The part of the Demiurge that runs the associative memory stores. The engine of those stores is Python (the package
// in memory_service/associative_memory), so the Demiurge starts it as a child of itself the first time a store of
// that kind is used. The two speak over the standard input and output of the child: one line of JSON for each request
// and each answer. There is no port and no socket, so no machine and no workcell can reach it. A workcell uses a store
// only through the broker, as it uses everything else.
//
// The engine has no model server of its own. When it needs a model, it asks over the same two pipes, and the answer
// comes from a model endpoint that the user configured (the_models_of_a_memory_store.ts).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { DATA_DIR } from "./store.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVICE_DIR = join(HERE, "..", "memory_service");
const SERVICE_FILE = join(SERVICE_DIR, "service.py");
const PYTHON_OF_THE_USER = process.env.SHELLFIEND_PYTHON_FOR_ASSOCIATIVE_MEMORY || "";
const PYTHON_FROM_SET_UP = join(SERVICE_DIR, ".venv", "bin", "python");
let pythonFound = "";
/**
 * The Python that runs the engine: the one that the user named, the one that memory_service/set_up.sh made, or the
 * python3 of this computer when it is 3.10 or later and has numpy. Empty when there is none.
 */
function python(): string {
  if (pythonFound) return pythonFound;
  if (PYTHON_OF_THE_USER) return existsSync(PYTHON_OF_THE_USER) ? (pythonFound = PYTHON_OF_THE_USER) : "";
  if (existsSync(PYTHON_FROM_SET_UP)) return (pythonFound = PYTHON_FROM_SET_UP);
  const has = spawnSync("python3", ["-c", "import sys, numpy; sys.exit(0 if sys.version_info >= (3, 10) else 1)"], { stdio: "ignore", timeout: 20_000 });
  return has.status === 0 ? (pythonFound = "python3") : "";
}
/** One directory for each memory store that is not notes. For an associative store it is the engine's home and a git repository of the control plane. */
export const MEMORY_STORES_DIR = join(DATA_DIR, "memory-stores");

let child: ChildProcess | null = null;
let starting: Promise<void> | null = null;
let lastFailure = "";
let lastLines: string[] = [];
let lastNumber = 0;
const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

/** A call of the engine to a model. The answer goes back to the engine. Set by the part that knows the model endpoints. */
type ModelCall = (kind: string, about: Record<string, any>) => Promise<unknown>;
let answerAModelCall: ModelCall = async () => { throw new Error("the Demiurge has no model endpoints for memory stores yet"); };
export function theEngineAsksModelsWith(answer: ModelCall): void { answerAModelCall = answer; }

/** Whether stores of this kind can be used on this computer, and if not, why, in words for the user. */
export function associativeMemoryIsAvailable(): { available: boolean; why_not: string } {
  if (!python()) return { available: false, why_not: PYTHON_OF_THE_USER ? `The Python for this kind of store is not there (${PYTHON_OF_THE_USER} does not exist).` : "This kind of store needs Python 3.10 or later with the package numpy, and this computer has none. Run memory_service/set_up.sh in the Shellfiend directory. Then try again." };
  if (!child && lastFailure) return { available: false, why_not: `The part of the Demiurge that runs this kind of store did not start: ${lastFailure}` };
  return { available: true, why_not: "" };
}

const send = (to: ChildProcess, message: unknown): void => { to.stdin!.write(`${JSON.stringify(message)}\n`); };

function heard(from: ChildProcess, line: string, ready: () => void): void {
  let message: any;
  try { message = JSON.parse(line); } catch { return; }
  if (message?.ready) { ready(); return; }
  if (typeof message?.id === "number") {
    const one = waiting.get(message.id);
    if (!one) return;
    waiting.delete(message.id);
    clearTimeout(one.timer);
    if ("error" in message) one.reject(new Error(String(message.error))); else one.resolve(message.ok);
    return;
  }
  if (typeof message?.ask === "number") {
    const { ask, kind, ...about } = message;
    answerAModelCall(String(kind), about).then(
      (ok) => { if (child === from) send(from, { answer: ask, ok }); },
      (error) => { if (child === from) send(from, { answer: ask, error: String(error?.message ?? error).slice(0, 600) }); },
    );
  }
}

async function start(): Promise<void> {
  if (!python()) throw new Error(associativeMemoryIsAvailable().why_not);
  mkdirSync(MEMORY_STORES_DIR, { recursive: true, mode: 0o700 });
  lastLines = [];
  // The child reads its standard input to the end. The pipe closes when this process ends, however it ends, and the child ends with it.
  const started = spawn(python(), [SERVICE_FILE, "--root", MEMORY_STORES_DIR], { stdio: ["pipe", "pipe", "pipe"] });
  child = started;
  started.stdin!.on("error", () => { /* the child ended; its exit says why */ });
  started.stderr!.on("data", (chunk: Buffer) => { lastLines = [...lastLines, ...chunk.toString("utf8").split("\n").filter(Boolean)].slice(-30); });
  await new Promise<void>((resolve, reject) => {
    const tooLong = setTimeout(() => { started.kill(); reject(new Error("the engine of the memory stores did not start in 60 seconds")); }, 60_000);
    createInterface({ input: started.stdout! }).on("line", (line) => heard(started, line, () => { clearTimeout(tooLong); lastFailure = ""; resolve(); }));
    const ended = (why: string): void => {
      clearTimeout(tooLong);
      if (child === started) child = null;
      lastFailure = lastLines.slice(-3).join(" | ").slice(0, 400) || why;
      const error = new Error(`the engine of the memory stores stopped: ${lastFailure}`);
      for (const [id, one] of waiting) { clearTimeout(one.timer); one.reject(error); waiting.delete(id); }
      reject(error);
    };
    started.once("exit", (code) => ended(`it stopped with exit code ${code}`));
    started.once("error", (error) => ended(error.message));
  });
}

async function ensureStarted(): Promise<ChildProcess> {
  if (!child || starting) {
    starting ??= start().finally(() => { starting = null; });
    await starting;
  }
  return child!;
}

/**
 * Ask the engine to do one thing (status, tool, capture, prefetch, view and the others in memory_service/service.py).
 * The answer is what the engine gives. A refusal comes back as an Error with the engine's own words.
 */
export async function askTheMemoryService<T = any>(what: string, about: Record<string, unknown> = {}, timeoutSeconds = 60): Promise<T> {
  const to = await ensureStarted();
  const id = ++lastNumber;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`the engine of the memory stores did not answer in ${timeoutSeconds} seconds`)); }, timeoutSeconds * 1000);
    waiting.set(id, { resolve, reject, timer });
    send(to, { id, do: what, ...about });
  });
}

/** A file of the view of a store (its script or its styles), as text. It is a file of Shellfiend. */
export function fileOfTheView(name: "index.js" | "style.css"): string {
  return readFileSync(join(SERVICE_DIR, "visualizer", name), "utf8");
}

export function stopTheMemoryService(): void {
  child?.kill();
  child = null;
}
process.once("exit", stopTheMemoryService);
