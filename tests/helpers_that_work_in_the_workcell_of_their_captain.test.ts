// A helper is an agent that works in the workcell of the agent that started it, on the same files. This is the usual
// way for an agent to get help. The model is a stand-in that answers each agent from a script of its own.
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
const { createMachine, destroyMachine, createCell, removeCell, forkCell, defaultCapabilities, START_A_HELPER, STAND_UP_BESIDE_ME, helpersIn } = await import("../server/machines.ts");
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
  machine = await createMachine({ name: "helpers-test", network: { profile: "none" } });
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


async function captain(name: string, marker: string, steps: Step[], options: { with_repo?: boolean; allowed?: boolean } = {}): Promise<Cell> {
  scripts.set(marker, { steps, asked: 0 });
  const cell = await createCell({ machine_id: machine.id, name, goal: `${marker}: do the work, with helpers where it helps.`, model: "scripted", ...(options.with_repo ? { repo_path: repo } : {}), limits: { max_minutes: 5 } });
  if (options.allowed !== false) await applySignal({ type: "set_standing_up_workcells", cell: cell.id, where: "in_its_workcell" });
  return cells.get(cell.id)!;
}
const helper = (marker: string, steps: Step[]) => scripts.set(marker, { steps, asked: 0 });
const untilEnded = async (cell: Cell) => { while (isRunning(cell.id)) await sleep(200); return cells.get(cell.id)!; };
const toolResults = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "tool").map((m) => String(m.content));
const named = (name: string) => cells.all().find((cell) => cell.name === name)!;

