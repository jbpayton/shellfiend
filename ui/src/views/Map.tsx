// The map: what is there, what talks to what, and what moves at this time. It is a picture to look at, not a builder:
// nobody draws or drags a line. The layout is computed from the records (see `layout`, a pure function). To change
// something the user selects things and tells the Demiurge in words; the dock shows what it proposes.
//   left     You, the gateways and the time signals
//   then     the channels
//   middle   the agents, each in its workcell with its helpers
//   right    what the agents use: model endpoints, memory stores, credentials, repositories, machines, the web
//   far right the parts of the Demiurge that ask a model themselves, when the user shows them
// An agent is not in a machine: it uses one. Thus a machine is on the right, with a line from each agent that uses it.
// The Demiurge is the ground of the map, not a thing on it: every line goes through it.
// Traffic is drawn outside React: a dot travels along a line and the line stays bright for some seconds.
// The user can move the picture and make it larger or smaller. That is one transform on the ground, which holds the
// boxes, the lines and the traffic, so all coordinates stay those of the layout.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { repositoriesOf, type Cell, type CellState, type EventRecord, type Snapshot } from "../api.ts";
import { compile, go, onEvent, onTraffic, useStore, type Traffic } from "../store.ts";
import { Empty, Icon, PROFILE_LABEL, StateMark, count, inTime, rests } from "../bits.tsx";

// ---- the layout: a pure function from the records to things and lines with coordinates ---------------------------------

