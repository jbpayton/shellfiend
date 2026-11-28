// The map: what is there, what talks to what, and what moves at this time. It is a picture to look at, not a builder:
// nobody draws or drags a line. The layout is computed from the records (see `layout`, a pure function). To change
// something the user selects things and tells the Demiurge in words; the dock shows what it proposes.
//   left     You and the gateways
//   then     the channels
//   middle   the machines, each with its workcells, each workcell with its agent and the helpers of that agent
//   right    what the agents use: model endpoints, memory stores, credentials, repositories, the web
// The Demiurge is the ground of the map, not a thing on it: every line goes through it.
// Traffic is drawn outside React: a dot travels along a line and the line stays bright for some seconds.
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import type { Cell, CellState, EventRecord, Snapshot } from "../api.ts";
import { compile, go, onEvent, onTraffic, useStore, type Traffic } from "../store.ts";
import { Empty, Icon, PROFILE_LABEL, StateMark, count } from "../bits.tsx";

// ---- the layout: a pure function from the records to things and lines with coordinates ---------------------------------

export type KindOfThing = "you" | "gateway" | "channel" | "machine" | "agent" | "model" | "store" | "credential" | "repository" | "web";
export type KindOfLine = "you" | "gateway" | "channel" | "helper" | "made" | "model" | "store" | "credential" | "repository" | "web";
export interface Thing {
  id: string; kind: KindOfThing; x: number; y: number; w: number; h: number;
  /** Where its lines meet it, from the top of the canvas. For a machine this is the middle of its head. */
  cy: number;
  name: string;
  /** The small text at its right: the state of an agent, the network profile of a machine. */
  aside?: string;
  /** A small text above the name. */
  above?: string;
  /** The id of the record that it shows. */
  record: string;
  /** How the selection bar and the Demiurge name it. */
  words: string;
  /** The page that a double click opens, or null. */
  page: string[] | null;
  /** The machine that an agent is in. */
  inside?: string;
  state?: CellState; helper?: boolean; ended?: boolean;
  /** Ended and on no channel: on the map only because of the switch, or because a helper of it is shown. */
  stopped?: boolean;
  /** No line goes to it. */
  alone?: boolean;
  /** For a machine with no workcell on the map. */
  note?: string;
}
export interface Line {
  id: string; kind: KindOfLine;
  /** The path runs from this thing to the other. */
  from: string; to: string; d: string; dashed?: boolean; label?: { x: number; y: number; text: string };
}
export interface Layout {
  width: number; height: number; things: Thing[]; byId: Map<string, Thing>; lines: Line[];
  /** "a|b" and "b|a" for each line: the path, and if a dot from a to b goes against it. */
  between: Map<string, { id: string; d: string; reverse: boolean }>;
  workcells: { id: string; x: number; y: number; w: number; h: number }[];
  labels: { x: number; y: number; text: string }[];
  machines: number;
}

const ENDED = ["finished", "failed", "killed"];
const TOP = 34, HEAD = 24, FRAME_PAD = 4, GUTTER = 30, INDENT = 16;
// The nine parts of the width, from left to right: edge, You and the gateways, space, channels, space, machines, space,
// what the agents use, edge. Below NARROWEST the map does not get smaller and scrolls sideways. Between NARROWEST and
// USUAL each part grows in proportion. Above USUAL the SHARE says which part gets how much of the space that is left.
const NARROW = [14, 116, 44, 116, 58, 236, 78, 184, 14], WIDE = [26, 138, 78, 136, 92, 264, 128, 200, 26];
const SHARE = [0, 0.05, 0.06, 0.09, 0.1, 0.35, 0.15, 0.2, 0];
const NARROWEST = 860, USUAL = 1088, WIDEST = 1680;
function columns(room: number) {
  const width = Math.max(NARROWEST, Math.min(WIDEST, Math.floor(room)));
  const part = Math.min(1, (width - NARROWEST) / (USUAL - NARROWEST)), more = Math.max(0, width - USUAL);
  const [edge, leftW, space1, channelW, space2, machineW, space3, resourceW] = NARROW.map((narrow, index) => Math.floor(narrow + (WIDE[index] - narrow) * part + more * SHARE[index]));
  const xLeft = edge, xChannels = xLeft + leftW + space1, xMachines = xChannels + channelW + space2, xResources = xMachines + machineW + space3;
  return { xLeft, leftW, xChannels, channelW, xMachines, machineW, xAgents: xMachines + GUTTER + FRAME_PAD, agentW: machineW - GUTTER - 2 * FRAME_PAD - 10, xResources, resourceW, width: xResources + resourceW + edge };
}

const round = (value: number): number => Math.round(value * 10) / 10;
const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
const isThing = (thing: Thing | undefined): thing is Thing => !!thing;
type Box = Pick<Thing, "x" | "w" | "cy">;

/** A smooth curve between two points that leaves and arrives level. */
function across(x1: number, y1: number, x2: number, y2: number): string {
  const reach = Math.max(28, Math.abs(x2 - x1) * 0.5) * (x2 >= x1 ? 1 : -1);
  return `M${round(x1)} ${round(y1)}C${round(x1 + reach)} ${round(y1)} ${round(x2 - reach)} ${round(y2)} ${round(x2)} ${round(y2)}`;
}
const bowReach = (a: Box, b: Box): number => 14 + Math.min(30, Math.abs(b.cy - a.cy) * 0.1);
/** The line between the edges of two things. Two things in one column get a bow at their left. */
function join(a: Box, b: Box): string {
  if (a.x + a.w + 16 <= b.x) return across(a.x + a.w, a.cy, b.x, b.cy);
  if (b.x + b.w + 16 <= a.x) return across(a.x, a.cy, b.x + b.w, b.cy);
  const reach = bowReach(a, b);
  return `M${round(a.x)} ${round(a.cy)}C${round(a.x - reach)} ${round(a.cy)} ${round(b.x - reach)} ${round(b.cy)} ${round(b.x)} ${round(b.cy)}`;
}

