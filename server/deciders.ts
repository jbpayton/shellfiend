// Who decides. A gate says whether a request needs a decision at all ("cleared" and "approval" do). This says who
// makes it: the user, a deciding agent the user set up, or nobody, in which case the request goes through and is
// logged. It can be said in four places, and the nearest one that speaks of a request wins:
//   1. for one workcell;
//   2. for a workcell and every workcell it stands up (its line), the nearest workcell above first;
//   3. for a group of workcells the user named;
//   4. for every workcell (the standing settings).
import { get, put } from "./store.ts";
import { announceChange, cells, decidingAgents, DEFAULT_DECIDING_AGENT } from "./registry.ts";
import type { Cell, DecidingAgent, GateLevel, RulesOfAGroup, Standing, WhoDecides } from "./types.ts";

export const ME = "me";
export const NOBODY = "nobody";
export const EVERYTHING = "*";

export function standing(): Standing {
  const stored = get<Partial<Standing>>("setting", "standing");
  return { who_decides: { ...stored?.who_decides }, capability_gates: { ...stored?.capability_gates } };
}
export function saveStanding(next: Standing): Standing {
  put("setting", "standing", next);
  announceChange("setting", "standing");
  return next;
}

// ---- groups ----------------------------------------------------------------------------------------------------------

/** A group's name as it is kept: lower case, words joined by dashes. Throws when what was given cannot be one. */
export function groupName(given: unknown): string {
  const name = String(given ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!name) throw new Error("a group needs a name");
  if (name.length > 40) throw new Error("a group's name can be at most 40 characters");
  if (["all", "none", "everything", "everywhere"].includes(name)) throw new Error(`"${name}" cannot be the name of a group`);
  return name;
}
export function rulesOfGroups(): Record<string, RulesOfAGroup> {
  const stored = get<{ value: Record<string, Partial<RulesOfAGroup>> }>("setting", "rules_of_groups")?.value ?? {};
  return Object.fromEntries(Object.entries(stored).map(([name, rules]) => [name, { who_decides: { ...rules.who_decides }, capability_gates: { ...rules.capability_gates } }]));
}
export function rulesOfGroup(name: string | null | undefined): RulesOfAGroup {
  return (name && rulesOfGroups()[name]) || { who_decides: {}, capability_gates: {} };
}
/** Keep a group's rules. A group with no rule left is not kept: it then exists only as long as a workcell is in it. */
export function saveRulesOfGroup(name: string, rules: RulesOfAGroup): RulesOfAGroup {
  const all = rulesOfGroups();
  if (Object.keys(rules.who_decides).length || Object.keys(rules.capability_gates).length) all[name] = rules; else delete all[name];
  put("setting", "rules_of_groups", { value: all });
  announceChange("setting", "rules_of_groups");
  return rules;
}
/** Every group there is: one that a workcell is in, or one that has a rule. */
export function groups(): { name: string; workcells: string[]; who_decides: WhoDecides; capability_gates: RulesOfAGroup["capability_gates"] }[] {
  const rules = rulesOfGroups(), members = new Map<string, string[]>();
  for (const cell of cells.all()) if (cell.group && !cell.extension_id) members.set(cell.group, [...(members.get(cell.group) ?? []), cell.id]);
  return [...new Set([...Object.keys(rules), ...members.keys()])].sort().map((name) => ({ name, workcells: members.get(name) ?? [], ...rulesOfGroup(name) }));
}

/** Does a "who decides" key cover this crossing? A key is a whole crossing key, or the start of one followed by *. */
export function covers(pattern: string, key: string): boolean {
  return pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : pattern === key;
}

function mostSpecific(table: WhoDecides | undefined, key: string): { pattern: string; who: string } | null {
  let best: { pattern: string; who: string } | null = null;
  for (const [pattern, who] of Object.entries(table ?? {})) {
    if (covers(pattern, key) && (!best || pattern.length > best.pattern.length)) best = { pattern, who };
  }
  return best;
}