export type KindOfThing = "you" | "gateway" | "time" | "channel" | "machine" | "agent" | "model" | "store" | "credential" | "repository" | "web" | "part";
export type KindOfLine = "you" | "gateway" | "time" | "channel" | "helper" | "made" | "model" | "store" | "credential" | "repository" | "machine" | "web" | "part";
export interface Thing {
  id: string; kind: KindOfThing; x: number; y: number; w: number; h: number;
  /** Where its lines meet it, from the top of the canvas. */
  cy: number;
  name: string;
  /** The small text at its right: the state of an agent. */
  aside?: string;
  /** A small text above the name. */
  above?: string;
  /** The id of the record that it shows. */
  record: string;
  /** How the selection bar and the Demiurge name it. */
  words: string;
  /** The page that a double click opens, or null. */
  page: string[] | null;
  state?: CellState; helper?: boolean; ended?: boolean;
  /** Ended and on no channel: on the map only because of the switch, or because a helper of it is shown. */
  stopped?: boolean;
  /** No line goes to it. */
  alone?: boolean;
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

const CHIPS: KindOfThing[] = ["model", "store", "credential", "repository", "machine", "web"];
const ENDED = ["finished", "failed", "killed"];
const TOP = 34, FRAME_PAD = 4, GUTTER = 30, INDENT = 16;
// The nine parts of the width, from left to right: edge, You and the gateways, space, channels, space, agents, space,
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
/** The line between two things in one column, with a bow at their right. */
function bowAtRight(a: Box, b: Box): string {
  const reach = bowReach(a, b), ax = a.x + a.w, bx = b.x + b.w;
  return `M${round(ax)} ${round(a.cy)}C${round(ax + reach)} ${round(a.cy)} ${round(bx + reach)} ${round(b.cy)} ${round(bx)} ${round(b.cy)}`;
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

/**
 * The parts of the Demiurge that ask a model themselves. `endpoint` is the model endpoint that a part asks, or ""
 * when it asks the model of the agent that it works for.
 */
export interface PartThatUsesAModel { id: string; name: string; above: string; endpoint: string; does: string; page: string[] }
export function partsThatUseAModel(snapshot: Snapshot): PartThatUsesAModel[] {
  const settings = snapshot.settings, check = snapshot.check_of_untrusted_data, parts: PartThatUsesAModel[] = [];
  parts.push({ id: "demiurge", name: "Reads what you say", above: "Demiurge", endpoint: settings.signal_model, does: "It makes proposed signals from what you type or say.", page: ["broker", "models"] });
  if ((snapshot.memory_of_the_demiurge ?? []).some((store) => store.writes))
    parts.push({ id: "notes", name: "Keeps notes", above: "Demiurge", endpoint: settings.signal_model, does: "It writes notes from what you say to the Demiurge, for later conversations.", page: ["broker", "models"] });
  for (const agent of snapshot.deciding_agents)
    parts.push({ id: `deciding_agent:${agent.id}`, name: agent.name, above: "Deciding agent", endpoint: agent.model, does: "It approves or refuses the requests that your rules give to it.", page: ["broker", "deciding"] });
  if (check && check.level !== "off")
    parts.push({ id: "check", name: "Checks untrusted data", above: "Demiurge", endpoint: check.model, does: "After a workcell read untrusted data, it reads each output for text that tries to give orders to an AI.", page: ["broker", "deciding"] });
  // With no endpoint selected, the model of each agent looks at its pictures: there is no part to show.
  if (snapshot.model_that_looks_at_pictures)
    parts.push({ id: "pictures", name: "Looks at pictures", above: "Demiurge", endpoint: snapshot.model_that_looks_at_pictures, does: "It answers the question of an agent that cannot see a picture itself, in text.", page: ["broker", "models"] });
  return parts;
}
const PART_SPACE = 64, PART_W = 168, PART_H = 36;

export function layout(snapshot: Snapshot, options: { showStopped: boolean; /** The width that there is for the map. */ width?: number; /** Show the parts of the Demiurge that ask a model. */ showParts?: boolean }): Layout {
  const forParts = options.showParts ? PART_SPACE + PART_W : 0;
  const { xLeft: X_LEFT, leftW: LEFT_W, xChannels: X_CHANNELS, channelW: CHANNEL_W, xMachines: X_MACHINES, machineW: MACHINE_W, xAgents: X_AGENTS, agentW: AGENT_W, xResources: X_RESOURCES, resourceW: RESOURCE_W, width: widthOfColumns } = columns((options.width || USUAL) - forParts);
  const width = widthOfColumns + forParts;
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
  const channels = (snapshot.channels ?? []).filter((channel) => !channel.archived_at);
  const machines = snapshot.machines.filter((machine) => machine.state === "running" && !machine.extension_id);
  const runs = new Set(machines.map((machine) => machine.id));
  const cells = snapshot.cells.filter((cell) => !cell.extension_id && runs.has(cell.machine_id));
  const cellById = new Map(cells.map((cell) => [cell.id, cell]));
  const onAChannel = new Set(channels.flatMap((channel) => channel.cells));
  // A persistent agent that rests is not ended: the next signal starts it again.
  const isEnded = (cell: Cell): boolean => ENDED.includes(cell.state) && !rests(cell);
  // A time signal that is on keeps its agent on the map, as a channel does.
  const timeSignals = (snapshot.time_signals ?? []).filter((signal) => signal.on);
  for (const signal of timeSignals) onAChannel.add(signal.cell);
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
      id: `agent:${cell.id}`, kind: "agent", x, y, w, h: agentHeight, cy: y + agentHeight / 2, name: cell.name, aside: rests(cell) ? "rests" : cell.state, record: cell.id,
      words: helper ? `the helper ${cell.name} in the workcell of ${owner.name}` : `the agent ${cell.name}`, page: ["workcell", cell.id],
      state: cell.state, helper, ended: isEnded(cell), stopped: isEnded(cell) && !onAChannel.has(cell.id),
    });
  };
  /** A captain, then the workcells that it made, then the next captain. */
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

  // ---- the middle: the workcells, one below the other. Agents that use the same machine stay together.
  let y = TOP;
  const sequence = new Map(machines.map((machine, index) => [machine.id, index]));
  const owners = captainsFirst(cells.filter((cell) => shown.has(cell.id) && ownerOf(cell) === cell).sort((a, b) => sequence.get(a.machine_id)! - sequence.get(b.machine_id)!));
  for (const owner of owners) {
    const frameTop = y;
    y += FRAME_PAD;
    const captain = agent(owner, X_AGENTS, y, AGENT_W);
    y += agentHeight;
    for (const helper of cells.filter((cell) => cell !== owner && shown.has(cell.id) && ownerOf(cell) === owner)) {
      y += 4;
      const under = agent(helper, X_AGENTS + INDENT, y, AGENT_W - INDENT), turn = captain.x + 8;
      y += agentHeight;
      tie("helper", captain, under, { d: `M${turn} ${captain.y + captain.h}V${under.cy - 5}Q${turn} ${under.cy} ${turn + 5} ${under.cy}H${under.x}` });
    }
    y += FRAME_PAD;
    workcells.push({ id: owner.id, x: X_AGENTS - FRAME_PAD, y: frameTop, w: AGENT_W + 2 * FRAME_PAD, h: y - frameTop });
    y += 12;
  }
  const middleBottom = Math.max(TOP, y - 12);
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
  // Each time signal that is on, near its agent. If its agent is not on the map, it has no line.
  for (const signal of timeSignals) {
    const to = byId.get(`agent:${signal.cell}`), agentName = snapshot.cells.find((cell) => cell.id === signal.cell)?.name;
    left.push({
      want: to ? to.cy : TOP, h: 38,
      make: (top) => {
        const thing = add({
          id: `time:${signal.id}`, kind: "time", x: X_LEFT, y: top, w: LEFT_W, h: 38, cy: top + 19, name: signal.name, above: signal.when,
          record: signal.id, words: `the time signal ${signal.name}${agentName ? ` of ${agentName}` : ""}`, page: ["workcell", signal.cell, "boundary"],
        });
        if (to) tie("time", thing, to);
      },
    });
  }
  left.sort((a, b) => a.want - b.want);
  place(left, 10, TOP).forEach((top, index) => { left[index].make(top); bottom = Math.max(bottom, top + left[index].h); });

  // ---- the right: what the agents use, in groups
  type Chip = { id: string; kind: KindOfThing; line: KindOfLine; name: string; record: string; words: string; page: string[] | null; users: { thing: Thing; dashed?: boolean }[] };
  const agents = cells.map((cell) => ({ cell, thing: byId.get(`agent:${cell.id}`) })).filter((one): one is { cell: Cell; thing: Thing } => !!one.thing);
  const withTheWeb = new Set(machines.filter((machine) => !["none", "localhost_only"].includes(machine.network.profile)).map((machine) => machine.id));
  const repositories = [...new Set(agents.filter((one) => !one.thing.helper).flatMap((one) => repositoriesOf(one.cell).map((workspace) => workspace.repo_name)).filter(Boolean))];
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
      users: agents.filter((one) => !one.thing.helper && repositoriesOf(one.cell).some((workspace) => workspace.repo_name === name)),
    })) },
    // A helper works in the workcell of its agent, thus on the same machine: the line of the agent is sufficient.
    { label: "Machines", chips: machines.map((machine) => ({
      id: `machine:${machine.id}`, kind: "machine", line: "machine", name: machine.name, record: machine.id, words: `the machine ${machine.name}`, page: ["machines", machine.id],
      users: agents.filter((one) => !one.thing.helper && one.cell.machine_id === machine.id),
    })) },
    { label: "Network", chips: [{
      id: "web", kind: "web", line: "web", name: "The web, through the proxy", record: "", words: "the web", page: null,
      users: agents.filter((one) => withTheWeb.has(one.cell.machine_id)),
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

  // ---- the far right: the parts of the Demiurge that ask a model, each near its endpoint
  if (options.showParts) {
    const modelThings = snapshot.models.map((model) => byId.get(`model:${model.id}`)).filter(isThing);
    const middleOfModels = modelThings.length ? mean(modelThings.map((one) => one.cy)) : TOP;
    const X_PARTS = X_RESOURCES + RESOURCE_W + PART_SPACE;
    const parts = partsThatUseAModel(snapshot).map((part) => ({ part, to: byId.get(`model:${part.endpoint}`) })).map((one) => ({ ...one, want: one.to ? one.to.cy : middleOfModels, h: PART_H }))
      .sort((a, b) => a.want - b.want);
    // The label is above the first part.
    const tops = place(parts, 6, TOP + LABEL);
    if (parts.length) labels.push({ x: X_PARTS, y: tops[0] - LABEL, text: "Parts of the Demiurge" });
    parts.forEach(({ part, to }, index) => {
      const top = tops[index];
      const thing = add({ id: `part:${part.id}`, kind: "part", x: X_PARTS, y: top, w: PART_W, h: PART_H, cy: top + PART_H / 2, name: part.name, above: part.above, record: part.id,
        words: part.above === "Deciding agent" ? `the deciding agent ${part.name}` : `the part of the Demiurge that ${part.name.charAt(0).toLowerCase()}${part.name.slice(1)}`, page: part.page });
      if (to) tie("part", thing, to);
      bottom = Math.max(bottom, top + PART_H);
    });
    // A memory store that asks a model is a part too: a line from the store to each endpoint that it asked.
    for (const store of snapshot.memory_stores?.stores ?? []) for (const endpoint of store.asks_models ?? []) {
      const from = byId.get(`store:${store.id}`), to = byId.get(`model:${endpoint}`);
      if (from && to) tie("part", from, to, { d: bowAtRight(from, to) });
    }
  }

  const between: Layout["between"] = new Map();
  for (const line of lines) {
    between.set(`${line.from}|${line.to}`, { id: line.id, d: line.d, reverse: false });
    between.set(`${line.to}|${line.from}`, { id: line.id, d: line.d, reverse: true });
  }
  // What the agents can use, but no agent on the map uses: it stays, drawn quieter.
  const withALine = new Set(lines.flatMap((line) => [line.from, line.to]));
  for (const thing of things) if (CHIPS.includes(thing.kind) && !withALine.has(thing.id)) thing.alone = true;
  return { width, height: bottom + 30, things, byId, lines, between, workcells, labels, machines: machines.length };
}

// ---- traffic: what crosses a line, as it occurs ------------------------------------------------------------------------

type KindOfTraffic = "agents" | "person" | "time" | "model" | "web" | "memory" | "decision" | "refusal";
/** One dot from thing `a` to thing `b`. `until` is how far it gets: 0.5 for a refusal. */
interface Leg { a: string; b: string; kind: KindOfTraffic; until?: number }
const LEGEND: [KindOfTraffic, string][] = [
  ["agents", "Message between agents"], ["person", "Message from a person"], ["time", "Time signal"], ["model", "Model use"], ["web", "Web request"],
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
  if (traffic.kind === "model" && traffic.part) {
    // A part of the Demiurge asks: from the agent that it works for (if there is one) to the part, then to the model and back.
    const part = traffic.part.startsWith("store:") ? traffic.part : `part:${traffic.part}`, model = `model:${traffic.model ?? ""}`;
    return [...(cell ? [[{ a: `agent:${cell.id}`, b: part, kind: "model" as const }]] : []), [{ a: part, b: model, kind: "model" }], [{ a: model, b: part, kind: "model" }]];
  }
  if (traffic.kind === "model") {
    const agent = `agent:${traffic.cell_id}`, model = `model:${traffic.model ?? cell?.model ?? ""}`;
    return [[{ a: agent, b: model, kind: "model" }], [{ a: model, b: agent, kind: "model" }]];
  }
  return cell ? [[{ a: `agent:${traffic.cell_id}`, b: "web", kind: "web" }]] : [];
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
    // The refusal starts at the agent that made the request. If the event names only the machine, it starts there.
    const from = event.cell_id ? `agent:${event.cell_id}` : event.machine_id ? `machine:${event.machine_id}` : "";
    return from ? [[{ a: from, b: "web", kind: "refusal", until: 0.5 }]] : [];
  }
  if (!agent) return [];
  if (event.type === "time_signal.given") return details.time_signal ? [[{ a: `time:${details.time_signal}`, b: agent, kind: "time" }]] : [];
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
  if (!from || !to || from === to) return null;
  // A memory store and a model endpoint are in one column, with the lines of the agents at their left.
  const d = (from.kind === "store" && to.kind === "model") || (from.kind === "model" && to.kind === "store") ? bowAtRight(from, to) : join(from, to);
  return { key: `~${a}|${b}`, d, reverse: false };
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
function useTraffic(map: Layout | null, snapshot: Snapshot | null, layer: RefObject<SVGGElement | null>, showParts: boolean): void {
  const latest = useRef({ map, snapshot, showParts });
  latest.current = { map, snapshot, showParts };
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
    const stopTraffic = onTraffic((traffic) => { const { snapshot: records, showParts: parts } = latest.current; if (records && (parts || !traffic.part)) play(legsOfTraffic(traffic, records)); });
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
  const channels = (snapshot.channels ?? []).filter((channel) => !channel.archived_at);
  const cellName = (id: string): string => snapshot.cells.find((cell) => cell.id === id)?.name ?? "";
  switch (thing.kind) {
    case "agent": {
      const cell = snapshot.cells.find((one) => one.id === thing.record);
      if (!cell) return [];
      const machine = snapshot.machines.find((one) => one.id === cell.machine_id), used = cell.usage.prompt_tokens + cell.usage.completion_tokens;
      const on = channels.filter((channel) => channel.cells.includes(cell.id)).map((channel) => `#${channel.name}`);
      return [
        <StateMark state={cell.state} stays={cell.stays} />, thing.helper ? "helper" : cell.stays ? "persistent" : null, `model ${cell.model}`,
        machine ? `machine ${machine.name}` : null, machine ? `network: ${PROFILE_LABEL[machine.network.profile] ?? machine.network.profile}` : null,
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
    case "time": {
      const signal = (snapshot.time_signals ?? []).find((one) => one.id === thing.record);
      if (!signal) return [];
      const text = signal.text.replace(/\s+/g, " ");
      return [
        signal.when, signal.made_by === "the user" ? "set by you" : signal.made_by === signal.cell ? "set by the agent itself" : `set by ${signal.set_by}`,
        signal.next_at ? `next: ${inTime(signal.next_at)}` : "no next time", `text: ${text.length > 110 ? `${text.slice(0, 110)}…` : text}`,
      ];
    }
    case "store": {
      const store = snapshot.memory_stores?.stores.find((one) => one.id === thing.record);
      if (!store) return [];
      return [store.kind_name, store.attached.length ? `attached: ${store.attached.map((one) => `${one.cell_name} (${TOOLS_SAY[one.tools] ?? one.tools})`).join(", ")}` : "no agent is attached"];
    }
    case "machine": {
      const machine = snapshot.machines.find((one) => one.id === thing.record);
      if (!machine) return [];
      const names = snapshot.cells.filter((cell) => cell.machine_id === machine.id && !cell.extension_id).map((cell) => cell.name);
      return [`network: ${PROFILE_LABEL[machine.network.profile] ?? machine.network.profile}`, machine.image, names.length ? `used by ${names.join(", ")}` : "no agent uses it"];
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
      return [`workcells of: ${snapshot.cells.filter((cell) => !cell.in_workcell_of && repositoriesOf(cell).some((workspace) => workspace.repo_name === thing.record)).map((cell) => cell.name).join(", ")}`];
    case "part": {
      const part = partsThatUseAModel(snapshot).find((one) => one.id === thing.record);
      return part ? [part.does, part.endpoint ? `model endpoint ${part.endpoint}` : "It uses the model of the agent that it works for.", "Each request is in the line of requests of its endpoint."] : [];
    }
    case "web": return ["All web traffic of a machine goes through the proxy."];
    case "you": return ["You can post on each channel."];
  }
}

// ---- the page -----------------------------------------------------------------------------------------------------------

/** Where the user put the picture: the scale, and where the top left of the ground is in the area. */
interface View { k: number; x: number; y: number }
const SMALLEST = 0.3, SMALLEST_FIT = 0.6, LARGEST = 2.5, STEP = 1.25, IN_SIGHT = 60, NOT_A_CLICK = 4, AFTER_DRAG_MS = 250;
/** The view that the user set. It stays while the cockpit is open. Null: the map shows everything. */
let keptView: View | null = null;

/** If the map shows the parts of the Demiurge that ask a model. The browser keeps what the user selected. */
const PARTS_KEY = "shellfiend.map.parts_of_the_demiurge";
const partsAreShown = (): boolean => { try { return localStorage.getItem(PARTS_KEY) !== "hidden"; } catch { return true; } };

const ICON: Partial<Record<KindOfThing, string>> = { time: "clock", machine: "server", channel: "chat", model: "terminal", store: "store", credential: "key", repository: "branch", web: "globe", part: "shield" };

export function MapView() {
  const snapshot = useStore((s) => s.snapshot);
  const [showStopped, setShowStopped] = useState(false);
  const [showParts, setShowParts] = useState(partsAreShown);
  const keepShowParts = (show: boolean): void => { setShowParts(show); try { localStorage.setItem(PARTS_KEY, show ? "shown" : "hidden"); } catch { /* it lasts as long as the page */ } };
  const [selected, setSelected] = useState<string[]>([]);
  const [over, setOver] = useState<string | null>(null);
  const [text, setText] = useState("");
  // The map takes the width that there is. Below the narrowest layout the picture gets smaller, so that all of it shows.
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
  const map = useMemo(() => (snapshot ? layout(snapshot, { showStopped, showParts, width: room }) : null), [snapshot, showStopped, showParts, room]);
  const layer = useRef<SVGGElement | null>(null);
  useTraffic(map, snapshot, layer, showParts);

  // The pointer is over a thing: its lines and the things at their other ends stay bright.
  const lit = useMemo(() => {
    if (!map || !over || !map.byId.has(over)) return null;
    const things = new Set([over]), lines = new Set<string>();
    for (const line of map.lines) if (line.from === over || line.to === over) { lines.add(line.id); things.add(line.from); things.add(line.to); }
    return { things, lines };
  }, [map, over]);

  // ---- the view. It is written to the element directly, so that a drag does not make the page render again.
  const [ground, setGround] = useState<HTMLDivElement | null>(null);
  const [fitted, setFitted] = useState(keptView === null);
  const view = useRef<View>({ k: 1, x: 0, y: 0 });
  /** Show this view, or with null the view that shows everything. `glide` makes the change smooth (for a button). */
  const show = (next: View | null, glide = false): void => {
    if (!scroller || !ground) return;
    const areaW = scroller.clientWidth, areaH = scroller.clientHeight, groundW = ground.offsetWidth, groundH = ground.offsetHeight;
    if (!areaW || !areaH || !groundW || !groundH) return;
    let now: View;
    if (next) {
      // Some of the ground always stays in the area, so that the user cannot lose the picture.
      const k = Math.max(SMALLEST, Math.min(LARGEST, next.k));
      const hold = (value: number, size: number, area: number): number => Math.max(Math.min(IN_SIGHT, area / 2) - size * k, Math.min(area - Math.min(IN_SIGHT, area / 2), value));
      now = { k, x: hold(next.x, groundW, areaW), y: hold(next.y, groundH, areaH) };
    } else {
      // The view that the page opens with: the map at its full size from the top, made smaller only when it is wider
      // than the area. A tall map continues below the area, and the user moves the picture or uses "Fit" to see all of it.
      const k = Math.max(SMALLEST_FIT, Math.min(1, areaW / groundW));
      now = { k, x: Math.max(0, (areaW - groundW * k) / 2), y: 0 };
    }
    keptView = next ? now : null;
    view.current = now;
    ground.classList.toggle("map-glide", glide);
    ground.style.transform = `translate(${Math.round(now.x)}px, ${Math.round(now.y)}px) scale(${Math.round(now.k * 1000) / 1000})`;
    setFitted(!next);
  };
  /** Make the picture larger or smaller. The point of the picture at (x, y) of the area stays there. */
  const zoom = (factor: number, x: number, y: number, glide = false): void => {
    const from = view.current, k = Math.max(SMALLEST, Math.min(LARGEST, from.k * factor));
    show({ k, x: x - (x - from.x) * (k / from.k), y: y - (y - from.y) * (k / from.k) }, glide);
  };
  /** Show all of the map in the area. */
  const fitAll = (): void => {
    if (!scroller || !ground) return;
    const areaW = scroller.clientWidth, areaH = scroller.clientHeight, groundW = ground.offsetWidth, groundH = ground.offsetHeight;
    const k = Math.max(SMALLEST, Math.min(1, areaW / groundW, areaH / groundH));
    show({ k, x: (areaW - groundW * k) / 2, y: Math.max(0, (areaH - groundH * k) / 2) }, true);
  };
  const zoomAtMiddle = (factor: number): void => { if (scroller) zoom(factor, scroller.clientWidth / 2, scroller.clientHeight / 2, true); };
  // The layout or the size of the area changed: the view that shows everything is computed again, a view of the user stays.
  useLayoutEffect(() => {
    if (!scroller || !ground) return;
    show(keptView);
    const watch = new ResizeObserver(() => show(keptView));
    watch.observe(scroller);
    watch.observe(ground);
    return () => watch.disconnect();
  }, [scroller, ground, map]);
  // The wheel, and a pinch on a trackpad (a wheel with the Control key), change the size around the pointer.
  useEffect(() => {
    if (!scroller || !ground) return;
    const wheel = (event: WheelEvent): void => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1, by = Math.max(-240, Math.min(240, event.deltaY * unit));
      const area = scroller.getBoundingClientRect();
      zoom(Math.exp(-by * (event.ctrlKey ? 0.01 : 0.0018)), event.clientX - area.left - scroller.clientLeft, event.clientY - area.top - scroller.clientTop);
    };
    scroller.addEventListener("wheel", wheel, { passive: false });
    return () => scroller.removeEventListener("wheel", wheel);
  }, [scroller, ground]);

  // A drag moves the picture. Two fingers move it and change its size. A click on the empty ground clears the selection.
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const hold = useRef<{ view: View; x: number; y: number; spread: number; moving: boolean } | null>(null);
  const draggedAt = useRef(-AFTER_DRAG_MS);
  /** The click that ends a drag is not a click. */
  const dragged = (): boolean => performance.now() - draggedAt.current < AFTER_DRAG_MS;
  /** The middle of the pointers that are down, and the distance between two of them. */
  const grip = (): { x: number; y: number; spread: number } => {
    const points = [...fingers.current.values()];
    return { x: mean(points.map((point) => point.x)), y: mean(points.map((point) => point.y)), spread: points.length > 1 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0 };
  };
  /** Start again from the pointers that are down at this time. */
  const take = (moving: boolean): void => {
    if (!fingers.current.size) { hold.current = null; scroller?.classList.remove("map-panning"); return; }
    hold.current = { view: view.current, ...grip(), moving };
    if (!moving || !scroller) return;
    scroller.classList.add("map-panning");
    for (const id of fingers.current.keys()) try { scroller.setPointerCapture(id); } catch { /* the pointer is gone */ }
  };
  const down = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if ((event.pointerType === "mouse" && event.button !== 0) || (!fingers.current.has(event.pointerId) && fingers.current.size >= 2)) return;
    fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    take(fingers.current.size > 1 || !!hold.current?.moving);
  };
  const up = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!fingers.current.delete(event.pointerId)) return;
    const moving = !!hold.current?.moving;
    if (moving) draggedAt.current = performance.now();
    take(moving);
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!fingers.current.has(event.pointerId)) return;
    // The button of the mouse went up outside the map.
    if (event.pointerType === "mouse" && event.buttons === 0) { up(event); return; }
    fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const from = hold.current, now = grip();
    if (!from || !scroller) return;
    if (!from.moving) {
      if (Math.hypot(now.x - from.x, now.y - from.y) < NOT_A_CLICK) return;
      take(true);
      return;
    }
    const area = scroller.getBoundingClientRect(), left = area.left + scroller.clientLeft, top = area.top + scroller.clientTop;
    const k = Math.max(SMALLEST, Math.min(LARGEST, from.view.k * (from.spread > 0 && now.spread > 0 ? now.spread / from.spread : 1)));
    // The point of the picture that was below the fingers stays below them.
    show({ k, x: now.x - left - (from.x - left - from.view.x) * (k / from.view.k), y: now.y - top - (from.y - top - from.view.y) * (k / from.view.k) });
  };
  const keys = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") zoomAtMiddle(STEP);
    else if (event.key === "-" || event.key === "_") zoomAtMiddle(1 / STEP);
    else if (event.key === "0") show(null, true);
    else return;
    event.preventDefault();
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
  const one = chosen.length === 1 ? chosen[0] : null;
  const facts = chosen.length === 1 ? factsOf(chosen[0], snapshot).filter((fact) => fact !== null && fact !== "") : [];

  const box = (thing: Thing): ReactNode => {
    const isSelected = selected.includes(thing.id), faded = !!lit && !lit.things.has(thing.id) && !isSelected;
    const classes = [
      "map-thing", `map-${thing.kind}`, thing.kind === "agent" ? `map-state-${thing.state}` : "", thing.helper ? "map-helper" : "", thing.ended ? "map-ended" : "",
      thing.stopped ? "map-stopped" : "", thing.alone ? "map-alone" : "", CHIPS.includes(thing.kind) ? "map-chip" : "",
      isSelected ? "map-selected" : "", faded ? "map-faded" : "", lit && over === thing.id ? "map-over" : "",
    ].filter(Boolean).join(" ");
    const icon = ICON[thing.kind];
    return (
      <div key={thing.id} data-thing={thing.id} className={classes} role="button" tabIndex={0} aria-pressed={isSelected} title={thing.above ? `${thing.above} ${thing.name}` : thing.name}
        style={{ left: thing.x, top: thing.y, width: thing.w, height: thing.h }}
        onClick={(event) => { event.stopPropagation(); if (!dragged()) toggle(thing.id); }}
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
  };

  return (
    <div className="view fill map">
      <div className="view-head">
        <h1>Map</h1>
        <span className="sub">The map shows what is there and what can talk to what. Each line on the map goes through the Demiurge, which records it. Select things on the map, then tell the Demiurge what to change.</span>
        <span className="grow" />
        <label className="check" title="The Demiurge asks a model for some of its own work. Examples: it reads what you say, it decides a request, and it checks untrusted data."><input type="checkbox" checked={showParts} onChange={(event) => keepShowParts(event.target.checked)} />Show the parts of the Demiurge that use a model</label>
        <label className="check"><input type="checkbox" checked={showStopped} onChange={(event) => setShowStopped(event.target.checked)} />Show stopped agents</label>
      </div>
      <div className="map-legend">
        {LEGEND.map(([kind, label]) => <span key={kind} className={`map-traffic-${kind}`}><i />{label}</span>)}
        <span><i className="map-legend-dashes" />Dashed line: read only</span>
      </div>
      {map.machines === 0
        ? <Empty title="No machine runs">Spawn an agent. Then the map shows the agent and what it uses.</Empty>
        : (
          <div className="map-area"><div className="map-scroll" ref={setScroller} tabIndex={0} role="group" aria-label="Map" onClick={() => { if (!dragged()) setSelected([]); }}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={keys}
            // The browser scrolls the area when a thing out of sight gets the focus. The view is the transform only.
            onScroll={(event) => { event.currentTarget.scrollLeft = 0; event.currentTarget.scrollTop = 0; }}>
            <div className="map-ground" ref={setGround}>
              <span className="map-ground-name">The Demiurge</span>
              <div className="map-canvas" style={{ width: map.width, height: map.height }}>
                {map.workcells.map((frame) => <div key={frame.id} className="map-workcell" title={`The workcell of ${map.byId.get(`agent:${frame.id}`)?.name ?? "an agent"}`} style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }} />)}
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
          </div>
          <div className="map-controls">
            <button type="button" className="button small icon-only" title="Zoom in" aria-label="Zoom in" onClick={() => zoomAtMiddle(STEP)}>+</button>
            <button type="button" className="button small icon-only" title="Zoom out" aria-label="Zoom out" onClick={() => zoomAtMiddle(1 / STEP)}>−</button>
            <button type="button" className="button small" title="Fit the map" aria-label="Fit the map" onClick={fitAll}>Fit</button>
            <button type="button" className="button small" title="Show the map as it was when the page opened" aria-label="Show the map as it was when the page opened" disabled={fitted} onClick={() => show(null, true)}>Start</button>
          </div></div>
        )}
      {chosen.length > 0 && (
        <form className="map-bar" onSubmit={(event) => { event.preventDefault(); send(); }}>
          <div className="map-bar-what"><span className="eyebrow">Selected</span><b>{words}</b>
            {one?.page && (
              <span className="map-bar-places">
                <button type="button" className="button small" title="Open its page. A double click on the map does the same." onClick={() => go(...one.page!)}>Open</button>
                {one.kind === "agent" && <button type="button" className="button small" title="Look through the files of this workcell" onClick={() => go("workcell", one.record, "files")}>Files</button>}
                {one.kind === "agent" && <button type="button" className="button small" title="Open a shell in this workcell, as its Unix user" onClick={() => go("workcell", one.record, "terminal")}>Terminal</button>}
              </span>
            )}
          </div>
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
