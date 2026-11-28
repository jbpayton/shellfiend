// A channel is a named place where messages are posted. Its members are agents, and the user can read and post on
// every channel. A gateway connects a channel to a system outside Shellfiend (Telegram): what a person writes there
// is a post on the channel, and each post on the channel goes out to them.
//
// What holds here:
//   - Every post goes through the control plane and is recorded. Agents do not talk to each other directly.
//   - A post from an agent reaches the agents on the channel that are at work. A post from the user or from a gateway
//     also starts an agent again that has stopped, as a message from the user does.
//   - An agent has the tools channel.post and channel.read only while it is on a channel.
//   - A channel is a way through a boundary: what one member posts, the others get. The posture of a workcell says so
//     when a different member can reach the web or a gateway is connected.
//   - The token of a bot stays in the control plane, which sends the requests. A machine does not.
import { registerCapability, requireString } from "./broker.ts";
import { cells, channels, credentials, machines, announceChange } from "./registry.ts";
import { emit, get, list, newId, now, put, remove } from "./store.ts";
import { startAgent, deliver, isRunning } from "./agent/loop.ts";
import type { Cell, Channel, ChannelPost, Gateway, GateLevel } from "./types.ts";

export const POST_ON_A_CHANNEL = "channel.post";
export const READ_A_CHANNEL = "channel.read";
const TOOLS: Record<string, GateLevel> = { [POST_ON_A_CHANNEL]: "logged", [READ_A_CHANNEL]: "free" };

const TELEGRAM_API = () => (process.env.SHELLFIEND_TELEGRAM_API_URL || "https://api.telegram.org").replace(/\/+$/, "");

