// Persistent agents and time signals.
//
// A task agent finishes and stops. A persistent agent stays: when the work in hand is done it rests, and the next
// signal starts it again with its conversation, its files and its memory as they were. A signal is a message from the
// user, a post on a channel, or a time signal.
//
// A time signal is a schedule, a text and the agent that gets it. When it is due, the text goes to the agent as a
// message, marked as a time signal and not as words that the user typed now. The user sets time signals; an agent that
// has the capability sets them for itself, which is how it comes back to work that has no end and no fixed plan.
// If the Demiurge was off, or the agent could not take the signal when it was due, the signal comes late, one time,
// and says that it is late.
import { registerCapability } from "./broker.ts";
import { deliver, isRunning, overItsDay, startAgent } from "./agent/loop.ts";
import { TELL_THE_USER, FOR_A_PERSISTENT_AGENT, LIST_MY_TIME_SIGNALS, REMOVE_A_TIME_SIGNAL, SET_A_TIME_SIGNAL } from "./machines.ts";
import { announceChange, cells, machines } from "./registry.ts";
import { emit, list, newId, now, onEvent, put, remove } from "./store.ts";
import type { Cell } from "./types.ts";

export type Schedule = { kind: "every"; minutes: number } | { kind: "daily"; at: string } | { kind: "once"; at: string };
export interface TimeSignal {
  id: string; name: string; text: string;
  /** The id of the agent that gets it. */
  cell: string;
  schedule: Schedule;
  /** When it is due next, or null when it will not come again. */
  next_at: string | null;
  last_at: string | null;
  /** What occurred the last time, in words for the user. */
  last_result: string;
  /** "the user", or the id of the agent that set it for itself. */
  made_by: string;
  on: boolean;
  created_at: string;
}

const LEAST_MINUTES_FOR_AN_AGENT = 5, MOST_SIGNALS_OF_AN_AGENT = 8, LATE_AFTER_MS = 2 * 60_000;

export const timeSignals = (): TimeSignal[] => list<TimeSignal>("time_signal").sort((a, b) => a.created_at.localeCompare(b.created_at));
export const timeSignalsOf = (cellId: string): TimeSignal[] => timeSignals().filter((signal) => signal.cell === cellId);
export function findTimeSignal(reference: unknown, of?: string): TimeSignal {
  const wanted = String(reference ?? "").trim().toLowerCase();
  const among = of ? timeSignalsOf(of) : timeSignals();
  const found = among.find((signal) => signal.id === wanted) ?? among.find((signal) => signal.name.toLowerCase() === wanted);
  if (!found) throw new Error(`there is no time signal "${String(reference)}"${among.length ? `. The time signals are: ${among.map((signal) => `${signal.name} (${signal.id})`).join(", ")}` : ""}`);
  return found;
}

const two = (n: number) => String(n).padStart(2, "0");
const clock = (time: Date) => `${two(time.getHours())}:${two(time.getMinutes())}`;
/** A schedule in words for the user. */
export function scheduleInWords(schedule: Schedule): string {
  if (schedule.kind === "every") return schedule.minutes % 1440 === 0 ? `each ${schedule.minutes === 1440 ? "day" : `${schedule.minutes / 1440} days`}` : schedule.minutes % 60 === 0 ? `each ${schedule.minutes === 60 ? "hour" : `${schedule.minutes / 60} hours`}` : `each ${schedule.minutes} minutes`;
  if (schedule.kind === "daily") return `each day at ${schedule.at}`;
  return `one time, at ${new Date(schedule.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`;
}
/** When a schedule is due next after a moment. */
export function nextAfter(schedule: Schedule, after: Date): Date | null {
  if (schedule.kind === "every") return new Date(after.getTime() + schedule.minutes * 60_000);
  if (schedule.kind === "once") return new Date(schedule.at).getTime() > after.getTime() ? new Date(schedule.at) : null;
  const [hours, minutes] = schedule.at.split(":").map(Number);
  const next = new Date(after); next.setHours(hours, minutes, 0, 0);
  if (next.getTime() <= after.getTime()) next.setDate(next.getDate() + 1);
  return next;
}
/** The schedule that a request asks for: every_minutes, daily_at ("HH:MM"), at (a time), or in_minutes (one time). */
export function scheduleFrom(given: Record<string, unknown>, at = new Date()): Schedule {
  const has = (key: string) => given[key] !== undefined && given[key] !== null && given[key] !== "";
  const asked = ["every_minutes", "daily_at", "at", "in_minutes"].filter(has);
  if (asked.length !== 1) throw new Error("a time signal needs one of: every_minutes (a number), daily_at (HH:MM on a 24 hour clock), in_minutes (one time, a number), at (one time, a date and time)");
  if (has("every_minutes")) {
    const minutes = Math.round(Number(given.every_minutes));
    if (!(minutes >= 1) || minutes > 60 * 24 * 60) throw new Error("every_minutes must be a number from 1 to 86400");
    return { kind: "every", minutes };
  }
  if (has("daily_at")) {
    const found = /^(\d{1,2}):(\d{2})$/.exec(String(given.daily_at).trim());
    if (!found || Number(found[1]) > 23 || Number(found[2]) > 59) throw new Error("daily_at must be a time as HH:MM on a 24 hour clock, for example 09:00");
    return { kind: "daily", at: `${two(Number(found[1]))}:${found[2]}` };
  }
  if (has("in_minutes")) {
    const minutes = Number(given.in_minutes);
    if (!(minutes > 0) || minutes > 60 * 24 * 366) throw new Error("in_minutes must be a number larger than 0");
    return { kind: "once", at: new Date(at.getTime() + minutes * 60_000).toISOString() };
  }
  const time = new Date(String(given.at));
  if (Number.isNaN(time.getTime())) throw new Error("at must be a date and time, for example 2026-12-01T09:00");
  if (time.getTime() <= at.getTime()) throw new Error("at must be a time that is still to come");
  return { kind: "once", at: time.toISOString() };
}

