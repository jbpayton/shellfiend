// A channel is a named place where agents, the user and a gateway post messages. Telegram is a stand-in server here,
// and the model is a stand-in that answers each agent from a script of its own.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, removeCell, forkCell, defaultCapabilities, machineOf } = await import("../server/machines.ts");
const { planSpawn } = await import("../server/spawn.ts");
const { standing, saveStanding, whoDecides, whereItWasSet } = await import("../server/deciders.ts");
const { machines, cells, models, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { registerCapabilitiesForStandingUpWorkcells, standingUpSummary } = await import("../server/workcells_standing_up_workcells.ts");
const { registerCapabilityForAskingTheUser } = await import("../server/a_workcell_asks_for_the_user.ts");
const { startAgent, isRunning, kill } = await import("../server/agent/loop.ts");
const { applySignal, describeSignal, loosens } = await import("../server/signals.ts");
const { goalAsADecidingAgentReadsIt } = await import("../server/clearance.ts");
const { eventsFor, transcriptFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { registerCapabilitiesForChannels, postsOn, findChannel, stopGateways, channelsOf } = await import("../server/channels_for_agents_people_and_gateways.ts");
const { channels, credentials } = await import("../server/registry.ts");
const { posture } = await import("../server/policy.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
type Machine = import("../server/types.ts").Machine;
type Cell = import("../server/types.ts").Cell;

type Step = { bash?: string; timeout_seconds?: number; finish?: string };
/** A script for every workcell whose goal contains the marker. A workcell with no script finishes at once. */
const scripts = new Map<string, { steps: Step[]; asked: number }>();
let server: Server;
let repo = "";
let machine: Machine;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

before(async () => {
  ensureDefaults();
  // The test instance keeps its records between runs, and a new workcell is never given a name another record has:
  // clear out the workcells of machines that are gone, so the names below are free.
  for (const cell of cells.all()) if (machines.get(cell.machine_id)?.state !== "running") cells.drop(cell.id);
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const messages: { role: string; content: string }[] = JSON.parse(Buffer.concat(chunks).toString()).messages;
      const goal = messages[1]?.content ?? "";
      const script = [...scripts.entries()].find(([marker]) => goal.includes(marker))?.[1];
      const step: Step = script?.steps[script.asked++] ?? { finish: "Done." };
      const call = step.bash !== undefined ? { name: "bash", arguments: { command: step.bash, ...(step.timeout_seconds ? { timeout_seconds: step.timeout_seconds } : {}) } }
        : { name: "finish", arguments: { summary: step.finish ?? "Done." } };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: [{ id: `call_${Math.random().toString(36).slice(2)}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  models.save({ id: "scripted", provider: "openai_compatible", base_url: `http://127.0.0.1:${port}/v1`, model: "scripted", key_credential: "", context_tokens: 65536, extra_body: {} });

  repo = mkdtempSync(join(tmpdir(), "sf-test-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "pricing.py"), "def total(prices):\n    return sum(prices)\n");
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]);
  registerBuiltInCapabilities();
  registerCapabilitiesForStandingUpWorkcells();
  registerCapabilityForAskingTheUser();
  registerCapabilitiesForChannels();
  for (const channel of channels.all()) channels.drop(channel.id);
  await startTelegram();
  await startChannel();
  machine = await createMachine({ name: "channels-test", network: { profile: "none" } });
});

after(async () => {
  for (const cell of cells.all()) if (isRunning(cell.id)) await kill(cell.id, "the test ended").catch(() => {});
  models.drop("scripted");
  stopGateways();
  telegram.close();
  credentials.drop("telegram-bot");
  server.close();
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  if (repo) rmSync(repo, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});


async function agent(name: string, marker: string, steps: Step[]): Promise<Cell> {
  scripts.set(marker, { steps, asked: 0 });
  return createCell({ machine_id: machine.id, name, goal: `${marker}: do the work.`, model: "scripted", limits: { max_minutes: 5 } });
}
const untilEnded = async (cell: Cell) => { while (isRunning(cell.id)) await sleep(200); return cells.get(cell.id)!; };
const toolResults = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "tool").map((m) => String(m.content));
const userMessages = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "user").map((m) => String(m.content));
const until = async (what: () => boolean, seconds: number, waitingFor: string) => {
  for (const began = Date.now(); !what();) { if (Date.now() - began > seconds * 1000) throw new Error(`timed out waiting for ${waitingFor}`); await sleep(200); }
};

// A stand-in for the Telegram Bot API: it gives out the updates that a test queued, and records what was sent.
let telegram: Server;
const updates: object[] = [];
const sent: { chat_id: string; text: string }[] = [];
const TOKEN = "123456:stand-in-token-for-the-test";
async function startTelegram(): Promise<void> {
  telegram = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://stand-in");
      response.setHeader("Content-Type", "application/json");
      if (!url.pathname.startsWith(`/bot${TOKEN}/`)) { response.writeHead(401); response.end('{"ok":false,"description":"Unauthorized"}'); return; }
      if (url.pathname.endsWith("/sendMessage")) { sent.push(JSON.parse(Buffer.concat(chunks).toString())); response.end('{"ok":true}'); return; }
      const offset = Number(url.searchParams.get("offset") || 0);
      const answer = () => response.end(JSON.stringify({ ok: true, result: updates.filter((update) => (update as { update_id: number }).update_id >= offset) }));
      if (updates.some((update) => (update as { update_id: number }).update_id >= offset)) answer(); else setTimeout(answer, 300);
    });
  });
  await new Promise<void>((resolve) => telegram.listen(0, "127.0.0.1", resolve));
  process.env.SHELLFIEND_TELEGRAM_API_URL = `http://127.0.0.1:${(telegram.address() as { port: number }).port}`;
  credentials.save({ name: "telegram-bot", description: "the bot of the test", hosts: ["api.telegram.org"], secret: TOKEN, placeholder: "sf_placeholder_telegram_bot_test", gates: { read: "logged", write: "logged" }, rules: [], created_at: new Date().toISOString() });
}

