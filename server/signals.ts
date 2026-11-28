// Signals: what the user does to work that is already under way. Every button in the UI, every line typed into the
// signal console and every spoken instruction ends up as one of the structured signals below, applied by one
// function and written to the timeline. Free text is compiled into signals by a model, and what it compiled is
// shown back to the user before anything is applied: the model proposes, it never applies.
import { emit, get, now } from "./store.ts";
import { approvals, cells, credentials, decidingAgents, machines, models, rootOf, stoodUpBy, DEFAULT_DECIDING_AGENT, DEFAULT_MAX_WORKCELLS_STOOD_UP } from "./registry.ts";
import { agentName, asIfDefined, checkWho, covers, forgetAgentEverywhere, groupName, groups, keyInWords, keysFor, rulesOfGroup, rulesOfGroups, saveRulesOfGroup, saveStanding, standing, EVERYTHING, ME, NOBODY } from "./deciders.ts";
import { checkScope, listScopes, memoryChange, scopeInWords, scopeOfRepository, undoMemoryChange } from "./memory.ts";
import { attachStore, attachmentsOf, checkAttachments, detachStore, findStore } from "./memory_stores.ts";
import { decideApproval } from "./gates.ts";
import { allCapabilities, capability as findCapability } from "./broker.ts";
import { checkpoint, forkCell, landBranch, removeCell, rollback, writeCellEnvironment, withWhatStandingUpNeeds, ASK_THE_USER, DEFAULT_CAPABILITIES, START_A_HELPER, STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE } from "./machines.ts";
import { isRunning, kill, pause, resume, runTests, startAgent, tell } from "./agent/loop.ts";
import { chatJson } from "./agent/providers.ts";
import { PROFILE_TEXT } from "./policy.ts";
import { planSpawn, repositoryGrant, spawn, type SpawnRequest } from "./spawn.ts";
import { channelName, connectTelegram, disconnectGateways, findChannel, joinChannel, leaveChannel, makeChannel, post as postOnChannel, removeChannel } from "./channels_for_agents_people_and_gateways.ts";
import { channels } from "./registry.ts";
import { GATE_LEVELS, type Cell, type GateLevel, type Machine, type NetworkProfile } from "./types.ts";
import { namesOfWays, setOneWay, setWaysToBeTold, waysToBeTold, TELL_IN_WORDS, type Tell } from "./workcells_that_need_attention.ts";

export interface Signal {
  type: string;
  /** Workcell id or name; "all" for pause, resume, kill and tell. */
  cell?: string;
  /** Instead of a workcell: the name of a group, for the signals that can be given to several workcells at once. */
  group?: string;
  /** With a workcell: also every workcell it stood up, and the ones those stood up. */
  with_those_it_stood_up?: boolean | string;
  /** Machine id or name, for the network signals. */
  machine?: string;
  [argument: string]: unknown;
}

/** "everything": the standing settings, which hold for every workcell. "cell or everything": one workcell if one is named, otherwise the standing settings. */
export interface SignalDescription { type: string; target: "cell" | "machine" | "approval" | "nothing yet" | "everything" | "cell or everything"; arguments: Record<string, string>; what: string }

export const SIGNALS: SignalDescription[] = [
  { type: "spawn", target: "nothing yet", what: "create new workcells and start them", arguments: {
    repo_path: "path of the repository to work on (optional)", goals: "list with one goal per workcell; repeat the same goal for several attempts at one thing",
    network: Object.keys(PROFILE_TEXT).join(" | "), approved_domains: "list of host names, with the profile approved_domains",
    placement: "shared_machine | machine_each | name of a running machine", credentials: "list of stored credential names to grant (default none)",
    capabilities: 'object of capability name to gate, to differ from the defaults, e.g. {"github.pr.create_draft": "denied"}', model: "configured model id (optional)",
    open_repositories: 'list of repositories these workcells may push to and change with nobody asked: "origin" for the repository being worked on, or "owner/name"',
    who_decides: 'object saying who decides held requests for these workcells, e.g. {"everything": "nobody"} or {"web": "reviewer"}; the values are me, nobody or a deciding agent',
    group: "name of a group to put these workcells in, only when the user names one",
    memory: 'object, only when the user asks for it. {"reads": [scopes], "writes": [scopes]} for other notes than the repository\'s own; {"stores": [names of memory stores]} to attach stores that exist; {"new_store": {"name": "a short name"}} to make a new associative memory store for these workcells',
    may_stand_up_workcells: "in_its_workcell | beside_it | on_their_own_machines | both | all, only when the user says these workcells may start agents (helpers, sub-agents, a team) of their own. in_its_workcell is the usual one: helpers that work in the same workcell, on the same files",
    channel: "name of a channel to put these workcells on, only when the user asks for one (a room, a chat, a channel for them). A channel with that name is made if there is none",
    limits: 'object, only for limits the user names: {"max_tokens": n, "max_minutes": n, "max_workcells_stood_up": n, "max_tokens_with_helpers": n (tokens for the agent and all the agents it starts, together)}',
  } },
  { type: "start", target: "cell", arguments: {}, what: "start or continue the agent" },
  { type: "pause", target: "cell", arguments: {}, what: "freeze the workcell's processes and its agent" },
  { type: "resume", target: "cell", arguments: {}, what: "continue a paused workcell" },
  { type: "kill", target: "cell", arguments: {}, what: "stop the agent and kill every process of the workcell" },
  { type: "tell", target: "cell", arguments: { text: "the message" }, what: "give the agent a message from the user; an ended workcell picks its work back up" },
  { type: "checkpoint", target: "cell", arguments: { label: "what this state is" }, what: "save the workspace outside the machine" },
  { type: "rollback", target: "cell", arguments: { commit: "checkpoint commit id" }, what: "put the workspace back to a checkpoint" },
  { type: "run_tests", target: "cell", arguments: { command: "test command" }, what: "run a test command in the workspace and record the result" },
  { type: "land", target: "cell", arguments: {}, what: "bring the workcell's branch into the user's repository as a branch (nothing is merged or checked out)" },
  { type: "fork", target: "cell", arguments: { goal: "goal of the new workcell", name: "optional name" }, what: "start another workcell from this one's current state" },
  { type: "remove", target: "cell", arguments: {}, what: "delete an ended workcell from its machine" },
  { type: "set_capability_gate", target: "cell", arguments: { capability: "capability name", gate: "free | logged | cleared | approval | never | denied" }, what: "change how a capability is gated for this workcell (denied takes it away). Given to a group, it also holds for workcells created in that group later" },
  { type: "set_group", target: "cell", arguments: { name: 'the group\'s name, or "none" to take the workcell out of its group' }, what: "put a workcell in a group the user names, so that rules can be set and signals given for the whole group; a group exists as soon as something is in it" },
  { type: "grant_credential", target: "cell", arguments: { credential: "stored credential name" }, what: "let the workcell use a stored credential through its placeholder" },
  { type: "revoke_credential", target: "cell", arguments: { credential: "stored credential name" }, what: "take a credential away from the workcell" },
  { type: "set_limits", target: "cell", arguments: { max_tokens: "number", max_minutes: "number", max_workcells_stood_up: "number", max_tokens_with_helpers: "number: tokens for the agent and all the agents it started, together" }, what: "change the workcell's budget" },
  { type: "set_standing_up_workcells", target: "cell or everything", arguments: { where: "no | in_its_workcell | beside_it | on_their_own_machines | both | all", gate: "optional: logged | cleared | approval (default logged)", at_most: "optional number, for one workcell: how many it and the ones it stands up may stand up in all" },
    what: "let a workcell start agents of its own (each with a first message the workcell writes, and no more than the workcell itself has): as helpers in its own workcell on the same files (in_its_workcell), as separate workcells beside it on its machine, on machines of their own, both of those, or all three; or take that away. With no workcell named: what workcells created from now on start with" },
  { type: "revoke_task_grant", target: "cell", arguments: { key: "the grant" }, what: "withdraw an earlier 'allow for this task'" },
  { type: "allow_repository", target: "cell", arguments: { repository: '"origin" for the repository the workcell works on, or "owner/name"', credential: "stored credential to push with (default github)" }, what: "let the workcell push to and change a repository with nobody asked; it is given the credential if it does not hold it" },
  { type: "revoke_repository", target: "cell", arguments: { repository: "owner/name" }, what: "take that back; the workcell keeps the credential, and its writes are gated again" },
  { type: "set_memory_scopes", target: "cell", arguments: { reads: 'list of scopes: "user", "repo" (its repository\'s notes) or a short name', writes: "list of scopes" }, what: "change which durable notes the workcell reads and which it may write" },
  { type: "attach_memory_store", target: "cell", arguments: { store: "the name of a memory store that is not notes", tools: "optional: none | read | read_and_write (the default)", captures: "optional, true | false: the control plane keeps the work of the workcell in the store", injects: "optional, true | false: lines of the store that relate to a message come to the workcell with the message" },
    what: "attach a memory store to the workcell, or change what the workcell gets from a store it has. One store can be attached to many workcells" },
  { type: "detach_memory_store", target: "cell", arguments: { store: "the name of the memory store" }, what: "take a memory store away from the workcell. The store itself stays" },
  { type: "set_who_decides", target: "cell or everything", arguments: { about: "everything | web | a capability name | a stored credential name", who: "me | nobody | a deciding agent | default" },
    what: "say who decides requests that a gate holds: the user, a deciding agent, or nobody (they go through and are logged). With no workcell named it holds for every workcell, now and later; with a group, for the workcells of that group; with a workcell and with_those_it_stood_up, for that workcell and every workcell it stands up. The nearest of these that speaks of a request wins. Nothing set to never is changed by this" },
  { type: "set_quiet_hours", target: "everything", arguments: { on: "true | false", from: "optional, when they begin, as HH:MM on a 24 hour clock", until: "optional, when they end, as HH:MM", lets_through_what_waits_on_me: "optional, true | false" },
    what: "hours of the day in which nothing alerts the user: no sound, no phone, no chat room. When they end one alert says what still holds. With lets_through_what_waits_on_me a workcell that stands still for the user still gets through" },
  { type: "set_how_i_am_told", target: "everything", arguments: { way: "sound | desktop_notification | spoken | command | the name of a web address the user set up", about: "nothing | waiting_on_me | trouble | everything" },
    what: "change when one way of alerting the user is used: for nothing, only when a workcell waits on the user's decision, also when one looks wrong (quiet, repeating itself, nearly out of its limits, refused, failed), or also when one finishes" },
  { type: "set_default_capability_gate", target: "everything", arguments: { capability: "capability name", gate: "free | logged | cleared | approval | never | denied" }, what: "change the gate that workcells created from now on start with for a capability" },
  { type: "define_deciding_agent", target: "everything", arguments: { name: "its name", instructions: "what it is to allow, to refuse and to pass on to the user, in the user's words", model: "configured model id (optional)" },
    what: "create a deciding agent, or change one that exists: an agent that decides held requests in the user's place. It decides nothing until set_who_decides gives it something" },
  { type: "remove_deciding_agent", target: "everything", arguments: { name: "its name" }, what: "remove a deciding agent; what it decided goes back to the user" },
  { type: "make_channel", target: "everything", arguments: { name: "a short name for the channel", cells: "optional: list of the names of workcells to put on it" }, what: "make a channel: a named place where the agents on it, the user and a gateway post messages, and each gets what the others post" },
  { type: "remove_channel", target: "everything", arguments: { channel: "the name of the channel" }, what: "remove a channel and its posts. The workcells stay" },
  { type: "join_channel", target: "cell", arguments: { channel: "the name of a channel that exists" }, what: "put the agent of a workcell on a channel. It then gets each post on the channel and can post there" },
  { type: "leave_channel", target: "cell", arguments: { channel: "the name of the channel" }, what: "take the agent of a workcell off a channel" },
  { type: "post_on_channel", target: "everything", arguments: { channel: "the name of the channel", text: "the message" }, what: "post a message from the user on a channel. All the agents on it get it, also the ones that stopped, which start again" },
  { type: "connect_telegram", target: "everything", arguments: { channel: "the name of the channel", credential: "the stored credential that holds the token of the Telegram bot", chat: "the id of the Telegram chat, a number" }, what: "connect a channel to one Telegram chat, in both directions: what a person writes in the chat is a post on the channel, and each post on the channel goes to the chat" },
  { type: "disconnect_telegram", target: "everything", arguments: { channel: "the name of the channel" }, what: "disconnect a channel from Telegram" },
  { type: "undo_memory_change", target: "everything", arguments: { commit: "id of the change, from the memory history" }, what: "undo one change a workcell or the user made to durable memory" },
  { type: "set_network_profile", target: "machine", arguments: { profile: Object.keys(PROFILE_TEXT).join(" | ") }, what: "change what the machine can reach" },
  { type: "allow_domain", target: "machine", arguments: { domain: "host name, or *.example.com" }, what: "add a host to the machine's approved domains" },
  { type: "remove_domain", target: "machine", arguments: { domain: "host name" }, what: "remove a host from the machine's approved domains" },
  { type: "set_network_gate", target: "machine", arguments: { which: "web_read | web_send_small | web_send_large", gate: "free | logged | cleared | approval | never" }, what: "change how reads or sends are gated on the machine" },
  { type: "set_upload_budget", target: "machine", arguments: { bytes: "number of bytes per workcell" }, what: "change how much each workcell may send before sends are gated" },
  { type: "decide", target: "approval", arguments: { approval: "approval id", decision: "allow_once | allow_for_task | deny", note: "optional reason shown to the agent" }, what: "decide a pending approval" },
];

