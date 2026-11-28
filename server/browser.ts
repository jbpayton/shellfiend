// Browser contexts. Each workcell can have one headless Chromium, running inside its machine as its own user and
// leaving through the same proxy as everything else, so a page load is gated and logged like any other request.
// The control plane never runs a browser for a workcell on the host. It asks the one in the machine for a picture.
import { emit, now } from "./store.ts";
import { cells, machines } from "./registry.ts";
import { registerCapability } from "./broker.ts";
import { execIn } from "./docker.ts";
import type { Cell } from "./types.ts";

export interface BrowserFrame { running: boolean; url?: string; title?: string; jpeg?: string; width?: number; height?: number }

/** Commands the user may send to a workcell's browser from the browser wall. */
const USER_COMMANDS = new Set(["open", "click_at", "keys", "press", "scroll", "back", "close"]);

async function browser(cell: Cell, command: string, args: string[], timeoutMs: number): Promise<unknown> {
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") throw new Error("the machine of the workcell is not running");
  const ran = await execIn(machine.container, ["bash", "-lc", 'browser "$@"', "browser", command, ...args], { user: cell.unix_user, timeout_ms: timeoutMs, max_output_bytes: 6_000_000 });
  const text = ran.output.trim();
  if (ran.timed_out) throw new Error("the browser did not answer in time");
  if (ran.code !== 0) throw new Error(text.split("\n").pop()?.replace(/^browser: /, "") || "the browser command failed");
  try { return JSON.parse(text); } catch { return text; }
}

/** A picture of what the workcell's browser shows now. Does not start a browser that is not running. */
export async function browserFrame(cell: Cell): Promise<BrowserFrame> {
  const answer = await browser(cell, "frame", [], 20_000).catch(() => null);
  if (!answer || typeof answer !== "object" || !(answer as BrowserFrame).jpeg) return { running: false };
  return { running: true, ...(answer as object) };
}

export async function browserCommand(cell: Cell, command: string, args: unknown[]): Promise<unknown> {
  if (!USER_COMMANDS.has(command)) throw new Error(`the browser wall cannot send "${command}"`);
  const result = await browser(cell, command, args.map((a) => String(a)), 60_000);
  emit("browser.user_action", `The user ${command === "open" ? `opened ${String(args[0]).slice(0, 200)} in` : `used ${command} in`} the browser of ${cell.name}`, { machine_id: cell.machine_id, cell_id: cell.id }, { command, args });
  if (command === "close") {
    const current = cells.get(cell.id);
    if (current) { current.browser = null; cells.save(current); }
  }
  return result;
}

export function registerBrowserCapability(): void {
  registerCapability({
    name: "browser.report", description: "The browser command uses this capability to tell the user the page that the browser of this workcell shows. Do not call it directly.",
    arguments: { url: "the address of the page", title: "the title of the page" }, risk: "read_only", default_gate: "free",
    describe: (_cell, args) => ({ title: "Report the browser's page", explanation: String(args.url ?? "") }),
    handle: async (cell, args) => {
      const current = cells.get(cell.id)!;
      const url = String(args.url ?? "").slice(0, 2000);
      const moved = current.browser?.url !== url;
      current.browser = { url, title: String(args.title ?? "").slice(0, 300), at: now() };
      cells.save(current);
      if (moved && url && url !== "about:blank") emit("browser.navigated", `The browser of ${cell.name} shows ${url.slice(0, 200)}`, { machine_id: cell.machine_id, cell_id: cell.id }, { url, title: current.browser.title });
      return "noted";
    },
  });
}
