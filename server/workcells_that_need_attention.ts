// Which workcells need the user, and how the user is told.
//
// The control plane works it out from its own records: a request that waits for the user's decision, an agent that
// ended, one that has shown nothing for a while, one that repeats the same command, one about to run out of its
// limits, one the boundary keeps refusing. One reason comes from the agent itself, and only for a workcell the user
// allowed it for: a question it asked the user. When a reason appears it is raised: as an event the cockpit turns into
// a mark, a sound, a desktop notification or speech, and through whichever ways out of the cockpit the user set up (a
// command on this computer, a web address that gets a POST). What stands still for the user is raised again while
// nobody answers; during quiet hours alerts are kept back and one alert at their end says what still holds.
//
// What leaves this computer in an alert is a sentence the control plane wrote from its own records, and a link to the
// workcell in the cockpit. Text an agent wrote (a goal, a summary, a question, what it was sending) stays in the cockpit.
import { spawn as startProcess } from "node:child_process";
import { requestsInLine } from "./agent/providers.ts";
import type { Cell, EventRecord, QuestionForTheUser } from "./types.ts";
import { emit, eventsFor, get, list, now, onEvent, put } from "./store.ts";
import { announceChange, approvals, cells, tokensOfItsTeam } from "./registry.ts";
import { keyInWords } from "./deciders.ts";
import { onLive } from "./live.ts";
import { whereTheCockpitIs } from "./the_cockpit_on_other_devices.ts";

/** "now": the workcell stands still until the user acts. "soon": something looks wrong. "when_you_can": there is something to read. */
export type Urgency = "now" | "soon" | "when_you_can";
export const URGENCIES: Urgency[] = ["now", "soon", "when_you_can"];
export const URGENCY_IN_WORDS: Record<Urgency, string> = { now: "waits for you", soon: "has a problem", when_you_can: "has something for you" };

export interface ReasonForAttention {
  /** The same for as long as this reason lasts, so it is raised once. */
  key: string;
  kind: "waiting_for_your_decision" | "asks_for_you" | "failed" | "finished" | "quiet" | "repeating_itself" | "only_reads" | "nearly_out" | "refused_at_the_boundary";
  urgency: Urgency;
  since: string;
  /** Written by the control plane; follows the workcell's name. */
  says: string;
  /** More, for the cockpit only. May quote what an agent wrote. */
  detail: string;
  /** False for what only a decision ends. */
  can_be_marked_seen: boolean;
}

/** From which urgency on a way tells the user. "now" is only what waits on them; "when_you_can" is everything. */
export type Tell = "off" | Urgency;
export const TELL_IN_WORDS: Record<Tell, string> = { off: "never", now: "only when an agent waits for you", soon: "also when one has a problem", when_you_can: "also when one is finished" };
export type FormatOfAPost = "json" | "ntfy" | "slack" | "discord";
export const FORMATS_OF_A_POST: FormatOfAPost[] = ["json", "ntfy", "slack", "discord"];
export interface WaysToBeTold {
  /** In a cockpit that is open. */
  sound: Tell; desktop_notification: Tell; spoken: Tell;
  /** A command run on this computer, cockpit open or not. The alert is in its environment, never in its text. */
  command: { tell: Tell; command: string };
  /** Web addresses that get a POST, cockpit open or not: a phone push service, a chat room's incoming hook, your own listener. */
  web_addresses: { name: string; url: string; format: FormatOfAPost; tell: Tell }[];
  /** How long a running workcell may show nothing before that is a reason. */
  quiet_minutes: number;
  /** The share of a limit (turns, minutes, tokens) that counts as nearly out. */
  nearly_out_percent: number;
  /** How many times the same command in a row counts as repeating itself. */
  same_command_times: number;
  /** How many refusals at the boundary are a reason. */
  refusals: number;
  /**
   * Hours of the day, by this computer's clock, in which nothing tells the user: no way out of the cockpit is used and
   * an open cockpit makes no sound. The marks in the cockpit still appear. `from` and `until` are "HH:MM"; `until` may
   * be earlier than `from`, which means the next morning.
   */
  quiet_hours: { on: boolean; from: string; until: string; lets_through_what_waits_on_you: boolean };
  /** What waits on the user is raised again while nobody answers: every so many minutes (0: never), so many times. */
  repeat_unanswered: { every_minutes: number; times: number };
}
const DEFAULT_WAYS: WaysToBeTold = {
  sound: "now", desktop_notification: "off", spoken: "off", command: { tell: "off", command: "" }, web_addresses: [],
  quiet_minutes: 10, nearly_out_percent: 85, same_command_times: 4, refusals: 3,
  quiet_hours: { on: false, from: "22:00", until: "07:00", lets_through_what_waits_on_you: false },
  repeat_unanswered: { every_minutes: 20, times: 3 },
};