const PROFILE_WIDTH: NetworkProfile[] = ["none", "localhost_only", "approved_domains", "package_registries_via_proxy", "public_web_via_proxy", "open_egress_guarded"];
const friction = (gate: string) => (gate === "denied" ? 99 : GATE_LEVELS.indexOf(gate as GateLevel));

function findCell(reference: unknown): Cell {
  const text = String(reference ?? "");
  // Names are reused over time. A name means the workcell that can still act: on a running machine first, newest first.
  const named = presentFirst(cells.all().filter((c) => !c.extension_id && c.name.toLowerCase() === text.toLowerCase()));
  const found = cells.get(text) ?? named.find((c) => c.name === text) ?? named[0];
  if (!found) throw new Error(`there is no workcell "${text}"`);
  return found;
}
const onRunningMachine = (cell: Cell) => machines.get(cell.machine_id)?.state === "running";
function presentFirst(list: Cell[]): Cell[] {
  return [...list].sort((a, b) => Number(onRunningMachine(b)) - Number(onRunningMachine(a)) || b.created_at.localeCompare(a.created_at));
}
function findMachine(reference: unknown, cellReference?: unknown): Machine {
  const text = String(reference ?? "");
  let found = machines.get(text) ?? machines.all().find((m) => m.name === text && m.state === "running") ?? machines.all().find((m) => m.name === text);
  if (!found && cellReference) found = machines.get(findCell(cellReference).machine_id);
  if (!found) throw new Error(`there is no machine "${text}"`);
  return found;
}
function gateOf(value: unknown, alsoDenied = false): GateLevel | "denied" {
  if (GATE_LEVELS.includes(value as GateLevel) || (alsoDenied && value === "denied")) return value as GateLevel | "denied";
  throw new Error(`"${String(value)}" is not a gate level (${GATE_LEVELS.join(", ")}${alsoDenied ? ", denied" : ""})`);
}

const yes = (value: unknown): boolean => value === true || ["true", "yes", "1"].includes(String(value ?? "").toLowerCase());
const many = (count: number, one: string): string => `${count === 1 ? "one" : count} ${one}${count === 1 ? "" : "s"}`;

/** What a signal is aimed at when it can be aimed at more than one workcell. */
type Scope = { kind: "everywhere" } | { kind: "group"; name: string } | { kind: "line"; cell: Cell } | { kind: "workcell"; cell: Cell };
function scopeOf(signal: Signal): Scope {
  if (signal.group !== undefined && signal.group !== null && signal.group !== "") {
    if (signal.cell && signal.cell !== "all") throw new Error("name a workcell or a group, not both");
    return { kind: "group", name: groupName(signal.group) };
  }
  if (!signal.cell || signal.cell === "all") return { kind: "everywhere" };
  const cell = findCell(signal.cell);
  return yes(signal.with_those_it_stood_up) ? { kind: "line", cell } : { kind: "workcell", cell };
}
function workcellsIn(scope: Scope): Cell[] {
  const real = cells.all().filter((c) => !c.extension_id);
  return scope.kind === "everywhere" ? real : scope.kind === "group" ? real.filter((c) => c.group === scope.name) : scope.kind === "line" ? [scope.cell, ...stoodUpBy(scope.cell)] : [scope.cell];
}
const namesOf = (list: Cell[]): string => list.length > 6 ? `${list.slice(0, 6).map((c) => c.name).join(", ")} and ${list.length - 6} more` : list.map((c) => c.name).join(", ");
/** The workcells a scope holds right now, in words. */
function scopeInWordsNow(scope: Scope): string {
  const list = workcellsIn(scope);
  if (scope.kind === "everywhere") return "every workcell";
  if (scope.kind === "workcell") return scope.cell.name;
  if (scope.kind === "group") return list.length ? `the ${many(list.length, "workcell")} of the group ${scope.name} (${namesOf(list)})` : `the group ${scope.name}, which no workcell is in yet`;
  return list.length > 1 ? `${scope.cell.name} and the ${many(list.length - 1, "workcell")} that it made (${namesOf(list.slice(1))})` : `${scope.cell.name} (it made no workcells so far)`;
}
/** The "who decides" table a scope keeps its rules in. */
function whoDecidesTableOf(scope: Scope): Cell["who_decides"] {
  return scope.kind === "everywhere" ? standing().who_decides : scope.kind === "group" ? rulesOfGroup(scope.name).who_decides : scope.kind === "line" ? scope.cell.who_decides_for_its_line : scope.cell.who_decides;
}
/** The signals that can be given to several workcells at once, and to which kinds of several. */
const FOR_SEVERAL: Record<string, Scope["kind"][]> = {
  pause: ["everywhere", "group", "line"], resume: ["everywhere", "group", "line"], kill: ["everywhere", "group", "line"], tell: ["everywhere", "group", "line"],
  set_capability_gate: ["group", "line"], set_group: ["line"],
};

const KNOWN = { capability: (name: string) => Boolean(findCapability(name)), credential: (name: string) => Boolean(credentials.get(name)) };
const agentId = (name: unknown): string => {
  const text = String(name ?? "").trim();
  const existing = decidingAgents.get(text) ?? decidingAgents.all().find((a) => a.name.toLowerCase() === text.toLowerCase());
  if (existing) return existing.id;
  const id = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (!id) throw new Error("a deciding agent needs a name");
  if ([ME, NOBODY, "default", "user", "policy"].includes(id)) throw new Error(`"${id}" cannot be the name of a deciding agent`);
  return id;
};
const agentInUse = (id: string): boolean => id === DEFAULT_DECIDING_AGENT || Object.values(standing().who_decides).includes(id)
  || cells.all().some((c) => Object.values(c.who_decides).includes(id) || Object.values(c.who_decides_for_its_line).includes(id))
  || Object.values(rulesOfGroups()).some((rules) => Object.values(rules.who_decides).includes(id));
