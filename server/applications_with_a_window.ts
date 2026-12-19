// Applications with a window. A workcell can run applications on a display that has no monitor, inside its
// machine and as its own Unix user (the "app" command there). The control plane never runs the application on the
// host. It asks the machine for a picture of the display, and it gives the display the clicks and keys of the user.
//
// The wall shows pictures. When the user opens one application, the cockpit gets a live view: the "app" command gives
// the display as a VNC connection on its input and output, and the Demiurge carries the bytes to the page. The live
// view exists only while the user watches. In it, the user can take the mouse and the keyboard. While the user has
// them, the mouse and the keys of the agent wait (the "app" command keeps that rule, at the display). The tools of
// an application and "app run" do not wait: to stop those, the user pauses the agent.
import { PassThrough } from "node:stream";
import Docker from "dockerode";
import type { WebSocket } from "ws";
import { emit, now } from "./store.ts";
import { cells, machines, models } from "./registry.ts";
import { endpointThatLooksAtPictures, lookAtAPicture } from "./an_agent_looks_at_a_picture.ts";
import { registerCapability } from "./broker.ts";
import { recipes } from "./applications_installed_on_a_machine.ts";
import { theWorkcellReadUntrustedData } from "./a_workcell_that_read_untrusted_data.ts";
import { execIn } from "./docker.ts";
import { answerQuestion, askTheUser, questions } from "./a_workcell_asks_for_the_user.ts";
import { tell } from "./agent/loop.ts";
import type { Cell, Machine } from "./types.ts";

const dockerApi = new Docker();

/** What an agent is told when the image of its machine has the "app" command. Text for a model. */
export const aboutApplications = (machine: Machine): string | null => !machine.applications ? null :
  `Applications with a window: the \`app\` command runs applications on a display of your own, and the user sees the same display. Each application fills the display: \`app windows\` lists those that run, and \`app switch <name>\` brings one to the front. ${machine.applications.length ? `This machine has notes for: ${machine.applications.join(", ")}. Read \`app about <name>\` before you start one.` : "`app start <command>` starts any command that opens a window."} \`app look "question"\` shows the display to a model that can see and gives you its answer, in one step. \`app tools\` lists the tools that an application gives you, and \`app tool <tool> key=value\` uses one: use its tools before the mouse and the keys. \`app run <file>\` gives an application a file of code with no new start, when its notes say so. For the mouse and the keyboard, give the steps that you can foresee in one command: \`app do "click the File menu" "click Export" "type sword.glb" "press Return" expect "the dialog is closed"\`. It finds each thing on a new screenshot by itself, so you need no look before it, and it stops at the first step that fails and says what the display shows. A step can also be a small goal in a sentence (see \`app do\`). \`app click <x> <y>\`, \`app type\` and \`app key\` are for a point that you know (see \`app help\`). Look after each change, and do not say that something is on the screen unless a look showed it. The user can take the mouse and the keyboard of the display: your clicks and keys then wait, and you look again when the user gives them back. When a step on the display needs a person (to log in, for example), ask with \`app ask_user "what to do"\`.`;

export interface ApplicationFrame { running: boolean; stopped?: boolean; /** The names of the applications that run, and the one that is in front. */ applications?: string[]; in_front?: string; command?: string; title?: string; jpeg?: string; width?: number; height?: number; /** Who has the mouse and the keyboard. */ controls?: "user" | "agent"; /** The user made the display private: there is no picture. */ private?: boolean }

/** Commands that the user can send to the application of a workcell from the wall. */
const USER_COMMANDS = new Set(["click_at", "keys", "press", "scroll", "switch", "close"]);

async function app(cell: Cell, command: string, args: string[], timeoutMs: number): Promise<string> {
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") throw new Error("the machine of the workcell is not running");
  // FROM_THE_USER: the mouse and the keys of the agent wait while the user has them, and those of the user do not.
  const ran = await execIn(machine.container, ["bash", "-lc", 'FROM_THE_USER=1 app "$@"', "app", command, ...args], { user: cell.unix_user, timeout_ms: timeoutMs, max_output_bytes: 6_000_000 });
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
  // The display knows who has the mouse and the keyboard: a live view that stopped gave them back.
  if (answer?.running) noteWhoHasTheControls(cell, answer.controls === "user", !!answer.private);
  return answer?.jpeg || answer?.private ? answer : { running: false };
}