/** `set_by` is the place that spoke; `set_on` names it: the workcell whose line it is, or the group. */
export interface Decider { who: string; agent: DecidingAgent | null; set_by: "workcell" | "line" | "group" | "standing" | "default"; set_on: string; pattern: string }

/** The workcells whose line this one is in, itself first, then the one that stood it up, and so on upward. */
function lineAbove(cell: Cell): Cell[] {
  const line = [cell];
  for (let at = cell, steps = 0; at.stood_up_by && steps < 100; steps++) {
    const above = cells.get(at.stood_up_by);
    if (!above) break;
    line.push(above);
    at = above;
  }
  return line;
}

/**
 * Who decides a request with this key that a gate at this level holds. The nearest place that speaks of it wins: the
 * workcell itself, then its line (the nearest workcell above first), then its group, then the standing settings;
 * within one place, the most specific key. With nothing said, a "cleared" request goes to the default deciding agent
 * and an "approval" request to the user. An agent that no longer exists means the user.
 */
export function whoDecides(cell: Cell | null, key: string, level: GateLevel): Decider {
  let found: { pattern: string; who: string } | null = null, set_by: Decider["set_by"] = "default", set_on = "";
  const look = (table: WhoDecides | undefined, by: Decider["set_by"], on: string): boolean => {
    found = mostSpecific(table, key);
    if (found) { set_by = by; set_on = on; }
    return !!found;
  };
  if (cell && !look(cell.who_decides, "workcell", cell.name)) {
    for (const above of lineAbove(cell)) if (look(above.who_decides_for_its_line, "line", above.name)) break;
    if (!found && cell.group) look(rulesOfGroup(cell.group).who_decides, "group", cell.group);
  }
  if (!found) look(standing().who_decides, "standing", "");
  const said = found as { pattern: string; who: string } | null;
  const who = said?.who ?? (level === "cleared" ? DEFAULT_DECIDING_AGENT : ME);
  if (who === ME || who === NOBODY) return { who, agent: null, set_by, set_on, pattern: said?.pattern ?? "" };
  const agent = decidingAgents.get(who) ?? null;
  return { who: agent ? who : ME, agent, set_by, set_on, pattern: said?.pattern ?? "" };
}

/** What is said above a workcell about who decides, in the order it is looked at: its line (nearest first), then its group. */
export function rulesFromAbove(cell: Cell): { set_by: "line" | "group"; set_on: string; set_on_id: string | null; key: string; in_words: string; who: string }[] {
  const said = (table: WhoDecides, set_by: "line" | "group", set_on: string, set_on_id: string | null) =>
    Object.entries(table).map(([key, who]) => ({ set_by, set_on, set_on_id, key, in_words: keyInWords(key), who }));
  return [
    ...lineAbove(cell).slice(1).flatMap((above) => said(above.who_decides_for_its_line, "line", above.name, above.id)),
    ...(cell.group ? said(rulesOfGroup(cell.group).who_decides, "group", cell.group, null) : []),
  ];
}

/** In words, for the capability map and for `sf caps`. */
export function deciderInWords(decider: Decider): string {
  return decider.who === ME ? "you" : decider.who === NOBODY ? "nobody" : `the deciding agent ${decider.agent!.name}`;
}
/** Where the rule that named the decider was set, in words; empty when no rule did. */
export function whereItWasSet(decider: Decider, cell: Cell | null): string {
  switch (decider.set_by) {
    case "workcell": return "set for this workcell";
    case "line": return decider.set_on === cell?.name ? "set for this workcell and the workcells that it makes" : `set for ${decider.set_on} and the workcells that it makes`;
    case "group": return `set for the group ${decider.set_on}`;
    case "standing": return "set for every workcell";
    default: return "";
  }
}