/** What an attach_memory_store signal says about the tools, the capture and the related lines. What it does not say stays as it is. */
const givenForAStore = (signal: Signal): Record<string, unknown> => Object.fromEntries(["tools", "captures", "injects"].filter((key) => signal[key] !== undefined).map((key) => [key, signal[key]]));
/** The memory scopes a set_memory_scopes signal asks for. "repo" is the workcell's own repository. */
function scopesOf(cell: Cell, signal: Signal): Cell["memory"] {
  const one = (value: unknown) => checkScope(value === "repo" && cell.workspace ? scopeOfRepository(cell.workspace.repo_path) : value);
  const listOf = (value: unknown, now: string[]) => (value === undefined ? now : (Array.isArray(value) ? value : [value]).map(one));
  return { ...cell.memory, reads: listOf(signal.reads, cell.memory.reads), writes: listOf(signal.writes, cell.memory.writes) };
}
const whoInWords = (who: string): string => who === ME ? "you decide" : who === NOBODY ? "nobody is asked (the requests go through and are logged)" : who === "default" ? "back to the default" : `the deciding agent ${agentName(who)} decides`;

/** What a set_standing_up_workcells signal asks for. */
function standingUpAsked(signal: Signal): { inside: boolean; beside: boolean; apart: boolean; gate: GateLevel | undefined; at_most: number | undefined; in_words: string } {
  const said = String(signal.where ?? "").toLowerCase().replace(/[\s-]+/g, "_");
  const where = ({ no: "no", none: "no", off: "no", in_its_workcell: "in_its_workcell", helpers: "in_its_workcell", in_its_own_workcell: "in_its_workcell", inside: "in_its_workcell", all: "all", beside_it: "beside_it", beside: "beside_it", same_machine: "beside_it", shared_machine: "beside_it",
    on_their_own_machines: "on_their_own_machines", own_machine: "on_their_own_machines", own_machines: "on_their_own_machines", another_machine: "on_their_own_machines", both: "both", yes: "both" } as Record<string, string>)[said];
  if (!where) throw new Error('"where" must be no, in_its_workcell, beside_it, on_their_own_machines, both or all');
  let gate: GateLevel | undefined;
  if (signal.gate !== undefined && signal.gate !== "" && where !== "no") {
    gate = gateOf(signal.gate) as GateLevel;
    if (gate === "never") throw new Error('to take it away, say where: "no"');
  }
  let atMost: number | undefined;
  if (signal.at_most !== undefined && signal.at_most !== "") {
    atMost = Math.round(Number(signal.at_most));
    if (!(atMost >= 1 && atMost <= 64)) throw new Error("at_most must be a number from 1 to 64");
  }
  return { inside: where === "in_its_workcell" || where === "all", beside: where === "beside_it" || where === "both" || where === "all", apart: where === "on_their_own_machines" || where === "both" || where === "all", gate, at_most: atMost,
    in_words: where === "in_its_workcell" ? "as helpers in its workcell" : where === "all" ? "as helpers in its workcell, beside itself on its machine and on machines of their own" : where === "both" ? "beside itself on its machine and on machines of their own" : where === "beside_it" ? "beside itself on its machine" : "on machines of their own" };
}
const howStandingUpIsGated = (gate: GateLevel): string => gate === "cleared" ? "The one who decides such requests looks at each one before it starts" : gate === "approval" ? "Each one waits for a decision before it starts" : "The Demiurge logs each one, and nobody is asked";
const standingUpNow = (capabilities: Record<string, string>): string => {
  const has = (gate: string | undefined) => gate !== undefined && gate !== "denied";
  const places = [has(capabilities[START_A_HELPER]) ? "as helpers in its workcell" : "", has(capabilities[STAND_UP_BESIDE_ME]) ? "beside it" : "", has(capabilities[STAND_UP_ON_ITS_OWN_MACHINE]) ? "on their own machines" : ""].filter(Boolean);
  return places.length === 1 ? `${places[0]} only` : places.length ? places.join(" and ") : "not allowed";
};

const ABOUT_WHAT_I_AM_TOLD: Record<string, Tell> = { nothing: "off", off: "off", never: "off", waiting_on_me: "now", now: "now", trouble: "soon", soon: "soon", everything: "when_you_can", when_you_can: "when_you_can" };

/** What a set_how_i_am_told signal asks, checked. */
function howIAmToldAsked(signal: Signal): { way: string; tell: Tell; so_far: Tell } {
  const way = String(signal.way ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_"), tell = ABOUT_WHAT_I_AM_TOLD[String(signal.about ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_")];
  if (!namesOfWays().includes(way)) throw new Error(`there is no way to be told called "${way}". There are: ${namesOfWays().join(", ")}`);
  if (!tell) throw new Error('"about" must be nothing, waiting_on_me, trouble or everything');
  const ways = waysToBeTold();
  if (way === "command" && tell !== "off" && !ways.command.command) throw new Error("there is no command to run yet. Write one under Demiurge settings, How you are told");
  const so_far = way === "command" ? ways.command.tell : way === "sound" || way === "desktop_notification" || way === "spoken" ? ways[way] : ways.web_addresses.find((entry) => entry.name === way)!.tell;
  return { way, tell, so_far };
}

/** What a set_quiet_hours signal asks, as the change to the settings. */
function quietHoursAsked(signal: Signal): Record<string, unknown> {
  const flag = (value: unknown, name: string): boolean | undefined => {
    if (value === undefined || value === null || value === "") return undefined;
    if (value === true || value === false) return value;
    if (["true", "yes", "on"].includes(String(value).toLowerCase())) return true;
    if (["false", "no", "off"].includes(String(value).toLowerCase())) return false;
    throw new Error(`"${name}" must be true or false`);
  };
  const time = (value: unknown): string | undefined => {
    if (value === undefined || value === null || value === "") return undefined;
    const read = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(value).trim());
    return read ? `${read[1].padStart(2, "0")}:${read[2] ?? "00"}` : String(value);
  };
  const asked = { on: flag(signal.on, "on") ?? true, from: time(signal.from), until: time(signal.until), lets_through_what_waits_on_you: flag(signal.lets_through_what_waits_on_me, "lets_through_what_waits_on_me") };
  return Object.fromEntries(Object.entries(asked).filter(([, value]) => value !== undefined));
}
const quietHoursInWords = (quiet: ReturnType<typeof waysToBeTold>["quiet_hours"]): string =>
  quiet.on ? `from ${quiet.from} until ${quiet.until}${quiet.lets_through_what_waits_on_you ? ", except for what waits for you" : ""}` : "none";