function noteWhoHasTheControls(cell: Cell, user: boolean, isPrivate: boolean): boolean {
  const current = cells.get(cell.id);
  if (!current?.application || ((current.application.controls === "user") === user && !!current.application.private === isPrivate)) return false;
  current.application = { command: current.application.command, title: current.application.title, at: current.application.at, ...(user ? { controls: "user" as const } : {}), ...(user && isPrivate ? { private: true } : {}) };
  cells.save(current);
  return true;
}

/** The live views that are open, for each workcell. */
const liveViews = new Map<string, Set<WebSocket>>();

/** The live view: the display of the workcell as a VNC connection, from the "app" command in the machine to the page of the user. */
export async function attachLiveView(socket: WebSocket, cell: Cell): Promise<void> {
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") { socket.close(1011, "the machine is not running"); return; }
  const exec = await dockerApi.getContainer(machine.container).exec({ Cmd: ["bash", "-lc", "exec app live"], User: cell.unix_user, AttachStdin: true, AttachStdout: true, AttachStderr: true });
  const stream = await exec.start({ hijack: true, stdin: true });
  const picture = new PassThrough(), problems = new PassThrough();
  dockerApi.modem.demuxStream(stream, picture, problems);
  let problem = "";
  problems.on("data", (chunk: Buffer) => { problem = (problem + chunk.toString()).slice(-400); });
  picture.on("data", (chunk: Buffer) => { if (socket.readyState === socket.OPEN) socket.send(chunk); });
  stream.on("end", () => socket.close(problem ? 1011 : 1000, (problem.trim().split("\n").pop()?.replace(/^app: /, "") || "the display stopped").slice(0, 120)));
  stream.on("error", () => socket.close(1011, "the connection to the display failed"));
  socket.on("message", (data) => { stream.write(data as Buffer); });
  const views = liveViews.get(cell.id) ?? new Set<WebSocket>();
  liveViews.set(cell.id, views.add(socket));
  emit("application.live_view_opened", `You opened the live view of the application of ${cell.name}`, { machine_id: cell.machine_id, cell_id: cell.id });
  socket.on("close", () => {
    // The end of its input stops the program that gives the display.
    try { stream.end(); (stream as unknown as { destroy(): void }).destroy(); } catch { /* already gone */ }
    views.delete(socket);
    if (views.size) return;
    liveViews.delete(cell.id);
    // With no live view left, the user cannot see what the mouse does. The agent gets the mouse and the keyboard back.
    if (cells.get(cell.id)?.application?.controls === "user") void setControls(cell, { who: "agent" }, "the live view closed").catch(() => {});
  });
}

