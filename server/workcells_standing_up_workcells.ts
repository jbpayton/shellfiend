// A workcell that the user has allowed to do so can stand up workcells of its own: beside itself on the machine it
// is on, or on a machine made for the new one. It gives each a goal, hears its result, can tell it more, pause,
// resume or kill it, and can take its commits. The reason is context: a piece of work done elsewhere comes back as
// a summary instead of as everything it took to get there.
//
// What holds here, whoever asks:
//   - No workcell has these capabilities unless the user gave them, to that workcell or as a standing setting.
//   - A workcell stood up this way has no more than the one that stood it up: capabilities, credentials, opened
//     repositories, memory scopes, model, limits and network profile are the same or less.
//   - It may stand up workcells itself only if the one above it said so, and all of them draw on one count, kept
//     on the workcell whose goal came from the user.
//   - A workcell can tell, signal and take work from the ones it stood up (and those they stood up), nobody else's.
//   - Killing a workcell kills what it stood up.
import { registerCapability, requireString } from "./broker.ts";
import { cells, machines, rootOf, stoodUpBy } from "./registry.ts";
import { emit, onEvent } from "./store.ts";
import {
  createCell, createMachine, destroyMachine, machineOf, checkpoint, landingRepo, exportCommit, bringCommitInto, cellShell,
  mayStandUpWorkcells, ownerOfTheWorkspace, START_A_HELPER, STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE, FOR_WORKING_WITH_STOOD_UP_WORKCELLS,
  ASK_THE_USER,
} from "./machines.ts";
import { startAgent, deliver, isRunning, pause, resume, kill, secondsLeftForCommand } from "./agent/loop.ts";
import { withToolsOfItsStores } from "./memory_stores.ts";
import { teamChannelOf } from "./channels_for_agents_people_and_gateways.ts";
import type { Cell, GateLevel, Machine } from "./types.ts";

const ENDED = ["finished", "failed", "killed"];
const hasEnded = (cell: Cell) => ENDED.includes(cell.state);

/** Workcells being stood up right now, by the workcell at the top of their line, so two requests at once cannot both take the last place. */
const beingStoodUp = new Map<string, number>();
/** How many calls of workcell.results are waiting, by the workcell that made them. */
const waitingForResults = new Map<string, number>();

function countInLine(cell: Cell): { root: Cell; stood_up: number; at_most: number } {
  const root = rootOf(cell);
  return { root, stood_up: stoodUpBy(root).length + (beingStoodUp.get(root.id) ?? 0), at_most: root.limits.max_workcells_stood_up };
}

function slugOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "") || "workcell";
}