/** The sentence for a signal aimed at the standing settings. */
function describeStanding(signal: Signal): string {
  switch (signal.type) {
    case "set_who_decides": {
      const keys = keysFor(String(signal.about), KNOWN);
      const who = String(signal.who).toLowerCase() === "default" ? "default" : checkWho(String(signal.who));
      const everything = keys.includes(EVERYTHING) && who === NOBODY;
      return `For every workcell, now and later: ${keys.map(keyInWords).join(" and ")}: ${whoInWords(who)}` +
        (everything ? '. What is set to "never" stays refused, the network profiles stay as they are, and a workcell that has a setting of its own keeps that setting' : "");
    }
    case "set_standing_up_workcells": {
      const asked = standingUpAsked(signal), now = standingUpNow(standing().capability_gates);
      if (!asked.inside && !asked.beside && !asked.apart) return `Workcells made from now on cannot make workcells of their own (so far: ${now}). Workcells that exist keep what they have`;
      return `Workcells made from now on can make workcells of their own ${asked.in_words.replaceAll("itself", "themselves").replaceAll("its machine", "their machine").replaceAll("its workcell", "their workcell")} (so far: ${now}). ${howStandingUpIsGated(asked.gate ?? "logged")}. Each workcell made from now on can make at most ${DEFAULT_MAX_WORKCELLS_STOOD_UP} in all, unless you set a different number for it. Workcells that exist keep what they have`;
    }
    case "set_quiet_hours": {
      const now = waysToBeTold().quiet_hours, next = { ...now, ...quietHoursAsked(signal) } as typeof now;
      for (const end of ["from", "until"] as const) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next[end])) throw new Error(`"${end}" must be a time of day such as 22:00`);
      if (!next.on) return `No quiet hours: you are told at any time of day (so far: ${quietHoursInWords(now)})`;
      if (next.from === next.until) throw new Error("quiet hours that start and stop at the same time have no length");
      return `Quiet hours from ${next.from} until ${next.until} by this computer's clock: nothing tells you then${next.lets_through_what_waits_on_you ? ", except a workcell that stands still until you act" : ", not even a workcell that waits for you"}. ` +
        `The marks in the cockpit still appear, and when the hours stop, one alert says what still holds (so far: ${quietHoursInWords(now)})`;
    }
    case "set_how_i_am_told": {
      const asked = howIAmToldAsked(signal);
      return `Tell me through ${asked.way.replace(/_/g, " ")} ${TELL_IN_WORDS[asked.tell]} (so far: ${TELL_IN_WORDS[asked.so_far]})`;
    }
    case "set_default_capability_gate": {
      const name = String(signal.capability);
      if (!findCapability(name)) throw new Error(`there is no capability "${name}"`);
      const gate = gateOf(signal.gate, true);
      return `Workcells made from now on ${gate === "denied" ? `do not get ${name}` : `start with ${name} gated as "${gate}"`} (so far "${standing().capability_gates[name] ?? DEFAULT_CAPABILITIES[name] ?? "denied"}"). Workcells that exist keep what they have`;
    }
    case "define_deciding_agent": {
      const id = agentId(signal.name), existing = decidingAgents.get(id);
      const instructions = String(signal.instructions ?? existing?.instructions ?? "").trim();
      if (!instructions) throw new Error("a deciding agent needs instructions: what it must allow, what it must refuse, and what it must pass on to you");
      const model = String(signal.model || existing?.model || "local");
      if (!models.get(model)) throw new Error(`the model "${model}" is not configured`);
      return `${existing ? `Change the deciding agent ${existing.name}` : `Make the deciding agent ${String(signal.name).trim()}`} (model ${model}) with the instructions: "${instructions.slice(0, 300)}${instructions.length > 300 ? "…" : ""}"${existing ? "" : ". It decides nothing until you give it something to decide"}`;
    }
    case "make_channel": {
      const name = channelName(signal.name);
      if (channels.all().some((channel) => channel.name === name)) throw new Error(`there is a channel "${name}" already`);
      const members = (Array.isArray(signal.cells) ? signal.cells : []).map((reference) => findCell(String(reference)).name);
      return `Make the channel #${name}${members.length ? ` and put ${members.join(", ")} on it` : " with no agent on it yet"}. You can read and post on each channel`;
    }
    case "remove_channel": { const channel = findChannel(signal.channel); return `Remove the channel #${channel.name} and its posts. The ${channel.cells.length} workcell${channel.cells.length === 1 ? "" : "s"} on it stay${channel.cells.length === 1 ? "s" : ""}`; }
    case "post_on_channel": {
      const channel = findChannel(signal.channel);
      if (!String(signal.text ?? "").trim()) throw new Error("the post has no text");
      return `Post on #${channel.name}, to ${channel.cells.map((id) => cells.get(id)?.name).filter(Boolean).join(", ") || "no agent"}${channel.gateways.length ? " and to Telegram" : ""}: "${String(signal.text).slice(0, 160)}"`;
    }
    case "connect_telegram": {
      const channel = findChannel(signal.channel);
      if (!credentials.get(String(signal.credential ?? ""))) throw new Error(`there is no stored credential "${String(signal.credential ?? "")}". Store the token of the Telegram bot as a credential first, with the host api.telegram.org`);
      if (!/^-?\d+$/.test(String(signal.chat ?? "").trim())) throw new Error("give the id of the Telegram chat as a number");
      return `Connect #${channel.name} to the Telegram chat ${String(signal.chat).trim()} with the bot of the credential ${String(signal.credential)}. What a person writes in that chat goes to ${channel.cells.map((id) => cells.get(id)?.name).filter(Boolean).join(", ") || "the agents that you put on the channel"}, and each post on the channel goes to the chat. The Demiurge sends the requests, and no workcell gets the token`;
    }
    case "disconnect_telegram": return `Disconnect #${findChannel(signal.channel).name} from Telegram`;
    case "remove_deciding_agent": {
      const id = agentId(signal.name), existing = decidingAgents.get(id);
      if (!existing) throw new Error(`there is no deciding agent "${String(signal.name)}"`);
      if (id === DEFAULT_DECIDING_AGENT) throw new Error(`${existing.name} is the agent that looks at "cleared" requests that you gave to nobody else. It can be changed, not removed`);
      return `Remove the deciding agent ${existing.name}. What it decided goes back to you`;
    }
    default: {
      const change = memoryChange(String(signal.commit));
      if (change.undone_by) throw new Error("that change was already undone");
      return `Undo the memory change by ${change.by}: ${change.summary}`;
    }
  }
}

/** Does this signal widen what an agent can do or reach? Decided here, from the records, not by any model. */
export function loosens(signal: Signal): boolean {
  try {
    switch (signal.type) {
      case "set_capability_gate": {
        const scope = scopeOf(signal), name = String(signal.capability);
        const before: string[] = workcellsIn(scope).map((cell) => cell.capabilities[name] ?? "denied");
        // A group also keeps the gate for workcells created in it later, which would otherwise start with the usual one.
        if (scope.kind === "group") before.push(rulesOfGroup(scope.name).capability_gates[name] ?? standing().capability_gates[name] ?? DEFAULT_CAPABILITIES[name] ?? "denied");
        return before.some((gate) => friction(String(signal.gate)) < friction(gate));
      }
      case "set_group": {
        // The rules of the group it joins take the place of the rules of the group it leaves.
        const hands = (group: string | null) => Object.values(rulesOfGroup(group).who_decides);
        const joins = String(signal.name ?? "").trim().toLowerCase() === "none" ? null : groupName(signal.name);
        return hands(joins).some((who) => who !== ME) || workcellsIn(scopeOf(signal)).some((cell) => cell.group !== joins && hands(cell.group).includes(ME));
      }
      case "grant_credential": case "allow_domain": return true;
      case "set_limits": return true;
      case "set_standing_up_workcells": {
        const asked = standingUpAsked(signal);
        if (!asked.inside && !asked.beside && !asked.apart) return false;
        const one = signal.cell && signal.cell !== "all" ? findCell(signal.cell) : null;
        const held: Record<string, string> = one ? one.capabilities : standing().capability_gates;
        const wider = (name: string, wanted: boolean) => wanted && friction(asked.gate ?? (held[name] && held[name] !== "denied" ? held[name] : "logged")) < friction(held[name] ?? "denied");
        return wider(START_A_HELPER, asked.inside) || wider(STAND_UP_BESIDE_ME, asked.beside) || wider(STAND_UP_ON_ITS_OWN_MACHINE, asked.apart) || (!!one && asked.at_most !== undefined && asked.at_most > rootOf(one).limits.max_workcells_stood_up);
      }
      case "set_network_profile": return PROFILE_WIDTH.indexOf(signal.profile as NetworkProfile) > PROFILE_WIDTH.indexOf(findMachine(signal.machine, signal.cell).network.profile);
      case "set_network_gate": {
        const machine = findMachine(signal.machine, signal.cell);
        return friction(String(signal.gate)) < friction(machine.network.gates[signal.which as keyof Machine["network"]["gates"]] ?? "never");
      }
      case "set_upload_budget": return Number(signal.bytes) > findMachine(signal.machine, signal.cell).network.upload_budget_bytes;
      case "decide": return signal.decision !== "deny";
      case "allow_repository": return true;
      case "set_memory_scopes": {
        const cell = findCell(signal.cell), next = scopesOf(cell, signal);
        return next.reads.some((scope) => !cell.memory.reads.includes(scope)) || next.writes.some((scope) => !cell.memory.writes.includes(scope));
      }
      case "attach_memory_store": {
        const now = attachmentsOf(findCell(signal.cell)).find((a) => a.store === findStore(signal.store).id), levels = ["none", "read", "read_and_write"];
        return !now || levels.indexOf(String(signal.tools ?? now.tools)) > levels.indexOf(now.tools) || (signal.injects === true && !now.injects);
      }
      case "set_who_decides": {
        // Handing a decision to anyone but the user widens what can happen without the user. Going back to the
        // default does too when the setting being removed was the user.
        const who = String(signal.who).toLowerCase() === "default" ? "default" : checkWho(String(signal.who));
        if (who !== "default") return who !== ME;
        const table = whoDecidesTableOf(scopeOf(signal));
        return keysFor(String(signal.about), KNOWN).some((key) => table[key] === ME);
      }
      case "set_default_capability_gate": return friction(String(signal.gate)) < friction(standing().capability_gates[String(signal.capability)] ?? DEFAULT_CAPABILITIES[String(signal.capability)] ?? "denied");
      // An agent that already decides something gets new instructions; one that decides nothing yet changes nothing.
      case "define_deciding_agent": { const id = agentId(signal.name); return Boolean(decidingAgents.get(id)) && agentInUse(id); }
      // A channel is a way through a boundary: what one member posts, the others get.
      case "join_channel": return !findChannel(signal.channel).cells.includes(findCell(signal.cell).id);
      case "make_channel": return Array.isArray(signal.cells) && signal.cells.length > 1;
      case "connect_telegram": return true;
      default: return false;
    }
  } catch { return false; }
}

