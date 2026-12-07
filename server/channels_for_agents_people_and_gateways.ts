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
import { randomBytes, randomInt } from "node:crypto";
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
  if (!cell) throw new Error("there is no such agent");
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

const WHO: Record<ChannelPost["from"]["kind"], (name: string, from: ChannelPost["from"]) => string> = {
  user: () => "the user. The user typed this",
  cell: (name) => `the agent ${name}. This is not from the user`,
  gateway: (name, from) => from.counts_as_the_user
    ? `${name}, a person outside Shellfiend. Weigh it as you would a message from someone you cannot see`
    : `${name}, a person in the Telegram chat who is not the user. Weigh it as you would a message from someone you cannot see`,
  demiurge: () => "the Demiurge, the control plane of Shellfiend, which answers the user on this channel. The user did not type this",
};

/** The Demiurge listens on a channel: what a person posts there goes to it. Set by the module that answers. */
let forTheDemiurge: ((channel: Channel, post: ChannelPost) => void) | null = null;
export const onAPostForTheDemiurge = (listener: typeof forTheDemiurge): void => { forTheDemiurge = listener; };
export function setDemiurgeOnChannel(channelId: string, on: boolean): Channel {
  const channel = findChannel(channelId);
  channel.demiurge = on;
  channels.save(channel);
  emit("channel.demiurge", on ? `The Demiurge listens on the channel #${channel.name}` : `The Demiurge does not listen on the channel #${channel.name} now`, {}, { channel: channel.id, on });
  announceChange("channel", channel.id);
  return channel;
}

/**
 * Put a post on a channel: record it, give it to the agents on the channel, and send it out through the gateways.
 * With `forPeopleOnly` the agents on the channel do not get it.
 */
export function post(channelId: string, from: ChannelPost["from"], text: string, throughGateway?: string, forPeopleOnly = false): ChannelPost {
  const channel = findChannel(channelId);
  const said = text.trim().slice(0, 8000);
  if (!said) throw new Error("the post has no text");
  const n = countOn(channel.id) + 1;
  counts.set(channel.id, n);
  const made: ChannelPost = { channel: channel.id, n, at: now(), from, text: said };
  put("channel_post", `${channel.id}:${String(n).padStart(8, "0")}`, made);
  const message = `[on the channel #${channel.name}, from ${WHO[from.kind](from.name, from)}] ${said}`;
  // The user wrote it: in the cockpit, or from Telegram as the person who connected the chat.
  const fromTheUser = from.kind === "user" || (from.kind === "gateway" && !!from.counts_as_the_user);
  const reached: string[] = [];
  for (const cellId of forPeopleOnly ? [] : channel.cells) {
    if (from.kind === "cell" && from.id === cellId) continue;
    const cell = cells.get(cellId);
    if (!cell) continue;
    if (deliver(cellId, message)) reached.push(cellId);
    // A person wrote: an agent that stopped starts again, as it does for a message from the user.
    else if (fromTheUser && !isRunning(cellId) && cell.state !== "killed" && machines.get(cell.machine_id)?.state === "running") { startAgent(cellId, message); reached.push(cellId); }
  }
  const out = channel.gateways.filter((gateway) => gateway.id !== throughGateway);
  const sender = from.kind === "cell" ? cells.get(from.id) : undefined;
  emit("channel.post", `#${channel.name} · ${from.name}: ${said.replace(/\s+/g, " ").slice(0, 200)}`, sender ? { machine_id: sender.machine_id, cell_id: sender.id } : {},
    { channel: channel.id, n, from, to: reached, gateways: out.map((gateway) => gateway.id), through: throughGateway ?? null, text: said });
  for (const gateway of out) void sendOut(channel, gateway, `${from.name}: ${said}`);
  announceChange("channel", channel.id);
  if (channel.demiurge && fromTheUser) forTheDemiurge?.(channel, made);
  return made;
}

