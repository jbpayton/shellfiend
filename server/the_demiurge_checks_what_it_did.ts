// The Demiurge checks what it did.
//
// A proposal of the Demiurge can have several steps. The model writes its reply before any step is done, so the
// reply cannot be the report. This file applies the steps that the user confirmed, in their order, and looks after
// each one if the change is there: the channel is in the list, the agent is stopped, the time signal is set. The
// report is made from that, by the program, with no model.
//
// The check is of the state of Shellfiend. It does not say if the later work of an agent is good.
import { cells, channels, machines } from "./registry.ts";
import { timeSignalsOf } from "./persistent_agents_and_time_signals.ts";
import { applySignal, stepInPlainWords, type Signal } from "./signals.ts";
import { memoryOfTheDemiurge } from "./the_memory_of_the_demiurge.ts";

export interface StepResult { ok: boolean; signal: Signal; did?: string; result?: unknown; error?: string }
export interface Report { done: string[]; not_done: { what: string; why: string }[]; says: string }

const named = (reference: unknown) => String(reference ?? "").trim().replace(/^#/, "").toLowerCase();
const channelNamed = (reference: unknown) => channels.all().find((one) => one.id === reference || one.name.toLowerCase() === named(reference));
const cellNamed = (reference: unknown) => cells.all().filter((one) => one.id === reference || one.name.toLowerCase() === named(reference)).at(-1);
const yes = (value: unknown) => value === true || ["true", "yes", "on"].includes(String(value ?? "true").toLowerCase());

/** What is not as the step said, in words. Null when the change is there, or when this kind of step has no check. */
function whatIsNotThere(signal: Signal, result: unknown): string | null {
  switch (signal.type) {
    case "make_channel": return channelNamed(signal.name) ? null : `the channel ${signal.name} is not in the list of channels`;
    case "remove_channel": return channelNamed(signal.channel) ? `the channel ${signal.channel} is still in the list of channels` : null;
    case "set_demiurge_on_channel": {
      const channel = channelNamed(signal.channel);
      if (!channel) return `the channel ${signal.channel} is not in the list of channels`;
      return !!channel.demiurge === yes(signal.on) ? null : `the Demiurge ${yes(signal.on) ? "does not listen" : "still listens"} on #${channel.name}`;
    }
    case "set_monitoring": {
      const watcher = cells.all().find((one) => one.id === signal.cell || one.name === signal.cell), watched = cells.all().find((one) => one.id === signal.of || one.name === signal.of);
      if (!watcher || !watched) return null;
      return !!watcher.monitors?.includes(watched.id) === yes(signal.on) ? null : `${watcher.name} ${yes(signal.on) ? "does not monitor" : "still monitors"} ${watched.name}`;
    }
    case "set_channel_for_agents": {
      const channel = channelNamed(signal.channel);
      if (!channel) return `the channel ${signal.channel} is not in the list of channels`;
      return (channel.agents_not_on_it ?? "ask_to_join") === String(signal.agents) ? null : `the channel #${channel.name} is not set to ${signal.agents}`;
    }
    case "archive_channel": return channelNamed(signal.channel)?.archived_at ? null : `the channel ${signal.channel} is not archived`;
    case "restore_channel": { const channel = channelNamed(signal.channel); return channel && !channel.archived_at ? null : `the channel ${signal.channel} is not restored`; }
    case "set_memory_of_the_demiurge": {
      const asked = named(signal.store), detach = signal.attached === false || signal.attached === "false";
      const attached = ["", "new"].includes(asked) ? memoryOfTheDemiurge().length > 0 : memoryOfTheDemiurge().some((one) => one.store === signal.store || one.name.toLowerCase() === asked || one.store === `notes:${asked}`);
      return attached === !detach ? null : `the memory store ${signal.store} is ${detach ? "still" : "not"} attached to the Demiurge`;
    }
    case "spawn": {
      const made = ((result as { cells?: { id: string; name: string }[] } | undefined)?.cells ?? []);
      if (!made.length) return "no agent was made";
      const gone = made.filter((one) => !cells.get(one.id));
      return gone.length ? `${gone.map((one) => one.name).join(", ")} ${gone.length === 1 ? "is" : "are"} not in the list of agents` : null;
    }
    case "set_time_signal": {
      const cell = cellNamed(signal.cell);
      if (!cell || !signal.name) return null;
      return timeSignalsOf(cell.id).some((one) => one.name === signal.name) ? null : `${cell.name} has no time signal with the name ${signal.name}`;
    }
    case "remove_time_signal": {
      const cell = cellNamed(signal.cell);
      return cell && timeSignalsOf(cell.id).some((one) => one.name === signal.signal || one.id === signal.signal) ? `${cell.name} still has the time signal ${signal.signal}` : null;
    }
    case "kill": case "pause": {
      if (signal.cell === "all" || signal.group || signal.with_those_it_stood_up) return null;
      const cell = cellNamed(signal.cell);
      if (!cell) return null;
      const stopped = signal.type === "kill" ? !["running", "waiting", "paused"].includes(cell.state) : cell.state !== "running";
      return stopped ? null : `${cell.name} is still ${cell.state}`;
    }
    case "remove": {
      if (signal.cell === "all" || signal.group || signal.with_those_it_stood_up) return null;
      return cells.all().some((one) => one.id === signal.cell) ? `${cellNamed(signal.cell)?.name ?? signal.cell} is still in the list of agents` : null;
    }
    case "remove_machine": {
      if (["all", "unused"].includes(String(signal.machine))) return null;
      return machines.all().some((one) => one.id === signal.machine || one.name === signal.machine) ? `the machine ${signal.machine} is still there` : null;
    }
    default: return null;
  }
}

const sentence = (text: string) => { const trimmed = text.trim().replace(/[.\s]+$/, ""); return trimmed ? `${trimmed}.` : ""; };

/** The report in words. It is made from the results, so it says only what the program saw. */
export function reportOf(results: StepResult[], inWords: (signal: Signal) => string = stepInPlainWords): Report {
  const done = results.filter((one) => one.ok).map((one) => one.did ?? inWords(one.signal));
  const not_done = results.filter((one) => !one.ok).map((one) => ({ what: one.did ?? inWords(one.signal), why: String(one.error ?? "") }));
  const count = results.length;
  const says = not_done.length === 0 ? (count === 1 ? "Done." : `Done: all ${count} steps.`)
    : `${done.length === 0 ? (count === 1 ? "It was not done." : `None of the ${count} steps was done.`) : `${done.length} of ${count} steps ${done.length === 1 ? "is" : "are"} done.`} ${not_done.map((one) => sentence(`Not done: ${one.what}. The reason: ${one.why}`)).join(" ")}`;
  return { done, not_done, says: says.trim() };
}

/**
 * Apply the steps in their order. Each step sees what the steps before it changed, and after each step the program
 * looks if the change is there. A step that fails does not stop the ones after it: each one is tried, and a step
 * that needs the failed one fails with its own reason.
 */
export async function applyInOrderAndCheck(signals: Signal[], source: string, inWords?: (signal: Signal) => string): Promise<{ results: StepResult[]; report: Report }> {
  const results: StepResult[] = [];
  for (const signal of signals) {
    try {
      const applied = await applySignal(signal, source);
      const missing = whatIsNotThere(signal, applied.result);
      results.push(missing ? { ok: false, signal, did: applied.did, error: `The step ran with no error, but ${missing}` } : { ok: true, ...applied });
    } catch (error) {
      results.push({ ok: false, signal, error: String((error as Error).message || error) });
    }
  }
  return { results, report: reportOf(results, inWords) };
}