/** One plain sentence saying what a signal would do, naming its real target. Throws if the signal makes no sense. */
export function describeSignal(signal: Signal): string {
  const known = SIGNALS.find((s) => s.type === signal.type);
  if (!known) throw new Error(`"${signal.type}" is not a signal`);
  if (signal.type === "spawn") {
    const goals = Array.isArray(signal.goals) && signal.goals.length ? signal.goals.map(String) : Array.from({ length: Math.max(1, Number(signal.count) || 1) }, () => String(signal.goal ?? ""));
    if (!goals.every((goal) => goal.trim())) throw new Error("spawn needs a goal for every workcell");
    if (goals.length > 8) throw new Error("you can spawn at most eight workcells at one time");
    const network = typeof signal.network === "string" ? signal.network : (signal.network as { profile?: string } | undefined)?.profile ?? "public_web_via_proxy";
    if (!(network in PROFILE_TEXT)) throw new Error(`"${network}" is not a network profile`);
    const mayStandUp = String(signal.may_stand_up_workcells ?? "");
    const standUpInASpawn = mayStandUp && mayStandUp !== "no"
      ? mayStandUp === "in_its_workcell" ? `. ${goals.length === 1 ? "It" : "Each"} can start helpers in its workcell, at most ${Number((signal.limits as { max_workcells_stood_up?: number } | undefined)?.max_workcells_stood_up) || DEFAULT_MAX_WORKCELLS_STOOD_UP} in all`
      : `. ${goals.length === 1 ? "It" : "Each"} can make workcells of its own (${mayStandUp === "in_its_workcell" ? "helpers in its workcell" : mayStandUp === "all" ? "helpers in its workcell, workcells beside it or on machines of their own" : mayStandUp === "both" ? "beside it or on machines of their own" : mayStandUp === "beside_it" ? "beside it on its machine" : "on machines of their own"}), at most ${Number((signal.limits as { max_workcells_stood_up?: number } | undefined)?.max_workcells_stood_up) || DEFAULT_MAX_WORKCELLS_STOOD_UP} in all`
      : "";
    const inGroup = signal.group && String(signal.group).toLowerCase() !== "none" ? ` in the group ${groupName(signal.group)}` : "";
    return `Spawn ${goals.length === 1 ? "one workcell" : `${goals.length} workcells`}${signal.repo_path ? ` on ${String(signal.repo_path)}` : ""}${inGroup} with the network profile ${network}: ${[...new Set(goals)].map((goal) => `"${goal.slice(0, 120)}"`).join(", ")}` + standUpInASpawn
      + (signal.channel ? `. ${goals.length === 1 ? "It goes" : "They go"} on the channel #${channelName(signal.channel)}${channels.all().some((channel) => channel.name === channelName(signal.channel)) ? "" : ", which the Demiurge makes"}` : "");
  }
  if (known.target === "approval") {
    const approval = approvals.get(String(signal.approval));
    if (!approval || approval.status !== "pending") throw new Error("that approval is not pending");
    return `${signal.decision === "deny" ? "Deny" : signal.decision === "allow_for_task" ? "Allow for the rest of the task" : "Allow once"}: ${approval.crossing.title}`;
  }
  if (known.target === "machine") {
    const machine = findMachine(signal.machine, signal.cell);
    const on = `on machine ${machine.name} (${cells.all().filter((c) => c.machine_id === machine.id && !c.extension_id).map((c) => c.name).join(", ") || "no workcells"})`;
    switch (signal.type) {
      case "set_network_profile": if (!(String(signal.profile) in PROFILE_TEXT)) throw new Error(`"${String(signal.profile)}" is not a network profile`);
        return `Change the network profile ${on} from ${machine.network.profile} to ${String(signal.profile)}`;
      case "allow_domain": if (!/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(String(signal.domain))) throw new Error(`"${String(signal.domain)}" is not a host name`);
        return `Add ${String(signal.domain)} to the approved domains ${on}`;
      case "remove_domain": return `Remove ${String(signal.domain)} from the approved domains ${on}`;
      case "set_network_gate": if (!(String(signal.which) in machine.network.gates)) throw new Error(`"${String(signal.which)}" is not one of web_read, web_send_small, web_send_large`);
        return `Gate ${String(signal.which)} as "${gateOf(signal.gate)}" ${on} (now "${machine.network.gates[signal.which as keyof Machine["network"]["gates"]]}")`;
      default: if (!(Number(signal.bytes) >= 0)) throw new Error("the upload budget must be a number of bytes");
        return `Set the upload budget to ${Number(signal.bytes)} bytes for each workcell ${on}`;
    }
  }
  if (known.target === "everything") return describeStanding(signal);
  const scope = scopeOf(signal);
  if (known.target === "cell or everything" && scope.kind === "everywhere") return describeStanding(signal);
  if (signal.type === "set_who_decides" && (scope.kind === "group" || scope.kind === "line")) {
    const keys = keysFor(String(signal.about), KNOWN);
    const who = String(signal.who).toLowerCase() === "default" ? "default" : checkWho(String(signal.who));
    const count = workcellsIn(scope).length;
    const whom = scope.kind === "group" ? `For the workcells of the group ${scope.name}, now and later (${count ? `${many(count, "workcell")} now: ${namesOf(workcellsIn(scope))}` : "no workcell is in it yet"})`
      : `For ${scope.cell.name} and the workcells that it makes, now and later (${count > 1 ? `${many(count - 1, "workcell")} so far: ${namesOf(workcellsIn(scope).slice(1))}` : "none so far"})`;
    return `${whom}: ${keys.map(keyInWords).join(" and ")}: ${whoInWords(who)}${who === "default" ? "" : `. A workcell that has a setting of its own keeps that setting${scope.kind === "group" ? ", and so does a workcell whose line has one" : ""}`}`;
  }
  if (scope.kind !== "workcell") {
    const allowed = FOR_SEVERAL[signal.type] ?? [];
    if (!allowed.includes(scope.kind)) {
      throw new Error(scope.kind === "everywhere" ? `"${signal.type}" needs one workcell, not all of them`
        : `"${signal.type}" cannot be given to ${scope.kind === "group" ? "a group" : "a workcell together with the workcells that it made"}${allowed.length ? "" : ". It needs one workcell"}`);
    }
    const list = workcellsIn(scope);
    if (scope.kind === "group" && !list.length && signal.type !== "set_capability_gate") throw new Error(`no workcell is in the group "${scope.name}" (groups: ${groups().map((g) => g.name).join(", ") || "none"})`);
    if (signal.type === "set_capability_gate") {
      const name = String(signal.capability);
      if (!findCapability(name)) throw new Error(`there is no capability "${name}"`);
      const gate = gateOf(signal.gate, true);
      return `${gate === "denied" ? `Take ${name} away from` : `Gate ${name} as "${gate}" for`} ${scopeInWordsNow(scope)}` +
        (scope.kind === "group" ? `, and ${gate === "denied" ? "do not give it to" : "start with that gate for"} workcells made in that group from now on` : "");
    }
    if (signal.type === "set_group") return describeSetGroup(signal, scopeInWordsNow(scope), list);
    if (signal.type === "tell" && !String(signal.text ?? "").trim()) throw new Error("tell needs a text");
    return `${signal.type} ${scopeInWordsNow(scope)}${signal.type === "tell" ? `: "${String(signal.text)}"` : ""}`;
  }
  const cell = scope.cell;
  switch (signal.type) {
    case "tell": if (!String(signal.text ?? "").trim()) throw new Error("tell needs a text");
      return `Tell ${cell.name}: "${String(signal.text)}"`;
    case "run_tests": if (!String(signal.command ?? "").trim()) throw new Error("run_tests needs a command");
      return `Run "${String(signal.command)}" in ${cell.name}`;
    case "rollback": return `Roll the workspace of ${cell.name} back to ${String(signal.commit).slice(0, 10)}`;
    case "fork": if (!String(signal.goal ?? "").trim()) throw new Error("fork needs a goal");
      return `Start a new workcell from the state of ${cell.name} with the goal "${String(signal.goal)}"`;
    case "set_capability_gate": {
      const name = String(signal.capability);
      if (!findCapability(name)) throw new Error(`there is no capability "${name}"`);
      const gate = gateOf(signal.gate, true);
      return gate === "denied" ? `Take ${name} away from ${cell.name}` : `Gate ${name} as "${gate}" for ${cell.name} (now "${cell.capabilities[name] ?? "denied"}")`;
    }
    case "set_group": return describeSetGroup(signal, cell.name, [cell]);
    case "grant_credential": case "revoke_credential": if (!credentials.get(String(signal.credential))) throw new Error(`there is no stored credential "${String(signal.credential)}"`);
      return signal.type === "grant_credential" ? `Let ${cell.name} use the credential ${String(signal.credential)}` : `Take the credential ${String(signal.credential)} away from ${cell.name}`;
    case "set_limits": return `Change the limits of ${cell.name}: ${["max_tokens", "max_tokens_with_helpers", "max_minutes", "max_turns", "max_workcells_stood_up"].filter((k) => signal[k] !== undefined).map((k) => `${k} = ${Number(signal[k])}`).join(", ")}` +
      (signal.max_workcells_stood_up !== undefined && cell.stood_up_by ? ` (${rootOf(cell).name}, at the top of its line, keeps the count of the workcells made, and the count changes there)` : "");
    case "set_standing_up_workcells": {
      const asked = standingUpAsked(signal), root = rootOf(cell), now = standingUpNow(cell.capabilities);
      if (!asked.inside && !asked.beside && !asked.apart) return `${cell.name} can no longer make workcells of its own (now: ${now}). The workcells that it made continue to run, and it can still hear from them and signal them`;
      const gate = asked.gate ?? "logged";
      const what = asked.inside && !asked.beside && !asked.apart ? "start helpers in its workcell" : asked.inside ? `start agents of its own ${asked.in_words}` : `make workcells of its own ${asked.in_words}`;
      return `Let ${cell.name} ${what} (now: ${now}). ${howStandingUpIsGated(gate)}. It can make at most ${asked.at_most ?? root.limits.max_workcells_stood_up} in all${root.id === cell.id ? "" : `, and ${root.name} at the top of its line keeps the count`}.${asked.inside ? " A helper works on the same files as " + cell.name + ", and no lock stops two agents that change the same file." : ""} Each one gets a first message that ${cell.name} writes. It gets no more capabilities, credentials, model or limits than ${cell.name} has. Thus together they can use several times the limits of ${cell.name}`;
    }
    case "revoke_task_grant": return `Withdraw "allow for this task" for ${String(signal.key)} from ${cell.name}`;
    case "allow_repository": {
      const grant = repositoryGrant({ repository: String(signal.repository ?? ""), credential: signal.credential ? String(signal.credential) : undefined }, cell.workspace?.repo_path);
      return `Let ${cell.name} push to and change the repository ${grant.repository} as ${grant.credential} with nobody asked` +
        (cell.credentials.includes(grant.credential) ? "" : `. This also gives it the credential ${grant.credential}, as a placeholder`) + ". It can do there all that the token lets it do";
    }
    case "revoke_repository": {
      const grant = cell.open_repositories.find((g) => g.repository.toLowerCase() === String(signal.repository ?? "").toLowerCase());
      if (!grant) throw new Error(`the repository "${String(signal.repository)}" is not open to ${cell.name} (it has: ${cell.open_repositories.map((g) => g.repository).join(", ") || "none"})`);
      return `Take the repository ${grant.repository} back from ${cell.name}. The gates then apply to its writes there, as they do to each other write as ${grant.credential}`;
    }
    case "set_memory_scopes": {
      const next = scopesOf(cell, signal);
      return `${cell.name} reads ${next.reads.map(scopeInWords).join(", ") || "no notes"} and writes ${next.writes.map(scopeInWords).join(", ") || "none"}`;
    }
    case "attach_memory_store": {
      const store = findStore(signal.store), now = attachmentsOf(cell).find((a) => a.store === store.id);
      const next = checkAttachments([{ store: store.id, tools: now?.tools, captures: now?.captures, injects: now?.injects, ...givenForAStore(signal) }])[0];
      const gets = [next.tools === "none" ? "It cannot call the tools of the store" : next.tools === "read" ? "It calls the tools that read the store" : "It calls all the tools of the store", ...(next.captures ? ["Its work is kept in the store"] : []), ...(next.injects ? ["Lines that relate to a message come to it with the message"] : [])];
      return `${now ? "Change how" : "Attach"} the memory store "${store.name}" ${now ? "is attached to" : "to"} ${cell.name}. ${gets.join(". ")}`;
    }
    case "join_channel": {
      const channel = findChannel(signal.channel);
      const others = channel.cells.filter((id) => id !== cell.id).map((id) => cells.get(id)?.name).filter(Boolean);
      return `Put ${cell.name} on the channel #${channel.name}${others.length ? ` with ${others.join(", ")}` : ""}${channel.gateways.length ? " and Telegram" : ""}. It gets each post on the channel and can post there. What it posts, the others on the channel get`;
    }
    case "leave_channel": return `Take ${cell.name} off the channel #${findChannel(signal.channel).name}`;
    case "detach_memory_store": return `Take the memory store "${findStore(signal.store).name}" away from ${cell.name}. The store and what it holds stay`;
    case "set_who_decides": {
      const keys = keysFor(String(signal.about), KNOWN);
      const who = String(signal.who).toLowerCase() === "default" ? "default" : checkWho(String(signal.who));
      return `For ${cell.name}: ${keys.map(keyInWords).join(" and ")}: ${whoInWords(who === "default" ? "default" : who)}${who === "default" ? ", which is what holds for every workcell" : ""}`;
    }
    case "land": return `Bring the branch of ${cell.name} into ${cell.workspace?.repo_path ?? "(no repository)"}`;
    default: return `${signal.type} ${cell.name}`;
  }
}