/**
 * Put boxes in one column, in the sequence given, each as near as possible to the middle that it wants, with a gap
 * between them and none above `top`. Boxes that want the same position share the distance. Returns the top of each.
 */
function place(items: { want: number; h: number }[], gap: number, top: number): number[] {
  const blocks: { count: number; sum: number; height: number; y: number }[] = [];
  for (const item of items) {
    const wantedTop = item.want - item.h / 2;
    blocks.push({ count: 1, sum: wantedTop, height: item.h, y: Math.max(top, wantedTop) });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1], before = blocks[blocks.length - 2];
      if (before.y + before.height + gap <= last.y) break;
      before.sum += last.sum - last.count * (before.height + gap);
      before.count += last.count;
      before.height += gap + last.height;
      before.y = Math.max(top, before.sum / before.count);
      blocks.pop();
    }
  }
  const tops: number[] = [];
  let index = 0;
  for (const block of blocks) {
    let y = block.y;
    for (let n = 0; n < block.count; n++, index++) { tops.push(Math.round(y)); y += items[index].h + gap; }
  }
  return tops;
}

export function layout(snapshot: Snapshot, options: { showStopped: boolean; /** The width that there is for the map. */ width?: number }): Layout {
  const { xLeft: X_LEFT, leftW: LEFT_W, xChannels: X_CHANNELS, channelW: CHANNEL_W, xMachines: X_MACHINES, machineW: MACHINE_W, xAgents: X_AGENTS, agentW: AGENT_W, xResources: X_RESOURCES, resourceW: RESOURCE_W, width } = columns(options.width || USUAL);
  const things: Thing[] = [], byId = new Map<string, Thing>(), lines: Line[] = [], tied = new Set<string>();
  const workcells: Layout["workcells"] = [], labels: Layout["labels"] = [];
  const add = (thing: Thing): Thing => { things.push(thing); byId.set(thing.id, thing); return thing; };
  const tie = (kind: KindOfLine, from: Thing, to: Thing, more: Partial<Line> = {}): void => {
    const id = `${from.id}>${to.id}`;
    if (tied.has(id)) return;
    tied.add(id);
    lines.push({ id, kind, from: from.id, to: to.id, d: join(from, to), ...more });
  };

  // ---- which agents are on the map
  const channels = snapshot.channels ?? [];
  const machines = snapshot.machines.filter((machine) => machine.state === "running" && !machine.extension_id);
  const runs = new Set(machines.map((machine) => machine.id));
  const cells = snapshot.cells.filter((cell) => !cell.extension_id && runs.has(cell.machine_id));
  const cellById = new Map(cells.map((cell) => [cell.id, cell]));
  const onAChannel = new Set(channels.flatMap((channel) => channel.cells));
  const isEnded = (cell: Cell): boolean => ENDED.includes(cell.state);
  /** The agent whose workcell this one works in: itself, if it is not a helper. */
  const ownerOf = (cell: Cell): Cell => {
    let at = cell;
    for (let step = 0; step < 4; step++) {
      const above = at.in_workcell_of ? cellById.get(at.in_workcell_of) : undefined;
      if (!above || above === at) break;
      at = above;
    }
    return at;
  };
  const shown = new Set<string>();
  for (const cell of cells) {
    if (isEnded(cell) && !onAChannel.has(cell.id) && !options.showStopped) continue;
    shown.add(cell.id);
    shown.add(ownerOf(cell).id);
  }
  // Many agents: each is less high, so that 30 of them stay on approximately one screen.
  const agentHeight = shown.size > 14 ? 24 : 30;
  const agent = (cell: Cell, x: number, y: number, w: number): Thing => {
    const owner = ownerOf(cell), helper = owner !== cell;
    return add({
      id: `agent:${cell.id}`, kind: "agent", x, y, w, h: agentHeight, cy: y + agentHeight / 2, name: cell.name, aside: cell.state, record: cell.id,
      words: helper ? `the helper ${cell.name} in the workcell ${owner.name}` : `the workcell ${cell.name}`, page: ["workcell", cell.id],
      inside: `machine:${cell.machine_id}`, state: cell.state, helper, ended: isEnded(cell), stopped: isEnded(cell) && !onAChannel.has(cell.id),
    });
  };
  /** A captain, then the workcells that it made in the same machine, then the next captain. */
  const captainsFirst = (owners: Cell[]): Cell[] => {
    const here = new Set(owners), madeBy = new Map<Cell, Cell[]>(), roots: Cell[] = [];
    for (const cell of owners) {
      const maker = cell.stood_up_by ? cellById.get(cell.stood_up_by) : undefined, captain = maker ? ownerOf(maker) : undefined;
      if (captain && captain !== cell && here.has(captain)) madeBy.set(captain, [...(madeBy.get(captain) ?? []), cell]); else roots.push(cell);
    }
    const sequence: Cell[] = [], seen = new Set<Cell>();
    const walk = (cell: Cell): void => { if (seen.has(cell)) return; seen.add(cell); sequence.push(cell); for (const made of madeBy.get(cell) ?? []) walk(made); };
    roots.forEach(walk);
    owners.forEach(walk);
    return sequence;
  };

  // ---- the middle: machines, and in each its workcells, one below the other
  let y = TOP;
  for (const machine of machines) {
    const top = y, all = cells.filter((cell) => cell.machine_id === machine.id), inIt = all.filter((cell) => shown.has(cell.id));
    const box = add({
      id: `machine:${machine.id}`, kind: "machine", x: X_MACHINES, y: top, w: MACHINE_W, h: 0, cy: top + HEAD / 2, name: machine.name,
      aside: PROFILE_LABEL[machine.network.profile] ?? machine.network.profile, record: machine.id, words: `the machine ${machine.name}`, page: ["machines", machine.id],
    });
    y += HEAD + 6;
    const owners = captainsFirst(inIt.filter((cell) => ownerOf(cell) === cell));
    for (const owner of owners) {
      const frameTop = y;
      y += FRAME_PAD;
      const captain = agent(owner, X_AGENTS, y, AGENT_W);
      y += agentHeight;
      for (const helper of inIt.filter((cell) => cell !== owner && ownerOf(cell) === owner)) {
        y += 4;
        const under = agent(helper, X_AGENTS + INDENT, y, AGENT_W - INDENT), turn = captain.x + 8;
        y += agentHeight;
        tie("helper", captain, under, { d: `M${turn} ${captain.y + captain.h}V${under.cy - 5}Q${turn} ${under.cy} ${turn + 5} ${under.cy}H${under.x}` });
      }
      y += FRAME_PAD;
      workcells.push({ id: owner.id, x: X_AGENTS - FRAME_PAD, y: frameTop, w: AGENT_W + 2 * FRAME_PAD, h: y - frameTop });
      y += 6;
    }
    if (owners.length) y -= 6; else { box.note = all.length ? "Stopped workcells only" : "No workcell"; y += 18; }
    y += 8;
    box.h = y - top;
    y += 16;
  }
  const middleBottom = Math.max(TOP, y - 16);
  for (const cell of cells) {
    if (!cell.stood_up_by || ownerOf(cell) !== cell) continue;
    const made = byId.get(`agent:${cell.id}`), captain = byId.get(`agent:${cell.stood_up_by}`);
    if (!made || !captain) continue;
    tie("made", captain, made, { label: { x: round((captain.x + made.x) / 2 - 0.75 * bowReach(captain, made)), y: round((captain.cy + made.cy) / 2 + 3), text: "made" } });
  }

  // ---- the channels, each near the agents that are on it
  const rows = channels
    .map((channel) => { const on = channel.cells.map((id) => byId.get(`agent:${id}`)).filter(isThing); return { channel, on, want: on.length ? mean(on.map((one) => one.cy)) : TOP }; })
    .sort((a, b) => a.want - b.want);
  const channelTops = place(rows.map((row) => ({ want: row.want, h: 30 })), 8, TOP);
  let bottom = middleBottom;
  rows.forEach((row, index) => {
    const top = channelTops[index];
    const thing = add({
      id: `channel:${row.channel.id}`, kind: "channel", x: X_CHANNELS, y: top, w: CHANNEL_W, h: 30, cy: top + 15, name: `#${row.channel.name}`,
      record: row.channel.id, words: `the channel #${row.channel.name}`, page: ["channels", row.channel.id],
    });
    for (const one of row.on) tie("channel", thing, one);
    bottom = Math.max(bottom, top + 30);
  });

  // ---- the left: You, and each gateway near its channel
  const channelThings = rows.map((row) => byId.get(`channel:${row.channel.id}`)).filter(isThing);
  const left: { want: number; h: number; make: (top: number) => void }[] = [{
    want: channelThings.length ? mean(channelThings.map((one) => one.cy)) : (TOP + middleBottom) / 2, h: 30,
    make: (top) => {
      const you = add({ id: "you", kind: "you", x: X_LEFT, y: top, w: LEFT_W, h: 30, cy: top + 15, name: "You", record: "", words: "the user", page: null });
      for (const one of channelThings) tie("you", you, one);
    },
  }];
  for (const row of rows) for (const gateway of row.channel.gateways ?? []) {
    const channel = byId.get(`channel:${row.channel.id}`)!;
    left.push({
      want: channel.cy, h: 38,
      make: (top) => tie("gateway", add({
        id: `gateway:${row.channel.id}:${gateway.id}`, kind: "gateway", x: X_LEFT, y: top, w: LEFT_W, h: 38, cy: top + 19, name: gateway.chat, above: "Telegram chat",
        record: gateway.id, words: `the gateway to the Telegram chat ${gateway.chat} on the channel #${row.channel.name}`, page: ["channels", row.channel.id],
      }), channel),
    });
  }
  left.sort((a, b) => a.want - b.want);
  place(left, 10, TOP).forEach((top, index) => { left[index].make(top); bottom = Math.max(bottom, top + left[index].h); });

  // ---- the right: what the agents use, in groups
  type Chip = { id: string; kind: KindOfThing; line: KindOfLine; name: string; record: string; words: string; page: string[] | null; users: { thing: Thing; dashed?: boolean }[] };
  const agents = cells.map((cell) => ({ cell, thing: byId.get(`agent:${cell.id}`) })).filter((one): one is { cell: Cell; thing: Thing } => !!one.thing);
  const repositories = [...new Set(agents.filter((one) => !one.thing.helper && one.cell.workspace?.repo_name).map((one) => one.cell.workspace!.repo_name))];
  const groups: { label: string; chips: Chip[] }[] = [
    { label: "Model endpoints", chips: snapshot.models.map((model) => ({
      id: `model:${model.id}`, kind: "model", line: "model", name: model.id, record: model.id, words: `the model endpoint ${model.id}`, page: ["broker", "models"],
      users: agents.filter((one) => one.cell.model === model.id),
    })) },
    { label: "Memory stores", chips: (snapshot.memory_stores?.stores ?? []).map((store) => ({
      id: `store:${store.id}`, kind: "store", line: "store", name: store.name, record: store.id, words: `the memory store ${store.name}`, page: ["memory", store.id],
      users: agents.flatMap((one) => (one.cell.memory.stores ?? []).filter((attachment) => attachment.store === store.id).map((attachment) => ({ thing: one.thing, dashed: attachment.tools === "read" }))),
    })) },
    { label: "Credentials", chips: snapshot.credentials.map((credential) => ({
      id: `credential:${credential.name}`, kind: "credential" as const, line: "credential" as const, name: credential.name, record: credential.name, words: `the credential ${credential.name}`, page: ["broker", "credentials"],
      users: agents.filter((one) => one.cell.credentials.includes(credential.name)),
    })).filter((chip) => chip.users.length > 0) },
    { label: "Repositories", chips: repositories.map((name) => ({
      id: `repository:${name}`, kind: "repository", line: "repository", name, record: name, words: `the repository ${name}`, page: ["repository"],
      users: agents.filter((one) => !one.thing.helper && one.cell.workspace?.repo_name === name),
    })) },
    { label: "Network", chips: [{
      id: "web", kind: "web", line: "web", name: "The web, through the proxy", record: "", words: "the web", page: null,
      users: machines.filter((machine) => !["none", "localhost_only"].includes(machine.network.profile)).map((machine) => ({ thing: byId.get(`machine:${machine.id}`)! })),
    }] },
  ];
  const CHIP = 26, CHIP_GAP = 5, LABEL = 17;
  const blocks = groups.filter((group) => group.chips.length).map((group) => {
    const middle = (chip: Chip): number => (chip.users.length ? mean(chip.users.map((user) => user.thing.cy)) : Infinity);
    const chips = [...group.chips].sort((a, b) => (middle(a) === middle(b) ? 0 : middle(a) - middle(b)));
    const from = chips.flatMap((chip) => chip.users.map((user) => user.thing.cy));
    return { label: group.label, chips, want: from.length ? mean(from) : NaN, h: LABEL + chips.length * CHIP + (chips.length - 1) * CHIP_GAP };
  });
  // A group that nothing uses stays below the group before it.
  blocks.forEach((block, index) => { if (Number.isNaN(block.want)) block.want = index ? blocks[index - 1].want : TOP; });
  place(blocks, 16, TOP).forEach((top, index) => {
    const block = blocks[index];
    labels.push({ x: X_RESOURCES, y: top, text: block.label });
    block.chips.forEach((chip, n) => {
      const chipTop = top + LABEL + n * (CHIP + CHIP_GAP);
      const thing = add({ id: chip.id, kind: chip.kind, x: X_RESOURCES, y: chipTop, w: RESOURCE_W, h: CHIP, cy: chipTop + CHIP / 2, name: chip.name, record: chip.record, words: chip.words, page: chip.page });
      for (const user of chip.users) tie(chip.line, user.thing, thing, { dashed: user.dashed });
    });
    bottom = Math.max(bottom, top + block.h);
  });

  const between: Layout["between"] = new Map();
  for (const line of lines) {
    between.set(`${line.from}|${line.to}`, { id: line.id, d: line.d, reverse: false });
    between.set(`${line.to}|${line.from}`, { id: line.id, d: line.d, reverse: true });
  }
  // What the agents can use, but no agent on the map uses: it stays, drawn quieter.
  const withALine = new Set(lines.flatMap((line) => [line.from, line.to]));
  for (const thing of things) if (["model", "store", "credential", "repository", "web"].includes(thing.kind) && !withALine.has(thing.id)) thing.alone = true;
  return { width, height: bottom + 30, things, byId, lines, between, workcells, labels, machines: machines.length };
}

