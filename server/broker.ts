// The capability broker: the only way a workcell changes anything outside its machine other than by plain
// network requests. A capability has a name, a description, a risk class and a handler that runs out here,
// with whatever credentials it needs, after the workcell's gate for that capability has been passed.
import { emit } from "./store.ts";
import { passGate } from "./gates.ts";
import { machines } from "./registry.ts";
import { changesSomethingOutside, gateAfterUntrustedData, markedAsData, theWorkcellReadUntrustedData } from "./a_workcell_that_read_untrusted_data.ts";
import type { Cell, Crossing, RiskClass, GateLevel } from "./types.ts";

export interface Capability {
  name: string;
  description: string;
  /** Argument names and what they mean, shown to the workcell by `sf caps`. */
  arguments: Record<string, string>;
  risk: RiskClass;
  default_gate: GateLevel;
  /** Say concretely what this call would do, for the approval prompt and the reviewer. */
  describe(cell: Cell, args: Record<string, unknown>): { title: string; explanation: string; destination?: string; payload_sample?: string };
  handle(cell: Cell, args: Record<string, unknown>): Promise<unknown>;
  /** Extension capabilities carry the id of the extension that provides them. */
  extension_id?: string;
  /** A capability of a plugin carries the id of the plugin. */
  plugin_id?: string;
  /** Each agent has it while it is registered, at its default gate, with no entry in the capabilities of the agent. */
  for_each_agent?: boolean;
  /** The handler returns text for the agent to read. `sf call` prints that text and not a JSON object. */
  answers_in_text?: boolean;
  /** It takes arguments with names that are not in `arguments` (a tool of an MCP server that does not say what it takes). */
  takes_arguments_that_it_does_not_name?: boolean;
  /** `sf caps` does not list it: the capability with this name lists it when the agent asks. */
  shown_by?: string;
  /**
   * Does this call send data off this computer? Without this, the risk class says: a capability that changes
   * something outside does. A capability whose data stays in Shellfiend says no here.
   */
  sends_data_out?(cell: Cell, args: Record<string, unknown>): boolean;
  /** The gate for this call, when the arguments change it: to join a channel that is open to agents asks nobody. */
  gate_for?(cell: Cell, args: Record<string, unknown>, configured: GateLevel): GateLevel;
  /** "Allow for this task" allows only calls that give the same text here (the same channel), and not each call. */
  key_for_the_task?(cell: Cell, args: Record<string, unknown>): string;
  /** The source of what the call gives back, when that source is not trusted. See a_workcell_that_read_untrusted_data.ts. */
  untrusted_data_from?(cell: Cell, args: Record<string, unknown>): string | null;
}

/** Does this call send data off this computer? With no arguments: can a call of this capability do that. */
export function sendsDataOut(definition: Capability, cell: Cell, args: Record<string, unknown> = {}): boolean {
  try { return definition.sends_data_out ? definition.sends_data_out(cell, args) : changesSomethingOutside(definition.risk); }
  catch { return changesSomethingOutside(definition.risk); }
}

const registry = new Map<string, Capability>();
export function registerCapability(capability: Capability): void {
  registry.set(capability.name, capability);
}
export function unregisterCapability(name: string): void {
  registry.delete(name);
}
export function capability(name: string): Capability | undefined {
  return registry.get(name);
}
export function allCapabilities(): Capability[] {
  return [...registry.values()];
}

/** The gate that is set for a capability, as it is after untrusted data: for a list that tells an agent or the user how a call is gated now. */
export function gateAsSetNow(name: string, cell: Cell, configured: GateLevel): GateLevel {
  const definition = registry.get(name);
  return definition ? gateAfterUntrustedData(configured, { explanation: "" } as Crossing, cell, sendsDataOut(definition, cell)).level : configured;
}

// A capability that each agent has needs no entry in the capabilities of a workcell: with no entry it has its usual
// gate. These three functions are the one place that knows this, for the call, for the lists that the user sees, and
// for a change of a gate.

/** The gate that is set for a capability in the capabilities of a workcell. Nothing when the workcell does not have it. */
export function gateSetIn(capabilities: Record<string, GateLevel>, name: string): GateLevel | undefined {
  const definition = registry.get(name);
  return capabilities[name] ?? (definition?.for_each_agent ? definition.default_gate : undefined);
}
/** The capabilities of a workcell, with those that each agent has and that have no entry. */
export function withThoseOfEachAgent(capabilities: Record<string, GateLevel>): Record<string, GateLevel> {
  return { ...Object.fromEntries(allCapabilities().filter((one) => one.for_each_agent).map((one) => [one.name, one.default_gate])), ...capabilities };
}
/** Set a gate, or take the capability away. One that each agent has is taken away with "never", because no entry means its usual gate. */
export function setGateIn(capabilities: Record<string, GateLevel>, name: string, gate: GateLevel | "denied"): void {
  if (gate !== "denied") capabilities[name] = gate;
  else if (registry.get(name)?.for_each_agent) capabilities[name] = "never";
  else delete capabilities[name];
}

