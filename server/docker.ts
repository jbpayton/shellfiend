// Thin wrapper over the docker command line. Interactive terminals use the Docker API (terminal.ts).
import { spawn, execFile } from "node:child_process";

export interface Ran { code: number; stdout: string; stderr: string }

export function docker(args: string[], options: { input?: string | Buffer; timeout_ms?: number; max_bytes?: number } = {}): Promise<Ran> {
  return new Promise((resolve) => {
    const child = execFile("docker", args, { timeout: options.timeout_ms ?? 120_000, maxBuffer: options.max_bytes ?? 64 * 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        const code = error ? (typeof (error as any).code === "number" ? (error as any).code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (error && code === 1 ? String(error.message) : "") });
      });
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

export async function dockerOk(args: string[], options: { input?: string | Buffer; timeout_ms?: number } = {}): Promise<string> {
  const ran = await docker(args, options);
  if (ran.code !== 0) throw new Error(`docker ${args.slice(0, 3).join(" ")} failed (${ran.code}): ${(ran.stderr || ran.stdout).trim().slice(0, 600)}`);
  return ran.stdout;
}

/** The oldest Docker that keeps the boundary: the network of a machine has no gateway to the host, and its resolver sends no question out. */
export const OLDEST_DOCKER = 28;
/** The version of the Docker engine when it is too old for the boundary, or null. Null also when Docker does not answer: the start says that itself. */
export async function dockerThatIsTooOld(): Promise<string | null> {
  const version = (await docker(["version", "--format", "{{.Server.Version}}"], { timeout_ms: 20_000 })).stdout.trim();
  const major = Number(/^(\d+)\./.exec(version)?.[1]);
  return Number.isFinite(major) && major < OLDEST_DOCKER ? version : null;
}

export interface ExecOptions {
  user?: string;
  cwd?: string;
  env?: Record<string, string>;
  input?: string | Buffer;
  timeout_ms?: number;
  /** Stop collecting output after this many bytes (the command keeps running until it ends or times out). */
  max_output_bytes?: number;
  on_output?: (chunk: string) => void;
  signal?: AbortSignal;
}
export interface ExecResult { code: number; output: string; timed_out: boolean; truncated: boolean; seconds: number }

/** Run a command inside a container, stdout and stderr interleaved the way a terminal would show them. */
export function execIn(container: string, command: string[], options: ExecOptions = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    const args = ["exec", "-i"];
    if (options.user) args.push("-u", options.user);
    if (options.cwd) args.push("-w", options.cwd);
    for (const [key, value] of Object.entries(options.env ?? {})) args.push("-e", `${key}=${value}`);
    args.push(container, ...command);
    const started = Date.now();
    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    const limit = options.max_output_bytes ?? 2 * 1024 * 1024;
    let output = "", truncated = false, timedOut = false, done = false;
    const take = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      options.on_output?.(text);
      if (output.length < limit) output += text; else truncated = true;
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
    const finish = (code: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      resolve({ code, output, timed_out: timedOut, truncated, seconds: (Date.now() - started) / 1000 });
    };
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, options.timeout_ms ?? 120_000);
    const abort = () => child.kill("SIGKILL");
    options.signal?.addEventListener("abort", abort);
    child.on("close", (code) => finish(code ?? 137));
    child.on("error", () => finish(127));
  });
}

/** Run a shell script as a login shell for the given user, so the machine and cell environment files apply. */
export function shellIn(container: string, script: string, options: ExecOptions = {}): Promise<ExecResult> {
  return execIn(container, ["bash", "-lc", script], options);
}

export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}