/** Make a time signal, or change one (with `signal`: its id or name). */
export function setTimeSignal(given: Record<string, unknown>, cell: Cell, by: "the user" | Cell = "the user"): TimeSignal {
  const before = given.signal !== undefined && given.signal !== "" ? findTimeSignal(given.signal, cell.id) : null;
  const text = String(given.text ?? before?.text ?? "").trim().slice(0, 4000);
  if (!text) throw new Error("a time signal needs a text: what the agent is told when the signal comes");
  const asksForSchedule = ["every_minutes", "daily_at", "at", "in_minutes"].some((key) => given[key] !== undefined && given[key] !== null && given[key] !== "");
  const schedule = before && !asksForSchedule ? before.schedule : scheduleFrom(given);
  if (by !== "the user") {
    if (schedule.kind === "every" && schedule.minutes < LEAST_MINUTES_FOR_AN_AGENT) throw new Error(`An agent can set a time signal that repeats each ${LEAST_MINUTES_FOR_AN_AGENT} minutes or more, not less.`);
    if (!before && timeSignalsOf(cell.id).length >= MOST_SIGNALS_OF_AN_AGENT) throw new Error(`This agent has ${MOST_SIGNALS_OF_AN_AGENT} time signals, which is the maximum. Remove one first (time_signal.list shows them).`);
    if (before && before.made_by === "the user") throw new Error("The user set this time signal. An agent can change only the time signals that it set for itself.");
  }
  const on = given.on === undefined ? before?.on ?? true : !(given.on === false || String(given.on).toLowerCase() === "false");
  const name = String(given.name ?? before?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || text.replace(/\s+/g, " ").slice(0, 40);
  const signal: TimeSignal = {
    id: before?.id ?? newId("ts"), name, text, cell: cell.id, schedule, on,
    next_at: on ? (asksForSchedule || !before?.next_at ? nextAfter(schedule, new Date()) : new Date(before.next_at))?.toISOString() ?? null : null,
    last_at: before?.last_at ?? null, last_result: before?.last_result ?? "", made_by: before?.made_by ?? (by === "the user" ? "the user" : by.id), created_at: before?.created_at ?? now(),
  };
  put("time_signal", signal.id, signal);
  emit("time_signal.set", `${by === "the user" ? "The user" : by.name} ${before ? "changed" : "set"} the time signal "${name}" for ${by !== "the user" && by.id === cell.id ? "itself" : cell.name}: ${scheduleInWords(schedule)}${on ? "" : " (off)"}`, { machine_id: cell.machine_id, cell_id: cell.id }, { time_signal: signal.id, schedule, text });
  announceChange("time_signal", signal.id);
  return signal;
}
export function removeTimeSignal(id: string, by = "The user"): { removed: string } {
  const signal = findTimeSignal(id);
  remove("time_signal", signal.id);
  const cell = cells.get(signal.cell);
  emit("time_signal.removed", `${by} removed the time signal "${signal.name}"${cell ? ` of ${cell.name}` : ""}`, cell ? { machine_id: cell.machine_id, cell_id: cell.id } : {}, { time_signal: signal.id });
  announceChange("time_signal", signal.id);
  return { removed: signal.id };
}

/** Give the signals that are due to their agents. `at` is the time now; a test gives a different time. */
export function giveTheTimeSignalsThatAreDue(at = new Date()): TimeSignal[] {
  const given: TimeSignal[] = [];
  for (const signal of timeSignals()) {
    if (!signal.on || !signal.next_at || new Date(signal.next_at).getTime() > at.getTime()) continue;
    const cell = cells.get(signal.cell);
    if (!cell) { remove("time_signal", signal.id); announceChange("time_signal", signal.id); continue; }
    const due = new Date(signal.next_at), lateMinutes = Math.round((at.getTime() - due.getTime()) / 60_000);
    const late = at.getTime() - due.getTime() > LATE_AFTER_MS;
    const setBy = signal.made_by === "the user" ? "the user set it" : signal.made_by === cell.id ? "you set it for yourself" : "an agent set it";
    const message = `[time signal "${signal.name}": ${setBy}, ${scheduleInWords(signal.schedule)}. It was due at ${clock(due)}${late ? ` and comes ${lateMinutes} minutes late, because the Demiurge was off at that time. Think about whether it is still necessary, or what the delay changes` : ""}. Nobody typed this now.]\n${signal.text}`;
    let result: string;
    if (cell.state === "killed") result = "not given: the agent was stopped";
    else if (machines.get(cell.machine_id)?.state !== "running") result = "not given: the machine of the agent does not run";
    else if (cell.state === "paused") result = "not given: the agent is paused";
    else if (cell.state === "failed" && overItsDay(cell)) result = "not given: the agent is at its limit of tokens for the day";
    else {
      if (!deliver(cell.id, message)) { if (isRunning(cell.id)) { continue; } startAgent(cell.id, message); }
      result = late ? `given ${lateMinutes} minutes late` : "given";
      emit("time_signal.given", `The time signal "${signal.name}" went to ${cell.name}${late ? `, ${lateMinutes} minutes late` : ""}`, { machine_id: cell.machine_id, cell_id: cell.id }, { time_signal: signal.id, late_minutes: late ? lateMinutes : 0, text: signal.text });
    }
    // One delivery for each time that it was due or overdue: the times that were missed are not made up for.
    const next = nextAfter(signal.schedule, at);
    const after: TimeSignal = { ...signal, last_at: at.toISOString(), last_result: result, next_at: next?.toISOString() ?? null, on: next ? signal.on : false };
    // A signal for one time that the agent set for itself has done its work when it was given: it goes, so that
    // the list does not fill with them. The timeline keeps the record. One that the user set stays, switched off.
    if (!next && result.startsWith("given") && signal.made_by !== "the user") remove("time_signal", signal.id);
    else put("time_signal", signal.id, after);
    announceChange("time_signal", signal.id);
    given.push(after);
  }
  return given;
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startTimeSignals(): void {
  if (timer) return;
  timer = setInterval(() => { try { giveTheTimeSignalsThatAreDue(); } catch (error) { console.error("time signals", error); } }, 15_000);
  timer.unref();
  // The first look comes when the agents that were at work are started again, so a late signal goes into a run that exists.
  setTimeout(() => { try { giveTheTimeSignalsThatAreDue(); } catch (error) { console.error("time signals", error); } }, 3000).unref();
  // The time signals of an agent go with the agent.
  onEvent((event) => {
    if (event.type !== "cell.removed" || !event.cell_id) return;
    for (const signal of timeSignalsOf(event.cell_id)) { remove("time_signal", signal.id); announceChange("time_signal", signal.id); }
  });
}

// ---- persistent agents ---------------------------------------------------------------------------------------------------

/** Make an agent persistent, or make it a task agent again. A persistent agent gets what it needs to stay useful: time signals for itself, and questions to the user. */
export function setStays(cell: Cell, stays: boolean): Cell {
  cell.stays = stays;
  if (stays) for (const [name, gate] of Object.entries(FOR_A_PERSISTENT_AGENT)) cell.capabilities[name] ??= gate;
  cells.save(cell);
  return cell;
}

export function registerCapabilitiesForTimeSignals(): void {
  const inWords = (signal: TimeSignal) => ({ id: signal.id, name: signal.name, when: scheduleInWords(signal.schedule), next: signal.next_at, set_by: signal.made_by === "the user" ? "the user" : "you", on: signal.on, text: signal.text });
  registerCapability({
    name: SET_A_TIME_SIGNAL,
    description: "Set a time signal for yourself: at that time, the text comes to you as a message and starts you again if you rest. Give one of in_minutes (one time), every_minutes (repeats, 5 or more), daily_at (HH:MM, each day).",
    arguments: { text: "what you are told when the signal comes: write it for yourself at that time, with what to look at and why", in_minutes: "optional number: one time, that many minutes from now", every_minutes: "optional number, 5 or more: repeats", daily_at: "optional HH:MM on a 24 hour clock: each day", name: "optional short name", signal: "optional: the id of a signal of yours to change" },
    risk: "read_only", default_gate: "logged",
    describe: (cell, args) => ({ title: `Set a time signal for itself`, explanation: `${cell.name} wants to be told "${String(args.text ?? "").slice(0, 300)}" ${(() => { try { return scheduleInWords(scheduleFrom(args)); } catch { return "at a time that it did not give correctly"; } })()}.` }),
    handle: async (cell, args) => ({ set: inWords(setTimeSignal(args, cell, cell)), next: "When the signal comes it starts you again if you rest. If there is nothing more to do now, finish." }),
  });
  registerCapability({
    name: LIST_MY_TIME_SIGNALS, description: "List the time signals that come to you: the ones you set and the ones the user set.", arguments: {}, risk: "read_only", default_gate: "free",
    describe: () => ({ title: "List its time signals", explanation: "" }),
    handle: async (cell) => ({ time_signals: timeSignalsOf(cell.id).map(inWords) }),
  });
  registerCapability({
    name: REMOVE_A_TIME_SIGNAL, description: "Remove a time signal that you set for yourself.", arguments: { signal: "the id or the name of the signal" }, risk: "read_only", default_gate: "logged",
    describe: (_cell, args) => ({ title: "Remove a time signal of its own", explanation: String(args.signal ?? "") }),
    handle: async (cell, args) => {
      const signal = findTimeSignal(args.signal, cell.id);
      if (signal.made_by === "the user") throw new Error("The user set this time signal. You can remove only the time signals that you set for yourself.");
      return removeTimeSignal(signal.id, cell.name);
    },
  });
}

// ---- an agent tells the user something ------------------------------------------------------------------------------------
// A persistent agent rests after each piece of work, and that is not news. When it has something for the user that
// needs no answer, it says so with this. The cockpit shows it with the agent, and the user is told as for a problem.

export interface NoteForTheUser { id: string; cell_id: string; text: string; at: string }
export const notesForTheUser = (): NoteForTheUser[] => list<NoteForTheUser>("note_for_the_user").sort((a, b) => a.at.localeCompare(b.at));
const recentNotes = new Map<string, number[]>();
export function registerCapabilityForTellingTheUser(): void {
  registerCapability({
    name: TELL_THE_USER,
    description: "Tell the user something that needs no answer: a result, something that you noticed, something that the user must know. The cockpit shows it and the user is told. You do not wait. For a question, use user.ask.",
    arguments: { text: "what you tell the user, in a few sentences that a person who did not follow your work can read" }, risk: "read_only", default_gate: "free",
    describe: (_cell, args) => ({ title: "Tell you something", explanation: String(args.text ?? "").slice(0, 400) }),
    handle: async (cell, args) => {
      const text = String(args.text ?? "").trim().slice(0, 2000);
      if (!text) throw new Error('user.tell needs a "text"');
      const stamps = (recentNotes.get(cell.id) ?? []).filter((t) => t > Date.now() - 3600_000);
      if (stamps.length >= 10) throw new Error("This agent told the user ten things in the last hour. Keep the rest for your report.");
      recentNotes.set(cell.id, [...stamps, Date.now()]);
      const id = newId("note");
      put<NoteForTheUser>("note_for_the_user", id, { id, cell_id: cell.id, text, at: now() });
      emit("agent.tells_the_user", `${cell.name} tells you: ${text.slice(0, 300)}`, { machine_id: cell.machine_id, cell_id: cell.id }, { text });
      announceChange("cell", cell.id);
      return { told: true, next: "The user sees this in the cockpit. You do not get an answer to it." };
    },
  });
  onEvent((event) => {
    if (event.type !== "cell.removed" || !event.cell_id) return;
    for (const note of notesForTheUser()) if (note.cell_id === event.cell_id) remove("note_for_the_user", note.id);
  });
}

/** The time signals as the cockpit shows them. */
export const timeSignalsForTheCockpit = () => timeSignals().map((signal) => ({ ...signal, when: scheduleInWords(signal.schedule), set_by: signal.made_by === "the user" ? "the user" : cells.get(signal.made_by)?.name ?? "an agent" }));