// ---- traffic: what crosses a line, as it occurs ------------------------------------------------------------------------

type KindOfTraffic = "agents" | "person" | "model" | "web" | "memory" | "decision" | "refusal";
/** One dot from thing `a` to thing `b`. `until` is how far it gets: 0.5 for a refusal. */
interface Leg { a: string; b: string; kind: KindOfTraffic; until?: number }
const LEGEND: [KindOfTraffic, string][] = [
  ["agents", "Message between agents"], ["person", "Message from a person"], ["model", "Model use"], ["web", "Web request"],
  ["memory", "Memory"], ["decision", "Request for your decision"], ["refusal", "Refusal"],
];
const MOST_DOTS = 60, GLOW_MS = 4200, STOPPED_MS = 800, NOT_HISTORY_MS = 15000;
const NOTES_TOOLS = ["memory.read", "memory.write", "memory.remove"];

/** The memory stores that a capability of this agent goes to: those of the kind that has the tool, or each attached store. */
function storesFor(snapshot: Snapshot, cellId: string, capability: string): string[] {
  const attached = snapshot.cells.find((cell) => cell.id === cellId)?.memory.stores ?? [];
  const kind = capability.startsWith("memory.files.") ? "folder_of_markdown_files" : NOTES_TOOLS.includes(capability) ? "notes" : "associative";
  const kindOf = new Map((snapshot.memory_stores?.stores ?? []).map((store) => [store.id, store.kind]));
  const ofKind = attached.filter((attachment) => kindOf.get(attachment.store) === kind);
  return (ofKind.length ? ofKind : attached).map((attachment) => `store:${attachment.store}`);
}
/** What went to a model or to the web, as dots: one stage after the other. */
function legsOfTraffic(traffic: Traffic, snapshot: Snapshot): Leg[][] {
  const cell = snapshot.cells.find((one) => one.id === traffic.cell_id);
  if (traffic.kind === "model") {
    const agent = `agent:${traffic.cell_id}`, model = `model:${traffic.model ?? cell?.model ?? ""}`;
    return [[{ a: agent, b: model, kind: "model" }], [{ a: model, b: agent, kind: "model" }]];
  }
  return cell ? [[{ a: `machine:${cell.machine_id}`, b: "web", kind: "web" }]] : [];
}
/** What an event of the timeline is, as dots. An event that the map does not show gives no dots. */
function legsOfEvent(event: EventRecord, snapshot: Snapshot): Leg[][] {
  const details = event.details ?? {}, agent = event.cell_id ? `agent:${event.cell_id}` : "";
  if (event.type === "channel.post") {
    const channel = `channel:${details.channel}`, from = details.from ?? {};
    const sender = from.kind === "user" ? "you" : from.kind === "cell" ? `agent:${from.id}` : `gateway:${details.channel}:${details.through ?? from.id}`;
    const kind: KindOfTraffic = from.kind === "cell" ? "agents" : "person";
    const to: string[] = Array.isArray(details.to) ? details.to : [], out: string[] = Array.isArray(details.gateways) ? details.gateways : [];
    return [[{ a: sender, b: channel, kind }], [...to.map((id) => ({ a: channel, b: `agent:${id}`, kind })), ...out.map((id) => ({ a: channel, b: `gateway:${details.channel}:${id}`, kind }))]];
  }
  if (event.type === "network.denied") {
    const machine = event.machine_id ?? snapshot.cells.find((cell) => cell.id === event.cell_id)?.machine_id;
    return machine ? [[{ a: `machine:${machine}`, b: "web", kind: "refusal", until: 0.5 }]] : [];
  }
  if (!agent) return [];
  if (event.type === "signal.tell") return [[{ a: "you", b: agent, kind: "person" }]];
  if (event.type === "workcell.told") return details.to ? [[{ a: agent, b: `agent:${details.to}`, kind: "agents" }]] : [];
  if (event.type === "workcell.result_delivered") return details.from ? [[{ a: `agent:${details.from}`, b: agent, kind: "agents" }]] : [];
  if (event.type === "approval.requested") return [[{ a: agent, b: "you", kind: "decision" }]];
  if (event.type === "capability.request") {
    const capability = String(details.capability ?? "");
    if (capability.startsWith("memory.")) return [storesFor(snapshot, event.cell_id!, capability).map((store) => ({ a: agent, b: store, kind: "memory" as const }))];
    if (capability.startsWith("github.")) return [[{ a: agent, b: "credential:github", kind: "web" }]];
    return [];
  }
  if (event.type === "memory.written" || event.type.startsWith("memory_store.")) {
    const stores = details.store ? [`store:${details.store}`] : storesFor(snapshot, event.cell_id!, "memory.write");
    return [stores.map((store) => ({ a: agent, b: store, kind: "memory" as const }))];
  }
  return [];
}
/** The path for a dot from a to b: the line between them, or a line of its own if the map has none. */
function pathFor(map: Layout, a: string, b: string): { key: string; d: string; reverse: boolean } | null {
  const line = map.between.get(`${a}|${b}`);
  if (line) return { key: line.id, d: line.d, reverse: line.reverse };
  const from = map.byId.get(a), to = map.byId.get(b);
  return from && to && from !== to ? { key: `~${a}|${b}`, d: join(from, to), reverse: false } : null;
}