function nameNobodyHas(wanted: string): string {
  const taken = new Set(cells.all().map((cell) => cell.name));
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; ; n++) {
    const candidate = `${wanted.slice(0, 32 - String(n).length - 1)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function truthy(value: unknown, otherwise: boolean): boolean {
  if (value === undefined || value === null || value === "") return otherwise;
  if (typeof value === "boolean") return value;
  return !["false", "no", "0", "off"].includes(String(value).toLowerCase());
}

/** A list given as a JSON array, or as words separated by commas or spaces; "none" is the empty list. */
function listOf(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(String);
  const text = String(value).trim();
  if (!text || text.toLowerCase() === "none") return [];
  return text.split(/[\s,]+/).filter(Boolean);
}

function lowered(asked: unknown, held: number, what: string): number {
  if (asked === undefined || asked === null || asked === "") return held;
  const number = Math.round(Number(asked));
  if (!Number.isFinite(number) || number <= 0) throw new Error(`"${what}" must be a number that is more than zero`);
  // A limit of zero that the caller has is no limit.
  return held > 0 ? Math.min(number, held) : number;
}

interface Plan {
  name: string;
  goal: string;
  where: "in_my_workcell" | "beside" | "own_machine";
  with_my_work: boolean;
  /** False: the new agent gets no notes and no memory store, so that nothing colors it. */
  with_my_memory: boolean;
  credentials: string[];
  capabilities: Record<string, GateLevel>;
  may_stand_up: boolean;
  limits: Cell["limits"];
}

/** Work out the workcell that is being asked for, refusing what cannot be had. Runs before anyone is asked to decide. */
function planFor(caller: Cell, args: Record<string, unknown>, where: Plan["where"]): Plan {
  const goal = requireString(args, "goal", 8000).trim();
  const machine = machineOf(caller);
  if (machine.state !== "running") throw new Error("the machine of this workcell is not running");
  const line = countInLine(caller);
  if (line.stood_up >= line.at_most) {
    throw new Error(`The limit of workcells that you can make is reached: ${line.stood_up} of ${line.at_most}${line.root.id === caller.id ? "" : ` (the count is for all the workcells under ${line.root.name})`}. Use the workcells that you have (workcell.tell starts a workcell again after it stopped). If the limit stops your work, say so in your summary. Only the user can increase the limit.`);
  }
  const asked = listOf(args.credentials);
  const notHeld = (asked ?? []).filter((name) => !caller.credentials.includes(name));
  if (notHeld.length) throw new Error(`You can give only the credentials that you have (${caller.credentials.join(", ") || "none"}). You do not have: ${notHeld.join(", ")}`);
  const mayStandUp = truthy(args.it_may_stand_up_workcells, false);
  const capabilities: Record<string, GateLevel> = { ...caller.capabilities };
  const withMemory = truthy(args.with_my_memory, true);
  if (!withMemory) {
    for (const name of Object.keys(capabilities)) if (/^memory\./.test(name)) delete capabilities[name];
    withToolsOfItsStores({ capabilities, memory: { reads: [], writes: [], stores: [] } });
  }
  // A workcell that a workcell stood up asks that workcell, which wrote its goal. The user's attention is not passed down.
  delete capabilities[ASK_THE_USER];
  if (!mayStandUp) for (const name of [START_A_HELPER, STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE, ...Object.keys(FOR_WORKING_WITH_STOOD_UP_WORKCELLS)]) delete capabilities[name];
  return {
    name: nameNobodyHas(slugOf(typeof args.name === "string" && args.name.trim() ? args.name : goal)),
    goal, where, with_my_work: where !== "in_my_workcell" && truthy(args.with_my_work, true) && !!caller.workspace, with_my_memory: withMemory,
    credentials: asked ?? [...caller.credentials], capabilities, may_stand_up: mayStandUp,
    limits: {
      max_turns: lowered(args.max_turns, caller.limits.max_turns, "max_turns"),
      max_minutes: lowered(args.max_minutes, caller.limits.max_minutes, "max_minutes"),
      max_tokens: lowered(args.max_tokens, caller.limits.max_tokens, "max_tokens"),
      max_workcells_stood_up: line.at_most,
      ...(args.max_tokens_with_helpers !== undefined && args.max_tokens_with_helpers !== "" ? { max_tokens_with_helpers: lowered(args.max_tokens_with_helpers, caller.limits.max_tokens, "max_tokens_with_helpers") } : {}),
    },
  };
}

function describeStandingUp(caller: Cell, args: Record<string, unknown>, where: Plan["where"]) {
  const plan = planFor(caller, args, where);
  const machine = machineOf(caller);
  const line = countInLine(caller);
  return {
    title: where === "in_my_workcell" ? `${caller.name} starts a helper in its workcell: ${plan.goal.replace(/\s+/g, " ").slice(0, 100)}`
      : `${caller.name} makes a workcell ${where === "beside" ? `beside itself on ${machine.name}` : "on a machine of its own"}: ${plan.goal.replace(/\s+/g, " ").slice(0, 100)}`,
    explanation: [
      where === "in_my_workcell" ? `The helper "${plan.name}" works on the files of ${ownerOfTheWorkspace(caller).name}, as a Unix user of its own. No lock stops two agents that change the same file.` :
      where === "beside" ? `The new workcell "${plan.name}" runs on the machine ${machine.name}, as a Unix user of its own.` : `The new workcell "${plan.name}" runs on a new machine with the same network profile as ${machine.name} (${machine.network.profile}) and the same size.`,
      `${caller.name} writes its first message. The user does not.`,
      `It gets only what ${caller.name} has: the model ${caller.model} · credentials: ${plan.credentials.join(", ") || "none"} · its own limits of ${plan.limits.max_minutes} minutes and ${plan.limits.max_tokens} tokens.`,
      plan.with_my_memory ? `It has the same notes and memory stores as ${caller.name}.` : "It gets no notes and no memory store.",
      ...(where === "in_my_workcell" ? [] : [plan.with_my_work ? `It starts from a copy of the workspace of ${caller.name} as it is now.` : "It starts with an empty workspace."]),
      plan.may_stand_up ? "It can start agents itself, from the same count." : "It cannot start agents itself.",
      `This is agent ${line.stood_up + 1} of at most ${line.at_most} under ${line.root.name}.`,
    ].join(" "),
    destination: where === "own_machine" ? "a new machine" : machine.name,
    payload_sample: plan.goal.slice(0, 2000),
  };
}

async function standUp(caller: Cell, args: Record<string, unknown>, where: Plan["where"]) {
  // Planned again here: between the request and a decision on it, things may have changed.
  const plan = planFor(caller, args, where);
  const root = rootOf(caller);
  beingStoodUp.set(root.id, (beingStoodUp.get(root.id) ?? 0) + 1);
  let made: Machine | null = null, child: Cell | null = null;
  try {
    const parentMachine = machineOf(caller);
    const from = plan.with_my_work && caller.workspace
      ? { bare_repo: landingRepo(caller), ref: (await checkpoint(caller, `as handed to ${plan.name}`)).commit, workspace: caller.workspace } : undefined;
    let machine = parentMachine;
    if (where === "own_machine") {
      made = machine = await createMachine({ name: plan.name, network: structuredClone(parentMachine.network), cells_have_root: parentMachine.cells_have_root, limits: { ...parentMachine.limits }, image: parentMachine.image });
      machine.stood_up_by_cell = caller.id;
      machines.save(machine);
    }
    child = await createCell({
      machine_id: machine.id, name: plan.name, goal: plan.goal, model: caller.model,
      capabilities: plan.capabilities, exactly_these_capabilities: true, credentials: plan.credentials,
      who_decides: { ...caller.who_decides }, group: caller.group, open_repositories: caller.open_repositories.filter((grant) => plan.credentials.includes(grant.credential)),
      // The memory stores of the caller are attached to the workcell it stands up, in the same way. That is how many workcells use one store.
      memory: plan.with_my_memory ? { reads: [...caller.memory.reads], writes: [...caller.memory.writes], stores: (caller.memory.stores ?? []).map((attachment) => ({ ...attachment })) } : { reads: [], writes: [], stores: [] }, limits: plan.limits,
      parent_cell: from ? caller.id : null, stood_up_by: caller.id, from,
      ...(where === "in_my_workcell" ? { in_workcell_of: ownerOfTheWorkspace(caller) } : {}),
    });
    const place = where === "in_my_workcell" ? `as a helper in the workcell of ${ownerOfTheWorkspace(caller).name}` : where === "beside" ? `beside itself on ${machine.name}` : `on its own machine ${machine.name}`;
    emit("workcell.stood_up", `${caller.name} made ${child.name} ${place}: ${plan.goal.replace(/\s+/g, " ").slice(0, 140)}`, { machine_id: caller.machine_id, cell_id: caller.id }, { workcell: child.id, name: child.name, machine: machine.id, goal: plan.goal, where });
    // An agent and its helpers have a channel, so that each of them can tell the others what it changes.
    if (where === "in_my_workcell") teamChannelOf(ownerOfTheWorkspace(caller), child);
    emit("workcell.stood_up_by", `${caller.name} made this workcell and wrote its goal`, { machine_id: machine.id, cell_id: child.id }, { by: caller.id });
    startAgent(child.id);
    // The new one is counted as a record now, and still once more as being stood up until this call returns.
    const line = countInLine(caller);
    return {
      workcell: child.name, machine: machine.name, unix_user: child.unix_user, state: "running",
      started_from: where === "in_my_workcell" ? "your workspace itself: it works on the same files as you, at the same time" : from ? `a copy of your workspace as it is now (commit ${from.ref.slice(0, 12)})` : "an empty workspace",
      stood_up_so_far: `${line.stood_up - 1} of at most ${line.at_most}`,
      next: `Its summary comes to you as a message when it stops. To wait for it, run: sf call workcell.results workcell=${child.name} wait_seconds=600 (give the bash tool a timeout_seconds larger than that).`,
    };
  } catch (error) {
    if (made && !child) await destroyMachine(made).catch(() => {});
    throw error;
  } finally {
    const left = (beingStoodUp.get(root.id) ?? 1) - 1;
    if (left > 0) beingStoodUp.set(root.id, left); else beingStoodUp.delete(root.id);
  }
}

/** One of the workcells the caller stood up, or that those stood up, by name or id. Anyone else's is as if it did not exist. */
function oneOfMine(caller: Cell, reference: unknown): Cell {
  const mine = stoodUpBy(caller);
  const text = typeof reference === "string" ? reference.trim() : "";
  if (!text) throw new Error(`Give the workcell with workcell=<name>. The workcells that you made: ${mine.map((cell) => cell.name).join(", ") || "none"}`);
  const found = mine.filter((cell) => cell.id === text || cell.name === text);
  if (found.length !== 1) throw new Error(`there is no workcell "${text}" among the workcells that you made (${mine.map((cell) => cell.name).join(", ") || "you made none"})`);
  return found[0];
}

function reportOn(caller: Cell, cell: Cell, wholeResult: boolean) {
  const result = cell.result ?? "";
  const above = cell.stood_up_by && cell.stood_up_by !== caller.id ? cells.get(cell.stood_up_by)?.name : undefined;
  return {
    workcell: cell.name, state: cell.state,
    ...(cell.status_line ? { doing: cell.status_line } : {}),
    ...(cell.waiting_on ? { waiting_on: cell.waiting_on } : {}),
    ...(hasEnded(cell) || result ? { result: wholeResult || result.length <= 1500 ? result.slice(0, 12000) : `${result.slice(0, 1500)} … [cut. Pass workcell=${cell.name} to get all of it]` } : {}),
    ...(cell.tests ? { tests: cell.tests.passed === true ? "passed when the control plane ran them" : cell.tests.passed === false ? "failed when the control plane ran them" : "did not complete in time" } : {}),
    machine: machines.get(cell.machine_id)?.name ?? "(removed)", ...(cell.in_workcell_of ? { works_in: "your workspace" } : {}),
    tokens: `${cell.usage.prompt_tokens + cell.usage.completion_tokens} of ${cell.limits.max_tokens}`,
    ...(above ? { stood_up_by: above } : {}),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function results(caller: Cell, args: Record<string, unknown>) {
  const one = args.workcell !== undefined && args.workcell !== "" ? oneOfMine(caller, args.workcell) : null;
  const watched = () => (one ? [cells.get(one.id)].filter((cell): cell is Cell => !!cell) : stoodUpBy(caller));
  const stillGoing = () => watched().filter((cell) => !hasEnded(cell));
  let wait = Math.max(0, Math.min(1700, Number(args.wait_seconds) || 0));
  let cutShort = false;
  // The call is made from a bash command that has a timeout of its own; an answer has to be back before that.
  const left = secondsLeftForCommand(caller.id);
  if (left !== null && wait > left - 8) { wait = Math.max(0, left - 8); cutShort = true; }
  const began = Date.now();
  if (wait > 0 && stillGoing().length) {
    waitingForResults.set(caller.id, (waitingForResults.get(caller.id) ?? 0) + 1);
    try {
      while (stillGoing().length && Date.now() - began < wait * 1000 && cells.get(caller.id)?.state !== "killed") await sleep(400);
    } finally {
      const others = (waitingForResults.get(caller.id) ?? 1) - 1;
      if (others > 0) waitingForResults.set(caller.id, others); else waitingForResults.delete(caller.id);
    }
  }
  const going = stillGoing();
  const waited = Math.round((Date.now() - began) / 1000);
  return {
    workcells: watched().map((cell) => reportOn(caller, cell, !!one)),
    still_going: going.map((cell) => cell.name),
    ...(Number(args.wait_seconds) > 0 ? { waited_seconds: waited } : {}),
    ...(!watched().length ? { note: "You made no workcells." }
      : going.length && cutShort && Number(args.wait_seconds) > 0 ? { note: `After ${waited} seconds, at least one workcell did not stop. The wait stopped early because the timeout of your bash call was near. Call again. To wait longer in one call, give the bash tool a timeout_seconds larger than wait_seconds.` }
      : going.length && Number(args.wait_seconds) > 0 ? { note: `After ${waited} seconds, at least one workcell did not stop. Call again to continue the wait, or do other work. The summary comes to you as a message when the workcell stops.` } : {}),
  };
}

function whenAWorkcellThatWasStoodUpEnds(cell: Cell, how: string): void {
  const by = cell.stood_up_by ? cells.get(cell.stood_up_by) : null;
  if (!by) return;
  // One that is waiting in workcell.results reads the result there.
  if (waitingForResults.get(by.id)) return;
  const text = [
    `[from workcell ${cell.name}, which you stood up; this is not from the user] It ${how === "finished" ? "finished" : how === "failed" ? "stopped without finishing" : "was killed"}.`,
    cell.in_workcell_of ? "It worked on the files of your workspace, so its changes are there now." : "",
    cell.tests ? `Its tests ${cell.tests.passed === true ? "passed" : cell.tests.passed === false ? "failed" : "did not end in time"} when the control plane ran them (${cell.tests.command}).` : "",
    `Its summary:\n${(cell.result ?? "(none)").slice(0, 12000)}`,
    cell.in_workcell_of ? `\`sf call workcell.tell workcell=${cell.name} text="…"\` asks it for more.` : `\`sf call workcell.fetch_work workcell=${cell.name}\` brings its commits into your workspace; \`sf call workcell.tell workcell=${cell.name} text="…"\` asks it for more.`,
  ].filter(Boolean).join("\n");
  if (deliver(by.id, text)) emit("workcell.result_delivered", `The result of ${cell.name} went to ${by.name}`, { machine_id: by.machine_id, cell_id: by.id }, { from: cell.id });
}