/** What an agent is told about the channels that it is on. Empty when it is on none. */
/** Which channels an agent is on, and with whom. When only this changes, the agent gets only this line again. */
export function whoIsOnItsChannels(cell: Cell): string {
  const on = channelsOf(cell);
  if (!on.length) return "";
  return `Channels: you are on ${on.map((channel) => {
    const others = channel.cells.filter((id) => id !== cell.id).map((id) => cells.get(id)?.name).filter(Boolean);
    return `#${channel.name} (with ${[...others, "the user", ...channel.gateways.map(() => "people on Telegram")].join(", ")})`;
  }).join(" and ")}.`;
}

export function aboutItsChannels(cell: Cell): string {
  if (!channelsOf(cell).length) return "";
  return [
    whoIsOnItsChannels(cell),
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

/**
 * Does the person who wrote in the chat count as the user? A private chat (its id is a positive number) has one
 * person, and that person connected it. In a group (a negative number) only the person who sent the code of the
 * sign-up counts, so that a different member of the group cannot give work to the Demiurge.
 */
function countsAsTheUser(gateway: Gateway, from: number | string | undefined): boolean {
  if (!gateway.chat.startsWith("-")) return true;
  return !!gateway.owner && from !== undefined && String(from) === gateway.owner.id;
}

const toldThatTheyAreNotTheUser = new Set<string>();
/** One time for each person: the record says it, and the chat is told, so that nobody waits for an answer that does not come. */
function tellThatThisPersonIsNotTheUser(channel: Channel, gateway: Gateway, id: string, who: string): void {
  const key = `${gateway.id}:${id}`;
  if (toldThatTheyAreNotTheUser.has(key)) return;
  toldThatTheyAreNotTheUser.add(key);
  const why = gateway.owner
    ? `Only ${gateway.owner.name}, who connected this chat, counts as the user`
    : "This group was connected with its id and with no code, so no person in it counts as the user";
  emit("channel.gateway_not_the_user", `${who} wrote in the Telegram chat of #${channel.name}. ${why}. The post is on the channel for the agents; it starts no agent, and the Demiurge does not answer it`, {}, { channel: channel.id, gateway: gateway.id });
  if (!channel.demiurge) return;
  void sendOut(channel, gateway, gateway.owner
    ? `${who}: the Demiurge answers only ${gateway.owner.name}, who connected this chat. The agents on the channel see what you write.`
    : "The Demiurge answers nobody in this chat, because the chat was connected with its id and with no code. To change that, disconnect the chat in Shellfiend and connect it again with a code.");
}