interface Run {
  a: string; b: string; key: string; glow: SVGPathElement; dot: SVGCircleElement | null;
  start: number; travel: number; length: number; reverse: boolean; until: number; begun: boolean; gone: boolean;
}
const SVG = "http://www.w3.org/2000/svg";

/**
 * Draws the traffic into one SVG group, outside React, so that a busy system does not make the page render again.
 * A dot travels along the line, then the line fades. With "prefers-reduced-motion" the line lights and no dot moves.
 * Nothing is drawn while the tab is hidden.
 */
function useTraffic(map: Layout | null, snapshot: Snapshot | null, layer: RefObject<SVGGElement | null>): void {
  const latest = useRef({ map, snapshot });
  latest.current = { map, snapshot };
  const runs = useRef<Run[]>([]);
  useEffect(() => {
    let frame = 0;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const drop = (run: Run): void => { run.glow.remove(); run.dot?.remove(); run.dot = null; };
    const clear = (): void => { window.cancelAnimationFrame(frame); frame = 0; runs.current.forEach(drop); runs.current = []; };
    const tick = (now: number): void => {
      frame = 0;
      const kept: Run[] = [];
      for (const run of runs.current) {
        const time = now - run.start;
        if (run.gone || !run.glow.isConnected) { drop(run); continue; }
        if (time < 0) { kept.push(run); continue; }
        if (!run.begun) {
          run.begun = true;
          // One fading line for each line of the map: the older one goes.
          for (const other of runs.current) if (other !== run && other.key === run.key && other.begun && !other.dot) other.gone = true;
        }
        if (run.dot && time < run.travel) {
          const part = time / run.travel, far = part * part * (3 - 2 * part) * run.until;
          const point = run.glow.getPointAtLength(run.length * (run.reverse ? 1 - far : far));
          run.dot.setAttribute("cx", String(round(point.x)));
          run.dot.setAttribute("cy", String(round(point.y)));
          run.dot.style.opacity = "1";
          run.glow.style.opacity = "0.9";
        } else {
          const after = time - run.travel;
          if (run.dot && run.until < 1 && after < STOPPED_MS) {
            // A refusal stays where it stopped for a moment, then goes.
            const point = run.glow.getPointAtLength(run.length * run.until);
            run.dot.setAttribute("cx", String(round(point.x)));
            run.dot.setAttribute("cy", String(round(point.y)));
            run.dot.setAttribute("r", String(round(3 + 3 * (after / STOPPED_MS))));
            run.dot.style.opacity = String(round(1 - after / STOPPED_MS));
          } else if (run.dot) { run.dot.remove(); run.dot = null; }
          const left = 1 - after / GLOW_MS;
          if (left <= 0) { drop(run); continue; }
          run.glow.style.opacity = String(Math.round(90 * left * left) / 100);
        }
        kept.push(run);
      }
      runs.current = kept;
      if (kept.length) frame = window.requestAnimationFrame(tick);
    };
    /** Start one dot at the given time. Returns how long it travels. */
    const start = (leg: Leg, at: number): number => {
      const { map: now } = latest.current, group = layer.current;
      const path = now && group ? pathFor(now, leg.a, leg.b) : null;
      if (!path || !group) return 0;
      const glow = document.createElementNS(SVG, "path");
      glow.setAttribute("d", path.d);
      glow.setAttribute("class", `map-glow map-traffic-${leg.kind}${path.key.startsWith("~") ? " map-glow-direct" : ""}`);
      glow.style.opacity = "0";
      group.appendChild(glow);
      const length = glow.getTotalLength(), until = leg.until ?? 1;
      if (until < 1) glow.style.strokeDasharray = `${round(length * until)} ${round(length)}`;
      let dot: SVGCircleElement | null = null;
      if (!still.matches && runs.current.filter((run) => run.dot).length < MOST_DOTS) {
        dot = document.createElementNS(SVG, "circle");
        dot.setAttribute("r", "3");
        dot.setAttribute("class", `map-dot map-traffic-${leg.kind}`);
        dot.style.opacity = "0";
        group.appendChild(dot);
      }
      const travel = dot ? Math.min(1300, Math.max(380, (length * until) / 0.42)) : 0;
      runs.current.push({ a: leg.a, b: leg.b, key: path.key, glow, dot, start: at, travel, length, reverse: path.reverse, until, begun: false, gone: false });
      // With no dot the line lights. The next stage follows after a short time, so that the sequence stays readable.
      return travel || 260;
    };
    const play = (stages: Leg[][]): void => {
      if (document.hidden) return;
      let at = performance.now();
      for (const stage of stages) {
        let longest = 0;
        for (const leg of stage) longest = Math.max(longest, start(leg, at));
        at += longest;
      }
      if (runs.current.length && !frame) frame = window.requestAnimationFrame(tick);
    };
    const stopTraffic = onTraffic((traffic) => { const { snapshot: records } = latest.current; if (records) play(legsOfTraffic(traffic, records)); });
    const stopEvents = onEvent((event) => {
      const { snapshot: records } = latest.current;
      // Only what occurs while the page is open. The events that the cockpit gets when it catches up are history.
      if (!records || Date.now() - new Date(event.time).getTime() > NOT_HISTORY_MS) return;
      play(legsOfEvent(event, records));
    });
    const hidden = (): void => { if (document.hidden) clear(); };
    document.addEventListener("visibilitychange", hidden);
    return () => { stopTraffic(); stopEvents(); document.removeEventListener("visibilitychange", hidden); clear(); };
  }, [layer]);
  // The map changed: what is on its way moves with its line.
  useEffect(() => {
    if (!map) return;
    for (const run of runs.current) {
      const path = pathFor(map, run.a, run.b);
      if (!path) continue;
      run.glow.setAttribute("d", path.d);
      run.length = run.glow.getTotalLength();
      run.reverse = path.reverse;
      if (run.until < 1) run.glow.style.strokeDasharray = `${round(run.length * run.until)} ${round(run.length)}`;
    }
  }, [map]);
}