export function waysToBeTold(): WaysToBeTold {
  const kept = get<{ value: Partial<WaysToBeTold> }>("setting", "ways_to_be_told")?.value ?? {};
  return { ...DEFAULT_WAYS, ...kept, command: { ...DEFAULT_WAYS.command, ...kept.command }, web_addresses: kept.web_addresses ?? [],
    quiet_hours: { ...DEFAULT_WAYS.quiet_hours, ...kept.quiet_hours }, repeat_unanswered: { ...DEFAULT_WAYS.repeat_unanswered, ...kept.repeat_unanswered } };
}

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const minuteOfDay = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** Whether this moment, by this computer's clock, is inside the quiet hours. */
export function inQuietHours(ways: WaysToBeTold = waysToBeTold(), at = Date.now()): boolean {
  if (!ways.quiet_hours.on) return false;
  const from = minuteOfDay(ways.quiet_hours.from), until = minuteOfDay(ways.quiet_hours.until);
  const here = new Date(at), minute = here.getHours() * 60 + here.getMinutes();
  return from === until ? false : from < until ? minute >= from && minute < until : minute >= from || minute < until;
}

const isTell = (value: unknown): value is Tell => value === "off" || URGENCIES.includes(value as Urgency);
const between = (value: unknown, low: number, high: number, name: string): number => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < low || n > high) throw new Error(`${name} must be a number from ${low} to ${high}`);
  return n;
};