/** The sentence for putting workcells in a group, or taking them out of theirs. */
function describeSetGroup(signal: Signal, whom: string, list: Cell[]): string {
  if (String(signal.name ?? "").trim().toLowerCase() === "none") {
    const inOne = [...new Set(list.map((cell) => cell.group).filter(Boolean))];
    if (!inOne.length) throw new Error(`${whom} ${list.length === 1 ? "is" : "are"} not in a group`);
    return `Take ${whom} out of the group ${inOne.join(" and ")}. What that group says about who decides no longer holds for ${list.length === 1 ? "it" : "them"}. The gates that ${list.length === 1 ? "it has" : "they have"} stay as they are`;
  }
  const name = groupName(signal.name), rules = rulesOfGroup(name);
  const says = Object.entries(rules.who_decides).map(([key, who]) => `${keyInWords(key)}: ${whoInWords(who)}`);
  return `Put ${whom} in the group ${name}` + (list.some((cell) => cell.group && cell.group !== name) ? ` (out of ${[...new Set(list.map((cell) => cell.group).filter((group) => group && group !== name))].join(" and ")})` : "") +
    (says.length ? `. What the group says about who decides holds for ${list.length === 1 ? "it" : "them"} from now on: ${says.join(", and ")}` : ". The group has no rules on who decides yet") +
    (Object.keys(rules.capability_gates).length ? `. The gates that ${list.length === 1 ? "it has" : "they have"} stay as they are, because the gates of the group are for workcells made in it` : "");
}

async function applyToCell(cell: Cell, signal: Signal): Promise<unknown> {
  const fresh = () => cells.get(cell.id)!;
  switch (signal.type) {
    case "start": startAgent(cell.id); return "started";
    case "pause": await pause(cell.id); return "paused";
    case "resume": await resume(cell.id); return "resumed";
    case "kill": await kill(cell.id); return "killed";
    case "tell": tell(cell.id, String(signal.text)); return "told";
    case "checkpoint": case "rollback": case "land": case "fork":
      if (cell.in_workcell_of) throw new Error(`${cell.name} is a helper in the workcell of ${cells.get(cell.in_workcell_of)?.name ?? "a different agent"}, and the files are those of that workcell. Give this signal to that workcell.`);
      return applyToWorkspace(cell, signal);
    case "run_tests": return runTests(cell, String(signal.command));
    case "remove": await removeCell(cell); return "removed";
    case "set_capability_gate": {
      const current = fresh(), name = String(signal.capability), gate = gateOf(signal.gate, true);
      if (gate === "denied") delete current.capabilities[name]; else current.capabilities[name] = gate;
      withWhatStandingUpNeeds(current.capabilities);
      cells.save(current); return current.capabilities[name] ?? "denied";
    }
    case "set_group": {
      const current = fresh();
      current.group = String(signal.name ?? "").trim().toLowerCase() === "none" ? null : groupName(signal.name);
      cells.save(current); return current.group;
    }
    case "set_standing_up_workcells": {
      const current = fresh(), asked = standingUpAsked(signal);
      for (const [name, wanted] of [[START_A_HELPER, asked.inside], [STAND_UP_BESIDE_ME, asked.beside], [STAND_UP_ON_ITS_OWN_MACHINE, asked.apart]] as const) {
        if (wanted) current.capabilities[name] = asked.gate ?? current.capabilities[name] ?? "logged"; else delete current.capabilities[name];
      }
      withWhatStandingUpNeeds(current.capabilities);
      cells.save(current);
      if (asked.at_most !== undefined) { const root = rootOf(current); root.limits.max_workcells_stood_up = asked.at_most; cells.save(root); }
      return { in_its_workcell: current.capabilities[START_A_HELPER] ?? "denied", beside_it: current.capabilities[STAND_UP_BESIDE_ME] ?? "denied", on_their_own_machines: current.capabilities[STAND_UP_ON_ITS_OWN_MACHINE] ?? "denied", at_most: rootOf(current).limits.max_workcells_stood_up };
    }
    case "grant_credential": case "revoke_credential": {
      const current = fresh(), name = String(signal.credential);
      current.credentials = current.credentials.filter((n) => n !== name);
      if (signal.type === "grant_credential") current.credentials.push(name);
      cells.save(current);
      await writeCellEnvironment(current);
      return current.credentials;
    }
    case "set_limits": {
      const current = fresh();
      for (const key of ["max_turns", "max_minutes", "max_tokens"] as const) if (Number(signal[key]) > 0) current.limits[key] = Number(signal[key]);
      // A limit for the agent and the agents under it together. Zero or "none" removes it.
      if (signal.max_tokens_with_helpers !== undefined && signal.max_tokens_with_helpers !== "") {
        if (Number(signal.max_tokens_with_helpers) > 0) current.limits.max_tokens_with_helpers = Math.round(Number(signal.max_tokens_with_helpers)); else delete current.limits.max_tokens_with_helpers;
      }
      cells.save(current);
      // One count for a whole line of workcells, kept on the one at the top.
      if (Number(signal.max_workcells_stood_up) > 0) { const root = rootOf(current); root.limits.max_workcells_stood_up = Math.round(Number(signal.max_workcells_stood_up)); cells.save(root); }
      return fresh().limits;
    }
    case "revoke_task_grant": { const current = fresh(); current.task_grants = current.task_grants.filter((k) => k !== String(signal.key)); cells.save(current); return current.task_grants; }
    case "allow_repository": {
      const current = fresh();
      const grant = repositoryGrant({ repository: String(signal.repository ?? ""), credential: signal.credential ? String(signal.credential) : undefined }, current.workspace?.repo_path);
      current.open_repositories = [...current.open_repositories.filter((g) => g.repository.toLowerCase() !== grant.repository.toLowerCase()), grant];
      const given = !current.credentials.includes(grant.credential);
      if (given) current.credentials.push(grant.credential);
      cells.save(current);
      if (given) await writeCellEnvironment(current);
      return current.open_repositories;
    }
    case "revoke_repository": {
      const current = fresh();
      current.open_repositories = current.open_repositories.filter((g) => g.repository.toLowerCase() !== String(signal.repository ?? "").toLowerCase());
      cells.save(current); return current.open_repositories;
    }
    case "set_memory_scopes": { const current = fresh(); current.memory = scopesOf(current, signal); cells.save(current); return current.memory; }
    case "attach_memory_store": return attachStore(fresh().id, findStore(signal.store).id, givenForAStore(signal), "user");
    case "detach_memory_store": return detachStore(fresh().id, findStore(signal.store).id);
    case "join_channel": return joinChannel(findChannel(signal.channel).id, fresh().id).cells;
    case "leave_channel": return leaveChannel(findChannel(signal.channel).id, fresh().id).cells;
    case "set_who_decides": { const current = fresh(); current.who_decides = withWhoDecides(current.who_decides, signal); cells.save(current); return current.who_decides; }
    default: throw new Error(`"${signal.type}" is not a signal`);
  }
}