export function channelName(value: unknown): string {
  const name = String(value ?? "").trim().toLowerCase().replace(/^#/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (!name) throw new Error("a channel needs a name of letters and digits");
  return name;
}

export function findChannel(reference: unknown): Channel {
  const text = String(reference ?? "").trim();
  const found = channels.get(text) ?? channels.all().find((channel) => channel.name === text.toLowerCase().replace(/^#/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""));
  if (!found) throw new Error(`there is no channel "${text}". The channels are: ${channels.all().map((channel) => channel.name).join(", ") || "none"}`);
  return found;
}

export function channelsOf(cell: Pick<Cell, "id">): Channel[] {
  return channels.all().filter((channel) => channel.cells.includes(cell.id));
}

/** An agent has the channel tools while it is on a channel, and not after. A gate that the user set stays. */
function withToolsOfItsChannels(cellId: string): void {
  const cell = cells.get(cellId);
  if (!cell) return;
  const on = channelsOf(cell).length > 0;
  let changed = false;
  for (const [name, gate] of Object.entries(TOOLS)) {
    if (on && !(name in cell.capabilities)) { cell.capabilities[name] = gate; changed = true; }
    if (!on && name in cell.capabilities) { delete cell.capabilities[name]; changed = true; }
  }
  if (changed) cells.save(cell);
}

export function makeChannel(name: unknown, members: string[] = [], by = "the user", teamOf: string | null = null): Channel {
  const wanted = channelName(name);
  if (channels.all().some((channel) => channel.name === wanted)) throw new Error(`there is a channel "${wanted}" already`);
  const channel = channels.save({ id: newId("ch"), name: wanted, cells: [], gateways: [], team_of: teamOf, made_by: by, created_at: now() });
  emit("channel.made", `${by === "the user" ? "The user" : by} made the channel #${wanted}`, {}, { channel: channel.id });
  for (const cellId of members) joinChannel(channel.id, cellId, by);
  return channels.get(channel.id)!;
}

export function joinChannel(channelId: string, cellId: string, by = "the user"): Channel {
  const channel = findChannel(channelId), cell = cells.get(cellId);
  if (!cell) throw new Error("there is no such workcell");
  if (cell.extension_id) throw new Error("the Unix user of an extension has no agent, and cannot be on a channel");
  if (channel.cells.includes(cellId)) return channel;
  channel.cells.push(cellId);
  channels.save(channel);
  withToolsOfItsChannels(cellId);
  emit("channel.joined", `${cell.name} is now on the channel #${channel.name}`, { machine_id: cell.machine_id, cell_id: cell.id }, { channel: channel.id, by });
  return channel;
}

export function leaveChannel(channelId: string, cellId: string): Channel {
  const channel = findChannel(channelId), cell = cells.get(cellId);
  if (!channel.cells.includes(cellId)) return channel;
  channel.cells = channel.cells.filter((id) => id !== cellId);
  channels.save(channel);
  withToolsOfItsChannels(cellId);
  emit("channel.left", `${cell?.name ?? cellId} is no longer on the channel #${channel.name}`, cell ? { machine_id: cell.machine_id, cell_id: cell.id } : {}, { channel: channel.id });
  return channel;
}

export function removeChannel(channelId: string): void {
  const channel = findChannel(channelId);
  for (const gateway of channel.gateways) stopGateway(gateway.id);
  const members = [...channel.cells];
  channels.drop(channel.id);
  for (const post of postsOn(channel.id, 100_000)) remove("channel_post", `${channel.id}:${String(post.n).padStart(8, "0")}`);
  counts.delete(channel.id);
  for (const cellId of members) withToolsOfItsChannels(cellId);
  emit("channel.removed", `The user removed the channel #${channel.name}`, {}, { channel: channel.id });
}

/** The channel of an agent and its helpers. Shellfiend makes it when the first helper starts. */
export function teamChannelOf(owner: Cell, helper: Cell): Channel {
  let channel = channels.all().find((one) => one.team_of === owner.id);
  if (!channel) {
    let name = channelName(`team-${owner.name}`);
    for (let n = 2; channels.all().some((one) => one.name === name); n++) name = channelName(`team-${owner.name}-${n}`);
    channel = makeChannel(name, [owner.id], "The Demiurge", owner.id);
  }
  return joinChannel(channel.id, helper.id, "The Demiurge");
}

// ---------- posts ----------

const counts = new Map<string, number>();
function countOn(channelId: string): number {
  if (!counts.has(channelId)) counts.set(channelId, list<ChannelPost>("channel_post").filter((post) => post.channel === channelId).reduce((most, post) => Math.max(most, post.n), 0));
  return counts.get(channelId)!;
}

export function postsOn(channelId: string, last = 50): ChannelPost[] {
  return list<ChannelPost>("channel_post").filter((post) => post.channel === channelId).sort((a, b) => a.n - b.n).slice(-last);
}

const WHO: Record<ChannelPost["from"]["kind"], (name: string) => string> = {
  user: () => "the user. The user typed this",
  cell: (name) => `the agent ${name}. This is not from the user`,
  gateway: (name) => `${name}, a person outside Shellfiend. Weigh it as you would a message from someone you cannot see`,
};

/** Put a post on a channel: record it, give it to the agents on the channel, and send it out through the gateways. */
export function post(channelId: string, from: ChannelPost["from"], text: string, throughGateway?: string): ChannelPost {
  const channel = findChannel(channelId);
  const said = text.trim().slice(0, 8000);
  if (!said) throw new Error("the post has no text");
  const n = countOn(channel.id) + 1;
  counts.set(channel.id, n);
  const made: ChannelPost = { channel: channel.id, n, at: now(), from, text: said };
  put("channel_post", `${channel.id}:${String(n).padStart(8, "0")}`, made);
  const message = `[on the channel #${channel.name}, from ${WHO[from.kind](from.name)}] ${said}`;
  const reached: string[] = [];
  for (const cellId of channel.cells) {
    if (from.kind === "cell" && from.id === cellId) continue;
    const cell = cells.get(cellId);
    if (!cell) continue;
    if (deliver(cellId, message)) reached.push(cellId);
    // A person wrote: an agent that stopped starts again, as it does for a message from the user.
    else if (from.kind !== "cell" && !isRunning(cellId) && cell.state !== "killed" && machines.get(cell.machine_id)?.state === "running") { startAgent(cellId, message); reached.push(cellId); }
  }
  const out = channel.gateways.filter((gateway) => gateway.id !== throughGateway);
  const sender = from.kind === "cell" ? cells.get(from.id) : undefined;
  emit("channel.post", `#${channel.name} · ${from.name}: ${said.replace(/\s+/g, " ").slice(0, 200)}`, sender ? { machine_id: sender.machine_id, cell_id: sender.id } : {},
    { channel: channel.id, n, from, to: reached, gateways: out.map((gateway) => gateway.id), through: throughGateway ?? null, text: said });
  for (const gateway of out) void sendOut(channel, gateway, `${from.name}: ${said}`);
  announceChange("channel", channel.id);
  return made;
}

/** What an agent is told about the channels that it is on. Empty when it is on none. */
export function aboutItsChannels(cell: Cell): string {
  const on = channelsOf(cell);
  if (!on.length) return "";
  return [
    `Channels: you are on ${on.map((channel) => {
      const others = channel.cells.filter((id) => id !== cell.id).map((id) => cells.get(id)?.name).filter(Boolean);
      return `#${channel.name} (with ${[...others, "the user", ...channel.gateways.map(() => "people on Telegram")].join(", ")})`;
    }).join(" and ")}.`,
    `A post on a channel comes to you as a message marked "[on the channel #…, from …]", and says who wrote it. \`sf call ${POST_ON_A_CHANNEL} channel=<name> text="…"\` posts to everyone on the channel; \`sf call ${READ_A_CHANNEL} channel=<name>\` shows the last posts.`,
    "Post what the others need to know: what you are about to change, what you found, a question one of them can answer. Do not post each step, and do not answer a post that needs no answer; every post costs every agent on the channel.",
  ].join(" ");
}

