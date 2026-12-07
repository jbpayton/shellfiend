// A workcell that the user allowed to do so stands up workcells of its own, and one that was not allowed cannot.
// Run with a stand-in for the model that answers each workcell from a script of its own, picked by a marker in the
// workcell's goal, so a parent and the workcells it stands up can each be scripted in one test.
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
const { createMachine, destroyMachine, createCell, removeCell, forkCell, defaultCapabilities, STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE } = await import("../server/machines.ts");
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
  await startChannel();
  machine = await createMachine({ name: "standing-up-test", network: { profile: "none" } });
});

after(async () => {
  for (const cell of cells.all()) if (isRunning(cell.id)) await kill(cell.id, "the test ended").catch(() => {});
  models.drop("scripted");
  server.close();
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  if (repo) rmSync(repo, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

async function parent(name: string, marker: string, steps: Step[], allowed: "no" | "beside_it" | "on_their_own_machines" | "both", options: { at_most?: number; with_repo?: boolean } = {}): Promise<Cell> {
  scripts.set(marker, { steps, asked: 0 });
  const cell = await createCell({ machine_id: machine.id, name, goal: `${marker}: do the work, standing up workcells where it helps.`, model: "scripted", ...(options.with_repo ? { repo_path: repo } : {}), limits: { max_turns: 20, max_minutes: 5 } });
  if (allowed !== "no") await applySignal({ type: "set_standing_up_workcells", cell: cell.id, where: allowed, ...(options.at_most ? { at_most: options.at_most } : {}) });
  return cells.get(cell.id)!;
}
const child = (marker: string, steps: Step[]) => scripts.set(marker, { steps, asked: 0 });
const untilEnded = async (cell: Cell) => { while (isRunning(cell.id)) await sleep(200); return cells.get(cell.id)!; };
const toolResults = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "tool").map((m) => String(m.content));
const userMessages = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "user").map((m) => String(m.content));
const stoodUpBy = (cell: Cell) => cells.all().filter((other) => other.stood_up_by === cell.id);
const until = async (what: () => boolean, seconds: number, waitingFor: string) => {
  for (const began = Date.now(); !what();) { if (Date.now() - began > seconds * 1000) throw new Error(`timed out waiting for ${waitingFor}`); await sleep(200); }
};

test("a workcell that was not given it cannot stand up a workcell, and a new workcell is not given it", { timeout: 120_000 }, async () => {
  const asking = await parent("not-allowed", "PARENT-NOT-ALLOWED", [{ bash: 'sf call workcell.stand_up_beside_me goal="CHILD-NEVER: anything"; sf call workcell.stand_up_on_its_own_machine goal="CHILD-NEVER: anything"' }, { finish: "Could not." }], "no");
  assert.ok(!(STAND_UP_BESIDE_ME in asking.capabilities) && !(STAND_UP_ON_ITS_OWN_MACHINE in asking.capabilities) && !("workcell.tell" in asking.capabilities), "off unless given");
  startAgent(asking.id);
  await untilEnded(asking);
  const said = toolResults(asking)[0];
  assert.equal(said.match(/does not have \\"workcell\.stand_up/g)?.length, 2, said);
  assert.equal(stoodUpBy(asking).length, 0);
  assert.doesNotMatch(transcriptFor(asking.id)[0].content as string, /Workcells of your own/, "a workcell that may not is not told how");
});

test("one that was given it stands up a workcell beside itself, waits for its result and takes its work; the new one has no more than it has", { timeout: 180_000 }, async () => {
  child("CHILD-PEAR", [{ bash: "ls; echo pear > fruit.txt && git add -A && git commit -qm 'Add the pear'" }, { finish: "Wrote pear into fruit.txt and committed it." }]);
  const asking = await parent("pear-parent", "PARENT-PEAR", [
    { bash: 'echo not-yet-committed > draft.txt; sf call workcell.stand_up_beside_me goal="CHILD-PEAR: write the word pear into fruit.txt, commit, and say what you did." name=pear-writer max_turns=6 max_minutes=999' },
    { bash: "sf call workcell.results workcell=pear-writer wait_seconds=90" },
    { bash: "sf call workcell.fetch_work workcell=pear-writer && git show from/pear-writer:fruit.txt && git branch --show-current" },
    { finish: "The pear is written." },
  ], "beside_it", { with_repo: true });
  assert.equal(describeSignal({ type: "set_standing_up_workcells", cell: asking.id, where: "both", gate: "approval" }).startsWith("Let pear-parent start agents of its own with workcells of their own, on its machine or on machines of their own (now: with workcells of their own on its machine only). Each one waits for a decision"), true);
  assert.equal(loosens({ type: "set_standing_up_workcells", cell: asking.id, where: "both" }), true, "more than it has now");
  assert.equal(loosens({ type: "set_standing_up_workcells", cell: asking.id, where: "beside_it" }), false, "what it already has");
  assert.equal(loosens({ type: "set_standing_up_workcells", cell: asking.id, where: "no" }), false);
  assert.match(describeSignal({ type: "set_standing_up_workcells", where: "beside_it" }), /^Agents made from now on can start agents of their own with workcells of their own on their machine/);
  // It is in a group, may ask the user, and has a rule for its line: what of that the new workcell gets is checked below.
  await applySignal({ type: "set_group", cell: asking.id, name: "orchard" });
  await applySignal({ type: "set_capability_gate", cell: asking.id, capability: "user.ask", gate: "free" });
  await applySignal({ type: "set_who_decides", cell: asking.id, with_those_it_stood_up: true, about: "web", who: "me" });
  startAgent(asking.id);
  const ended = await untilEnded(asking);
  const [stoodUp, results, fetched] = toolResults(asking);
  assert.match(transcriptFor(asking.id)[0].content as string, /Workcells of your own: the user has allowed you to start other agents/);
  assert.match(stoodUp, /"workcell": "pear-writer"/);
  assert.match(stoodUp, /"at_work_now": "1 of at most 4 at one time"/);
  const made = stoodUpBy(asking);
  assert.equal(made.length, 1);
  const pear = made[0];
  assert.equal(pear.group, "orchard", "it is in the group of the workcell that stood it up");
  assert.ok("user.ask" in cells.get(asking.id)!.capabilities && !("user.ask" in pear.capabilities), "it does not get to ask the user: it asks the workcell that wrote its goal");
  const sends = whoDecides(pear, "web.send:example.com", "approval");
  assert.deepEqual([sends.who, whereItWasSet(sends, pear)], ["me", "set for pear-parent and the agents that it starts"]);
  assert.equal(pear.machine_id, asking.machine_id, "beside it: the same machine");
  assert.notEqual(pear.unix_user, asking.unix_user, "as a Unix user of its own");
  assert.equal(pear.model, asking.model);
  assert.ok(!(STAND_UP_BESIDE_ME in pear.capabilities) && !("workcell.tell" in pear.capabilities), "it may not stand up workcells unless the one above it said so");
  assert.deepEqual(Object.keys(pear.capabilities).filter((name) => !(name in asking.capabilities)), [], "no capability its parent lacks");
  assert.equal(pear.limits.max_turns, 6, "fewer turns when asked");
  assert.equal(pear.limits.max_minutes, asking.limits.max_minutes, "never more minutes than the parent has");
  assert.equal(pear.parent_cell, asking.id);
  assert.match(transcriptFor(pear.id)[0].content as string, /Your goal comes from another workcell, pear-parent, which the user allowed to stand up workcells/);
  const pearSaw = toolResults(pear)[0];
  assert.match(pearSaw, /pricing\.py/, "it began from its parent's workspace");
  assert.match(pearSaw, /draft\.txt/, "as it was at that moment, uncommitted files included");
  assert.match(results, /"state": "finished"/);
  assert.match(results, /"result": "It stopped while you waited\. Its summary comes to you as a message after this command\."/, "the call that waited says where the summary is");
  assert.match(results, /"still_going": \[\]/);
  assert.match(fetched, /"branch": "from\/pear-writer"/);
  assert.match(fetched, /\npear\nshellfiend\/pear-parent-/, "the work is there as a branch, and the parent's own branch is still checked out");
  assert.equal(ended.state, "finished");
  // The summary comes as a message also to one that waited in the call: an agent that reads only the states in the answer of the call does not lose it.
  assert.equal(userMessages(asking).filter((text) => text.startsWith("[from workcell pear-writer, which you stood up; this is not from the user] It finished.") && /Its summary:\nWrote pear into fruit\.txt and committed it\./.test(text)).length, 1);
  const events = eventsFor({ cell_id: asking.id, limit: 200 }).map((e) => `${e.type}: ${e.summary}`);
  assert.ok(events.some((e) => e.startsWith("workcell.stood_up: pear-parent made pear-writer with a workcell of its own on standing-up-test")), events.join("\n"));
  assert.ok(events.some((e) => e.startsWith("workcell.work_fetched: pear-parent took the work of pear-writer")));

  // What a deciding agent would be told if pear-writer asked for something: whose words its goal is.
  const read = goalAsADecidingAgentReadsIt(pear);
  assert.match(read.from_the_user, /was stood up by another workcell \(pear-parent\), not by the user/);
  assert.match(read.from_the_user, /The goal the user gave, to the workcell pear-parent at the top of this line: PARENT-PEAR/);
  assert.doesNotMatch(read.from_the_user, /CHILD-PEAR/, "an agent's words are not passed on as the user's");
  assert.match(read.written_by_a_workcell, /written by the workcell pear-parent, not by the user:\nCHILD-PEAR/);
  assert.equal(goalAsADecidingAgentReadsIt(asking).from_the_user, `Workcell goal (from the user): ${asking.goal}`);
  const summary = standingUpSummary(cells.get(asking.id)!);
  assert.deepEqual([summary.may, summary.beside, summary.on_its_own_machine, summary.stood_up, summary.at_most, summary.workcells.map((w) => w.name)], [true, "logged", null, 0, 4, ["pear-writer"]]);
});

test("a result reaches a parent that is busy with something else as a message that says it is not from the user; told to, the new one may stand up workcells too", { timeout: 180_000 }, async () => {
  child("CHILD-ANSWER", [{ finish: "The answer is 42." }]);
  const asking = await parent("busy-parent", "PARENT-BUSY", [
    { bash: 'sf call workcell.stand_up_beside_me goal="CHILD-ANSWER: work out the answer." name=answerer with_my_work=false it_may_stand_up_workcells=true' },
    { bash: "sleep 8" },
    { bash: 'sf call workcell.tell workcell=answerer text="And what was the question?"' },
    { bash: "sleep 8" },
    { finish: "Heard back." },
  ], "beside_it");
  startAgent(asking.id);
  await untilEnded(asking);
  const answerer = stoodUpBy(asking)[0];
  assert.equal(answerer.parent_cell, null, "an empty workspace when asked for one");
  assert.equal(answerer.capabilities[STAND_UP_BESIDE_ME], "logged", "it may, because its parent said so");
  assert.equal(answerer.capabilities["workcell.results"], "free");
  const heard = userMessages(asking).filter((text) => text.startsWith("[from workcell answerer, which you stood up; this is not from the user]"));
  assert.equal(heard.length, 2, "once when it finished, and once more after it was told to go on");
  assert.match(heard[0], /It finished\.\nIts summary:\nThe answer is 42\./);
  assert.match(toolResults(asking)[2], /It stopped, and started again with this message/);
  assert.ok(userMessages(answerer).some((text) => text === "[from workcell busy-parent, which stood you up; this is not from the user] And what was the question?"));
});

test("the count holds, other workcells are out of reach, signals work, a wait ends before the command's own timeout, and killing the parent kills what it stood up", { timeout: 240_000 }, async () => {
  child("CHILD-SLEEPER", [{ bash: "sleep 300", timeout_seconds: 400 }, { finish: "Slept." }]);
  const asking = await parent("strict-parent", "PARENT-STRICT", [
    { bash: 'sf call workcell.stand_up_beside_me goal="CHILD-SLEEPER: sleep." name=sleeper with_my_work=false' },
    { bash: 'sf call workcell.stand_up_beside_me goal="CHILD-SLEEPER: sleep as well." name=second-sleeper with_my_work=false' },
    { bash: 'sf call workcell.tell workcell=pear-writer text="hello from a stranger"; sf call workcell.signal workcell=pear-writer signal=kill; sf call workcell.fetch_work workcell=pear-writer' },
    { bash: "sf call workcell.results workcell=sleeper wait_seconds=600", timeout_seconds: 14 },
    { bash: "sf call workcell.signal workcell=sleeper signal=pause" },
    { bash: "sf call workcell.signal workcell=sleeper signal=resume" },
    { finish: "Leaving." },
    { bash: "sleep 200", timeout_seconds: 300 },
  ], "beside_it", { at_most: 1 });
  startAgent(asking.id);
  await until(() => toolResults(asking).length >= 7, 120, "the parent to reach its long sleep");
  const [first, second, stranger, waited, paused, resumed, finishAnswer] = toolResults(asking);
  assert.match(first, /"workcell": "sleeper"/);
  assert.match(second, /The limit of workcells that work for you at one time is reached: 1 of 1/);
  assert.match(second, /Only the user can increase the limit/);
  assert.equal(stranger.match(/there is no workcell \\"pear-writer\\" among the workcells that you made \(sleeper\)/g)?.length, 3, stranger);
  assert.match(waited, /"still_going": \[\s*"sleeper"\s*\]/);
  assert.match(waited, /The wait stopped early because the timeout of your bash call was near/);
  assert.doesNotMatch(waited, /stopped after 14 seconds/, "the answer was back before the command was stopped");
  assert.match(paused, /"state": "paused"/);
  assert.match(resumed, /"state": "running"/);
  assert.match(finishAnswer, /^Not finished yet: a workcell you stood up is still going \(sleeper: running\)/, "leaving a workcell running is said back once");
  const sleeper = stoodUpBy(asking)[0];
  assert.equal(stoodUpBy(asking).length, 1, "the second one was never made");
  assert.equal(cells.get(sleeper.id)!.state, "running");
  await kill(asking.id);
  assert.equal(cells.get(sleeper.id)!.state, "killed");
  assert.match(cells.get(sleeper.id)!.result ?? "", /stopped because strict-parent, which made it, was stopped/);
  await until(() => !isRunning(asking.id) && !isRunning(sleeper.id), 30, "both agents to stop");
});

test("on a machine of its own: a new machine with the same network profile, there only for that workcell", { timeout: 240_000 }, async () => {
  child("CHILD-APART", [{ bash: "hostname; ls -a ~/work | wc -l" }, { finish: "Ran on my own machine." }]);
  const asking = await parent("apart-parent", "PARENT-APART", [
    { bash: 'sf call workcell.stand_up_beside_me goal="CHILD-APART: no"; sf call workcell.stand_up_on_its_own_machine goal="CHILD-APART: run on your own machine." name=apart' },
    { bash: "sf call workcell.results wait_seconds=100" },
    { finish: "Done." },
  ], "on_their_own_machines", { with_repo: true });
  startAgent(asking.id);
  await untilEnded(asking);
  const [stoodUp, results] = toolResults(asking);
  assert.match(stoodUp, /does not have \\"workcell\.stand_up_beside_me\\"/, "only the kind that was given");
  assert.match(results, /It stopped while you waited\. Its summary comes to you as a message after this command\./);
  assert.ok(userMessages(asking).some((text) => /Its summary:\nRan on my own machine\./.test(text)));
  const apart = stoodUpBy(asking)[0];
  const itsMachine = machines.get(apart.machine_id)!;
  assert.notEqual(apart.machine_id, asking.machine_id);
  assert.equal(itsMachine.network.profile, "none", "the same network profile as the parent's machine, not a wider one");
  assert.equal(itsMachine.stood_up_by_cell, asking.id);
  assert.equal(apart.workspace?.repo_name, asking.workspace?.repo_name, "the parent's work went along, across machines");
  await removeCell(cells.get(apart.id)!);
  assert.equal(machines.get(itsMachine.id)!.state, "stopped", "the machine goes when the workcell it was made for is removed");
});

test("set for workcells from now on, asked for in a spawn, and kept (or left out) by a fork", { timeout: 120_000 }, async () => {
  const before = structuredClone(standing());
  const labels = (entries: { label: string }[]) => entries.map((entry) => entry.label);
  try {
    assert.ok(!(STAND_UP_BESIDE_ME in defaultCapabilities()), "a new workcell may not, until the user says so");
    const plain = await planSpawn({ goal: "anything", network: "none" });
    assert.ok(labels(plain.capability_map.denied).includes("Start agents with workcells of their own"), "and the plan says so in one row");
    assert.ok(!labels(plain.capability_map.denied).some((label) => label.startsWith("workcell.")));
    const asked = await planSpawn({ goal: "anything", network: "none", may_stand_up_workcells: "both", limits: { max_workcells_stood_up: 2 } });
    assert.ok([STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE, "workcell.tell", "workcell.results"].every((name) => labels(asked.capability_map.allowed).includes(name)), labels(asked.capability_map.allowed).join(", "));
    assert.equal(asked.limits.max_workcells_stood_up, 2);
    await assert.rejects(planSpawn({ goal: "anything", network: "none", may_stand_up_workcells: "everywhere" }), /must be in_its_workcell, beside_it, on_their_own_machines, both or all/);

    assert.equal(loosens({ type: "set_standing_up_workcells", where: "beside_it", gate: "approval" }), true);
    await applySignal({ type: "set_standing_up_workcells", where: "beside_it", gate: "approval" });
    assert.equal(defaultCapabilities()[STAND_UP_BESIDE_ME], "approval");
    assert.ok(!(STAND_UP_ON_ITS_OWN_MACHINE in defaultCapabilities()));
    assert.equal(defaultCapabilities()["workcell.signal"], "logged", "what it needs to work with them comes along");
    const byDefault = await planSpawn({ goal: "anything", network: "none" });
    assert.ok(labels(byDefault.capability_map.gated).includes(STAND_UP_BESIDE_ME));
    const refused = await planSpawn({ goal: "anything", network: "none", may_stand_up_workcells: "no" });
    assert.ok(labels(refused.capability_map.denied).includes("Start agents with workcells of their own"), "one spawn can still say no");
    await applySignal({ type: "set_standing_up_workcells", where: "no" });
    assert.ok(!(STAND_UP_BESIDE_ME in defaultCapabilities()) && !("workcell.signal" in defaultCapabilities()));
  } finally {
    saveStanding(before);
  }

  // A fork has what the workcell it came from has: what was taken from that one is not handed back, and what it was given goes along.
  const original = cells.all().find((cell) => cell.name === "pear-parent")!;
  await applySignal({ type: "set_capability_gate", cell: original.id, capability: "memory.write", gate: "denied" });
  const fork = await forkCell(cells.get(original.id)!, "Try it another way.");
  assert.ok(!("memory.write" in fork.capabilities), "a capability taken from the original is not back in its fork");
  assert.equal(fork.capabilities[STAND_UP_BESIDE_ME], "logged");
  assert.equal(fork.stood_up_by, null, "the user made the fork, not a workcell");
  await applySignal({ type: "set_standing_up_workcells", cell: original.id, where: "no" });
  const after = cells.get(original.id)!;
  assert.ok(!(STAND_UP_BESIDE_ME in after.capabilities));
  assert.equal(after.capabilities["workcell.results"], "free", "it can still hear from the ones it stood up");
  await applySignal({ type: "set_limits", cell: stoodUpBy(original)[0].id, max_workcells_stood_up: 7 });
  assert.equal(cells.get(original.id)!.limits.max_workcells_stood_up, 7, "the count is kept at the top of the line, whichever workcell of the line it is set through");
});