function withWhoDecides(table: Cell["who_decides"], signal: Signal): Cell["who_decides"] {
  const next = { ...table };
  const who = String(signal.who).toLowerCase() === "default" ? "default" : checkWho(String(signal.who));
  for (const key of keysFor(String(signal.about), KNOWN)) {
    // Setting it for everything replaces the narrower settings it covers, or "stop asking me" would leave some standing.
    for (const other of Object.keys(next)) if (other !== key && covers(key, other)) delete next[other];
    if (who === "default") delete next[key]; else next[key] = who;
  }
  return next;
}

async function applyToWorkspace(cell: Cell, signal: Signal): Promise<unknown> {
  switch (signal.type) {
    case "checkpoint": return checkpoint(cell, String(signal.label || "checkpoint by the user").slice(0, 120));
    case "rollback": if (isRunning(cell.id) && cell.state === "running") throw new Error("pause the workcell before you roll its workspace back");
      await rollback(cell, String(signal.commit)); return "rolled back";
    case "land": return landBranch(cell);
    default: { const forked = await forkCell(cell, String(signal.goal), signal.name ? String(signal.name) : undefined); startAgent(forked.id); return { forked: forked.id, name: forked.name }; }
  }
}

function applyToStanding(signal: Signal): unknown {
  switch (signal.type) {
    case "set_who_decides": return saveStanding({ ...standing(), who_decides: withWhoDecides(standing().who_decides, signal) }).who_decides;
    case "set_standing_up_workcells": {
      const current = standing(), asked = standingUpAsked(signal);
      current.capability_gates[START_A_HELPER] = asked.inside ? asked.gate ?? "logged" : "denied";
      current.capability_gates[STAND_UP_BESIDE_ME] = asked.beside ? asked.gate ?? "logged" : "denied";
      current.capability_gates[STAND_UP_ON_ITS_OWN_MACHINE] = asked.apart ? asked.gate ?? "logged" : "denied";
      return saveStanding(current).capability_gates;
    }
    case "set_how_i_am_told": { const asked = howIAmToldAsked(signal); return setOneWay(asked.way, asked.tell); }
    case "set_quiet_hours": return setWaysToBeTold({ quiet_hours: quietHoursAsked(signal) }).quiet_hours;
    case "set_default_capability_gate": {
      const current = standing(), name = String(signal.capability);
      current.capability_gates[name] = gateOf(signal.gate, true);
      return saveStanding(current).capability_gates;
    }
    case "define_deciding_agent": {
      const id = agentId(signal.name), existing = decidingAgents.get(id);
      return decidingAgents.save({
        id, name: existing?.name ?? String(signal.name).trim().slice(0, 60), model: String(signal.model || existing?.model || "local"),
        instructions: String(signal.instructions ?? existing?.instructions ?? "").trim().slice(0, 6000), created_at: existing?.created_at ?? now(),
      });
    }
    case "remove_deciding_agent": { const id = agentId(signal.name); forgetAgentEverywhere(id, cells); decidingAgents.drop(id); return "removed"; }
    case "make_channel": return makeChannel(signal.name, (Array.isArray(signal.cells) ? signal.cells : []).map((reference) => findCell(String(reference)).id));
    case "remove_channel": removeChannel(findChannel(signal.channel).id); return "removed";
    case "post_on_channel": return postOnChannel(findChannel(signal.channel).id, { kind: "user", id: "user", name: "the user" }, String(signal.text ?? ""));
    case "connect_telegram": return connectTelegram(findChannel(signal.channel).id, signal.credential, signal.chat);
    case "disconnect_telegram": return disconnectGateways(findChannel(signal.channel).id);
    default: return undoMemoryChange(String(signal.commit)).commit;
  }
}

/** Apply one signal. `source` says how the user gave it: a button, the console, or voice. */
export async function applySignal(signal: Signal, source = "button"): Promise<{ signal: Signal; did: string; result: unknown }> {
  const did = describeSignal(signal);
  // Decided before anything changes: afterwards the new setting would be compared with itself.
  const widens = loosens(signal);
  const known = SIGNALS.find((s) => s.type === signal.type)!;
  let result: unknown;
  let where: { machine_id?: string | null; cell_id?: string | null } = {};
  const scope = known.target === "cell" || known.target === "cell or everything" ? scopeOf(signal) : null;
  if (signal.type === "spawn") {
    const { type: _type, source: _source, channel: onChannel, ...request } = signal;
    const made = await spawn(request as SpawnRequest);
    if (onChannel) {
      const name = channelName(onChannel), there = channels.all().find((channel) => channel.name === name) ?? makeChannel(name);
      for (const cell of made.cells) joinChannel(there.id, cell.id);
    }
    result = made;
    where = { machine_id: made.cells[0]?.machine_id, cell_id: made.cells.length === 1 ? made.cells[0].id : null };
  } else if (known.target === "everything" || (known.target === "cell or everything" && scope?.kind === "everywhere")) {
    result = applyToStanding(signal);
  } else if (signal.type === "set_who_decides" && scope?.kind === "group") {
    const rules = rulesOfGroup(scope.name);
    result = saveRulesOfGroup(scope.name, { ...rules, who_decides: withWhoDecides(rules.who_decides, signal) }).who_decides;
  } else if (signal.type === "set_who_decides" && scope?.kind === "line") {
    const current = cells.get(scope.cell.id)!;
    current.who_decides_for_its_line = withWhoDecides(current.who_decides_for_its_line, signal);
    cells.save(current);
    where = { machine_id: current.machine_id, cell_id: current.id };
    result = current.who_decides_for_its_line;
  } else if (known.target === "approval") {
    const approval = decideApproval(String(signal.approval), signal.decision as "allow_once" | "allow_for_task" | "deny", String(signal.note ?? ""));
    result = approval.status;
    where = { machine_id: approval.machine_id, cell_id: approval.cell_id };
  } else if (known.target === "machine") {
    const machine = findMachine(signal.machine, signal.cell);
    where = { machine_id: machine.id };
    if (signal.type === "set_network_profile") machine.network.profile = signal.profile as NetworkProfile;
    else if (signal.type === "allow_domain") machine.network.approved_domains = [...new Set([...machine.network.approved_domains, String(signal.domain).toLowerCase()])];
    else if (signal.type === "remove_domain") machine.network.approved_domains = machine.network.approved_domains.filter((d) => d !== String(signal.domain).toLowerCase());
    else if (signal.type === "set_network_gate") machine.network.gates[signal.which as keyof Machine["network"]["gates"]] = gateOf(signal.gate) as GateLevel;
    else machine.network.upload_budget_bytes = Number(signal.bytes);
    // The proxy asks the control plane about every request, so this holds from the next request on.
    machines.save(machine);
    result = machine.network;
  } else if (scope && scope.kind !== "workcell") {
    // What stops, continues or speaks to workcells goes to the ones it can act on; a setting goes to every one.
    const acts = ["pause", "resume", "kill", "tell"].includes(signal.type);
    const targets = workcellsIn(scope).filter((c) => !acts || (signal.type === "resume" ? c.state === "paused" : signal.type === "pause" ? ["running", "waiting"].includes(c.state) : ["running", "waiting", "paused"].includes(c.state)));
    if (scope.kind === "line") where = { machine_id: scope.cell.machine_id, cell_id: scope.cell.id };
    if (scope.kind === "group" && signal.type === "set_capability_gate") {
      const rules = rulesOfGroup(scope.name);
      saveRulesOfGroup(scope.name, { ...rules, capability_gates: { ...rules.capability_gates, [String(signal.capability)]: gateOf(signal.gate, true) } });
    }
    result = await Promise.all(targets.map((c) => applyToCell(c, signal).then(() => c.name, (error) => `${c.name}: ${String(error.message || error)}`)));
  } else {
    const cell = scope?.kind === "workcell" ? scope.cell : findCell(signal.cell);
    where = { machine_id: cell.machine_id, cell_id: cell.id };
    result = await applyToCell(cell, signal);
  }
  // "tell" and the approval decision write their own timeline entries.
  if (!["tell", "decide"].includes(signal.type) || (scope && scope.kind !== "workcell")) emit(`signal.${signal.type}`, `Signal (${source}): ${did}`, where, { signal, source, loosens: widens });
  return { signal, did, result };
}

// ---- free text and voice -------------------------------------------------------------------------------------------

export interface Proposal { signal: Signal; says: string; loosens: boolean; error?: string; plan?: Awaited<ReturnType<typeof planSpawn>> }