test("agents on a channel get what the others post; an agent that is not on it has no channel tool; a post from the user starts an agent again", { timeout: 180_000 }, async () => {
  const listener = await agent("room-listener", "LISTENER", [{ bash: "sleep 6" }, { bash: "sf call channel.read" }, { finish: "Heard the room." }, { finish: "Answered the user." }]);
  const speaker = await agent("room-speaker", "SPEAKER", [{ bash: 'sleep 2; sf call channel.post text="I change parser.py now"' }, { finish: "Said it." }]);
  const outsider = await agent("room-outsider", "OUTSIDER", [{ bash: 'sf call channel.post channel=room text="let me in"' }, { finish: "Could not." }]);
  assert.ok(!("channel.post" in listener.capabilities), "no channel tool before it is on a channel");
  assert.match(describeSignal({ type: "make_channel", name: "Room", cells: ["room-listener", "room-speaker"] }), /^Make the channel #room and put room-listener, room-speaker on it/);
  assert.equal(loosens({ type: "make_channel", name: "Room", cells: ["room-listener", "room-speaker"] }), true, "a channel lets data go from one workcell to a different one");
  await applySignal({ type: "make_channel", name: "Room", cells: ["room-listener", "room-speaker"] });
  const room = findChannel("room");
  assert.deepEqual(room.cells, [listener.id, speaker.id]);
  assert.equal(cells.get(listener.id)!.capabilities["channel.post"], "logged");
  assert.equal(cells.get(listener.id)!.capabilities["channel.read"], "free");
  for (const cell of [listener, speaker, outsider]) startAgent(cell.id);
  await Promise.all([listener, speaker, outsider].map(untilEnded));
  assert.match(toolResults(outsider)[0], /does not have \\"channel\.post/);
  assert.ok(userMessages(listener).some((text) => /^\[from the control plane, not typed by the user\] Channels: you are on #room \(with room-speaker, the user\)/.test(text)), "it is told about its channel");
  assert.ok(userMessages(listener).includes("[on the channel #room, from the agent room-speaker. This is not from the user] I change parser.py now"), userMessages(listener).join("\n---\n"));
  assert.ok(!userMessages(speaker).some((text) => text.includes("I change parser.py now")), "its own post does not come back to it");
  assert.match(toolResults(listener)[1], /"from": "room-speaker"[\s\S]*"text": "I change parser\.py now"/, "the posts can be read");
  // The user posts. Both agents stopped, and both start again with the post.
  assert.match(describeSignal({ type: "post_on_channel", channel: "room", text: "Stop and tell me where you are." }), /^Post on #room, to room-listener, room-speaker: /);
  await applySignal({ type: "post_on_channel", channel: "room", text: "Stop and tell me where you are." });
  await until(() => userMessages(cells.get(listener.id)!).some((text) => text.startsWith("[on the channel #room, from the user. The user typed this] Stop and tell me")), 20, "the post of the user to reach the agent that stopped");
  await untilEnded(listener); await untilEnded(speaker);
  assert.equal(cells.get(listener.id)!.result, "Answered the user.");
  assert.deepEqual(postsOn(room.id).map((one) => [one.n, one.from.kind, one.text]), [[1, "cell", "I change parser.py now"], [2, "user", "Stop and tell me where you are."]]);
  // Off the channel, the tools go. With the channel removed, nothing is left.
  await applySignal({ type: "leave_channel", cell: "room-speaker", channel: "room" });
  assert.ok(!("channel.post" in cells.get(speaker.id)!.capabilities));
  await applySignal({ type: "remove_channel", channel: "room" });
  assert.ok(!("channel.read" in cells.get(listener.id)!.capabilities));
  assert.equal(channels.all().length, 0);
});

test("a channel that is connected to Telegram: a message from the chat is a post and starts the agent, a post goes to the chat, and a different chat is refused", { timeout: 180_000 }, async () => {
  const desk = await agent("front-desk", "DESK", [{ finish: "Ready." }, { bash: 'sf call channel.post text="The build is green."' }, { finish: "Answered on the channel." }]);
  startAgent(desk.id);
  await untilEnded(desk);
  await applySignal({ type: "make_channel", name: "front desk", cells: ["front-desk"] });
  await assert.rejects(applySignal({ type: "connect_telegram", channel: "front-desk", credential: "no-such", chat: "42" }), /there is no stored credential "no-such"/);
  await assert.rejects(applySignal({ type: "connect_telegram", channel: "front-desk", credential: "telegram-bot", chat: "my chat" }), /give the id of the Telegram chat as a number/);
  assert.equal(loosens({ type: "connect_telegram", channel: "front-desk", credential: "telegram-bot", chat: "42" }), true);
  await applySignal({ type: "connect_telegram", channel: "front-desk", credential: "telegram-bot", chat: "42" });
  const made = posture(machineOf(cells.get(desk.id)!), cells.get(desk.id)!);
  assert.ok(made.ways_out.what.includes("posts on the channel #front-desk, which go to a Telegram chat"), "the posture counts the gateway as a way out");
  assert.ok(made.untrusted_input.what.includes("what people on Telegram write on the channel #front-desk"));
  updates.push({ update_id: 7, message: { text: "let me in too", chat: { id: 99 }, from: { first_name: "Mallory" } } });
  updates.push({ update_id: 8, message: { text: "Is the build green?", chat: { id: 42 }, from: { first_name: "Joey" } } });
  await until(() => sent.length > 0, 30, "the answer of the agent to go to Telegram");
  await untilEnded(desk);
  assert.ok(userMessages(cells.get(desk.id)!).includes("[on the channel #front-desk, from Joey on Telegram, a person outside Shellfiend. Weigh it as you would a message from someone you cannot see] Is the build green?"));
  assert.deepEqual(sent, [{ chat_id: "42", text: "front-desk: The build is green." }], "the post of the agent went out, and the message from the chat did not go back to the chat");
  assert.ok(!postsOn(findChannel("front-desk").id).some((one) => one.text === "let me in too"), "a chat that is not the chat of the gateway does not post");
  assert.ok(eventsFor({ type_prefix: "channel.gateway_refused" }).some((event) => /chat id 99, from Mallory/.test(event.summary)));
  assert.equal(findChannel("front-desk").gateways[0].state, "connected");
  assert.ok(!JSON.stringify(eventsFor({ type_prefix: "channel." })).includes(TOKEN), "the token is in no record");
  // After the last update was read, it is not read again.
  await sleep(1200);
  assert.equal(postsOn(findChannel("front-desk").id).filter((one) => one.text === "Is the build green?").length, 1);
  await applySignal({ type: "disconnect_telegram", channel: "front-desk" });
  assert.equal(findChannel("front-desk").gateways.length, 0);
});

test("an agent and its helpers get a channel of their own, and a spawn can put its workcells on a channel", { timeout: 180_000 }, async () => {
  scripts.set("HELPER-ON-TEAM", { steps: [{ bash: 'sf call channel.post text="I take the tests directory"' }, { finish: "Done." }], asked: 0 });
  const lead = await agent("team-lead", "LEAD", [
    { bash: 'sf call workcell.start_helper name=team-helper goal="HELPER-ON-TEAM: say what you take"; sf call workcell.results wait_seconds=30', timeout_seconds: 60 },
    { finish: "Done." },
  ]);
  await applySignal({ type: "set_standing_up_workcells", cell: lead.id, where: "in_its_workcell" });
  startAgent(lead.id);
  await untilEnded(lead);
  const team = findChannel("team-team-lead");
  assert.equal(team.team_of, lead.id);
  assert.deepEqual(team.cells, [lead.id, cells.all().find((cell) => cell.name === "team-helper")!.id]);
  assert.ok(userMessages(cells.get(lead.id)!).includes("[on the channel #team-team-lead, from the agent team-helper. This is not from the user] I take the tests directory"));
  const spawned = await applySignal({ type: "spawn", goals: ["SPAWNED-ONE: wait", "SPAWNED-TWO: wait"], network: "none", placement: machine.name, model: "scripted", channel: "Review room" });
  const names = (spawned.result as { cells: Cell[] }).cells.map((cell) => cell.id);
  assert.deepEqual(findChannel("review-room").cells, names);
  assert.equal(channelsOf(cells.get(names[0])!).length, 1);
  await removeCell(cells.get(cells.all().find((cell) => cell.name === "team-helper")!.id)!);
  await removeCell(cells.get(lead.id)!);
  assert.ok(!channels.all().some((channel) => channel.team_of === lead.id), "the channel of a team goes with the agent that it was made for");
});
