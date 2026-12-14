// Applications with a window. A workcell can run applications on a display that has no monitor, inside its
// machine and as its own Unix user (the "app" command there). The control plane never runs the application on the
// host. It asks the machine for a picture of the display, and it gives the display the clicks and keys of the user.
import { emit, now } from "./store.ts";
import { cells, machines } from "./registry.ts";
import { registerCapability } from "./broker.ts";
import { execIn } from "./docker.ts";
import type { Cell, Machine } from "./types.ts";

/** What an agent is told when the image of its machine has the "app" command. Text for a model. */
export const aboutApplications = (machine: Machine): string | null => !machine.applications ? null :
  `Applications with a window: the \`app\` command runs applications on a display of your own, and the user sees the same display. Each application fills the display: \`app windows\` lists those that run, and \`app switch <name>\` brings one to the front. ${machine.applications.length ? `This machine has notes for: ${machine.applications.join(", ")}. Read \`app about <name>\` before you start one.` : "`app start <command>` starts any command that opens a window."} \`app look "question"\` shows the display to a model that can see and gives you its answer, in one step. \`app tools\` lists the tools that an application gives you, and \`app tool <tool> key=value\` uses one: use its tools before the mouse and the keys. \`app run <file>\` gives an application a file of code with no new start, when its notes say so. \`app click\`, \`app type\` and \`app key\` are the mouse and the keyboard (see \`app help\`). Look after each change, and do not say that something is on the screen unless a look showed it.`;

export interface ApplicationFrame { running: boolean; stopped?: boolean; /** The names of the applications that run, and the one that is in front. */ applications?: string[]; in_front?: string; command?: string; title?: string; jpeg?: string; width?: number; height?: number }

/** Commands that the user can send to the application of a workcell from the wall. */
const USER_COMMANDS = new Set(["click_at", "keys", "press", "scroll", "switch", "close"]);

async function app(cell: Cell, command: string, args: string[], timeoutMs: number): Promise<string> {
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") throw new Error("the machine of the workcell is not running");
  const ran = await execIn(machine.container, ["bash", "-lc", 'app "$@"', "app", command, ...args], { user: cell.unix_user, timeout_ms: timeoutMs, max_output_bytes: 6_000_000 });
  const text = ran.output.trim();
  if (ran.timed_out) throw new Error("the application did not answer in time");
  if (ran.code !== 0) throw new Error(text.split("\n").pop()?.replace(/^app: /, "") || "the command for the application failed");
  return text;
}

/** A picture of what the display of the workcell shows now. Does not start a display that is not there. */
export async function applicationFrame(cell: Cell): Promise<ApplicationFrame> {
  const answer = await app(cell, "frame", [], 20_000).then((text) => JSON.parse(text) as ApplicationFrame).catch(() => null);
  // The application stopped by itself, or its machine started again: the wall does not show it as running.
  if (answer?.stopped) noApplication(cell, "application.stopped", `The application of ${cell.name} stopped`);
  return answer?.jpeg ? answer : { running: false };
}

export async function applicationCommand(cell: Cell, command: string, args: unknown[]): Promise<string> {
  if (!USER_COMMANDS.has(command)) throw new Error(`the wall cannot send "${command}" to an application`);
  const result = await app(cell, command, args.map((a) => String(a)), 30_000);
  emit("application.user_action", `The user used ${command} in the application of ${cell.name}`, { machine_id: cell.machine_id, cell_id: cell.id }, { command, args });
  // With a name, one application is closed, and the app command reports those that still run.
  if (command === "close" && !args.length) noApplication(cell);
  return result;
}

function noApplication(cell: Cell, event?: string, text?: string): void {
  const current = cells.get(cell.id);
  if (!current?.application) return;
  current.application = null;
  cells.save(current);
  if (event) emit(event, text ?? "", { machine_id: cell.machine_id, cell_id: cell.id });
}

export function registerApplicationCapability(): void {
  registerCapability({
    name: "application.report", description: "The app command uses this capability to tell the user the applications that this workcell runs. Do not call it directly.",
    arguments: { command: "the commands of the applications that run, or nothing when none runs", title: "the title of the window in front" }, risk: "read_only", default_gate: "free",
    describe: (_cell, args) => ({ title: "Report the application", explanation: String(args.command ?? "") }),
    handle: async (cell, args) => {
      const current = cells.get(cell.id)!;
      // The commands of the applications that run, with ", " between them.
      const command = String(args.command ?? "").slice(0, 500), before = (current.application?.command ?? "").split(", ");
      current.application = command ? { command, title: String(args.title ?? "").slice(0, 300), at: now() } : null;
      cells.save(current);
      for (const one of command.split(", ").filter((one) => one && !before.includes(one))) emit("application.started", `${cell.name} started the application: ${one.slice(0, 200)}`, { machine_id: cell.machine_id, cell_id: cell.id }, { command: one });
      return "noted";
    },
  });
}