// ---- the selection in words ---------------------------------------------------------------------------------------------

const several = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
const TOOLS_SAY: Record<string, string> = { none: "no tools", read: "read only", read_and_write: "read and write" };
/** A few facts about one thing, for the selection bar. */
function factsOf(thing: Thing, snapshot: Snapshot): ReactNode[] {
  const channels = snapshot.channels ?? [];
  const cellName = (id: string): string => snapshot.cells.find((cell) => cell.id === id)?.name ?? "";
  switch (thing.kind) {
    case "agent": {
      const cell = snapshot.cells.find((one) => one.id === thing.record);
      if (!cell) return [];
      const machine = snapshot.machines.find((one) => one.id === cell.machine_id), used = cell.usage.prompt_tokens + cell.usage.completion_tokens;
      const on = channels.filter((channel) => channel.cells.includes(cell.id)).map((channel) => `#${channel.name}`);
      return [
        <StateMark state={cell.state} />, thing.helper ? "helper" : null, `model ${cell.model}`,
        machine ? `network: ${PROFILE_LABEL[machine.network.profile] ?? machine.network.profile}` : null,
        cell.limits.max_tokens ? `${count(used)} of ${count(cell.limits.max_tokens)} tokens` : `${count(used)} tokens, no limit`,
        on.length ? `on ${on.join(", ")}` : "on no channel",
      ];
    }
    case "channel": {
      const channel = channels.find((one) => one.id === thing.record);
      if (!channel) return [];
      const names = channel.cells.map(cellName).filter(Boolean);
      return [
        names.length ? `agents: ${names.join(", ")}` : "no agent is on it",
        channel.gateways.length ? `gateway: ${channel.gateways.map((gateway) => `Telegram chat ${gateway.chat}`).join(", ")}` : "no gateway",
        several(channel.posts, "post"),
      ];
    }
    case "gateway": {
      const gateway = channels.flatMap((channel) => channel.gateways).find((one) => one.id === thing.record);
      return gateway ? [`credential ${gateway.credential}`, gateway.state ?? null] : [];
    }
    case "store": {
      const store = snapshot.memory_stores?.stores.find((one) => one.id === thing.record);
      if (!store) return [];
      return [store.kind_name, store.attached.length ? `attached: ${store.attached.map((one) => `${one.cell_name} (${TOOLS_SAY[one.tools] ?? one.tools})`).join(", ")}` : "no workcell is attached"];
    }
    case "machine": {
      const machine = snapshot.machines.find((one) => one.id === thing.record);
      if (!machine) return [];
      return [`network: ${PROFILE_LABEL[machine.network.profile] ?? machine.network.profile}`, machine.image, several(snapshot.cells.filter((cell) => cell.machine_id === machine.id && !cell.extension_id).length, "workcell")];
    }
    case "model": {
      const model = snapshot.models.find((one) => one.id === thing.record);
      return model ? [`model ${model.model}`, `${several(snapshot.cells.filter((cell) => cell.model === model.id && !cell.extension_id).length, "agent")} with this model`] : [];
    }
    case "credential": {
      const credential = snapshot.credentials.find((one) => one.name === thing.record);
      const names = snapshot.cells.filter((cell) => cell.credentials.includes(thing.record)).map((cell) => cell.name);
      return credential ? [credential.hosts.length ? `for ${credential.hosts.join(", ")}` : "for no host", names.length ? `granted to ${names.join(", ")}` : null] : [];
    }
    case "repository":
      return [`workcells: ${snapshot.cells.filter((cell) => !cell.in_workcell_of && cell.workspace?.repo_name === thing.record).map((cell) => cell.name).join(", ")}`];
    case "web": return ["All web traffic of a machine goes through the proxy."];
    case "you": return ["You can post on each channel."];
  }
}