let listening = false;

export function registerCapabilitiesForStandingUpWorkcells(): void {
  if (!listening) {
    listening = true;
    onEvent((event) => {
      const how = /^cell\.(finished|failed|killed)$/.exec(event.type)?.[1];
      const cell = how && event.cell_id ? cells.get(event.cell_id) : null;
      if (cell?.stood_up_by) whenAWorkcellThatWasStoodUpEnds(cell, how!);
    });
  }

  const standUpArguments = {
    goal: "the work that it must do and what you want back. Write the goal complete in itself, because it knows nothing that you know",
    name: "optional: a short name for it",
    with_my_work: "optional, default true: it starts from a copy of your workspace as it is now. Give false for an empty workspace",
    credentials: "optional: the credentials of yours that it gets (names with commas between them, or none). Default: the credentials that you have",
    with_my_memory: "optional, default true: it has the same notes and memory stores as you. Give false for an agent that must judge, review or research with nothing that colors it",
    max_tokens: "optional: a maximum of tokens for it, less than your own limit", max_minutes: "optional: fewer minutes than your own limit",
    max_tokens_with_helpers: "optional: a maximum of tokens for it and all the agents that it starts, together",
    it_may_stand_up_workcells: "optional, default false: if it can start agents itself, from the same count",
  };
  const { with_my_work: _noCopyForAHelper, ...helperArguments } = standUpArguments;

  registerCapability({
    name: START_A_HELPER,
    description: "Start a helper: a different agent that works in your workcell, on the same files as you, with a first message that you write and a context of its own. Its summary comes back to you when it stops. An agent gets this capability only if the user gives it.",
    arguments: helperArguments, risk: "write_local", default_gate: "logged",
    describe: (cell, args) => describeStandingUp(cell, args, "in_my_workcell"),
    handle: (cell, args) => standUp(cell, args, "in_my_workcell"),
  });

  registerCapability({
    name: STAND_UP_BESIDE_ME,
    description: "Make a workcell of your own on this machine, as a different Unix user with its own agent, goal and context. Its summary comes back to you when it stops. A workcell gets this capability only if the user gives it.",
    arguments: standUpArguments, risk: "write_local", default_gate: "logged",
    describe: (cell, args) => describeStandingUp(cell, args, "beside"),
    handle: (cell, args) => standUp(cell, args, "beside"),
  });

  registerCapability({
    name: STAND_UP_ON_ITS_OWN_MACHINE,
    description: "Make a workcell of your own on a new machine with the same network profile as your machine. Use it for work that can disturb your work or that needs its own services. It starts more slowly than a workcell beside you. A workcell gets this capability only if the user gives it.",
    arguments: standUpArguments, risk: "write_local", default_gate: "logged",
    describe: (cell, args) => describeStandingUp(cell, args, "own_machine"),
    handle: (cell, args) => standUp(cell, args, "own_machine"),
  });

  registerCapability({
    name: "workcell.results",
    description: "Lists the workcells that you made: the state of each, what each does, and the summary of each that stopped. With wait_seconds, the call waits until the named workcell (or all of them) stops.",
    arguments: { workcell: "optional: only this workcell, with its full summary", wait_seconds: "optional, at most 1700: the number of seconds to wait until it stops. Give the bash tool a larger timeout_seconds" },
    risk: "read_only", default_gate: "free",
    describe: (cell, args) => {
      if (args.workcell !== undefined && args.workcell !== "") oneOfMine(cell, args.workcell);
      return { title: "Read the results of the workcells that it made", explanation: args.workcell ? `It reads the results of ${String(args.workcell)}.` : "It reads the results of all of them." };
    },
    handle: (cell, args) => results(cell, args),
  });

  registerCapability({
    name: "workcell.tell",
    description: "Send a message to a workcell that you made. A running workcell reads the message before its next step. A workcell that stopped starts again with all that it knows and this message.",
    arguments: { workcell: "its name", text: "the message" },
    risk: "write_local", default_gate: "logged",
    describe: (cell, args) => {
      const other = oneOfMine(cell, args.workcell), text = requireString(args, "text", 8000);
      if (other.state === "killed") throw new Error(`${other.name} was killed and cannot get a message. If the work is still necessary, make a different workcell.`);
      if (machines.get(other.machine_id)?.state !== "running") throw new Error(`the machine of ${other.name} is not running`);
      return { title: `${cell.name} tells ${other.name}: ${text.replace(/\s+/g, " ").slice(0, 100)}`, explanation: `One workcell sends a message to a workcell that it made.${hasEnded(other) ? ` ${other.name} stopped and starts again.` : ""}`, destination: other.name, payload_sample: text.slice(0, 2000) };
    },
    handle: async (cell, args) => {
      const other = oneOfMine(cell, args.workcell), text = requireString(args, "text", 8000);
      const message = `[from workcell ${cell.name}, which stood you up; this is not from the user] ${text}`;
      emit("workcell.told", `${cell.name} to ${other.name}: ${text.replace(/\s+/g, " ").slice(0, 200)}`, { machine_id: other.machine_id, cell_id: other.id }, { from: cell.id, text });
      emit("workcell.told", `To ${other.name}: ${text.replace(/\s+/g, " ").slice(0, 200)}`, { machine_id: cell.machine_id, cell_id: cell.id }, { to: other.id, text });
      if (isRunning(other.id) && deliver(other.id, message)) return { workcell: other.name, delivered: "it reads this before its next step" };
      if (cells.get(other.id)?.state === "killed") throw new Error(`${other.name} was killed`);
      startAgent(other.id, message);
      return { workcell: other.name, delivered: "It stopped, and started again with this message. Its new summary comes to you when it stops." };
    },
  });

  registerCapability({
    name: "workcell.signal",
    description: "Pause, resume or kill a workcell that you made. If you kill a workcell, you also kill the workcells that it made.",
    arguments: { workcell: "its name", signal: "pause, resume or kill" },
    risk: "write_local", default_gate: "logged",
    describe: (cell, args) => {
      const other = oneOfMine(cell, args.workcell), signal = String(args.signal ?? "");
      if (!["pause", "resume", "kill"].includes(signal)) throw new Error('"signal" must be pause, resume or kill');
      if (signal === "pause" && !["running", "waiting"].includes(other.state)) throw new Error(`${other.name} is ${other.state}. You can pause only a running workcell.`);
      if (signal === "resume" && other.state !== "paused") throw new Error(`${other.name} is ${other.state}, not paused`);
      if (signal === "kill" && hasEnded(other)) throw new Error(`${other.name} already stopped (${other.state})`);
      return { title: `${cell.name} sends ${signal} to ${other.name}`, explanation: "One workcell sends a signal to a workcell that it made.", destination: other.name };
    },
    handle: async (cell, args) => {
      const other = oneOfMine(cell, args.workcell), signal = String(args.signal);
      const by = `${cell.name}, which made it`;
      if (signal === "pause") await pause(other.id, by);
      else if (signal === "resume") await resume(other.id, by);
      else await kill(other.id, `killed by ${by}`);
      emit("workcell.signalled", `${cell.name} sent ${signal} to ${other.name}`, { machine_id: cell.machine_id, cell_id: cell.id }, { to: other.id, signal });
      return { workcell: other.name, state: cells.get(other.id)?.state };
    },
  });

  registerCapability({
    name: "workcell.fetch_work",
    description: "Bring the work of a workcell that you made into your workspace as a git branch: its commits, and on top of them all that it did not commit. Nothing of yours changes until you merge.",
    arguments: { workcell: "its name" },
    risk: "write_local", default_gate: "logged",
    describe: (cell, args) => {
      const other = oneOfMine(cell, args.workcell);
      if (machines.get(other.machine_id)?.state !== "running") throw new Error(`the machine of ${other.name} is not running`);
      return { title: `${cell.name} takes the work of ${other.name}`, explanation: `The state of the workspace of ${other.name} goes into the workspace of ${cell.name} as the branch from/${other.name}, through the host.`, destination: cell.name };
    },
    handle: async (cell, args) => {
      const other = oneOfMine(cell, args.workcell);
      if (ownerOfTheWorkspace(other).id === ownerOfTheWorkspace(cell).id) throw new Error(`${other.name} works on the same files as you. Its changes are in your workspace now, and there is nothing to bring.`);
      const state = await cellShell(other, "git rev-parse -q --verify HEAD; echo ---; git status --porcelain | head -1", { timeout_ms: 30_000 });
      const [head, dirty] = state.output.split("---").map((part) => part.trim());
      let commit = head, includes = "its commits";
      if (!/^[0-9a-f]{40}$/.test(head) || dirty) {
        if (!/^[0-9a-f]{40}$/.test(head) && !dirty) throw new Error(`${other.name} has nothing in its workspace`);
        commit = (await checkpoint(other, `as taken by ${cell.name}`)).commit;
        includes = "its commits, and one commit on top of them that holds what it did not commit";
      } else await exportCommit(other, head, `refs/handed-over/${Date.now()}`);
      const branch = `from/${other.name}`;
      await bringCommitInto(cell, landingRepo(other), commit, branch);
      emit("workcell.work_fetched", `${cell.name} took the work of ${other.name} as the branch ${branch}`, { machine_id: cell.machine_id, cell_id: cell.id }, { from: other.id, commit, branch });
      return { branch, commit, includes, next: `git log --oneline ${branch} | head; git diff HEAD...${branch}; git merge ${branch}` };
    },
  });
}

/** For the boundary view: the workcells in one workcell's line, as far as the user needs them next to it. */
export function standingUpSummary(cell: Cell) {
  const line = countInLine(cell);
  const short = (other: Cell) => ({ id: other.id, name: other.name, state: other.state, machine: machines.get(other.machine_id)?.name ?? "", goal: other.goal.slice(0, 200), stood_up_by: other.stood_up_by });
  const by = cell.stood_up_by ? cells.get(cell.stood_up_by) : null;
  return {
    may: mayStandUpWorkcells(cell.capabilities),
    beside: cell.capabilities[STAND_UP_BESIDE_ME] ?? null, on_its_own_machine: cell.capabilities[STAND_UP_ON_ITS_OWN_MACHINE] ?? null,
    stood_up: line.stood_up, at_most: line.at_most, count_kept_on: { id: line.root.id, name: line.root.name },
    stood_up_by: by ? { id: by.id, name: by.name } : cell.stood_up_by ? { id: cell.stood_up_by, name: "(removed)" } : null,
    workcells: stoodUpBy(cell).map(short),
  };
}