export interface CallResult { status: "ok" | "denied" | "error"; capability: string; result?: unknown; reason?: string; gate?: GateLevel; decided_by?: string }

export async function callCapability(cell: Cell, name: string, args: Record<string, unknown>): Promise<CallResult> {
  const where = { machine_id: cell.machine_id, cell_id: cell.id };
  const definition = registry.get(name);
  if (!definition) return { status: "denied", capability: name, reason: `There is no capability named "${name}". Run: sf caps` };
  const set = gateSetIn(cell.capabilities, name);
  if (!set) {
    emit("capability.denied", `${cell.name} asked for ${name}, but this agent does not have it`, where, { capability: name });
    return { status: "denied", capability: name, reason: `This workcell does not have "${name}". The user can grant it from the capability map.` };
  }
  // A name that the capability does not have is not ignored: an agent that gave one believes that it had an effect.
  const notKnown = definition.takes_arguments_that_it_does_not_name ? [] : Object.keys(args).filter((key) => !(key in definition.arguments));
  if (notKnown.length) {
    const takes = Object.entries(definition.arguments);
    return { status: "error", capability: name, reason: `${name} has no "${notKnown[0]}", so nothing was done. ${takes.length ? `It takes: ${takes.map(([key, what]) => `${key} (${what})`).join("; ")}.` : "It takes nothing."}` };
  }
  let described, configured = set, keyForTheTask: string | undefined;
  try {
    described = definition.describe(cell, args);
    configured = definition.gate_for?.(cell, args, set) ?? set;
    const narrower = definition.key_for_the_task?.(cell, args);
    if (narrower) keyForTheTask = `capability:${name}:${narrower}`;
  } catch (error) {
    return { status: "error", capability: name, reason: String((error as Error).message || error) };
  }
  const asDescribed: Crossing = {
    key: `capability:${name}`, ...(keyForTheTask ? { key_for_the_task: keyForTheTask } : {}), kind: name.startsWith("memory.") ? "memory" : name.startsWith("extension.") ? "extension" : "capability",
    title: described.title, explanation: described.explanation, risk: definition.risk, destination: described.destination,
    payload_sample: described.payload_sample, details: { capability: name, arguments: redactLong(args) },
  };
  if (configured !== "free") emit("capability.request", `${cell.name} requests ${name}: ${described.title}`, where, { capability: name, gate: configured, arguments: redactLong(args) });
  const { level, crossing } = gateAfterUntrustedData(configured, asDescribed, cell, sendsDataOut(definition, cell, args));
  const outcome = await passGate(level, crossing, cell, machines.get(cell.machine_id) ?? null);
  if (!outcome.allowed) {
    emit("capability.denied", `${name} was denied for ${cell.name}: ${outcome.reason}`, where, { capability: name, by: outcome.by });
    return { status: "denied", capability: name, reason: outcome.reason, gate: outcome.level, decided_by: outcome.by };
  }
  try {
    let result = await definition.handle(cell, args);
    const from = definition.untrusted_data_from?.(cell, args);
    if (from) {
      theWorkcellReadUntrustedData(cell.id, from);
      if (typeof result === "string") result = markedAsData(from, result);
    }
    if (configured !== "free") emit("capability.done", `The Demiurge completed ${name} for ${cell.name}`, where, { capability: name, by: outcome.by, result: redactLong(result) });
    return { status: "ok", capability: name, result, gate: outcome.level, decided_by: outcome.by };
  } catch (error) {
    const reason = String((error as Error).message || error);
    emit("capability.failed", `${name} failed for ${cell.name}: ${reason.slice(0, 200)}`, where, { capability: name });
    return { status: "error", capability: name, reason };
  }
}

function redactLong(value: unknown): unknown {
  if (typeof value === "string") return value.length > 600 ? `${value.slice(0, 600)}… (${value.length} characters)` : value;
  if (Array.isArray(value)) return value.slice(0, 20).map(redactLong);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactLong(v)]));
  return value;
}

export function requireString(args: Record<string, unknown>, name: string, max = 20000): string {
  const value = args[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`the argument "${name}" is missing`);
  if (value.length > max) throw new Error(`the argument "${name}" is longer than ${max} characters`);
  return value;
}