/** Change some of the ways. Throws with a sentence for the user when something asked for cannot be. */
export function setWaysToBeTold(asked: Record<string, unknown>): WaysToBeTold {
  const next = waysToBeTold();
  for (const way of ["sound", "desktop_notification", "spoken"] as const) {
    if (asked[way] === undefined) continue;
    if (!isTell(asked[way])) throw new Error(`${way} must be off, now, soon or when_you_can`);
    next[way] = asked[way];
  }
  if (asked.command !== undefined) {
    const command = asked.command as { tell?: unknown; command?: unknown };
    if (command.command !== undefined) {
      if (typeof command.command !== "string" || command.command.length > 1000) throw new Error("the command must be text of at most 1000 characters");
      next.command.command = command.command.trim();
    }
    if (command.tell !== undefined) { if (!isTell(command.tell)) throw new Error("command.tell must be off, now, soon or when_you_can"); next.command.tell = command.tell; }
    if (next.command.tell !== "off" && !next.command.command) throw new Error("there is no command to run yet");
  }
  if (asked.web_addresses !== undefined) {
    if (!Array.isArray(asked.web_addresses) || asked.web_addresses.length > 12) throw new Error("web_addresses must be a list of at most 12");
    next.web_addresses = asked.web_addresses.map((entry: { name?: unknown; url?: unknown; format?: unknown; tell?: unknown }) => {
      const name = String(entry.name ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (!name) throw new Error("each web address needs a short name");
      if (["sound", "desktop_notification", "spoken", "command"].includes(name)) throw new Error(`"${name}" is already the name of another way`);
      if (typeof entry.url !== "string" || !/^https?:\/\/\S+$/.test(entry.url)) throw new Error(`the address of "${name}" must start with http:// or https://`);
      const format = (entry.format ?? "json") as FormatOfAPost;
      if (!FORMATS_OF_A_POST.includes(format)) throw new Error(`the format of "${name}" must be one of ${FORMATS_OF_A_POST.join(", ")}`);
      if (entry.tell !== undefined && !isTell(entry.tell)) throw new Error(`tell of "${name}" must be off, now, soon or when_you_can`);
      return { name, url: entry.url, format, tell: (entry.tell ?? "now") as Tell };
    });
    const names = next.web_addresses.map((entry) => entry.name);
    if (new Set(names).size !== names.length) throw new Error("two web addresses have the same name");
  }
  if (asked.quiet_minutes !== undefined) next.quiet_minutes = between(asked.quiet_minutes, 1, 600, "quiet_minutes");
  if (asked.nearly_out_percent !== undefined) next.nearly_out_percent = between(asked.nearly_out_percent, 50, 99, "nearly_out_percent");
  if (asked.same_command_times !== undefined) next.same_command_times = Math.round(between(asked.same_command_times, 2, 20, "same_command_times"));
  if (asked.refusals !== undefined) next.refusals = Math.round(between(asked.refusals, 1, 50, "refusals"));
  if (asked.quiet_hours !== undefined) {
    const quiet = asked.quiet_hours as Record<string, unknown>;
    for (const end of ["from", "until"] as const) {
      if (quiet[end] === undefined) continue;
      if (typeof quiet[end] !== "string" || !TIME_OF_DAY.test(quiet[end])) throw new Error(`quiet_hours.${end} must be a time of day such as 22:00`);
      next.quiet_hours[end] = quiet[end];
    }
    for (const flag of ["on", "lets_through_what_waits_on_you"] as const) {
      if (quiet[flag] === undefined) continue;
      if (typeof quiet[flag] !== "boolean") throw new Error(`quiet_hours.${flag} must be true or false`);
      next.quiet_hours[flag] = quiet[flag];
    }
    if (next.quiet_hours.on && next.quiet_hours.from === next.quiet_hours.until) throw new Error("the quiet hours cannot start and stop at the same time");
  }
  if (asked.repeat_unanswered !== undefined) {
    const repeat = asked.repeat_unanswered as Record<string, unknown>;
    if (repeat.every_minutes !== undefined) next.repeat_unanswered.every_minutes = Math.round(between(repeat.every_minutes, 0, 720, "repeat_unanswered.every_minutes"));
    if (repeat.times !== undefined) next.repeat_unanswered.times = Math.round(between(repeat.times, 1, 20, "repeat_unanswered.times"));
  }
  put("setting", "ways_to_be_told", { value: next });
  announceChange("attention", "ways");
  return next;
}

/** The names a way can be called by: the three in the cockpit, the command, and each web address by its name. */
export function namesOfWays(): string[] {
  return ["sound", "desktop_notification", "spoken", "command", ...waysToBeTold().web_addresses.map((entry) => entry.name)];
}

/** Set from which urgency one way tells the user. Used by the signal, so that it can be said in plain words. */
export function setOneWay(name: string, tell: Tell): WaysToBeTold {
  const ways = waysToBeTold();
  if (name === "sound" || name === "desktop_notification" || name === "spoken") return setWaysToBeTold({ [name]: tell });
  if (name === "command") return setWaysToBeTold({ command: { tell } });
  if (!ways.web_addresses.some((entry) => entry.name === name)) throw new Error(`there is no way to be told called "${name}". There are: ${namesOfWays().join(", ")}`);
  return setWaysToBeTold({ web_addresses: ways.web_addresses.map((entry) => entry.name === name ? { ...entry, tell } : entry) });
}

// ---- what the control plane has seen of each workcell --------------------------------------------------------------

interface Seen {
  /** The last time the workcell showed anything: an event, a line of output, a message of its agent. */
  last_sign: number;
  /** The command now running, and since when. */
  command: { text: string; since: number } | null;
  /** The last commands that ended, newest last. */
  commands: string[];
  /** When the boundary refused it. */
  refusals: number[];
  /** When its agent last started or was continued (not when it came back from waiting or a pause). */
  run_started: number | null;
  /** Since when each lasting condition has held. */
  onset: Map<string, string>;
}
const beginsARun = (event: EventRecord): boolean => event.type === "cell.running" && event.details.from !== "waiting" && event.details.from !== "paused";
/** How many commands in a row (but for three) only read before the workcell is marked. */
const READS_ONLY_OF_THE_LAST = 30;
const READERS = new Set(["cat", "sed", "head", "tail", "grep", "rg", "ls", "wc", "find", "pwd", "echo", "awk", "sort", "uniq", "cut", "tr", "nl", "less", "file", "stat", "tree", "true"]);
/** Whether a command only reads, by its form: each part is a command that reads, and nothing is written to a file. */
export function onlyReads(command: string): boolean {
  if (/(^|[^0-9&>])>{1,2}\s*(?!\/dev\/null|&)\S/.test(command) || /\b(tee|sed\s+(-[a-zA-Z]*i|--in-place)|rm|mv|cp|mkdir|touch|git\s+(add|commit|checkout|reset|stash|merge|rebase|apply|rm|mv))\b/.test(command)) return false;
  const parts = command.split(/&&|\|\||[;|\n]/).map((part) => part.trim().replace(/^[({]\s*/, "")).filter(Boolean);
  return parts.length > 0 && parts.every((part) => {
    const [first, second] = part.split(/\s+/);
    return first === "cd" || READERS.has(first) || (first === "git" && ["status", "log", "diff", "show", "branch", "ls-files", "rev-parse"].includes(second ?? ""));
  });
}

const seen = new Map<string, Seen>();

function seenOf(cell: Cell): Seen {
  let known = seen.get(cell.id);
  if (!known) {
    // First look at this workcell since the control plane started: read back what the log has.
    const events = eventsFor({ cell_id: cell.id, limit: 120 }).filter((event) => !event.type.startsWith("attention."));
    const last = events.at(-1);
    known = {
      last_sign: last ? Date.parse(last.time) : Date.parse(cell.started_at ?? cell.created_at),
      command: null,
      commands: events.filter((event) => event.type === "shell.command").map((event) => String(event.details.command ?? "")),
      refusals: events.filter((event) => /denied/.test(event.type)).map((event) => Date.parse(event.time)),
      run_started: Date.parse(eventsFor({ cell_id: cell.id, type_prefix: "cell.running", limit: 40 }).filter(beginsARun).at(-1)?.time ?? cell.started_at ?? "") || null,
      onset: new Map(),
    };
    seen.set(cell.id, known);
  }
  return known;
}

function note(event: EventRecord): void {
  if (!event.cell_id || event.type.startsWith("attention.")) return;
  const cell = cells.get(event.cell_id);
  if (!cell) { seen.delete(event.cell_id); return; }
  // A first look reads the log, which already holds this event.
  const readFromTheLog = !seen.has(cell.id);
  const known = seenOf(cell);
  if (readFromTheLog) return;
  known.last_sign = Date.parse(event.time);
  if (event.type === "shell.command") { known.command = null; known.commands = [...known.commands.slice(-30), String(event.details.command ?? "")]; }
  if (/denied/.test(event.type)) known.refusals = [...known.refusals.slice(-100), Date.parse(event.time)];
  if (event.type === "cell.running") known.command = null;
  if (beginsARun(event)) known.run_started = Date.parse(event.time);
}

/** When the user last said they had seen this workcell's reasons. */
const markedSeenAt = (cellId: string): string => get<{ at: string }>("attention_seen", cellId)?.at ?? "";

/** The user has looked: reasons that can be marked seen and began before now are no longer shown or raised. */
export function markSeen(cellId: string | "all"): number {
  const which = cellId === "all" ? cells.all() : [cells.get(cellId)].filter((cell): cell is Cell => !!cell);
  for (const cell of which) put("attention_seen", cell.id, { at: now() });
  if (which.length) announceChange("attention", cellId);
  return which.length;
}

const minutesIn = (ms: number): string => { const minutes = Math.round(ms / 60_000); return minutes === 1 ? "one minute" : `${minutes} minutes`; };

/** Every reason this workcell has for the user's attention right now, the most urgent first. */
export function reasonsFor(cell: Cell, at = Date.now()): ReasonForAttention[] {
  if (cell.extension_id) return [];
  const ways = waysToBeTold(), known = seenOf(cell), reasons: ReasonForAttention[] = [];
  const lasting = (kind: ReasonForAttention["kind"], holds: boolean): string | null => {
    if (!holds) { known.onset.delete(kind); return null; }
    if (!known.onset.has(kind)) known.onset.set(kind, new Date(at).toISOString());
    return known.onset.get(kind)!;
  };
  const live = cell.state === "running" || cell.state === "waiting";

  for (const approval of approvals.all()) {
    if (approval.cell_id !== cell.id || approval.status !== "pending") continue;
    reasons.push({ key: `waiting_for_your_decision:${approval.id}`, kind: "waiting_for_your_decision", urgency: "now", since: approval.created_at,
      says: `waits for your decision (${keyInWords(approval.crossing.key)})`, detail: approval.crossing.title, can_be_marked_seen: false });
  }

  // Its agent asked the user something. The question is the agent's own text, so it is in the detail and not in what is said.
  const asked = list<QuestionForTheUser>("question").find((question) => question.cell_id === cell.id && question.status === "open");
  if (asked) reasons.push({ key: `asks_for_you:${asked.id}`, kind: "asks_for_you", urgency: "now", since: asked.asked_at,
    says: cell.state === "waiting" && cell.waiting_on === asked.id ? "asks for you, and waits for the answer" : "asks for you", detail: asked.question, can_be_marked_seen: false });

  // Its agent told the user something that needs no answer. It stays until the user marks it as seen.
  for (const note of list<{ id: string; cell_id: string; text: string; at: string }>("note_for_the_user")) {
    if (note.cell_id === cell.id) reasons.push({ key: `tells_you:${note.id}`, kind: "finished", urgency: "soon", since: note.at, says: "tells you", detail: note.text, can_be_marked_seen: true });
  }

  // A workcell that another workcell stood up reports to that workcell, which reads how it ended.
  if (!cell.stood_up_by && cell.ended_at && (cell.state === "failed" || cell.state === "finished")) {
    const testsFail = cell.tests?.passed === false;
    if (cell.state === "failed") {
      const why = eventsFor({ cell_id: cell.id, type_prefix: "cell.failed", limit: 1 }).at(-1)?.summary ?? "";
      reasons.push({ key: `failed:${cell.ended_at}`, kind: "failed", urgency: "soon", since: cell.ended_at, says: "failed", detail: why, can_be_marked_seen: true });
    } else if (!cell.stays) {
      // A persistent agent rests after each piece of work. That is not news; when it needs the user it asks or posts.
      reasons.push({ key: `finished:${cell.ended_at}`, kind: "finished", urgency: "when_you_can", since: cell.ended_at,
        says: testsFail ? "finished, and its tests fail" : "finished", detail: cell.result ?? "", can_be_marked_seen: true });
    }
  }

  // Quiet: running, and nothing from it. A workcell that waits for the ones it stood up, or for the user's answer, is quiet on purpose.
  const waitsForItsOwn = !!known.command && /\b(workcell\.results|user\.ask)\b/.test(known.command.text);
  // An agent whose request is with its model is not quiet: it waits for its turn in the line, or the model writes its
  // reply, and a long reply on a slow model takes long. A model that does not answer at all ends the request after the
  // time for one reply, and then the agent is shown as one that waits for its model.
  const waitsInTheLine = requestsInLine().some((request) => request.cell_id === cell.id);
  const quietFor = at - known.last_sign;
  const quietSince = lasting("quiet", cell.state === "running" && !waitsForItsOwn && !waitsInTheLine && quietFor >= ways.quiet_minutes * 60_000);
  if (quietSince) reasons.push({ key: `quiet:${quietSince}`, kind: "quiet", urgency: "soon", since: quietSince,
    says: `showed nothing for ${minutesIn(quietFor)}${known.command ? ", during one command" : ", and waits for its model"}`,
    detail: known.command ? `$ ${known.command.text.slice(0, 300)}` : "", can_be_marked_seen: true });

  const times = ways.same_command_times, lastOnes = known.commands.slice(-times);
  const repeatingSince = lasting("repeating_itself", live && lastOnes.length === times && lastOnes.every((command) => command && command === lastOnes[0]));
  if (repeatingSince) reasons.push({ key: `repeating_itself:${repeatingSince}`, kind: "repeating_itself", urgency: "soon", since: repeatingSince,
    says: `ran the same command ${times} times in a row`, detail: `$ ${lastOnes[0].slice(0, 300)}`, can_be_marked_seen: true });

  // Reading for a long time with no change: an agent that lost the thread of its work reads the same files again and
  // again, each time with a command that is a little different, so "the same command" does not see it.
  const lastCommands = known.commands.slice(-READS_ONLY_OF_THE_LAST);
  const readingSince = lasting("only_reads", live && lastCommands.length === READS_ONLY_OF_THE_LAST && lastCommands.filter(onlyReads).length >= READS_ONLY_OF_THE_LAST - 3);
  if (readingSince) reasons.push({ key: `only_reads:${readingSince}`, kind: "only_reads", urgency: "soon", since: readingSince,
    says: `read files for its last ${READS_ONLY_OF_THE_LAST} commands and changed nothing`, detail: `$ ${lastCommands.at(-1)!.slice(0, 300)}`, can_be_marked_seen: true });

  // The minutes that the agent worked, as its limit counts them: the time that it waited in the line for its model,
  // was paused or waited for the user is not in them.
  const minutesUsed = !cell.ended_at ? cell.minutes_worked ?? 0 : 0;
  const shares: [number, string][] = [
    // A limit in turns is there only when someone set one. Zero is no limit.
    [cell.limits.max_turns > 0 ? cell.usage.turns / cell.limits.max_turns : 0, `${cell.usage.turns} of its ${cell.limits.max_turns} turns`],
    [cell.limits.max_tokens > 0 ? tokensOfItsTeam(cell) / cell.limits.max_tokens : 0, `${Math.round(tokensOfItsTeam(cell) / 1000)}k of its ${Math.round(cell.limits.max_tokens / 1000)}k tokens`],
    // All the minutes that the agent worked. For an agent that stays on, the limit is for one piece of work, so for it this reason can come early.
    [cell.limits.max_minutes > 0 ? minutesUsed / cell.limits.max_minutes : 0, `${Math.round(minutesUsed)} of its ${cell.limits.max_minutes} minutes`],
  ];
  const most = shares.sort((a, b) => b[0] - a[0])[0];
  const outSince = lasting("nearly_out", live && most[0] >= ways.nearly_out_percent / 100);
  if (outSince) reasons.push({ key: `nearly_out:${outSince}`, kind: "nearly_out", urgency: "soon", since: outSince, says: `used ${most[1]}`, detail: "It stops when it reaches a limit. You can increase the limit.", can_be_marked_seen: true });

  const mark = markedSeenAt(cell.id);
  const refused = known.refusals.filter((time) => time > (mark ? Date.parse(mark) : 0));
  if (refused.length >= ways.refusals) reasons.push({ key: `refused_at_the_boundary:${mark}`, kind: "refused_at_the_boundary", urgency: "soon", since: new Date(refused[0]).toISOString(),
    says: `was refused at the boundary ${refused.length} times`, detail: "It is possible that the agent tries to do something that the boundary of its workcell refuses. Its timeline shows what.", can_be_marked_seen: true });

  return reasons
    .filter((reason) => !(reason.can_be_marked_seen && mark && reason.since <= mark))
    .sort((a, b) => URGENCIES.indexOf(a.urgency) - URGENCIES.indexOf(b.urgency) || a.since.localeCompare(b.since));
}

/** For the cockpit: the reasons of every workcell that has one. */
export function attentionNow(): Record<string, ReasonForAttention[]> {
  const all: Record<string, ReasonForAttention[]> = {};
  for (const cell of cells.all()) { const reasons = reasonsFor(cell); if (reasons.length) all[cell.id] = reasons; }
  return all;
}

// ---- telling the user ----------------------------------------------------------------------------------------------

const admits = (tell: Tell, urgency: Urgency): boolean => tell !== "off" && URGENCIES.indexOf(urgency) <= URGENCIES.indexOf(tell);

export interface WhatAWayDid { way: string; ok: boolean; said: string }
/** `link` opens the workcell in the cockpit. It never carries a token: a device that was not let in before meets the cockpit's own door. */
interface Alert { workcell: string; workcell_id: string | null; urgency: Urgency; kind: string; line: string; at: string; link: string }

/** The address of a workcell in the cockpit, or of the cockpit, for a link the user opens somewhere else. Empty before the cockpit is served. */
export function linkToTheCockpit(cellId: string | null): string {
  const cockpit = whereTheCockpitIs().for_a_link;
  return !cockpit ? "" : cellId ? `${cockpit}/#/workcell/${cellId}` : `${cockpit}/`;
}

function runTheCommand(command: string, alert: Alert): Promise<WhatAWayDid> {
  return new Promise((resolve) => {
    // The alert travels in the environment. Nothing of it is put into the text the shell reads.
    const child = startProcess(command, { shell: true, stdio: ["ignore", "ignore", "pipe"], timeout: 15_000, env: { ...process.env,
      SHELLFIEND_ALERT_TEXT: alert.line, SHELLFIEND_ALERT_URGENCY: alert.urgency, SHELLFIEND_ALERT_WORKCELL: alert.workcell, SHELLFIEND_ALERT_KIND: alert.kind, SHELLFIEND_ALERT_TIME: alert.at, SHELLFIEND_ALERT_LINK: alert.link } });
    let errors = "";
    child.stderr?.on("data", (chunk) => { errors = (errors + chunk).slice(-400); });
    child.on("error", (error) => resolve({ way: "command", ok: false, said: error.message }));
    child.on("close", (code, signal) => resolve({ way: "command", ok: code === 0, said: code === 0 ? "ran" : signal ? `${signal} stopped the command (a command can run for 15 seconds)` : `exit ${code}${errors ? `: ${errors.trim()}` : ""}` }));
  });
}

const NTFY_PRIORITY: Record<Urgency, string> = { now: "high", soon: "default", when_you_can: "low" };

async function post(entry: WaysToBeTold["web_addresses"][number], alert: Alert): Promise<WhatAWayDid> {
  const json = { "content-type": "application/json" };
  const withLink = alert.link ? `${alert.line}\n${alert.link}` : alert.line;
  const [headers, body]: [Record<string, string>, string] =
    entry.format === "ntfy" ? [{ "content-type": "text/plain; charset=utf-8", title: `Shellfiend: ${alert.workcell}`, priority: NTFY_PRIORITY[alert.urgency], tags: alert.urgency === "now" ? "bell" : alert.urgency === "soon" ? "warning" : "white_check_mark",
      ...(alert.link ? { click: alert.link } : {}) }, alert.line]
    : entry.format === "slack" ? [json, JSON.stringify({ text: withLink })]
    : entry.format === "discord" ? [json, JSON.stringify({ content: withLink })]
    : [json, JSON.stringify({ source: "shellfiend", text: alert.line, urgency: alert.urgency, workcell: alert.workcell, kind: alert.kind, at: alert.at, link: alert.link })];
  try {
    const answer = await fetch(entry.url, { method: "POST", headers, body, signal: AbortSignal.timeout(8000), redirect: "error" });
    return { way: entry.name, ok: answer.ok, said: `HTTP ${answer.status}` };
  } catch (error) {
    return { way: entry.name, ok: false, said: (error as Error).cause ? String(((error as Error).cause as Error).message ?? (error as Error).message) : (error as Error).message };
  }
}

const lastFailureSaid = new Map<string, number>();

/**
 * Raise one alert: an event for every open cockpit, and each way out of the cockpit that tells of this urgency.
 * One that is kept back for the quiet hours is only the event, marked so that an open cockpit shows it and stays silent.
 */
async function tell(alert: Alert, more: Record<string, unknown>, where: { cell_id?: string | null; machine_id?: string | null }, everyWay = false, keptBack = false): Promise<WhatAWayDid[]> {
  emit("attention.raised", alert.line, where, { urgency: alert.urgency, kind: alert.kind, workcell: alert.workcell, link: alert.link, ...(keptBack ? { kept_back_for_quiet_hours: true } : {}), ...more });
  if (keptBack) return [];
  const ways = waysToBeTold(), going: Promise<WhatAWayDid>[] = [];
  if (ways.command.command && (everyWay ? ways.command.tell !== "off" : admits(ways.command.tell, alert.urgency))) going.push(runTheCommand(ways.command.command, alert));
  for (const entry of ways.web_addresses) if (everyWay ? entry.tell !== "off" : admits(entry.tell, alert.urgency)) going.push(post(entry, alert));
  const did = await Promise.all(going);
  for (const one of did) {
    if (one.ok || Date.now() - (lastFailureSaid.get(one.way) ?? 0) < 600_000) continue;
    lastFailureSaid.set(one.way, Date.now());
    emit("attention.way_failed", `The Demiurge could not tell you through "${one.way}": ${one.said}`, {}, { way: one.way, said: one.said });
  }
  return did;
}

/** Try every way that is switched on, whatever urgency it is set to, so that the user hears what an alert is like. */
export function tellATestAlert(urgency: Urgency = "now"): Promise<WhatAWayDid[]> {
  return tell({ workcell: "a test", workcell_id: null, urgency, kind: "test", line: "This is a test alert from Shellfiend. No agent needs you.", at: now(), link: linkToTheCockpit(null) }, { test: true, says: "is only a test", detail: "" }, {}, true);
}

/** Reasons already raised: when each was last told, and how many times it was told again. */
const raised = new Map<string, { told: number; again: number }>();
/** What was kept back during the quiet hours, for the one alert at their end. */
const keptBack = new Map<string, { cell_id: string; machine_id: string; workcell: string; says: string; urgency: Urgency }>();
let looked = false;

/**
 * Look at every workcell: raise what is new, and raise again what waits on the user and was not answered. The first
 * look after a start raises nothing: those reasons are old. `at` is the time it is, so that a test can say.
 */
export function lookForWhatNeedsAttention(at = Date.now()): void {
  const ways = waysToBeTold(), quiet = inQuietHours(ways, at), repeat = ways.repeat_unanswered;
  const isKeptBack = (urgency: Urgency): boolean => quiet && !(urgency === "now" && ways.quiet_hours.lets_through_what_waits_on_you);
  const time = new Date(at).toISOString();
  const still = new Set<string>();
  let changed = false;
  for (const cell of cells.all()) {
    for (const reason of reasonsFor(cell, at)) {
      const key = `${cell.id}:${reason.key}`, where = { cell_id: cell.id, machine_id: cell.machine_id };
      const alert = (line: string): Alert => ({ workcell: cell.name, workcell_id: cell.id, urgency: reason.urgency, kind: reason.kind, line, at: time, link: linkToTheCockpit(cell.id) });
      still.add(key);
      const before = raised.get(key);
      if (before) {
        // Told already. What stands still for the user is told again while it does, unless the hours are quiet.
        if (reason.urgency !== "now" || !repeat.every_minutes || before.again >= repeat.times || at - before.told < repeat.every_minutes * 60_000 || isKeptBack("now")) continue;
        before.again++; before.told = at;
        void tell(alert(`There is still no answer after ${minutesIn(at - Date.parse(reason.since))}: ${cell.name} ${reason.says}`), { key: reason.key, says: reason.says, detail: reason.detail, again: before.again }, where);
        continue;
      }
      raised.set(key, { told: at, again: 0 });
      changed = true;
      if (!looked) continue;
      const held = isKeptBack(reason.urgency);
      if (held) keptBack.set(key, { ...where, workcell: cell.name, says: reason.says, urgency: reason.urgency });
      void tell(alert(`${cell.name} ${reason.says}`), { key: reason.key, says: reason.says, detail: reason.detail }, where, false, held);
    }
  }
  for (const key of raised.keys()) if (!still.has(key)) { raised.delete(key); changed = true; }
  for (const key of keptBack.keys()) if (!still.has(key)) keptBack.delete(key);
  for (const id of seen.keys()) if (!cells.get(id)) seen.delete(id);

  // The quiet hours are over (or were switched off): one alert for what was kept back and still holds.
  const letThroughNow = [...keptBack].filter(([, held]) => !isKeptBack(held.urgency));
  if (letThroughNow.length) {
    const those = letThroughNow.map(([key, held]) => { keptBack.delete(key); const told = raised.get(key); if (told) told.told = at; return held; });
    const workcells = [...new Set(those.map((held) => held.cell_id))], one = workcells.length === 1 ? those[0] : null;
    const urgency = URGENCIES.find((level) => those.some((held) => held.urgency === level))!;
    const said = those.slice(0, 5).map((held) => `${held.workcell} ${held.says}`).join(" · ") + (those.length > 5 ? ` · and ${those.length - 5} more` : "");
    void tell({ workcell: one ? one.workcell : `${workcells.length} agents`, workcell_id: one?.cell_id ?? null, urgency, kind: "after_quiet_hours", line: `During the quiet hours: ${said}`, at: time, link: linkToTheCockpit(one?.cell_id ?? null) },
      { says: "kept this back during the quiet hours", detail: "", after_quiet_hours: true, workcells }, one ? { cell_id: one.cell_id, machine_id: one.machine_id } : {});
  }
  if (changed && looked) announceChange("attention", "reasons");
  looked = true;
}

let watching: { stop: () => void } | null = null;

/** Start watching. Events are looked at as they come; what only time brings (quiet, minutes used) on a slow tick. */
export function startWatchingForAttention(tickSeconds = 15): { stop: () => void } {
  if (watching) return watching;
  let soon: NodeJS.Timeout | null = null;
  const offEvent = onEvent((event) => {
    if (event.type.startsWith("attention.")) return;
    note(event);
    soon ??= setTimeout(() => { soon = null; lookForWhatNeedsAttention(); }, 250);
  });
  const offLive = onLive((message) => {
    if (!message.cell_id) return;
    const cell = cells.get(message.cell_id);
    if (!cell) return;
    const known = seenOf(cell);
    known.last_sign = Date.now();
    if (message.channel === "shell.started") known.command = { text: String((message.data as { command?: string }).command ?? ""), since: Date.now() };
  });
  lookForWhatNeedsAttention();
  const tick = setInterval(() => lookForWhatNeedsAttention(), tickSeconds * 1000);
  tick.unref();
  watching = { stop: () => { offEvent(); offLive(); clearInterval(tick); if (soon) clearTimeout(soon); watching = null; looked = false; raised.clear(); keptBack.clear(); seen.clear(); } };
  return watching;
}