/** The user takes the mouse and the keyboard of the display of a workcell, changes if the agent can look, or gives them back with a note. */
export async function setControls(cell: Cell, body: { who?: unknown; private?: unknown; note?: unknown }, why = ""): Promise<{ controls: "user" | "agent"; private: boolean }> {
  const where = { machine_id: cell.machine_id, cell_id: cell.id };
  if (body.who === "user") {
    await app(cell, "controls", ["user"], 20_000);
    const isPrivate = body.private === undefined ? !!cells.get(cell.id)?.application?.private : body.private === true;
    await app(cell, "controls", [isPrivate ? "private" : "not_private"], 20_000);
    const before = cells.get(cell.id)?.application;
    if (noteWhoHasTheControls(cell, true, isPrivate)) {
      if (before?.controls !== "user") emit("application.user_has_the_controls", `You took the mouse and the keyboard of the application of ${cell.name}`, where);
      else emit("application.private", isPrivate ? `You made the display of ${cell.name} private: the agent cannot look at it` : `The display of ${cell.name} is not private now`, where, { private: isPrivate });
    }
    return { controls: "user", private: isPrivate };
  }
  if (body.who !== "agent") throw new Error('say who gets the mouse and the keyboard: "user" or "agent"');
  const note = String(body.note ?? "").trim().slice(0, 2000);
  await app(cell, "controls", ["agent", ...(note ? [note] : [])], 20_000);
  if (noteWhoHasTheControls(cell, false, false)) emit("application.user_gave_back", `You gave the mouse and the keyboard of the application of ${cell.name} back to the agent${why ? `, because ${why}` : ""}`, where, { note });
  // An agent that asked for the user gets its answer. Without a question, a note goes to the agent as a message.
  const asked = questions.openOf(cell.id);
  try {
    if (asked?.for_the_display && !why) answerQuestion(asked.id, note || "I did it. You have the mouse and the keyboard again.");
    else if (note) tell(cell.id, `[the user had the mouse and the keyboard of your display, and gave them back with this note] ${note}`);
  } catch { /* the agent was stopped: nobody is there to read it */ }
  return { controls: "agent", private: false };
}

/** What the desktop of a workcell shows, in words, for the Demiurge. A model that can see looks at one picture of it. */
export async function whatADesktopShows(cell: Cell, question: string): Promise<{ applications: string[]; in_front: string; who_has_the_mouse_and_the_keyboard: string; what_the_model_saw: string }> {
  const frame = await applicationFrame(cell);
  if (frame.private) throw new Error(`the user made the desktop of ${cell.name} private: nobody looks at it until the user gives the mouse and the keyboard back`);
  if (!frame.jpeg) throw new Error(`${cell.name} has no application open`);
  const looks = models.get(endpointThatLooksAtPictures()) ?? models.get(cell.model);
  if (!looks) throw new Error("there is no model endpoint that can look at the picture");
  const saw = await lookAtAPicture(looks, { type: "image/jpeg", bytes: Buffer.from(frame.jpeg, "base64") }, `This is a screenshot of the desktop of an agent, with the application ${frame.in_front || "that it runs"} in front. ${question.trim().slice(0, 600) || "Describe what is on the screen."}`, { who: "the Demiurge", cell_id: cell.id });
  return { applications: frame.applications ?? [], in_front: frame.in_front ?? "", who_has_the_mouse_and_the_keyboard: frame.controls === "user" ? "the user" : "the agent", what_the_model_saw: saw };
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
      current.application = command ? { ...current.application, command, title: String(args.title ?? "").slice(0, 300), at: now() } : null;
      cells.save(current);
      for (const one of command.split(", ").filter((one) => one && !before.includes(one))) {
        emit("application.started", `${cell.name} started the application: ${one.slice(0, 200)}`, { machine_id: cell.machine_id, cell_id: cell.id }, { command: one });
        // An application whose recipe says that it shows content from outside marks the workcell, as a read of the web does.
        // The recipe is found by the first word of the command, which is the name that "app start <name>" takes.
        const recipe = recipes().find((other) => other.shows_content_from_outside && other.name === one.split(" ")[0].split("/").pop());
        if (recipe) theWorkcellReadUntrustedData(cell.id, `the application ${recipe.title}`);
      }
      return "noted";
    },
  });
  registerCapability({
    name: "application.ask_for_the_user", description: "Ask the user to do a step on your display that only a person can do, for example to log in. The cockpit shows your text with a way to open the display. Use it through: app ask_user <text>",
    arguments: { what: "what the user must do on the display, in one or two sentences", wait_seconds: "optional: as for user.ask" },
    risk: "read_only", default_gate: "free", for_each_agent: true,
    describe: (_cell, args) => ({ title: "Ask you to do a step on its display", explanation: String(args.what ?? "").slice(0, 400) }),
    handle: (cell, args) => {
      if (!cells.get(cell.id)?.application) throw new Error("you have no application open. Start one first: app start <command>");
      return askTheUser(cell, { question: args.what, wait_seconds: args.wait_seconds }, { for_the_display: true });
    },
  });
}