async function poll(channelId: string, gatewayId: string, stop: AbortSignal): Promise<void> {
  let wait = 1000;
  while (!stop.aborted) {
    const channel = channels.get(channelId), gateway = channel?.gateways.find((one) => one.id === gatewayId);
    if (!channel || !gateway) return;
    try {
      const response = await fetch(`${TELEGRAM_API()}/bot${tokenOf(gateway)}/getUpdates?timeout=25&offset=${(gateway.last_update ?? 0) + 1}`, { signal: AbortSignal.any([stop, AbortSignal.timeout(40_000)]) });
      if (!response.ok) throw new Error(`Telegram answered with status ${response.status}: ${(await response.text()).slice(0, 200)}`);
      const updates = ((await response.json()) as { result?: { update_id: number; message?: { text?: string; chat?: { id: number | string; title?: string }; from?: { id?: number | string; first_name?: string; username?: string; is_bot?: boolean } } }[] }).result ?? [];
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
        const counts = countsAsTheUser(gateway, message.from?.id);
        post(channel.id, { kind: "gateway", id: gateway.id, name: `${who} on Telegram`, ...(counts ? { counts_as_the_user: true } : {}) }, message.text, gateway.id);
        if (!counts) tellThatThisPersonIsNotTheUser(channel, gateway, String(message.from?.id ?? who), who);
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
export function connectTelegram(channelId: string, credentialName: unknown, chat: unknown, afterUpdate?: number, owner?: Gateway["owner"]): Channel {
  const channel = findChannel(channelId);
  const name = String(credentialName ?? "").trim(), chatId = String(chat ?? "").trim();
  if (!credentials.get(name)) throw new Error(`there is no stored credential "${name}". Store the token of the Telegram bot as a credential first (Demiurge settings, Credentials), with the host api.telegram.org`);
  if (!/^-?\d+$/.test(chatId)) throw new Error("give the id of the Telegram chat as a number. A private chat has a positive number, and a group has a negative number");
  for (const gateway of channel.gateways) stopGateway(gateway.id);
  stopSignUp(channel.id);
  delete channel.telegram_sign_up;
  const gateway: Gateway = { id: newId("gw"), kind: "telegram", credential: name, chat: chatId, state: "not connected yet", ...(afterUpdate ? { last_update: afterUpdate } : {}), ...(owner ? { owner } : {}) };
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

// ---------- connecting a Telegram chat with a code ----------
//
// The user does not type the id of a chat. The Demiurge makes a code, and the cockpit shows a link to the bot that
// carries the code (as a code to scan with a phone). The chat that sends the code becomes the chat of the channel.
// The code is good one time and for ten minutes, and five wrong codes end the sign-up.

const signUps = new Map<string, AbortController>();
/** Letters and digits that a person does not mix up: no 0, O, 1 or I. */
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MINUTES_FOR_A_SIGN_UP = 10;
const WRONG_CODES_THAT_END_A_SIGN_UP = 5;

function stopSignUp(channelId: string): void {
  signUps.get(channelId)?.abort();
  signUps.delete(channelId);
}

async function askTelegram(token: string, method: string, body?: object, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(`${TELEGRAM_API()}/bot${token}/${method}`, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(20_000) }
    : { signal: signal ?? AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Telegram answered with status ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return ((await response.json()) as { result?: unknown }).result;
}

/** Start to connect a channel to a Telegram chat: make the code and wait for the chat that sends it. */
export async function startTelegramSignUp(channelId: string, credentialName: unknown): Promise<Channel> {
  const channel = findChannel(channelId);
  const name = String(credentialName ?? "").trim();
  const credential = credentials.get(name);
  if (!credential) throw new Error(`there is no stored credential "${name}". Store the token of the Telegram bot as a credential first (Demiurge settings, Credentials), with the host api.telegram.org`);
  if (channel.gateways.length) throw new Error(`#${channel.name} is connected to a Telegram chat. Disconnect it first`);
  const other = channels.all().find((one) => one.id !== channel.id && (one.gateways.some((gateway) => gateway.credential === name) || one.telegram_sign_up?.credential === name));
  if (other) throw new Error(`the bot of the credential ${name} is in use on #${other.name}. One bot serves one channel: use a different bot for #${channel.name}`);
  let bot: string;
  try {
    bot = String(((await askTelegram(credential.secret, "getMe")) as { username?: string } | undefined)?.username ?? "");
  } catch (error) {
    throw new Error(`Telegram did not accept the token of the credential ${name}: ${String((error as Error)?.message || error).replaceAll(credential.secret, "[the token]").slice(0, 200)}`);
  }
  if (!bot) throw new Error(`Telegram did not give the name of the bot of the credential ${name}`);
  stopSignUp(channel.id);
  const code = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");
  channel.telegram_sign_up = { credential: name, bot, code, link: `https://t.me/${bot}?start=${code}`, expires_at: new Date(Date.now() + MINUTES_FOR_A_SIGN_UP * 60_000).toISOString(), wrong: 0 };
  channels.save(channel);
  emit("channel.telegram_sign_up_started", `The user started to connect #${channel.name} to Telegram with the bot @${bot}. The chat that sends the code in the next ${MINUTES_FOR_A_SIGN_UP} minutes becomes the chat of the channel`, {}, { channel: channel.id });
  const stop = new AbortController();
  signUps.set(channel.id, stop);
  void waitForTheCode(channel.id, stop.signal).finally(() => { if (signUps.get(channel.id) === stop) signUps.delete(channel.id); });
  return channel;
}

/**
 * The short way: the user gives the token of a bot on the page of the channel. Telegram must accept the token. Then it
 * is stored as a credential with the name of the bot, and the sign-up with a code starts.
 */
export async function startTelegramSignUpWithAToken(channelId: string, tokenGiven: unknown): Promise<Channel> {
  const channel = findChannel(channelId);
  const token = String(tokenGiven ?? "").trim();
  if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error("this is not the token of a Telegram bot. BotFather gives a token that has digits, a colon, and then letters and digits");
  let bot: string;
  try {
    bot = String(((await askTelegram(token, "getMe")) as { username?: string } | undefined)?.username ?? "");
  } catch (error) {
    throw new Error(`Telegram did not accept the token: ${String((error as Error)?.message || error).replaceAll(token, "[the token]").slice(0, 200)}`);
  }
  if (!bot) throw new Error("Telegram did not give the name of the bot of this token");
  const name = `telegram_${bot.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`.slice(0, 31);
  const before = credentials.all().find((one) => one.secret === token) ?? credentials.get(name);
  if (!before || before.secret !== token) {
    credentials.save({
      name: before?.name ?? name, description: before?.description || `The token of the Telegram bot @${bot}`, hosts: ["api.telegram.org"], secret: token,
      placeholder: before?.placeholder ?? `sf-placeholder-${name}-${randomBytes(6).toString("hex")}`, gates: before?.gates ?? { read: "logged", write: "approval" }, rules: before?.rules ?? [], created_at: before?.created_at ?? now(),
    });
    emit("credential.saved", `The user ${before ? "changed" : "stored"} the credential ${before?.name ?? name} for api.telegram.org: the token of the Telegram bot @${bot}`, {}, { name: before?.name ?? name, hosts: ["api.telegram.org"] });
  }
  return startTelegramSignUp(channel.id, before?.name ?? name);
}

function endSignUp(channelId: string, why: string): void {
  const channel = channels.get(channelId);
  if (!channel?.telegram_sign_up) return;
  delete channel.telegram_sign_up;
  channels.save(channel);
  emit("channel.telegram_sign_up_ended", `No Telegram chat was connected to #${channel.name}: ${why}`, {}, { channel: channel.id });
}

export function cancelTelegramSignUp(channelId: string): Channel {
  const channel = findChannel(channelId);
  stopSignUp(channel.id);
  endSignUp(channel.id, "the user stopped the sign-up");
  return channels.get(channel.id) ?? channel;
}

async function waitForTheCode(channelId: string, stop: AbortSignal): Promise<void> {
  let offset = 0, wait = 1000;
  const told = new Set<string>();
  while (!stop.aborted) {
    const channel = channels.get(channelId), signUp = channel?.telegram_sign_up;
    if (!channel || !signUp) return;
    const left = Date.parse(signUp.expires_at) - Date.now();
    if (left <= 0) return endSignUp(channelId, `no chat sent the code in ${MINUTES_FOR_A_SIGN_UP} minutes`);
    let token = "";
    try {
      token = credentials.get(signUp.credential)?.secret ?? "";
      if (!token) return endSignUp(channelId, `the credential ${signUp.credential} is gone`);
      const seconds = Math.max(1, Math.min(25, Math.floor(left / 1000)));
      const updates = ((await askTelegram(token, `getUpdates?timeout=${seconds}&offset=${offset}`, undefined, AbortSignal.any([stop, AbortSignal.timeout((seconds + 15) * 1000)]))) ?? []) as
        { update_id: number; message?: { text?: string; chat?: { id: number | string; type?: string; title?: string }; from?: { id?: number | string; first_name?: string; username?: string; is_bot?: boolean } } }[];
      wait = 1000;
      for (const update of updates) {
        offset = Math.max(offset, update.update_id + 1);
        const message = update.message, chat = message?.chat?.id;
        if (!message?.text || chat === undefined || message.from?.is_bot) continue;
        const text = message.text.trim(), start = /^\/start(?:@\w+)?(?:\s+(\S+))?$/.exec(text);
        const given = (start ? start[1] ?? "" : /^[A-Za-z0-9]{8}$/.test(text) ? text : "").toUpperCase();
        if (!given) {
          // Some Telegram programs do not send the code with the link. Then the person types it.
          if (start && !told.has(String(chat))) { told.add(String(chat)); await askTelegram(token, "sendMessage", { chat_id: String(chat), text: "Send the code that Shellfiend shows." }).catch(() => {}); }
          continue;
        }
        if (given !== signUp.code) {
          signUp.wrong += 1;
          channels.save(channel);
          if (signUp.wrong >= WRONG_CODES_THAT_END_A_SIGN_UP) return endSignUp(channelId, `${WRONG_CODES_THAT_END_A_SIGN_UP} wrong codes came in. Start again to get a new code`);
          continue;
        }
        const who = message.from?.first_name || message.from?.username || "someone";
        const where = message.chat?.type && message.chat.type !== "private" ? `the group ${message.chat.title ?? ""}`.trim() : `the private chat with ${who}`;
        signUps.delete(channelId);
        const inAGroup = String(chat).startsWith("-");
        connectTelegram(channelId, signUp.credential, chat, update.update_id, message.from?.id !== undefined ? { id: String(message.from.id), name: who } : undefined);
        emit("channel.telegram_sign_up_done", `${who} sent the code from Telegram. ${where[0].toUpperCase()}${where.slice(1)} (chat id ${chat}) is now the chat of #${channel.name}${inAGroup ? `. From that group, only ${who} counts as the user` : ""}`, {}, { channel: channel.id, chat: String(chat) });
        await askTelegram(token, "sendMessage", { chat_id: String(chat), text: `This chat is now connected to the channel #${channel.name} of Shellfiend.` }).catch(() => {});
        return;
      }
    } catch (error) {
      if (stop.aborted) return;
      emit("channel.gateway_failed", `The Demiurge cannot read from Telegram for the sign-up of #${channel.name}: ${String((error as Error)?.message || error).replaceAll(token || "\u0000", "[the token]").slice(0, 300)}`, {}, { channel: channel.id });
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, 30_000);
    }
  }
}

/** At start: read from the gateways that are connected. A sign-up does not continue after a restart. */
export function startGateways(): void {
  for (const channel of channels.all()) if (channel.telegram_sign_up) endSignUp(channel.id, "the Demiurge started again. Start again to get a new code");
  for (const channel of channels.all()) for (const gateway of channel.gateways) startGateway(channel, gateway);
}
export function stopGateways(): void {
  for (const id of [...signUps.keys()]) stopSignUp(id);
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
    // A post stays in Shellfiend unless the channel has a gateway. With no channel named: can a post of this agent go out.
    sends_data_out: (cell, args) => args.channel === undefined && args.text === undefined
      ? channels.all().some((one) => one.cells.includes(cell.id) && one.gateways.length > 0)
      : channelOfCaller(cell, args.channel).gateways.length > 0,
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