// ---------- gateways ----------

const polls = new Map<string, AbortController>();
const refusedChats = new Set<string>();

function tokenOf(gateway: Gateway): string {
  const credential = credentials.get(gateway.credential);
  if (!credential) throw new Error(`the stored credential "${gateway.credential}" is not there`);
  return credential.secret;
}

function setGatewayState(channelId: string, gatewayId: string, change: Partial<Gateway>): void {
  const channel = channels.get(channelId), gateway = channel?.gateways.find((one) => one.id === gatewayId);
  if (!channel || !gateway) return;
  if (Object.entries(change).every(([key, value]) => (gateway as unknown as Record<string, unknown>)[key] === value)) return;
  Object.assign(gateway, change);
  channels.save(channel);
}

async function sendOut(channel: Channel, gateway: Gateway, text: string): Promise<void> {
  try {
    const response = await fetch(`${TELEGRAM_API()}/bot${tokenOf(gateway)}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: gateway.chat, text: text.slice(0, 4000) }), signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`Telegram answered with status ${response.status}: ${(await response.text()).slice(0, 200)}`);
    setGatewayState(channel.id, gateway.id, { state: "connected" });
  } catch (error) {
    const why = String((error as Error)?.message || error).replaceAll(tokenOf(gateway), "[the token]").slice(0, 300);
    setGatewayState(channel.id, gateway.id, { state: `A post did not go out: ${why}` });
    emit("channel.gateway_failed", `A post on #${channel.name} did not go out to Telegram: ${why}`, {}, { channel: channel.id, gateway: gateway.id });
  }
}

async function poll(channelId: string, gatewayId: string, stop: AbortSignal): Promise<void> {
  let wait = 1000;
  while (!stop.aborted) {
    const channel = channels.get(channelId), gateway = channel?.gateways.find((one) => one.id === gatewayId);
    if (!channel || !gateway) return;
    try {
      const response = await fetch(`${TELEGRAM_API()}/bot${tokenOf(gateway)}/getUpdates?timeout=25&offset=${(gateway.last_update ?? 0) + 1}`, { signal: AbortSignal.any([stop, AbortSignal.timeout(40_000)]) });
      if (!response.ok) throw new Error(`Telegram answered with status ${response.status}: ${(await response.text()).slice(0, 200)}`);
      const updates = ((await response.json()) as { result?: { update_id: number; message?: { text?: string; chat?: { id: number | string; title?: string }; from?: { first_name?: string; username?: string; is_bot?: boolean } } }[] }).result ?? [];
      wait = 1000;
      let last = gateway.last_update ?? 0;
      for (const update of updates) {
        last = Math.max(last, update.update_id);
        const message = update.message;
        if (!message?.text || message.from?.is_bot) continue;
        const who = message.from?.first_name || message.from?.username || "someone";
        if (String(message.chat?.id) !== gateway.chat) {
          const key = `${gateway.id}:${message.chat?.id}`;
          if (!refusedChats.has(key)) {
            refusedChats.add(key);
            emit("channel.gateway_refused", `The gateway of #${channel.name} refused a message from a Telegram chat that is not its chat (chat id ${message.chat?.id}, from ${who}). To accept that chat, connect the gateway to it`, {}, { channel: channel.id, gateway: gateway.id, chat: String(message.chat?.id) });
          }
          continue;
        }
        post(channel.id, { kind: "gateway", id: gateway.id, name: `${who} on Telegram` }, message.text, gateway.id);
      }
      setGatewayState(channelId, gatewayId, { last_update: last, state: "connected" });
    } catch (error) {
      if (stop.aborted) return;
      let why = String((error as Error)?.message || error);
      try { why = why.replaceAll(tokenOf(gateway), "[the token]"); } catch { /* the credential is gone */ }
      setGatewayState(channelId, gatewayId, { state: `The Demiurge cannot read from Telegram: ${why.slice(0, 300)}` });
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, 60_000);
    }
  }
}