/** Take an agent out of every place that names it, so that what it decided goes back to the user. */
export function forgetAgentEverywhere(id: string, cells: { all(): Cell[]; save(cell: Cell): Cell }): void {
  const current = standing();
  const kept = Object.fromEntries(Object.entries(current.who_decides).filter(([, who]) => who !== id));
  if (Object.keys(kept).length !== Object.keys(current.who_decides).length) saveStanding({ ...current, who_decides: kept });
  for (const cell of cells.all()) {
    const mine = Object.entries(cell.who_decides ?? {}), forItsLine = Object.entries(cell.who_decides_for_its_line ?? {});
    if (![...mine, ...forItsLine].some(([, who]) => who === id)) continue;
    cell.who_decides = Object.fromEntries(mine.filter(([, who]) => who !== id));
    cell.who_decides_for_its_line = Object.fromEntries(forItsLine.filter(([, who]) => who !== id));
    cells.save(cell);
  }
  for (const [name, rules] of Object.entries(rulesOfGroups())) {
    if (Object.values(rules.who_decides).includes(id)) saveRulesOfGroup(name, { ...rules, who_decides: Object.fromEntries(Object.entries(rules.who_decides).filter(([, who]) => who !== id)) });
  }
}

/**
 * The "who decides" keys meant by a plain word: "everything", "web", the name of a capability, the name of a stored
 * credential (reads and writes with it), or a key given as it is.
 */
export function keysFor(about: string, known: { capability(name: string): boolean; credential(name: string): boolean }): string[] {
  const text = String(about ?? "").trim();
  if (!text) throw new Error("give the kind of request: everything, web, a capability or a credential");
  if (["everything", "all", "anything", EVERYTHING].includes(text.toLowerCase())) return [EVERYTHING];
  if (["web", "network", "internet"].includes(text.toLowerCase())) return ["web.*"];
  if (/^(web\.|capability:|credential:|repository:)/.test(text) || text.endsWith("*")) return [text];
  if (known.capability(text)) return [`capability:${text}`];
  if (known.credential(text)) return [`credential:${text}:*`, `capability:${text}.*`];
  throw new Error(`"${text}" is not a capability, a stored credential, "web" or "everything"`);
}

/** Check a "who": me, nobody, or a deciding agent by id or by name. Answers the value to store. */
/** Deciding agents that an earlier signal of the same batch would create: "set up an agent called X and let it handle Y" is two signals. */
let aboutToExist: { id: string; name: string }[] = [];

/** Describe signals as if these deciding agents already existed. Nothing is created. */
export function asIfDefined<T>(agents: { id: string; name: string }[], run: () => T): T {
  const before = aboutToExist;
  aboutToExist = agents;
  try { return run(); } finally { aboutToExist = before; }
}

/** The name of a deciding agent, also one that is only about to exist. */
export const agentName = (id: string): string => decidingAgents.get(id)?.name ?? aboutToExist.find((a) => a.id === id)?.name ?? id;

export function checkWho(who: string): string {
  const text = String(who ?? "").trim();
  if ([ME, "user", "myself", "i"].includes(text.toLowerCase())) return ME;
  if ([NOBODY, "no one", "none", "noone"].includes(text.toLowerCase())) return NOBODY;
  const agent = decidingAgents.get(text) ?? decidingAgents.all().find((a) => a.name.toLowerCase() === text.toLowerCase())
    ?? aboutToExist.find((a) => a.id === text || a.name.toLowerCase() === text.toLowerCase());
  if (!agent) throw new Error(`"${text}" is not "me", "nobody" or a deciding agent (${decidingAgents.all().map((a) => a.id).join(", ")})`);
  return agent.id;
}

/** A sentence for a "who decides" key, for showing it to the user. */
export function keyInWords(key: string): string {
  if (key === EVERYTHING) return "every request a gate holds";
  if (key === "web.*") return "everything sent to or opened on the web";
  const [kind, ...rest] = key.split(":");
  const what = rest.join(":").replace(/\*$/, "");
  if (kind === "capability") return what.endsWith(".") ? `writes as the credential ${what.slice(0, -1)}` : `the capability ${what}`;
  if (kind === "credential") return `use of the credential ${what.replace(/:$/, "").replace(/:read$/, " to read")}`;
  if (kind === "web.send") return what ? `sends to ${what}` : "sends to the web";
  if (kind === "web.read") return what ? `reads from ${what}` : "reads from the web";
  if (kind === "web.socket") return what ? `WebSockets to ${what}` : "WebSockets";
  return key;
}