/** Turn what the user typed or said into proposed signals. Nothing here is applied. */
export async function compileSignal(text: string, openRepo?: string): Promise<{ heard: string; proposals: Proposal[]; unclear: string }> {
  const model = models.get(get<{ id: string }>("setting", "signal_model")?.id || "local") ?? models.all()[0];
  if (!model) throw new Error("no model is configured to read signals");
  const live = cells.all().filter((c) => !c.extension_id && onRunningMachine(c));
  const recent = get<{ value: string[] }>("setting", "recent_repos")?.value ?? [];
  const context = [
    `Repository open in the UI: ${openRepo || "none"}`, `Other repositories used before: ${recent.filter((path) => path !== openRepo).join(", ") || "none"}`,
    `Models: ${models.all().map((m) => m.id).join(", ")}`,
    "Workcells:", ...live.map((c) => `- ${c.name} (id ${c.id}, ${c.state}, machine ${machines.get(c.machine_id)?.name}${c.group ? `, group ${c.group}` : ""}${c.stood_up_by ? `, stood up by ${cells.get(c.stood_up_by)?.name ?? "a workcell that is gone"}` : ""}): ${c.goal.slice(0, 160)}`),
    `Channels: ${channels.all().map((channel) => `${channel.name} (agents: ${channel.cells.map((id) => cells.get(id)?.name).filter(Boolean).join(", ") || "none"}${channel.gateways.length ? "; connected to Telegram" : ""})`).join("; ") || "none"}`,
    `Groups: ${groups().map((g) => `${g.name} (${g.workcells.length})`).join(", ") || "none"}`,
    "Machines:", ...machines.all().filter((m) => m.state === "running" && !m.extension_id).map((m) => `- ${m.name} (id ${m.id}): network profile ${m.network.profile}; approved domains: ${m.network.approved_domains.join(", ") || "none"}`),
    "Pending approvals:", ...approvals.all().filter((a) => a.status === "pending").map((a) => `- ${a.id}: ${cells.get(a.cell_id ?? "")?.name ?? "machine"} wants: ${a.crossing.title}`),
    `Capabilities: ${allCapabilities().map((c) => c.name).join(", ")}`,
    `Stored credentials: ${credentials.all().map((c) => c.name).join(", ") || "none"}`,
    `Deciding agents: ${decidingAgents.all().map((a) => `${a.id} ("${a.name}")`).join(", ")}`,
    `Ways the user is alerted: ${namesOfWays().join(", ")}`,
    `Who decides, for every workcell: ${Object.entries(standing().who_decides).map(([key, who]) => `${key} → ${who}`).join("; ") || "nothing set (the deciding agent reviewer looks at \"cleared\" requests, the user at \"approval\" requests)"}`,
    `Memory scopes with notes: ${listScopes().map((s) => s.scope).join(", ") || "none yet"}`,
  ].join("\n");
  const instructions = `You turn a user's instruction to a fleet of autonomous workcells into structured signals. You only translate; you never add an action the user did not ask for. If the instruction does not clearly name its target and there is more than one candidate, do not guess: return no signal and say what is unclear.

For spawn: use the repository open in the UI unless another is named. Write each goal as a complete instruction a capable engineer could act on alone, keeping the user's wording and constraints. "No secrets" means no credentials. "No pushes", "no pull requests" and the like mean the matching capability is "denied", named exactly as in the list of capabilities in the current state (never a name of your own); "ask me before…" means "approval". Leave out every argument the user did not speak to, so the defaults apply. One piece of work is one workcell, also when the user wants several agents on it ("a team", "three agents: one writes it, one tests it, one reviews it", "use helpers", "split it up"): return one spawn with one goal and may_stand_up_workcells "in_its_workcell". The goal is then written for the agent in charge: it holds the whole piece of work, says that the user wants it done by several agents, names the parts and the roles exactly as the user gave them (and what the user said each one may or may not have), and tells it to start a helper for each. Never write one goal for each part: agents in separate workcells cannot see each other's files. Several goals are only for work the user asks to have done separately: several attempts at the same thing, or things that have nothing to do with each other. With no repository open and none named, leave repo_path out; the workcell then starts with an empty workspace. "Let it do whatever it wants with this repository", "it can push" and the like, said while spawning, are open_repositories ["origin"]; said about a workcell that exists, they are allow_repository.

For who decides: "just let me do whatever I want", "stop asking me", "don't ask me about anything" mean set_who_decides with about "everything" and who "nobody", and with no workcell unless the user named one. "Stop asking me about <something>" is the same with that capability, credential or "web" as about. "Let <deciding agent> handle <something>" is set_who_decides with who set to that agent; if the user describes a new agent to do the deciding, define_deciding_agent comes first, with the user's description as its instructions, word for word where possible, but complete enough to be read alone (write \"draft pull requests\", not \"the ones\"). "Ask me again", "I want to see those myself" is who "me". "Back to normal" is who "default". This never changes a network profile or a gate; do not add signals that do.

For how the user is alerted: "ping me", "make a sound", "notify me", "tell my phone" mean set_how_i_am_told. The way is one of the names listed for it; a phone or chat room is a web address the user set up, by its name. about is "waiting_on_me" for approvals and decisions, "trouble" when the user also wants to hear of workcells that are stuck, failing or running out, "everything" when also of ones that finish, "nothing" to switch the way off. A command to run or a web address cannot be written by a signal: say in unclear that those are set under Broker settings. "Do not disturb me at night", "be quiet from ten to seven", "no alerts while I sleep" mean set_quiet_hours with from and until as HH:MM on a 24 hour clock (left out, the hours already set are kept); "unless something is waiting on me" adds lets_through_what_waits_on_me true; "you can wake me again", "no quiet hours" is on false.
For memory stores: "give <workcell> the memory <name>", "hook <workcell> up to <name>", "let it use the <name> store" mean attach_memory_store; "read only" is tools "read"; "do not record its work there" is captures false; "do not feed it memories" is injects false. "Take the memory <name> away from <workcell>" is detach_memory_store. In a spawn, "with the memory <name>" is memory {"stores": ["<name>"]} and "with a new memory called <name>" or "with a fresh memory" is memory {"new_store": {"name": "<name>"}}; make a short name from the goal when the user gives none.
For workcells standing up workcells: "let <workcell> spin up helpers", "it may start its own workcells", "let it delegate" mean set_standing_up_workcells. where is "in_its_workcell" when the user does not say where, or says helpers, sub-agents, a team, in the same workcell or on the same files; "beside_it" when the user says a separate workcell on the same or shared machine; "on_their_own_machines" when the user says on another, separate or its own machine; "both" for separate workcells with no machine named; "all" when the user says any way it likes. With no workcell named, and words like "all new workcells" or "by default", leave cell out. In a spawn, the same wish is the argument may_stand_up_workcells with one of those words, and a number the user gives for how many ("at most three") is limits.max_workcells_stood_up in the same spawn.

For several workcells at once: a group is a set of workcells the user named. "Put <workcell> in the group <name>" is set_group; "call these the <name> group" is one set_group per workcell. A signal for a whole group has group set to the group's name and no cell. "<workcell> and its helpers", "<workcell> and everything it spawned", "<workcell> and the workcells it stood up" is that cell with with_those_it_stood_up set to true. Only pause, resume, kill, tell, set_capability_gate and set_who_decides can be given to a group or to a workcell with the ones it stood up; never set group or with_those_it_stood_up on anything else, and never unless the user said so.

For channels: a channel (a room, a chat, a group chat) is where several agents and the user talk; a group is only a name for giving the same signal to several workcells. "Make a channel <name> with <workcells>", "put these in a room together" is make_channel with cells. "Add <workcell> to <channel>" is join_channel; "take it off" is leave_channel. "Tell the <channel> channel …", "say … to the room" is post_on_channel (tell is for one workcell). "Connect <channel> to Telegram", "hook the room up to my Telegram" is connect_telegram: it needs the name of a stored credential for the bot and the number of the chat; if either is missing, return no signal and say in unclear what is needed. When the user wants a Telegram chat to reach one agent, that is a channel with that one agent on it: make_channel, then connect_telegram. In a spawn, "put them in a channel", "so they can talk to each other" is the argument channel.

For a workcell asking the user: "let <workcell> ask me questions", "it can ask me when it is stuck" mean set_capability_gate with the capability ${ASK_THE_USER} and the gate "free"; "it may not ask me" is the same with "denied". For all new workcells it is set_default_capability_gate. In a spawn it is capabilities {"${ASK_THE_USER}": "free"}.

Signals (type, target field, arguments):
${SIGNALS.map((s) => `- ${s.type} [${s.target === "cell" ? 'cell: workcell name, or "all" for pause/resume/kill/tell; or group; or cell with with_those_it_stood_up' : s.target === "machine" ? "machine: machine name" : s.target === "approval" ? "approval: id" : s.target === "cell or everything" ? "cell: workcell name, or left out to set it for every workcell; set_who_decides also takes group, or cell with with_those_it_stood_up" : "no target"}] ${JSON.stringify(s.arguments)}: ${s.what}`).join("\n")}

Answer with one JSON object and nothing else:
{"signals": [{"type": "...", "cell" or "machine" or "approval": "...", ...arguments}], "unclear": "<empty, or one sentence on what you could not resolve>"}`;
  const answer = await chatJson(model, [{ role: "system", content: instructions }, { role: "user", content: `Current state:\n${context}\n\nThe user's instruction:\n${text}` }], { max_tokens: 1500 });
  const proposals: Proposal[] = [];
  const defined: { id: string; name: string }[] = [];
  for (const raw of Array.isArray(answer.signals) ? answer.signals.slice(0, 12) : []) {
    if (!raw || typeof raw !== "object" || typeof (raw as Signal).type !== "string") continue;
    const signal = raw as Signal;
    try {
      // "No pushes" sometimes comes back as a denial of a capability that does not exist. Denying nothing changes
      // nothing, so it is left out and said, rather than failing the whole proposal. Anything else unknown still fails.
      const leftOut: string[] = [];
      if (signal.type === "spawn" && signal.capabilities && typeof signal.capabilities === "object") {
        const asked = signal.capabilities as Record<string, unknown>;
        for (const name of Object.keys(asked)) if (asked[name] === "denied" && !findCapability(name)) { delete asked[name]; leftOut.push(name); }
      }
      const proposal: Proposal = asIfDefined(defined, () => ({ signal, says: describeSignal(signal), loosens: loosens(signal) }));
      if (signal.type === "define_deciding_agent") defined.push({ id: agentId(signal.name), name: String(signal.name) });
      if (leftOut.length) proposal.says += ` (No capability has the name ${leftOut.map((n) => `"${n}"`).join(" or ")}, so there was nothing to deny with that name.)`;
      if (signal.type === "spawn") { const { type: _type, ...request } = signal; proposal.plan = await planSpawn(request as SpawnRequest); }
      proposals.push(proposal);
    }
    catch (error) { proposals.push({ signal, says: "", loosens: false, error: String((error as Error).message) }); }
  }
  return { heard: text, proposals, unclear: String(answer.unclear ?? "") };
}
