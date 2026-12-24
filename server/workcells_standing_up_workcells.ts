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
import { cells, machines, rootOf, stoodUpBy, tokensOfItsTeam } from "./registry.ts";
import { emit, onEvent } from "./store.ts";
import {
  copyTheOtherFiles, createCell, createMachine, destroyMachine, machineOf, checkpoint, landingRepo, exportCommit, bringCommitInto, cellShell,
  mayStandUpWorkcells, ownerOfTheWorkspace, LOAD_A_SAVE_STATE, START_A_HELPER, STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE, FOR_WORKING_WITH_STOOD_UP_WORKCELLS,
  ASK_THE_USER,
} from "./machines.ts";
import { giveWhatTheSavedAgentKnew, roomForOneMessage, startAgent, deliver, isRunning, pause, resume, kill, secondsLeftForCommand } from "./agent/loop.ts";
import { withToolsOfItsStores } from "./memory_stores.ts";
import { agentOf, noteThatItWasLoaded, saveStateNamed, saveStatesInTheWorkcellOf, type SaveState } from "./save_states_of_agents.ts";
import { theWorkcellGotTextOfAnAgent } from "./a_workcell_that_read_untrusted_data.ts";
import { pluginsLoadSaveStatesWith } from "./plugins.ts";
import { teamChannelOf } from "./channels_for_agents_people_and_gateways.ts";
import type { Cell, GateLevel, Machine } from "./types.ts";

const ENDED = ["finished", "failed", "killed"];
const hasEnded = (cell: Cell) => ENDED.includes(cell.state);

/** Workcells being stood up right now, by the workcell at the top of their line, so two requests at once cannot both take the last place. */
const beingStoodUp = new Map<string, number>();

