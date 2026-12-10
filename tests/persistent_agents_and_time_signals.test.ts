// Persistent agents and time signals, on a real machine with a stand-in for the model that answers each agent from a
// script of its own. What is tested: a persistent agent rests when its work is done and a signal starts it again with
// its conversation; a time signal goes to an agent that exists like a message, and comes late with a note when it was
// due while nothing could give it; an agent sets time signals for itself, within limits; the limits of a persistent
// agent are for one piece of work, with a limit for one day; and the user can talk to the Demiurge on a channel, where
// a change that widens access is never applied.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, SET_A_TIME_SIGNAL, ASK_THE_USER } = await import("../server/machines.ts");
const { planSpawn } = await import("../server/spawn.ts");
const { machines, cells, models, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { startAgent, isRunning, kill, tell } = await import("../server/agent/loop.ts");
const { applySignal, describeSignal, loosens, forgetTheConversationWithTheDemiurge } = await import("../server/signals.ts");
const { transcriptFor, get, put } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
const { registerCapabilityForTellingTheUser, notesForTheUser, registerCapabilitiesForTimeSignals, giveTheTimeSignalsThatAreDue, timeSignalsOf, setTimeSignal, scheduleFrom, scheduleInWords, nextAfter } = await import("../server/persistent_agents_and_time_signals.ts");
const { makeChannel, postsOn, removeChannel, registerCapabilitiesForChannels } = await import("../server/channels_for_agents_people_and_gateways.ts");
const { answerOnAChannel } = await import("../server/the_demiurge_on_a_channel.ts");
const { attentionNow } = await import("../server/workcells_that_need_attention.ts");
type Machine = import("../server/types.ts").Machine;
type Cell = import("../server/types.ts").Cell;

type Step = { bash?: string; finish?: string };
const scripts = new Map<string, { steps: Step[]; asked: number }>();
/** What the stand-in answers when the Demiurge asks it (a request with no tools). */
let demiurgeAnswers: object[] = [];
let server: Server;
let machine: Machine;
const modelBefore = get<{ id: string }>("setting", "signal_model");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

before(async () => {
  ensureDefaults();
  for (const cell of cells.all()) if (machines.get(cell.machine_id)?.state !== "running") cells.drop(cell.id);
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      // The Demiurge asks an endpoint for its models when it looks for an embeddings model. This one has none.
      if (request.method === "GET") { response.writeHead(404); response.end(); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { role: string; content: string }[]; tools?: unknown[] };
      response.writeHead(200, { "Content-Type": "application/json" });
      if (!body.tools?.length) {
        response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(demiurgeAnswers.shift() ?? { reply: "The script ran out.", signals: [] }) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
        return;
      }
      const script = [...scripts.entries()].find(([marker]) => (body.messages[1]?.content ?? "").includes(marker))?.[1];
      const step: Step = script?.steps[script.asked++] ?? { finish: "Nothing more." };
      const call = step.bash !== undefined ? { name: "bash", arguments: { command: step.bash } } : { name: "finish", arguments: { summary: step.finish ?? "Done." } };
      response.end(JSON.stringify({
        choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: [{ id: `call_${Math.random().toString(36).slice(2)}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } }],
        usage: { prompt_tokens: 1000, completion_tokens: 100 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  models.save({ id: "scripted", provider: "openai_compatible", base_url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, model: "scripted", key_credential: "", context_tokens: 65536, extra_body: {} });
  put("setting", "signal_model", { id: "scripted" });
  forgetTheConversationWithTheDemiurge();
  registerBuiltInCapabilities();
  registerCapabilitiesForChannels();
  registerCapabilitiesForTimeSignals();
  registerCapabilityForTellingTheUser();
  await startChannel();
  machine = await createMachine({ name: "persistent-test", network: { profile: "none" } });
});

after(async () => {
  for (const cell of cells.all()) if (isRunning(cell.id)) await kill(cell.id, "the test ended").catch(() => {});
  put("setting", "signal_model", modelBefore ?? { id: "" });
  forgetTheConversationWithTheDemiurge();
  models.drop("scripted");
  server.close();
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

const untilEnded = async (cell: Cell) => { while (isRunning(cell.id)) await sleep(200); return cells.get(cell.id)!; };
const saidTo = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "user").map((m) => String(m.content));
const toolResults = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "tool").map((m) => String(m.content)).filter((result) => result !== "Recorded.");

test("a schedule is one of four kinds, and each says when it is due next", () => {
  const noon = new Date(2026, 10, 28, 12, 0, 0);
  assert.deepEqual(scheduleFrom({ every_minutes: 30 }), { kind: "every", minutes: 30 });
  assert.equal(scheduleInWords({ kind: "every", minutes: 120 }), "each 2 hours");
  assert.equal(nextAfter({ kind: "every", minutes: 30 }, noon)!.getTime(), noon.getTime() + 30 * 60_000);
  assert.deepEqual(scheduleFrom({ daily_at: "9:05" }), { kind: "daily", at: "09:05" });
  assert.deepEqual([nextAfter({ kind: "daily", at: "09:05" }, noon)!.getDate(), nextAfter({ kind: "daily", at: "13:00" }, noon)!.getDate()], [29, 28], "a time that is past today is due tomorrow");
  assert.equal(new Date((scheduleFrom({ in_minutes: 10 }, noon) as { at: string }).at).getTime(), noon.getTime() + 600_000);
  assert.equal(nextAfter({ kind: "once", at: noon.toISOString() }, new Date(noon.getTime() + 1)), null, "a signal for one time does not come again");
  assert.throws(() => scheduleFrom({ every_minutes: 30, daily_at: "09:00" }), /needs one of/);
  assert.throws(() => scheduleFrom({ daily_at: "25:00" }), /HH:MM/);
  assert.throws(() => scheduleFrom({}), /needs one of/);
});

test("a persistent agent rests when its work is done, and a signal starts it again with its conversation", { timeout: 120_000 }, async () => {
  scripts.set("WATCHMAN", { asked: 0, steps: [{ bash: "echo first look > log.txt" }, { finish: "Looked one time. All is quiet." }, { bash: "cat log.txt && echo second look >> log.txt" }, { finish: "Looked again." }] });
  const plan = await planSpawn({ goal: "anything", network: "none", stays: true });
  assert.equal(plan.stays, true);
  // One persistent agent gets a memory store of its own, when the engine for such stores is on this computer.
  assert.ok(plan.no_own_memory ? /Python|did not start|embeddings model/.test(plan.no_own_memory) : plan.memory_stores.some((store) => store.is_new && /^Memory of the persistent agent/.test(store.name)), "the plan shows the new store, or says why there is none");
  const without = await planSpawn({ goal: "anything", network: "none", stays: true, own_memory: false });
  assert.deepEqual([without.no_own_memory, without.memory_stores.filter((store) => store.is_new)], ["", []], "the user can say that it gets none");
  assert.deepEqual((await planSpawn({ goal: "anything", network: "none" })).memory_stores.filter((store) => store.is_new), [], "a task agent gets none by itself");
  const watchman = await createCell({ machine_id: machine.id, name: "watchman", goal: "WATCHMAN: keep watch on the harbor.", model: "scripted", stays: true, limits: { max_minutes: 5 } });
  assert.deepEqual([watchman.stays, watchman.capabilities[SET_A_TIME_SIGNAL], watchman.capabilities[ASK_THE_USER], watchman.limits.max_tokens_per_day], [true, "logged", "free", 2_000_000], "it can set time signals for itself and ask the user, and it has a limit for one day");
  startAgent(watchman.id);
  let now = await untilEnded(watchman);
  assert.deepEqual([now.state, now.result], ["finished", "Looked one time. All is quiet."]);
  assert.ok(saidTo(watchman).some((text) => /You are a persistent agent\. You do not end when a piece of work is done/.test(text)), "it is told what a persistent agent is");

  tell(watchman.id, "Look again.");
  now = await untilEnded(watchman);
  assert.deepEqual([now.state, now.result], ["finished", "Looked again."]);
  assert.match(toolResults(watchman)[1], /first look/, "its files are as it left them");
  assert.equal(saidTo(watchman).filter((text) => /You are a persistent agent\./.test(text)).length, 1, "it is told one time");

  // A task agent can be made persistent later, and back.
  const errand = await createCell({ machine_id: machine.id, name: "errand", goal: "ERRAND: one thing.", model: "scripted", limits: { max_minutes: 5 } });
  assert.match(describeSignal({ type: "set_stays", cell: errand.id, stays: true }), /^Make errand a persistent agent: when its work is done it rests, and the next signal starts it again\./);
  assert.deepEqual([loosens({ type: "set_stays", cell: errand.id, stays: true }), loosens({ type: "set_stays", cell: errand.id, stays: false })], [true, false]);
  await applySignal({ type: "set_stays", cell: errand.id, stays: true }, "test");
  assert.deepEqual([cells.get(errand.id)!.stays, cells.get(errand.id)!.capabilities[SET_A_TIME_SIGNAL], cells.get(errand.id)!.limits.max_tokens_per_day], [true, "logged", 2_000_000]);
  await applySignal({ type: "set_stays", cell: errand.id, stays: false }, "test");
  assert.equal(cells.get(errand.id)!.stays, false);
});

test("a time signal goes to an agent that exists like a message, and comes late with a note when it was due while nothing could give it", { timeout: 120_000 }, async () => {
  const watchman = cells.all().find((cell) => cell.name === "watchman")!;
  scripts.get("WATCHMAN")!.steps.push({ finish: "Round done." }, { finish: "Late round done." });
  assert.match(describeSignal({ type: "set_time_signal", cell: watchman.id, name: "round", text: "Walk the round and say what you see.", every_minutes: 30 }), /^Set a time signal for watchman: each 30 minutes\. Each time, watchman is told: "Walk the round and say what you see\."$/);
  const made = (await applySignal({ type: "set_time_signal", cell: watchman.id, name: "round", text: "Walk the round and say what you see.", every_minutes: 30 }, "test")).result as { id: string; next_at: string };
  assert.deepEqual(giveTheTimeSignalsThatAreDue(), [], "nothing is given before it is due");

  const due = new Date(made.next_at);
  const [given] = giveTheTimeSignalsThatAreDue(new Date(due.getTime() + 1000));
  assert.equal(given.last_result, "given");
  assert.equal(new Date(given.next_at!).getTime(), due.getTime() + 1000 + 30 * 60_000);
  let now = await untilEnded(watchman);
  assert.equal(now.result, "Round done.", "the signal started the agent that rested");
  assert.match(saidTo(watchman).at(-1)!, /^\[time signal "round": the user set it, each 30 minutes\. It was due at \d\d:\d\d\. Nobody typed this now\.\]\nWalk the round and say what you see\.$/);

  // As if the Demiurge was off for three hours past the next time.
  const muchLater = new Date(new Date(given.next_at!).getTime() + 3 * 3600_000);
  const late = giveTheTimeSignalsThatAreDue(muchLater);
  assert.deepEqual(late.map((signal) => signal.last_result), ["given 180 minutes late"], "one delivery, not one for each time that was missed");
  assert.equal(new Date(late[0].next_at!).getTime(), muchLater.getTime() + 30 * 60_000);
  now = await untilEnded(watchman);
  assert.match(saidTo(watchman).at(-1)!, /It was due at \d\d:\d\d and comes 180 minutes late, because the Demiurge was off at that time\. Think about whether it is still necessary/);

  // Switched off, it does not come. A killed agent does not get one. Removed with its agent.
  await applySignal({ type: "set_time_signal", cell: watchman.id, signal: "round", on: false }, "test");
  assert.deepEqual(giveTheTimeSignalsThatAreDue(new Date(muchLater.getTime() + 24 * 3600_000)), []);
  await applySignal({ type: "remove_time_signal", cell: watchman.id, signal: "round" }, "test");
  assert.deepEqual(timeSignalsOf(watchman.id), []);
});

test("an agent sets time signals for itself, within limits, and cannot touch one that the user set", { timeout: 120_000 }, async () => {
  scripts.set("LEARNER", { asked: 0, steps: [
    { bash: "sf call time_signal.set text='Look at the tide table again and write what changed.' in_minutes=30 name=tide-table; sf call time_signal.set text='Too often.' every_minutes=1; sf call time_signal.list" },
    { bash: "sf call time_signal.remove signal=from-the-user; sf call time_signal.remove signal=tide-table; sf call time_signal.list" },
    { bash: "sf call user.tell text='The tide table changed on Monday.'" },
    { finish: "I set a signal and removed it." },
  ] });
  const learner = await createCell({ machine_id: machine.id, name: "learner", goal: "LEARNER: get good at reading tide tables.", model: "scripted", stays: true, limits: { max_minutes: 5 } });
  setTimeSignal({ name: "from-the-user", text: "Report.", daily_at: "09:00" }, learner);
  startAgent(learner.id);
  await untilEnded(learner);
  const [set, removed] = toolResults(learner);
  assert.match(set, /"name": "tide-table"[\s\S]*"set_by": "you"/);
  assert.match(set, /An agent can set a time signal that repeats each 5 minutes or more/);
  assert.match(set, /"name": "from-the-user"[\s\S]*"set_by": "the user"/, "it sees the signals that the user set for it");
  assert.match(removed, /You can remove only the time signals that you set for yourself/);
  assert.deepEqual(timeSignalsOf(learner.id).map((signal) => signal.name), ["from-the-user"]);
  // It tells the user something without waiting, and that is with the agent until the user saw it. Its rest is not news.
  assert.match(toolResults(learner)[2], /"told": true/);
  assert.deepEqual(notesForTheUser().filter((note) => note.cell_id === learner.id).map((note) => note.text), ["The tide table changed on Monday."]);
  const reasons = attentionNow()[learner.id] ?? [];
  assert.deepEqual(reasons.map((reason: { says: string; detail: string }) => [reason.says, reason.detail]), [["tells you", "The tide table changed on Monday."]], "the user is told what the agent said, and not that it \"finished\"");
  const errand = cells.all().find((cell) => cell.name === "errand")!;
  assert.ok(!(SET_A_TIME_SIGNAL in (await createCell({ machine_id: machine.id, name: "plain", goal: "PLAIN: nothing.", model: "scripted" })).capabilities), "a task agent does not have the capability unless the user gives it");
  void errand;
});

test("the limits of a persistent agent are for one piece of work, and it has a limit for one day", { timeout: 120_000 }, async () => {
  // Each answer of the stand-in counts 1100 tokens.
  scripts.set("COUNTER", { asked: 0, steps: [{ bash: "echo 1" }, { finish: "First piece." }, { bash: "echo 2" }, { finish: "Second piece." }, { bash: "echo 3" }, { finish: "Third piece." }] });
  const counter = await createCell({ machine_id: machine.id, name: "counter", goal: "COUNTER: count.", model: "scripted", stays: true, limits: { max_minutes: 5, max_tokens: 3000, max_tokens_per_day: 5000 } });
  startAgent(counter.id);
  assert.equal((await untilEnded(counter)).result, "First piece.");
  tell(counter.id, "Again.");
  let now = await untilEnded(counter);
  assert.deepEqual([now.result, now.usage.prompt_tokens + now.usage.completion_tokens], ["Second piece.", 4400], "4400 tokens in all is more than the limit of 3000, but each piece of work used 2200");
  tell(counter.id, "And again.");
  now = await untilEnded(counter);
  assert.equal(now.state, "failed");
  assert.match(String(now.result), /stopped at the limit of 5000 tokens for one day/);
  // A time signal does not start an agent that is at its limit for the day.
  setTimeSignal({ name: "count", text: "Count.", every_minutes: 10 }, counter);
  // A signal of an earlier test can be due at the same moment (one is set for 09:00 each day), so this one is found by its name.
  const skipped = giveTheTimeSignalsThatAreDue(new Date(Date.now() + 11 * 60_000)).find((signal) => signal.name === "count")!;
  assert.equal(skipped.last_result, "not given: the agent is at its limit of tokens for the day");
  assert.equal(isRunning(counter.id), false);
});

test("the user talks to the Demiurge on a channel, \"yes\" confirms what it proposed, and a change that widens access is not applied there", { timeout: 120_000 }, async () => {
  const watchman = cells.all().find((cell) => cell.name === "watchman")!;
  const channel = makeChannel("bridge");
  assert.match(describeSignal({ type: "set_demiurge_on_channel", channel: "bridge", on: true }), /^The Demiurge listens on the channel #bridge: it answers what a person posts there/);
  assert.equal(loosens({ type: "set_demiurge_on_channel", channel: "bridge", on: true }), true, "this opens a way to command the Demiurge, so the user confirms it as a change that widens access");
  await applySignal({ type: "set_demiurge_on_channel", channel: "bridge", on: true }, "test");

  demiurgeAnswers = [{ reply: "I will set that.", signals: [{ type: "set_time_signal", cell: "watchman", name: "dawn", text: "Say what you see at dawn.", daily_at: "06:00" }, { type: "set_stays", cell: "plain", stays: true }] }];
  const proposal = await answerOnAChannel(channel, "Each day at six tell the watchman to say what it sees, and keep plain on.");
  assert.match(proposal, /^I will set that\.\nI propose:\n1\. Set a time signal for watchman: each day at 06:00\.[^\n]*\n2\. Make plain a persistent agent[^\n]*\(widens access\)\nAnswer "yes" to apply what does not widen access\. Confirm the rest in the cockpit, or "no"\.$/);
  assert.deepEqual(timeSignalsOf(watchman.id), [], "a proposal changes nothing");
  const done = await answerOnAChannel(channel, "Yes");
  assert.match(done, /^Done: Set a time signal for watchman: each day at 06:00[^\n]*\nNot done, because it widens access: Make plain a persistent agent[^\n]*Confirm it in the cockpit\.$/);
  assert.deepEqual(timeSignalsOf(watchman.id).map((signal) => signal.name), ["dawn"]);
  assert.ok(!cells.all().find((cell) => cell.name === "plain")!.stays);
  demiurgeAnswers = [{ reply: "Nothing waits for you.", signals: [] }];
  assert.equal(await answerOnAChannel(channel, "yes"), "Nothing waits for you.", "with nothing proposed, \"yes\" is a sentence like any other");
  assert.deepEqual(postsOn(channel.id), [], "the function gives the answer; the listener posts it");
  removeChannel(channel.id);
});

test("the user removes the agents that ended, and removes a machine with the agents that use it", { timeout: 120_000 }, async () => {
  for (const left of machines.all().filter((one) => one.name === "yard-for-removal")) await applySignal({ type: "remove_machine", machine: left.id });
  const yard = await createMachine({ name: "yard-for-removal", network: { profile: "none" } });
  scripts.set("SLEEPER", { steps: [{ bash: "sleep 60" }], asked: 0 });
  const ended = await createCell({ machine_id: yard.id, name: "yard-ended", goal: "YARD-ENDED: nothing.", model: "scripted" });
  const sleeper = await createCell({ machine_id: yard.id, name: "yard-sleeper", goal: "SLEEPER: sleep.", model: "scripted", limits: { max_minutes: 5 } });
  startAgent(sleeper.id);
  for (const began = Date.now(); cells.get(sleeper.id)!.state !== "running" && Date.now() - began < 10_000;) await sleep(100);
  // "Remove" for all takes the agents that ended and leaves an agent that is at work.
  assert.match(describeSignal({ type: "remove", cell: "all" }), /^Remove the \d+ agents? that ended \(.*yard-ended.*\) and their workcells\. Work that did not land is lost\. The one agent that did not end stays$/);
  await applySignal({ type: "remove", cell: "all" });
  assert.equal(cells.get(ended.id), undefined);
  assert.ok(cells.get(sleeper.id), "an agent at work is not removed");
  // A machine goes with the agents that use it, and its record goes too.
  assert.match(describeSignal({ type: "remove_machine", machine: "yard-for-removal" }), /^Remove the machine yard-for-removal, with the one agent that uses it \(yard-sleeper\) and their workcells\. 1 of them is at work and will be stopped\. Work that did not land is lost$/);
  assert.equal(loosens({ type: "remove_machine", machine: "yard-for-removal" }), false);
  await applySignal({ type: "remove_machine", machine: "yard-for-removal" });
  assert.equal(machines.get(yard.id), undefined, "the record of the machine is gone");
  assert.equal(cells.get(sleeper.id), undefined);
  assert.equal(isRunning(sleeper.id), false);
  assert.notEqual((await docker(["inspect", yard.container])).code, 0, "the container is gone");
  assert.throws(() => describeSignal({ type: "remove_machine", machine: "yard-for-removal" }), /there is no machine "yard-for-removal"/);
});

test("a machine gets a random name of three words that no other machine has, and a spawn does not name a machine after the repository", { timeout: 120_000 }, async () => {
  const { nameForAMachine } = await import("../server/names_for_machines.ts");
  const names = new Set<string>();
  for (let n = 0; n < 500; n++) { const name = nameForAMachine(names); assert.match(name, /^[a-z]+-[a-z]+-[a-z]+(-\d+)?$/); assert.ok(!names.has(name)); names.add(name); }
  const first = await createMachine({ network: { profile: "none" } }), second = await createMachine({ network: { profile: "none" } });
  assert.match(first.name, /^[a-z]+-[a-z]+-[a-z]+$/);
  assert.notEqual(first.name, second.name);
  // A name that the user gives stays, and a second machine with that name gets a number.
  const named = await createMachine({ name: first.name, network: { profile: "none" } });
  assert.equal(named.name, `${first.name}-2`);
  await applySignal({ type: "remove_machine", machine: named.id });
  await applySignal({ type: "remove_machine", machine: first.id });
  await applySignal({ type: "remove_machine", machine: second.id });
  assert.equal(machines.all().filter((one) => [first.id, second.id, named.id].includes(one.id)).length, 0);
});