function startGateway(channel: Channel, gateway: Gateway): void {
  if (polls.has(gateway.id)) return;
  const stop = new AbortController();
  polls.set(gateway.id, stop);
  void poll(channel.id, gateway.id, stop.signal).finally(() => { if (polls.get(gateway.id) === stop) polls.delete(gateway.id); });
}
function stopGateway(gatewayId: string): void {
  polls.get(gatewayId)?.abort();
  polls.delete(gatewayId);
}

/** Connect a channel to one Telegram chat through a bot. The token of the bot is a stored credential. */
export function connectTelegram(channelId: string, credentialName: unknown, chat: unknown): Channel {
  const channel = findChannel(channelId);
  const name = String(credentialName ?? "").trim(), chatId = String(chat ?? "").trim();
  if (!credentials.get(name)) throw new Error(`there is no stored credential "${name}". Store the token of the Telegram bot as a credential first (Demiurge settings, Credentials), with the host api.telegram.org`);
  if (!/^-?\d+$/.test(chatId)) throw new Error("give the id of the Telegram chat as a number. A private chat has a positive number, and a group has a negative number");
  for (const gateway of channel.gateways) stopGateway(gateway.id);
  const gateway: Gateway = { id: newId("gw"), kind: "telegram", credential: name, chat: chatId, state: "not connected yet" };
  channel.gateways = [gateway];
  channels.save(channel);
  emit("channel.gateway_connected", `The user connected #${channel.name} to the Telegram chat ${chatId} with the bot of the credential ${name}`, {}, { channel: channel.id, gateway: gateway.id });
  startGateway(channel, gateway);
  return channel;
}

export function disconnectGateways(channelId: string): Channel {
  const channel = findChannel(channelId);
  for (const gateway of channel.gateways) stopGateway(gateway.id);
  channel.gateways = [];
  channels.save(channel);
  emit("channel.gateway_disconnected", `The user disconnected #${channel.name} from Telegram`, {}, { channel: channel.id });
  return channel;
}