// ---- the page -----------------------------------------------------------------------------------------------------------

const ICON: Partial<Record<KindOfThing, string>> = { machine: "server", channel: "chat", model: "terminal", store: "store", credential: "key", repository: "branch", web: "globe" };

export function MapView() {
  const snapshot = useStore((s) => s.snapshot);
  const [showStopped, setShowStopped] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [over, setOver] = useState<string | null>(null);
  const [text, setText] = useState("");
  // The map takes the width that there is. Below the narrowest layout it scrolls sideways.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    if (!scroller) return;
    // 16: the space between the edge of the scroll area and the canvas, left and right.
    const measure = (): void => setRoom(Math.max(0, scroller.clientWidth - 16));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(scroller);
    return () => watch.disconnect();
  }, [scroller]);
  const map = useMemo(() => (snapshot ? layout(snapshot, { showStopped, width: room }) : null), [snapshot, showStopped, room]);
  const layer = useRef<SVGGElement | null>(null);
  useTraffic(map, snapshot, layer);

  // The pointer is over a thing: its lines and the things at their other ends stay bright.
  const lit = useMemo(() => {
    if (!map || !over || !map.byId.has(over)) return null;
    const things = new Set([over]), lines = new Set<string>();
    for (const line of map.lines) if (line.from === over || line.to === over) { lines.add(line.id); things.add(line.from); things.add(line.to); }
    for (const thing of map.things) if (thing.inside === over) things.add(thing.id);
    return { things, lines };
  }, [map, over]);

  // A drag on the empty ground moves the picture. A click there clears the selection.
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const moved = useRef(false);
  const down = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const target = event.target as Element;
    if (event.pointerType !== "mouse" || event.button !== 0 || target === event.currentTarget || target.closest("[data-thing]")) return;
    drag.current = { x: event.clientX, y: event.clientY, left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop, moved: false };
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const from = drag.current;
    if (!from) return;
    const dx = event.clientX - from.x, dy = event.clientY - from.y;
    if (!from.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      from.moved = true;
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
      event.currentTarget.classList.add("map-panning");
    }
    event.currentTarget.scrollLeft = from.left - dx;
    event.currentTarget.scrollTop = from.top - dy;
  };
  const up = (): void => {
    const from = drag.current;
    drag.current = null;
    scroller?.classList.remove("map-panning");
    if (!from?.moved) return;
    // The click that ends a drag is not a click on the ground.
    moved.current = true;
    window.setTimeout(() => { moved.current = false; }, 0);
  };

  if (!snapshot || !map) return <div className="view"><span className="working">Loading the records</span></div>;

  const chosen = selected.map((id) => map.byId.get(id)).filter(isThing);
  const words = chosen.map((thing) => thing.words).join(", ");
  const toggle = (id: string): void => setSelected((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now.filter((one) => map.byId.has(one)), id]));
  const send = (): void => {
    const said = text.trim();
    if (!said || !chosen.length) return;
    void compile(`About ${words}: ${said}`, "typed");
    setText("");
  };
  const facts = chosen.length === 1 ? factsOf(chosen[0], snapshot).filter((fact) => fact !== null && fact !== "") : [];

  const box = (thing: Thing): ReactNode => {
    const isSelected = selected.includes(thing.id), faded = !!lit && !lit.things.has(thing.id) && !isSelected;
    const classes = [
      "map-thing", `map-${thing.kind}`, thing.kind === "agent" ? `map-state-${thing.state}` : "", thing.helper ? "map-helper" : "", thing.ended ? "map-ended" : "",
      thing.stopped ? "map-stopped" : "", thing.alone ? "map-alone" : "", ["model", "store", "credential", "repository", "web"].includes(thing.kind) ? "map-chip" : "",
      isSelected ? "map-selected" : "", faded ? "map-faded" : "", lit && over === thing.id ? "map-over" : "",
    ].filter(Boolean).join(" ");
    const icon = ICON[thing.kind];
    const head = (
      <div key={thing.id} data-thing={thing.id} className={classes} role="button" tabIndex={0} aria-pressed={isSelected} title={thing.above ? `${thing.above} ${thing.name}` : thing.name}
        style={{ left: thing.x, top: thing.y, width: thing.w, height: thing.kind === "machine" ? HEAD : thing.h }}
        onClick={(event) => { event.stopPropagation(); toggle(thing.id); }}
        onDoubleClick={() => { if (thing.page) go(...thing.page); }}
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(thing.id); } }}
        onPointerEnter={(event) => { if (event.pointerType === "mouse") setOver(thing.id); }}
        onPointerLeave={() => setOver((now) => (now === thing.id ? null : now))}>
        {thing.kind === "agent" && <i className="map-mark" />}
        {icon && <Icon name={icon} size={12} />}
        <span className="map-name">{thing.above && <em>{thing.above}</em>}<b>{thing.name}</b></span>
        {thing.aside && <span className="map-aside">{thing.aside}</span>}
      </div>
    );
    if (thing.kind !== "machine") return head;
    return [
      <div key={`${thing.id}:frame`} className={`map-machine-frame ${isSelected ? "map-selected" : ""}`} style={{ left: thing.x, top: thing.y, width: thing.w, height: thing.h }}>
        {thing.note && <span className="map-machine-note">{thing.note}</span>}
      </div>,
      head,
    ];
  };

  return (
    <div className="view fill map">
      <div className="view-head">
        <h1>Map</h1>
        <span className="sub">The map shows what is there and what can talk to what. Each line on the map goes through the Demiurge, which records it. Select things on the map, then tell the Demiurge what to change.</span>
        <span className="grow" />
        <label className="check"><input type="checkbox" checked={showStopped} onChange={(event) => setShowStopped(event.target.checked)} />Show stopped workcells</label>
      </div>
      <div className="map-legend">
        {LEGEND.map(([kind, label]) => <span key={kind} className={`map-traffic-${kind}`}><i />{label}</span>)}
        <span><i className="map-legend-dashes" />Dashed line: read only</span>
      </div>
      {map.machines === 0
        ? <Empty title="No machine runs">Spawn a workcell. Then the map shows its machine, its agent and what the agent uses.</Empty>
        : (
          <div className="map-area"><div className="map-scroll" ref={setScroller} onClick={() => { if (!moved.current) setSelected([]); }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            <div className="map-ground">
              <span className="map-ground-name">The Demiurge</span>
              <div className="map-canvas" style={{ width: map.width, height: map.height }}>
                {map.workcells.map((frame) => <div key={frame.id} className="map-workcell" style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }} />)}
                {map.labels.map((label) => <span key={label.text} className="map-label" style={{ left: label.x, top: label.y }}>{label.text}</span>)}
                {map.things.map(box)}
                <svg className="map-lines" width={map.width} height={map.height} viewBox={`0 0 ${map.width} ${map.height}`} aria-hidden="true">
                  {map.lines.map((line) => (
                    <path key={line.id} d={line.d}
                      className={`map-line map-line-${line.kind}${line.dashed ? " map-line-dashed" : ""}${lit ? (lit.lines.has(line.id) ? " map-lit" : " map-faded") : ""}`} />
                  ))}
                  {map.lines.map((line) => line.label && (
                    <text key={line.id} className={`map-line-label${lit && !lit.lines.has(line.id) ? " map-faded" : ""}`} x={line.label.x} y={line.label.y} textAnchor="middle">{line.label.text}</text>
                  ))}
                  <g ref={layer} />
                </svg>
              </div>
            </div>
          </div></div>
        )}
      {chosen.length > 0 && (
        <form className="map-bar" onSubmit={(event) => { event.preventDefault(); send(); }}>
          <div className="map-bar-what"><span className="eyebrow">Selected</span><b>{words}</b></div>
          {facts.length > 0 && <div className="map-facts">{facts.map((fact, index) => <span key={index}>{fact}</span>)}</div>}
          <div className="map-bar-tell">
            <input className="input" value={text} placeholder="Tell the Demiurge what to change" aria-label="Tell the Demiurge what to change" onChange={(event) => setText(event.target.value)} />
            <button type="submit" className="button button-primary" disabled={!text.trim()}>Send</button>
          </div>
          <div className="map-bar-hint">The dock shows what the Demiurge proposes. Nothing changes until you confirm there.</div>
        </form>
      )}
    </div>
  );
}