test("a workcell does not start a helper unless the user lets it, and the permission for helpers gives no separate workcell", { timeout: 120_000 }, async () => {
  const asking = await captain("no-helpers", "CAPTAIN-NONE", [{ bash: 'sf call workcell.start_helper goal="HELPER-NEVER: anything"' }, { finish: "Could not." }], { allowed: false });
  assert.ok(!(START_A_HELPER in asking.capabilities), "off unless given");
  assert.equal(asking.limits.max_turns, 0, "a new workcell has no limit in turns");
  startAgent(asking.id);
  await untilEnded(asking);
  assert.match(toolResults(asking)[0], /does not have \\"workcell\.start_helper/);
  assert.equal(helpersIn(asking).length, 0);
  const plan = await planSpawn({ goal: "anything", network: "none", may_stand_up_workcells: "in_its_workcell" });
  assert.deepEqual(plan.may_stand_up_workcells, { in_its_workcell: "logged", beside_it: null, on_their_own_machines: null });
  assert.match(describeSignal({ type: "set_standing_up_workcells", cell: asking.id, where: "in_its_workcell" }), /^Let no-helpers start helpers in its workcell \(now: not allowed\)\..* no lock stops two agents/);
  assert.equal(loosens({ type: "set_standing_up_workcells", cell: asking.id, where: "in_its_workcell" }), true);
});

test("a helper works on the files of its captain as a user of its own; each sees and changes what the other wrote; its summary comes back", { timeout: 180_000 }, async () => {
  helper("HELPER-PLUM", [
    { bash: "id -un; pwd; cat captain.txt; echo from-helper > helper.txt; echo added-by-helper >> captain.txt; git status --short | sort; test -e ~/work || echo no-link-in-my-home; cp -r . /tmp/copy-to-try && echo only-in-the-copy > /tmp/copy-to-try/captain.txt && cat captain.txt | tail -1" },
    { finish: "Wrote helper.txt and added a line to captain.txt." },
  ]);
  const lead = await captain("plum-captain", "CAPTAIN-PLUM", [
    { bash: 'echo from-captain > captain.txt; sf call workcell.start_helper name=plum-helper goal="HELPER-PLUM: write helper.txt and add a line to captain.txt"; sf call workcell.results workcell=plum-helper wait_seconds=60', timeout_seconds: 90 },
    { bash: "cat helper.txt captain.txt; echo added-by-captain >> helper.txt && git add -A && git commit -qm 'the work of both' && git log --oneline | head -1; sf call workcell.fetch_work workcell=plum-helper; echo STEPS; sf call steps.read workcell=plum-helper; sf call steps.read workcell=plum-helper step=1 | head -4; sf call steps.read workcell=plum-captain" },
    { finish: "Done with the helper." },
  ], { with_repo: true });
  startAgent(lead.id);
  const ended = await untilEnded(lead);
  assert.equal(ended.state, "finished", ended.result ?? "");
  const made = named("plum-helper");
  assert.equal(made.in_workcell_of, lead.id);
  assert.equal(made.stood_up_by, lead.id);
  assert.equal(made.machine_id, lead.machine_id);
  assert.notEqual(made.unix_user, lead.unix_user, "a user of its own, so that it can be stopped alone");
  assert.equal(made.workspace, null, "no workspace of its own");
  assert.equal(made.state, "finished", made.result ?? "");
  const byHelper = toolResults(made)[0];
  assert.match(byHelper, new RegExp(`^${made.unix_user}\n/home/${lead.unix_user}/work\nfrom-captain\n`), byHelper);
  assert.match(byHelper, /helper\.txt/);
  // It works in the folder by its real path. A link in its home would make a copy of the folder a second link to the same files.
  assert.match(byHelper, /no-link-in-my-home\nadded-by-helper\n/, byHelper);
  const [first, second] = toolResults(lead);
  assert.match(first, /"workcell": "plum-helper"/);
  assert.match(first, /it works on the same files as you/);
  assert.match(first, /It stopped while you waited\. Its summary comes to you as a message after this command\./);
  assert.ok(transcriptFor(lead.id).some((message) => message.role === "user" && /^\[from workcell plum-helper, which you stood up; this is not from the user\] It finished\.[\s\S]*Wrote helper\.txt and added a line to captain\.txt/.test(String(message.content))), "the summary came as a message");
  assert.match(second, /^from-helper\nfrom-captain\nadded-by-helper\n[0-9a-f]{7,} the work of both\n/, second);
  assert.match(second, /works on the same files as you/, "there is nothing to bring from a helper");
  // The captain made the helper, so it can read what the helper did. It reads the steps of no other agent.
  const steps = second.slice(second.indexOf("STEPS"));
  assert.match(steps, /plum-helper \(finished\) has 2 steps\. All of them:\n1\. .*\| ran: id -un; pwd; cat captain\.txt/);
  assert.match(steps, /One step in full: sf call steps\.read workcell=plum-helper step=<number>\nStep 1 of 2 of plum-helper\.\nplum-helper said: /);
  assert.match(steps, /You cannot read the steps of \\"plum-captain\\"\. You read the steps of the agents that you started \(plum-helper\)/);
  assert.match(first, /"goal": "HELPER-PLUM: write helper\.txt and add a line to captain\.txt"/, "the results say what each helper is for");
  assert.match(transcriptFor(made.id)[0].content as string, /^You are plum-helper, an autonomous agent/, "an agent knows its own name");
  assert.match(transcriptFor(made.id)[0].content as string, /You are a helper in that workcell: you work on the same files as plum-captain/);
  assert.ok(!(START_A_HELPER in made.capabilities), "a helper starts no helper unless its captain says so");
  // What is done to the files is done to the workcell that owns them.
  await assert.rejects(applySignal({ type: "land", cell: made.id }), /is a helper in the workcell of plum-captain/);
  // The helper goes when its captain goes.
  await removeCell(cells.get(lead.id)!);
  assert.equal(cells.get(made.id), undefined);
  assert.ok(eventsFor({ cell_id: lead.id }).some((event) => event.type === "workcell.stood_up" && /as a helper in the workcell of plum-captain/.test(event.summary)));
});

test("a helper can start with no memory, with a maximum of tokens of its own, and the tokens of a captain are for it and its helpers together", { timeout: 180_000 }, async () => {
  helper("HELPER-CLEAN", Array.from({ length: 12 }, () => ({ bash: "sleep 0.2; echo still-here" })));
  helper("HELPER-SHARED", Array.from({ length: 30 }, () => ({ bash: "sleep 0.2; echo still-here" })));
  const lead = await captain("fig-captain", "CAPTAIN-FIG", [
    { bash: 'sf call workcell.start_helper name=fig-clean with_my_memory=false max_tokens=300 goal="HELPER-CLEAN: review with nothing that colors you"; sf call workcell.results workcell=fig-clean wait_seconds=60', timeout_seconds: 90 },
    { bash: 'sf call workcell.start_helper name=fig-shared goal="HELPER-SHARED: go on and on"; sf call workcell.results workcell=fig-shared wait_seconds=60', timeout_seconds: 90 },
    { finish: "Both helpers stopped." },
  ]);
  assert.ok("memory.read" in lead.capabilities, "the captain has its notes");
  await applySignal({ type: "set_limits", cell: lead.id, max_tokens: 1200 });
  startAgent(lead.id);
  await untilEnded(lead);
  const clean = named("fig-clean"), shared = named("fig-shared");
  assert.deepEqual(Object.keys(clean.capabilities).filter((name) => name.startsWith("memory")), [], "no memory tool");
  assert.deepEqual(clean.memory, { reads: [], writes: [] });
  assert.equal(clean.limits.max_tokens, 300);
  assert.equal(clean.state, "failed");
  assert.match(clean.result ?? "", /stopped at the limit of 300 tokens/);
  assert.ok("memory.read" in shared.capabilities, "by default a helper has the memory of its captain");
  assert.match(shared.result ?? "", /the limit of 1200 tokens for fig-captain and the agents that it started, together/);
  assert.match(cells.get(lead.id)!.result ?? "", /Both helpers stopped|the limit of 1200 tokens for you and the agents that you started, together/);
});

test("when a captain is stopped, its helper is stopped, and only the helper stops when the helper is stopped", { timeout: 180_000 }, async () => {
  helper("HELPER-SLOW-ONE", [{ bash: "sleep 300", timeout_seconds: 600 }]);
  helper("HELPER-SLOW-TWO", [{ bash: "sleep 300", timeout_seconds: 600 }]);
  const lead = await captain("kiwi-captain", "CAPTAIN-KIWI", [
    { bash: 'sf call workcell.start_helper name=kiwi-one goal="HELPER-SLOW-ONE: wait"; sf call workcell.start_helper name=kiwi-two goal="HELPER-SLOW-TWO: wait"; sleep 300', timeout_seconds: 600 },
  ]);
  startAgent(lead.id);
  for (const began = Date.now(); !(named("kiwi-two") && isRunning(named("kiwi-two").id));) { if (Date.now() - began > 60_000) throw new Error("the helpers did not start"); await sleep(200); }
  await kill(named("kiwi-one").id);
  await sleep(1500);
  assert.equal(cells.get(named("kiwi-one").id)!.state, "killed");
  assert.equal(cells.get(lead.id)!.state, "running", "the captain goes on");
  assert.equal(cells.get(named("kiwi-two").id)!.state, "running", "the other helper goes on");
  await kill(lead.id);
  for (const began = Date.now(); cells.get(named("kiwi-two").id)!.state !== "killed";) { if (Date.now() - began > 30_000) throw new Error("the helper was not killed with its captain"); await sleep(200); }
});