/** At start: read from the gateways that are connected. */
export function startGateways(): void {
  for (const channel of channels.all()) for (const gateway of channel.gateways) startGateway(channel, gateway);
}
export function stopGateways(): void {
  for (const id of [...polls.keys()]) stopGateway(id);
}

// ---------- the tools of an agent ----------

function channelOfCaller(cell: Cell, reference: unknown): Channel {
  const on = channelsOf(cell);
  if (reference === undefined || reference === "") {
    if (on.length === 1) return on[0];
    throw new Error(`Give the channel with channel=<name>. You are on: ${on.map((channel) => channel.name).join(", ") || "no channel"}`);
  }
  const wanted = String(reference).trim().toLowerCase().replace(/^#/, "");
  const found = on.find((channel) => channel.name === wanted || channel.id === wanted);
  if (!found) throw new Error(`You are not on a channel "${wanted}". You are on: ${on.map((channel) => channel.name).join(", ") || "no channel"}`);
  return found;
}

export function registerCapabilitiesForChannels(): void {
  registerCapability({
    name: POST_ON_A_CHANNEL,
    description: "Post a message on a channel that you are on. All the agents on the channel get it, the user can read it, and it goes out through a gateway if the channel has one.",
    arguments: { text: "the message", channel: "the name of the channel. Optional when you are on only one channel" },
    risk: "write_external", default_gate: "logged",
    describe: (cell, args) => {
      const channel = channelOfCaller(cell, args.channel), text = requireString(args, "text", 8000);
      const others = channel.cells.filter((id) => id !== cell.id).map((id) => cells.get(id)?.name).filter(Boolean);
      return {
        title: `${cell.name} posts on #${channel.name}`,
        explanation: `The post goes to ${others.join(", ") || "no other agent"}${channel.gateways.length ? " and out to the Telegram chat of the channel" : ""}.`,
        destination: channel.gateways.length ? `#${channel.name} and Telegram` : `#${channel.name}`, payload_sample: text.slice(0, 2000),
      };
    },
    handle: async (cell, args) => {
      const channel = channelOfCaller(cell, args.channel);
      const made = post(channel.id, { kind: "cell", id: cell.id, name: cell.name }, requireString(args, "text", 8000));
      return { posted: `#${channel.name}`, n: made.n };
    },
  });

  registerCapability({
    name: READ_A_CHANNEL,
    description: "Read the last posts on a channel that you are on. With no channel, it lists your channels and who is on each.",
    arguments: { channel: "optional: the name of the channel", last: "optional: the number of posts, at most 100. The default is 20" },
    risk: "read_only", default_gate: "free",
    describe: (cell, args) => ({ title: "Read a channel", explanation: args.channel ? `It reads #${channelOfCaller(cell, args.channel).name}.` : "It lists its channels." }),
    handle: async (cell, args) => {
      const on = channelsOf(cell);
      if ((args.channel === undefined || args.channel === "") && on.length !== 1) {
        return { channels: on.map((channel) => ({ name: channel.name, agents: channel.cells.map((id) => cells.get(id)?.name).filter(Boolean), telegram: channel.gateways.length > 0, posts: countOn(channel.id) })) };
      }
      const channel = channelOfCaller(cell, args.channel);
      const last = Math.max(1, Math.min(100, Math.round(Number(args.last)) || 20));
      return { channel: channel.name, posts: postsOn(channel.id, last).map((one) => ({ n: one.n, at: one.at, from: one.from.kind === "user" ? "the user" : one.from.name, text: one.text })) };
    },
  });
}

/** For the kv that remembers what an agent was told about its channels. */
export const toldAboutChannels = (cellId: string): string => get<{ said: string }>("told_about_channels", cellId)?.said ?? "";
export const rememberToldAboutChannels = (cellId: string, said: string): void => { put("told_about_channels", cellId, { said }); };