function countInLine(cell: Cell): { root: Cell; stood_up: number; at_most: number } {
  const root = rootOf(cell);
  // The limit is on the agents that work at one time. One that ended (finished, failed or killed) frees its place, so
  // that an agent can put a new helper where one failed. The token limits are the guard against waste.
  return { root, stood_up: stoodUpBy(root).filter((other) => !hasEnded(other)).length + (beingStoodUp.get(root.id) ?? 0), at_most: root.limits.max_workcells_stood_up };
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

/** A task or a message for a different agent has the size that a model reads in one piece. The size comes from the context of the model: it is no fixed number. */
function notTooLong(caller: Cell, text: string, name: string): string {
  const room = roomForOneMessage(caller);
  if (text.length > room) throw new Error(`the argument "${name}" has ${text.length} characters, and the most is ${room}. Write the details to a file in the workcell, and give the name of the file in a shorter text`);
  return text;
}

/** Work out the workcell that is being asked for, refusing what cannot be had. Runs before anyone is asked to decide. */
function planFor(caller: Cell, args: Record<string, unknown>, where: Plan["where"]): Plan {
  const goal = notTooLong(caller, requireString(args, "goal", Infinity), "goal").trim();
  const machine = machineOf(caller);
  if (machine.state !== "running") throw new Error("the machine of this workcell is not running");
  const line = countInLine(caller);
  if (line.stood_up >= line.at_most) {
    throw new Error(`The limit of workcells that work for you at one time is reached: ${line.stood_up} of ${line.at_most}${line.root.id === caller.id ? "" : ` (the count is for all the workcells under ${line.root.name})`}. When one of them ends, its place is free. Until then, use the workcells that you have. If the limit stops your work, say so in your summary. Only the user can increase the limit.`);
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
  // A helper of an agent that can start agents can bring back an agent of the same workcell from a save state, and no more.
  const mayBringBack = mayStandUpWorkcells(caller.capabilities) || LOAD_A_SAVE_STATE in caller.capabilities;
  if (!mayStandUp) for (const name of [START_A_HELPER, STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE, ...Object.keys(FOR_WORKING_WITH_STOOD_UP_WORKCELLS)]) delete capabilities[name];
  if (mayBringBack && where === "in_my_workcell") capabilities[LOAD_A_SAVE_STATE] ??= "logged"; else if (!mayStandUp) delete capabilities[LOAD_A_SAVE_STATE];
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
      : `${caller.name} starts an agent ${where === "beside" ? `with a workcell of its own on ${machine.name}` : "on a machine of its own"}: ${plan.goal.replace(/\s+/g, " ").slice(0, 100)}`,
    explanation: [
      where === "in_my_workcell" ? `The helper "${plan.name}" works on the files of ${ownerOfTheWorkspace(caller).name}, as a Unix user of its own. No lock stops two agents that change the same file.` :
      where === "beside" ? `The new agent "${plan.name}" gets a workcell of its own on the machine ${machine.name}, and a Unix user of its own.` : `The new agent "${plan.name}" gets a workcell of its own on a new machine with the same network profile as ${machine.name} (${machine.network.profile}) and the same size.`,
      `${caller.name} writes its first message. The user does not.`,
      `It gets only what ${caller.name} has: the model ${caller.model} · credentials: ${plan.credentials.join(", ") || "none"} · ${plan.limits.max_tokens > 0 || plan.limits.max_minutes > 0 ? `its own limit of ${[...(plan.limits.max_minutes > 0 ? [`${plan.limits.max_minutes} minutes`] : []), ...(plan.limits.max_tokens > 0 ? [`${plan.limits.max_tokens} tokens`] : [])].join(" and ")}` : "no limit of its own"}.`,
      plan.with_my_memory ? `It has the same notes and memory stores as ${caller.name}.` : "It gets no notes and no memory store.",
      ...(where === "in_my_workcell" ? [] : [plan.with_my_work ? `It starts from a copy of the workspace of ${caller.name} as it is now.` : "It starts with an empty workspace."]),
      plan.may_stand_up ? "It can start agents itself, from the same count." : "It cannot start agents itself.",
      `With it, ${line.stood_up + 1} of at most ${line.at_most} agents work at one time under ${line.root.name}.`,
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
    const handed = plan.with_my_work && caller.workspace ? await checkpoint(caller, `as handed to ${plan.name}`) : null;
    const from = handed && caller.workspace ? { bare_repo: landingRepo(caller), ref: handed.commit, workspace: caller.workspace } : undefined;
    // Each other repository of the caller comes too, from the same checkpoint.
    const moreFrom = handed ? (caller.more_workspaces ?? []).flatMap((workspace) => { const at = handed.more.find((one) => one.repo === workspace.repo_path); return at ? [{ bare_repo: landingRepo(caller, workspace), ref: at.commit, workspace }] : []; }) : [];
    let machine = parentMachine;
    if (where === "own_machine") {
      made = machine = await createMachine({ network: structuredClone(parentMachine.network), cells_have_root: parentMachine.cells_have_root, limits: { ...parentMachine.limits }, image: parentMachine.image, runtime: parentMachine.runtime ?? "" });
      machine.stood_up_by_cell = caller.id;
      machines.save(machine);
    }
    child = await createCell({
      machine_id: machine.id, name: plan.name, goal: plan.goal, model: caller.model,
      capabilities: plan.capabilities, exactly_these_capabilities: true, credentials: plan.credentials,
      who_decides: { ...caller.who_decides }, group: caller.group, open_repositories: caller.open_repositories.filter((grant) => plan.credentials.includes(grant.credential)),
      // The memory stores of the caller are attached to the workcell it stands up, in the same way. That is how many workcells use one store.
      memory: plan.with_my_memory ? { reads: [...caller.memory.reads], writes: [...caller.memory.writes], stores: (caller.memory.stores ?? []).map((attachment) => ({ ...attachment })) } : { reads: [], writes: [], stores: [] }, limits: plan.limits,
      parent_cell: from ? caller.id : null, stood_up_by: caller.id, from, ...(moreFrom.length ? { more_from: moreFrom } : {}),
      ...(where === "in_my_workcell" ? { in_workcell_of: ownerOfTheWorkspace(caller) } : {}),
      // A new agent gets the skills of the agent that started it, and no persona.
      skills: [...(caller.skills ?? [])],
    });
    // A copy of the work is a copy of all the files: also those that git ignores, and those outside the repositories.
    const otherFiles = from ? await copyTheOtherFiles(caller, child).then(() => true, (error: unknown) => {
      emit("workspace.note", `${child!.name} has the repositories of ${caller.name}, but the other files did not come: ${String((error as Error)?.message || error).slice(0, 200)}`, { machine_id: child!.machine_id, cell_id: child!.id });
      return false;
    }) : false;
    const place = where === "in_my_workcell" ? `as a helper in the workcell of ${ownerOfTheWorkspace(caller).name}` : where === "beside" ? `with a workcell of its own on ${machine.name}` : `on its own machine ${machine.name}`;
    emit("workcell.stood_up", `${caller.name} made ${child.name} ${place}: ${plan.goal.replace(/\s+/g, " ").slice(0, 140)}`, { machine_id: caller.machine_id, cell_id: caller.id }, { workcell: child.id, name: child.name, machine: machine.id, goal: plan.goal, where });
    // An agent and its helpers have a channel, so that each of them can tell the others what it changes.
    if (where === "in_my_workcell") teamChannelOf(ownerOfTheWorkspace(caller), child);
    emit("workcell.stood_up_by", `${caller.name} started this agent and wrote its goal`, { machine_id: machine.id, cell_id: child.id }, { by: caller.id });
    theWorkcellGotTextOfAnAgent(child.id, cells.get(caller.id));
    startAgent(child.id);
    // The new one is counted as a record now, and still once more as being stood up until this call returns.
    const line = countInLine(caller);
    return {
      workcell: child.name, machine: machine.name, unix_user: child.unix_user, state: "running",
      started_from: where === "in_my_workcell" ? "your workspace itself: it works on the same files as you, at the same time" : from ? `a copy of your files as they are now (commit ${from.ref.slice(0, 12)})${otherFiles ? ", with the files that git ignores and the files outside the repositories" : ". Only the repositories came: the files that git ignores (installed packages, build output) did not"}. Its home folder is /home/${child.unix_user}, not yours` : "an empty workspace",
      at_work_now: `${line.stood_up - 1} of at most ${line.at_most} at one time`,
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

/** No place is free for one more agent at this moment. The one that asked can ask again later, or a different agent can. */
export class NoPlaceForOneMoreAgent extends Error {}

/**
 * The limits of an agent that comes back. Its tokens count for the limit of the agent at the top of its line, as
 * those of each agent do, so it gets no second set. If the first agent had a limit of minutes or turns, the one that
 * comes back gets what was not used; when nothing is left, a quarter, because the correction of one fault is a small
 * part of the work.
 */
function limitsForTheOneThatComesBack(first: Cell): Cell["limits"] {
  const left = (most: number, used: number) => (most > 0 ? Math.max(Math.ceil(most / 4), Math.floor(most - used)) : most);
  return {
    ...first.limits,
    max_minutes: left(first.limits.max_minutes, first.minutes_worked ?? 0),
    max_tokens: first.limits.max_tokens,
    max_turns: left(first.limits.max_turns, first.usage.turns),
  };
}

/**
 * Load a save state: bring the agent back as a helper in its workcell, with what it knew at that moment and with the
 * reason that it is back. The first agent is not changed. `by` is the agent that asks, or null for the user.
 * It gets what the first agent had. Its limits are what the first agent did not use.
 */
export async function bringBackFromASaveState(by: Cell | null, save: SaveState, why: string): Promise<Cell> {
  const first = agentOf(save);
  if (!first) throw new Error(`the agent of the save state ${save.name} is in no record now`);
  const owner = ownerOfTheWorkspace(first);
  if (by && ownerOfTheWorkspace(by).id !== owner.id) throw new Error(`${save.name} is not a save state of your workcell`);
  if (by && !(LOAD_A_SAVE_STATE in by.capabilities)) throw new Error("you do not have the capability to bring back an agent from a save state. The agent that started you can do it.");
  const machine = machineOf(owner);
  if (machine.state !== "running") throw new Error(`the machine of ${owner.name} is not running`);
  const top = rootOf(owner);
  if (!top.stays && top.limits.max_tokens > 0 && tokensOfItsTeam(top) >= top.limits.max_tokens) throw new Error(`${top.name} and the agents that it started used all of its ${top.limits.max_tokens} tokens. The user can increase that limit; then the agent can come back.`);
  const line = countInLine(owner);
  if (line.stood_up >= line.at_most) throw new NoPlaceForOneMoreAgent(`No place is free now: ${line.stood_up} of at most ${line.at_most} agents work under ${line.root.name}. When one of them ends, its place is free.`);
  const root = rootOf(owner);
  beingStoodUp.set(root.id, (beingStoodUp.get(root.id) ?? 0) + 1);
  try {
    const capabilities = { ...first.capabilities };
    // The agent that comes back is a helper. If the first one was the agent of the workcell, it does not ask the user.
    delete capabilities[ASK_THE_USER];
    const back = await createCell({
      machine_id: machine.id, name: nameNobodyHas(`${first.name.replace(/-back(-\d+)?$/, "").slice(0, 27).replace(/-+$/, "")}-back`), goal: `Continue the work of ${first.name} from the save state ${save.name}, for this one task: ${why}`, model: first.model,
      capabilities, exactly_these_capabilities: true, credentials: [...first.credentials],
      who_decides: { ...first.who_decides }, group: first.group, open_repositories: [...first.open_repositories],
      memory: { reads: [...first.memory.reads], writes: [...first.memory.writes], stores: (first.memory.stores ?? []).map((attachment) => ({ ...attachment })) },
      limits: limitsForTheOneThatComesBack(first), parent_cell: null, stood_up_by: owner.id, in_workcell_of: owner, skills: [...(first.skills ?? [])],
    });
    const messages = giveWhatTheSavedAgentKnew(first, back, save.at, save.label || save.name, why);
    noteThatItWasLoaded(save, back, by?.id ?? "user");
    const who = by ? by.name : "The user";
    emit("save_state.loaded", `${who} brought ${first.name} back as ${back.name} from the save state ${save.name} (${messages} messages): ${why.replace(/\s+/g, " ").slice(0, 140)}`,
      { machine_id: owner.machine_id, cell_id: owner.id }, { save: save.id, name: save.name, first: first.id, workcell: back.id, by: by?.id ?? "user", why });
    teamChannelOf(owner, back);
    emit("workcell.stood_up_by", `${who} brought this agent back from the save state ${save.name} of ${first.name}`, { machine_id: machine.id, cell_id: back.id }, { by: by?.id ?? "user", save: save.id });
    startAgent(back.id);
    return back;
  } finally {
    const left = (beingStoodUp.get(root.id) ?? 1) - 1;
    if (left > 0) beingStoodUp.set(root.id, left); else beingStoodUp.delete(root.id);
  }
}

pluginsLoadSaveStatesWith(async (by, name, why) => {
  const save = saveStateNamed(name);
  if (!save) throw new Error(`there is no save state "${name}"`);
  try { return await bringBackFromASaveState(by, save, why); } catch (error) { if (error instanceof NoPlaceForOneMoreAgent) Object.assign(error, { no_place: true }); throw error; }
});

/** One of the workcells the caller stood up, or that those stood up, by name or id. Anyone else's is as if it did not exist. */
function oneOfMine(caller: Cell, reference: unknown): Cell {
  const mine = stoodUpBy(caller);
  const text = typeof reference === "string" ? reference.trim() : "";
  if (!text) throw new Error(`Give the workcell with workcell=<name>. The workcells that you made: ${mine.map((cell) => cell.name).join(", ") || "none"}`);
  const found = mine.filter((cell) => cell.id === text || cell.name === text);
  if (found.length !== 1) throw new Error(`there is no workcell "${text}" among the workcells that you made (${mine.map((cell) => cell.name).join(", ") || "you made none"})`);
  return found[0];
}

function reportOn(caller: Cell, cell: Cell, wholeResult: boolean, itsSummaryComesAsAMessage = false) {
  if (cell.result) theWorkcellGotTextOfAnAgent(caller.id, cell);
  const result = cell.result ?? "";
  const above = cell.stood_up_by && cell.stood_up_by !== caller.id ? cells.get(cell.stood_up_by)?.name : undefined;
  return {
    workcell: cell.name, state: cell.state, goal: oneLine(cell.goal),
    ...(cell.status_line ? { doing: cell.status_line } : {}),
    ...(cell.waiting_on ? { waiting_on: cell.waiting_on } : {}),
    ...(itsSummaryComesAsAMessage ? { result: "It stopped while you waited. Its summary comes to you as a message after this command." }
      : hasEnded(cell) || result ? { result: wholeResult || result.length <= 1500 ? result.slice(0, 12000) : `${result.slice(0, 1500)} … [cut. Pass workcell=${cell.name} to get all of it]` } : {}),
    ...(cell.tests ? { tests: cell.tests.passed === true ? "passed when the control plane ran them" : cell.tests.passed === false ? "failed when the control plane ran them" : "did not complete in time" } : {}),
    machine: machines.get(cell.machine_id)?.name ?? "(removed)", ...(cell.in_workcell_of ? { works_in: "your workspace" } : {}),
    tokens: `${cell.usage.prompt_tokens + cell.usage.completion_tokens}${cell.limits.max_tokens > 0 ? ` of ${cell.limits.max_tokens}` : ""}`,
    ...(above ? { stood_up_by: above } : {}),
  };
}

/** The start of a goal, to know which workcell is which. */
const oneLine = (text: string) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > 120 ? `${line.slice(0, 120)}…` : line; };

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
  const began = Date.now(), goingAtTheStart = new Set(stillGoing().map((cell) => cell.id));
  while (wait > 0 && stillGoing().length && Date.now() - began < wait * 1000 && cells.get(caller.id)?.state !== "killed") await sleep(400);
  const going = stillGoing();
  const waited = Math.round((Date.now() - began) / 1000);
  return {
    workcells: watched().map((cell) => reportOn(caller, cell, !!one, wait > 0 && goingAtTheStart.has(cell.id) && hasEnded(cell))),
    still_going: going.map((cell) => cell.name),
    ...(Number(args.wait_seconds) > 0 ? { waited_seconds: waited } : {}),
    ...(!watched().length ? { note: "You made no workcells." }
      : going.length && cutShort && Number(args.wait_seconds) > 0 ? { note: `After ${waited} seconds, at least one workcell did not stop. The wait stopped early because the timeout of your bash call was near. Call again. To wait longer in one call, give the bash tool a timeout_seconds larger than wait_seconds.` }
      : going.length && Number(args.wait_seconds) > 0 ? { note: `After ${waited} seconds, at least one workcell did not stop. Call again to continue the wait, or do other work. The summary comes to you as a message when the workcell stops. \`sf call steps.read workcell=<name>\` shows what one of them does now.` } : {}),
  };
}

function whenAWorkcellThatWasStoodUpEnds(cell: Cell, how: string): void {
  const by = cell.stood_up_by ? cells.get(cell.stood_up_by) : null;
  if (!by) return;
  // The summary always goes as a message, also to one that waits in workcell.results: an agent that reads only the
  // states in the answer of that call (with grep, or with the output thrown away) does not lose the summary.
  const text = [
    `[from workcell ${cell.name}, which you stood up; this is not from the user] It ${how === "finished" ? "finished" : how === "failed" ? "stopped without finishing" : "was stopped"}.`,
    cell.in_workcell_of ? "It worked on the files of your workspace, so its changes are there now." : "",
    cell.tests ? `Its tests ${cell.tests.passed === true ? "passed" : cell.tests.passed === false ? "failed" : "did not end in time"} when the control plane ran them (${cell.tests.command}).` : "",
    `Its summary:\n${(cell.result ?? "(none)").slice(0, 12000)}`,
    how === "failed" ? `It did not write a summary: the line above is why it stopped. \`sf call workcell.tell workcell=${cell.name} text="…"\` starts it again with what it knows. Its place is free, so you can also start a new one.`
    : cell.in_workcell_of ? `\`sf call workcell.tell workcell=${cell.name} text="…"\` asks it for more.` : `\`sf call workcell.fetch_work workcell=${cell.name}\` brings its commits into your workspace; \`sf call workcell.tell workcell=${cell.name} text="…"\` asks it for more.`,
  ].filter(Boolean).join("\n");
  if (!deliver(by.id, text)) return;
  theWorkcellGotTextOfAnAgent(by.id, cell);
  emit("workcell.result_delivered", `The result of ${cell.name} went to ${by.name}`, { machine_id: by.machine_id, cell_id: by.id }, { from: cell.id });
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
    max_tokens: "optional: a maximum of tokens for it, less than your own limit", max_minutes: "optional: fewer minutes than your own limit", max_turns: "optional: fewer turns than your own limit",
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
    name: LOAD_A_SAVE_STATE,
    description: "Bring back an agent of your workcell that is gone, from a save state: a new helper starts with what that agent knew at that moment, and with the reason that you write. Use it when work of that agent has a fault and the agent is no longer there. With no arguments, it lists the save states of your workcell.",
    arguments: { save: "the name of the save state, for example story@item-5-to-verify", why: "what the agent must do now: the fault that was found, and where" },
    risk: "write_local", default_gate: "logged",
    describe: (cell, args) => ({ title: `${cell.name} brings an agent back from the save state ${String(args.save ?? "")}`, explanation: "A new helper starts in the same workcell with the conversation of the first agent up to the save state. It gets what the first agent had. Its limits are what the first agent did not use. It does the one task that you give it and then it stops.", destination: machineOf(cell).name, payload_sample: String(args.why ?? "").slice(0, 2000) }),
    handle: async (cell, args) => {
      if (args.save === undefined || args.save === "") {
        return { save_states: saveStatesInTheWorkcellOf(cell).map((save) => ({ save: save.name, agent: save.cell_name, at: save.at, of: save.label, agent_is_now: agentOf(save)?.state ?? "gone", brought_back: save.loaded.length })) };
      }
      const save = saveStateNamed(requireString(args, "save", 200));
      if (!save || ownerOfTheWorkspace(cell).id !== save.workcell_of) throw new Error(`there is no save state "${String(args.save)}" in your workcell. To see them: sf call ${LOAD_A_SAVE_STATE}`);
      const first = agentOf(save);
      if (first && !hasEnded(first)) throw new Error(`${first.name} is still there (${first.state}), so it is not brought back. Tell it what you found: post on the channel of the team, or ask the agent that started you.`);
      const back = await bringBackFromASaveState(cell, save, notTooLong(cell, requireString(args, "why", Infinity), "why").trim());
      return { workcell: back.name, state: "running", continues: `${save.cell_name}, from ${save.name}`, next: `It works in your workcell. Its summary goes to ${ownerOfTheWorkspace(cell).name} when it stops.` };
    },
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
      return { title: "Read the results of the agents that it started", explanation: args.workcell ? `It reads the results of ${String(args.workcell)}.` : "It reads the results of all of them." };
    },
    handle: (cell, args) => results(cell, args),
  });

  registerCapability({
    name: "workcell.tell",
    description: "Send a message to a workcell that you made. A running workcell reads the message before its next step. A workcell that stopped starts again with all that it knows and this message.",
    arguments: { workcell: "its name", text: "the message" },
    risk: "write_local", default_gate: "logged",
    describe: (cell, args) => {
      const other = oneOfMine(cell, args.workcell), text = notTooLong(cell, requireString(args, "text", Infinity), "text");
      if (other.state === "killed") throw new Error(`${other.name} was stopped and cannot get a message. If the work is still necessary, make a different workcell.`);
      if (machines.get(other.machine_id)?.state !== "running") throw new Error(`the machine of ${other.name} is not running`);
      // A workcell that ended and starts again takes a place again.
      const line = countInLine(cell);
      if (hasEnded(other) && line.stood_up >= line.at_most) throw new Error(`${other.name} stopped, and the message would start it again, but the limit of workcells that work for you at one time is reached: ${line.stood_up} of ${line.at_most}. Send the message when one of them ends.`);
      return { title: `${cell.name} tells ${other.name}: ${text.replace(/\s+/g, " ").slice(0, 100)}`, explanation: `One agent sends a message to an agent that it started.${hasEnded(other) ? ` ${other.name} stopped and starts again.` : ""}`, destination: other.name, payload_sample: text.slice(0, 2000) };
    },
    handle: async (cell, args) => {
      const other = oneOfMine(cell, args.workcell), text = notTooLong(cell, requireString(args, "text", Infinity), "text");
      const message = `[from workcell ${cell.name}, which stood you up; this is not from the user] ${text}`;
      theWorkcellGotTextOfAnAgent(other.id, cells.get(cell.id));
      emit("workcell.told", `${cell.name} to ${other.name}: ${text.replace(/\s+/g, " ").slice(0, 200)}`, { machine_id: other.machine_id, cell_id: other.id }, { from: cell.id, text });
      emit("workcell.told", `To ${other.name}: ${text.replace(/\s+/g, " ").slice(0, 200)}`, { machine_id: cell.machine_id, cell_id: cell.id }, { to: other.id, text });
      if (isRunning(other.id) && deliver(other.id, message)) return { workcell: other.name, delivered: "it reads this before its next step" };
      if (cells.get(other.id)?.state === "killed") throw new Error(`${other.name} was stopped`);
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
      return { title: `${cell.name} sends ${signal} to ${other.name}`, explanation: "One agent sends a signal to an agent that it started.", destination: other.name };
    },
    handle: async (cell, args) => {
      const other = oneOfMine(cell, args.workcell), signal = String(args.signal);
      const by = `${cell.name}, which made it`;
      if (signal === "pause") await pause(other.id, by);
      else if (signal === "resume") await resume(other.id, by);
      else await kill(other.id, `stopped by ${by}`);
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
