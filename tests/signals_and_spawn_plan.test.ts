// Signals and the plan shown before a spawn, against real Docker. Everything the user does goes through
// applySignal, so these tests drive the system the way the buttons, the console and voice do.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { destroyMachine, cellShell, cellDiff } = await import("../server/machines.ts");
const { machines, cells, models, decidingAgents, ensureDefaults } = await import("../server/registry.ts");
const { standing, saveStanding } = await import("../server/deciders.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { registerExtensionCapabilities } = await import("../server/extensions.ts");
const { registerBrowserCapability } = await import("../server/browser.ts");
const { applySignal, describeSignal, loosens, compileSignal, SIGNALS, forgetTheConversationWithTheDemiurge } = await import("../server/signals.ts");
const { planSpawn } = await import("../server/spawn.ts");
const { eventsFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
type Cell = import("../server/types.ts").Cell;

ensureDefaults();
saveStanding({ who_decides: {}, capability_gates: {} });
const model = models.get("local")!;
const modelAnswers = await fetch(`${model.base_url}/models`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
const GOAL = "Fix the failing test.";
let repo = "";
let first: Cell, second: Cell;

const labels = (entries: { label: string }[]) => entries.map((e) => e.label);
const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

before(async () => {
  repo = mkdtempSync(join(tmpdir(), "sf-test-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "sum.py"), "def add(a, b):\n    return a - b\n");
  git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first");
  // The records of agents from an earlier run of these tests have the same names as the agents of this run
  // ("attempt-1"). Their machines are gone, so the records go too.
  for (const cell of cells.all()) if (machines.get(cell.machine_id)?.state !== "running") cells.drop(cell.id);
  // The Demiurge reads the turns before. Turns from an earlier run of these tests must not be among them.
  forgetTheConversationWithTheDemiurge();
  registerBuiltInCapabilities();
  registerExtensionCapabilities();
  registerBrowserCapability();
  await startChannel();
});

after(async () => {
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  if (repo) rmSync(repo, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("the plan for a spawn shows the environment and creates nothing", async () => {
  const machinesBefore = machines.all().length, cellsBefore = cells.all().length;
  const plan = await planSpawn({ repo_path: repo, goal: GOAL, count: 3, network: "public_web_via_proxy", capabilities: { "github.pr.create_draft": "denied" } });
  assert.deepEqual(plan.workcells.map((w) => w.name), ["attempt-1", "attempt-2", "attempt-3"]);
  assert.equal(plan.machines, "one new machine for all of them");
  assert.equal(plan.shared, true);
  assert.equal(plan.cells_have_root, false, "workcells that share a machine do not get root");
  assert.deepEqual(plan.credentials, []);
  assert.ok(labels(plan.capability_map.allowed).includes("Read from the public web"));
  assert.ok(labels(plan.capability_map.gated).some((l) => l.startsWith("Send large")), "large sends are gated");
  for (const denied of ["Push, merge or deploy on its own", "github.pr.create_draft", "Reach the Demiurge", "See a raw secret", "Change the user's own copy of the repository"]) {
    assert.ok(labels(plan.capability_map.denied).includes(denied), `"${denied}" is shown as denied`);
  }
  assert.equal(plan.posture.level, "bounded");
  assert.match(plan.posture.statement, /can leave/, "the plan says plainly that source could leave through the web");
  assert.equal(machines.all().length, machinesBefore);
  assert.equal(cells.all().length, cellsBefore);

  const sealed = await planSpawn({ repo_path: repo, goal: GOAL, network: "none", placement: "machine_each" });
  assert.equal(sealed.posture.level, "contained");
  assert.equal(sealed.cells_have_root, true, "a workcell alone on its machine may have root");
  assert.ok(labels(sealed.capability_map.denied).includes("Reach the internet"));
});

test("a signal that makes no sense is refused before anything happens", async () => {
  assert.throws(() => describeSignal({ type: "summon" }), /not a signal/);
  assert.throws(() => describeSignal({ type: "pause", cell: "nobody" }), /no agent/);
  assert.throws(() => describeSignal({ type: "spawn", goals: Array.from({ length: 9 }, () => "x") }), /at most eight/);
  assert.throws(() => describeSignal({ type: "spawn", goal: "x", network: "wide_open" }), /not a network profile/);
  assert.throws(() => describeSignal({ type: "land", cell: "all" }), /needs one agent/);
  await assert.rejects(applySignal({ type: "spawn", goal: "x", credentials: ["no-such-credential"] }), /no stored credential/);
  assert.ok(SIGNALS.every((s) => s.what && s.target), "every signal is described for the console");
});

test("a spawn signal creates what its plan said: workcells as separate Unix users on one machine", async () => {
  const done = await applySignal({ type: "spawn", repo_path: repo, goal: GOAL, count: 2, network: "approved_domains", capabilities: { "github.pr.create_draft": "denied" }, start: false }, "console");
  assert.equal(done.did, `Spawn 2 agents on ${repo}, each in a workcell of its own with the network profile approved_domains: "${GOAL}"`);
  const made = (done.result as { cells: { id: string }[] }).cells.map((c) => cells.get(c.id)!);
  [first, second] = made;
  assert.deepEqual(made.map((c) => c.name), ["attempt-1", "attempt-2"]);
  assert.equal(first.machine_id, second.machine_id);
  assert.notEqual(first.unix_user, second.unix_user);
  assert.ok(!("github.pr.create_draft" in first.capabilities));
  assert.equal(machines.get(first.machine_id)!.cells_have_root, false);
  const who = await cellShell(first, "whoami; sudo -n true 2>&1 | head -1; cat sum.py | head -1; ls /home");
  assert.match(who.output, new RegExp(`^${first.unix_user}\n`));
  assert.match(who.output, /def add/);
  const peek = await cellShell(second, `cat /home/${first.unix_user}/work/*/sum.py 2>&1; ls /home/${first.unix_user} 2>&1`);
  assert.match(peek.output, /Permission denied/, "one workcell cannot read another's files");
  const recorded = eventsFor({ type_prefix: "signal.spawn", limit: 5 }).at(-1)!;
  assert.equal((recorded.details as { source: string }).source, "console");
});

test("checkpoint, rollback, run_tests and land work through signals", async () => {
  const saved = (await applySignal({ type: "checkpoint", cell: first.name, label: "before the fix" })).result as { commit: string };
  assert.match(saved.commit, /^[0-9a-f]{40}$/);
  await cellShell(first, "printf 'def add(a, b):\\n    return a + b\\n' > sum.py && printf 'from sum import add\\nassert add(2, 3) == 5\\n' > check.py");
  const passed = (await applySignal({ type: "run_tests", cell: first.id, command: "python3 check.py" })).result as { passed: boolean };
  assert.equal(passed.passed, true);
  assert.equal(cells.get(first.id)!.tests?.passed, true, "the result is recorded on the workcell by the control plane, not claimed by the agent");
  assert.ok((await cellDiff(cells.get(first.id)!)).files.some((f) => f.path === "sum.py"));

  await applySignal({ type: "rollback", cell: first.id, commit: saved.commit });
  assert.match((await cellShell(first, "cat sum.py; ls")).output, /return a - b/);
  assert.equal((await applySignal({ type: "run_tests", cell: first.id, command: "python3 -c 'from sum import add; assert add(2, 3) == 5'" })).result && cells.get(first.id)!.tests?.passed, false);

  await cellShell(second, "printf 'def add(a, b):\\n    return a + b\\n' > sum.py && git add -A && git commit -q -m 'add, not subtract'");
  const landed = (await applySignal({ type: "land", cell: second.name })).result as { branch: string; commit: string };
  assert.equal(git("rev-parse", landed.branch).trim(), landed.commit);
  assert.equal(git("rev-parse", "--abbrev-ref", "HEAD").trim(), "main", "landing checks nothing out");
  assert.match(git("show", "main:sum.py"), /a - b/, "and merges nothing");
  assert.match(git("show", `${landed.branch}:sum.py`), /a \+ b/);
});

test("signals that widen access are marked by the code, and network signals take effect at the proxy", async () => {
  const machine = machines.get(first.machine_id)!;
  assert.equal(loosens({ type: "kill", cell: first.id }), false);
  assert.equal(loosens({ type: "set_network_profile", machine: machine.id, profile: "none" }), false);
  assert.equal(loosens({ type: "set_network_profile", machine: machine.id, profile: "public_web_via_proxy" }), true);
  assert.equal(loosens({ type: "allow_domain", machine: machine.id, domain: "example.com" }), true);
  assert.equal(loosens({ type: "set_capability_gate", cell: first.id, capability: "github.pr.create_draft", gate: "approval" }), true, "giving back a capability widens");
  // The model of this agent is on the user's own endpoint, so the agent starts with no limit of tokens.
  assert.equal(cells.get(first.id)!.limits.max_tokens, 0);
  assert.equal(loosens({ type: "set_limits", cell: first.id, max_tokens: 1000, max_minutes: 1 }), false, "a limit for an agent that has none does not widen");
  cells.save({ ...cells.get(first.id)!, limits: { ...cells.get(first.id)!.limits, max_tokens: 5000 } });
  assert.equal(loosens({ type: "set_limits", cell: first.id, max_tokens: 10000 }), true, "a higher limit widens");
  assert.equal(loosens({ type: "set_limits", cell: first.id, max_tokens: 0 }), true, "to take the limit away widens");
  assert.equal(loosens({ type: "set_limits", cell: first.id, max_tokens: 1000 }), false, "a lower limit does not widen");
  cells.save({ ...cells.get(first.id)!, limits: { ...cells.get(first.id)!.limits, max_tokens: 0 } });
  assert.equal(loosens({ type: "set_capability_gate", cell: first.id, capability: "memory.write", gate: "never" }), false);
  assert.equal(loosens({ type: "set_upload_budget", machine: machine.id, bytes: 10 }), false);
  assert.throws(() => describeSignal({ type: "grant_credential", cell: first.id, credential: "nope" }), /no stored credential/);
  assert.throws(() => describeSignal({ type: "allow_domain", machine: machine.id, domain: "not a host" }), /not a host name/);

  const fetchStatus = "curl -s -o /tmp/out -w '%{http_code}' --max-time 20 http://example.com/; echo; head -c 200 /tmp/out";
  const refused = await cellShell(first, fetchStatus);
  assert.match(refused.output, /^403\n/, "example.com is not on the approved list yet");
  assert.match(refused.output, /Shellfiend boundary: denied/);
  await applySignal({ type: "allow_domain", machine: machine.name, domain: "example.com" });
  const reached = await cellShell(first, fetchStatus);
  if (/^(000|502|504)/.test(reached.output)) console.log("  (the host has no route to example.com right now; the allowed half is not checked)");
  else assert.match(reached.output, /^200\n/, "the next request is allowed without restarting anything");
  await applySignal({ type: "set_network_profile", cell: first.name, profile: "none" });
  assert.match((await cellShell(first, fetchStatus)).output, /^403\n/);

  await applySignal({ type: "set_capability_gate", cell: first.id, capability: "memory.write", gate: "denied" });
  const call = await cellShell(first, "sf call memory.write text='the tests run with python3 check.py' 2>&1");
  assert.match(call.output, /not granted|denied/i);
});

test("stop, remove and the all target; the user reads \"stop\" for the signal kill, and a removal can stop first", async () => {
  assert.equal(describeSignal({ type: "kill", cell: first.name }), `Stop ${first.name}`);
  assert.match(describeSignal({ type: "kill", cell: "all" }), /^Stop every agent/);
  // "Shut down the agents": the ones at work are stopped, and all of them leave the list.
  assert.match(describeSignal({ type: "remove", cell: "all", stop_first: true }), /emove all \d+ agents \(.*\) and their workcells\. They leave the list\. Work that did not land is lost$/);
  // "Everyone except <agent>" is one signal, and the agent that is left out is not in it.
  const others = cells.all().filter((cell) => !cell.extension_id && cell.id !== first.id).length;
  assert.match(describeSignal({ type: "remove", cell: "all", stop_first: true, except: [first.name] }), new RegExp(`emove ${others === 1 ? "the one agent" : `all ${others} agents`} except ${first.name} \\(`));
  assert.ok(!describeSignal({ type: "remove", cell: "all", stop_first: true, except: [first.name] }).split("(")[1].split(")")[0].split(", ").includes(first.name));
  assert.match(describeSignal({ type: "kill", cell: "all", except: first.name }), new RegExp(`^Stop every agent except ${first.name}`));
  assert.throws(() => describeSignal({ type: "remove", cell: second.name, except: [first.name] }), /"except" goes with all agents/);
  await cellShell(second, "nohup sleep 600 >/dev/null 2>&1 &");
  assert.match((await cellShell(second, "pgrep -u $(id -u) -x sleep | wc -l")).output, /^1\n/);
  await applySignal({ type: "kill", cell: second.name });
  assert.equal(cells.get(second.id)!.state, "killed");
  assert.match((await cellShell(second, "pgrep -u $(id -u) -x sleep | wc -l")).output, /^0\n/, "every process of the workcell is gone");
  // An agent that did not end cannot be removed, but "stop first" stops it and then removes it.
  cells.save({ ...cells.get(second.id)!, state: "waiting" });
  await assert.rejects(applySignal({ type: "remove", cell: second.id }), /stop the agent before you remove it/);
  assert.equal(describeSignal({ type: "remove", cell: second.id, stop_first: true }), `Stop and remove ${second.name} and its workcell. Work that did not land is lost`);
  await applySignal({ type: "remove", cell: second.id, stop_first: true });
  assert.equal(cells.get(second.id), undefined);
  const gone = await cellShell(first, `id ${second.unix_user} 2>&1`);
  assert.match(gone.output, /no such user/);
  assert.match(describeSignal({ type: "pause", cell: "all" }), /every agent/);
});

test("a spoken sentence becomes a proposed spawn with its plan, and nothing is created until it is applied", { skip: !modelAnswers && "no model server answers", timeout: 300_000 }, async () => {
  const cellsBefore = cells.all().length;
  // A real model does not give the same answer each time, and now and then it leaves a part of the sentence out. The
  // claim of this test is the path from a sentence to a plan, so the model gets a second try. A miss is printed.
  const tryIt = async () => {
    const compiled = await compileSignal("Make three separate attempts to fix this failing test, each in a workcell of its own. Let them use public web docs through proxy. No secrets. No pushes. Show me diffs and tests.", repo);
    console.log(`  compiled: ${JSON.stringify(compiled.proposals.map((p) => p.signal))}${compiled.unclear ? `  unclear: ${compiled.unclear}` : ""}`);
    const proposal = compiled.proposals.find((p) => p.signal.type === "spawn");
    assert.ok(proposal, "a spawn is proposed");
    assert.equal(proposal.error, undefined);
    assert.equal(proposal.plan?.workcells.length, 3);
    assert.equal(proposal.plan?.network.profile, "public_web_via_proxy");
    assert.deepEqual(proposal.plan?.credentials, []);
    assert.ok(labels(proposal.plan!.capability_map.denied).includes("Push, merge or deploy on its own"));
    assert.ok(!labels([...proposal.plan!.capability_map.allowed, ...proposal.plan!.capability_map.gated]).includes("github.pr.create_draft"), '"no pushes" takes the draft pull request capability away');
  };
  try { await tryIt(); } catch (miss) { console.log(`  the first answer of the model missed (${String((miss as Error).message).split("\n")[0]}); one more try`); forgetTheConversationWithTheDemiurge(); await tryIt(); }
  assert.equal(cells.all().length, cellsBefore, "compiling applies nothing");

  const steer = await compileSignal(`Kill ${first.name}.`, repo);
  console.log(`  compiled: ${JSON.stringify(steer.proposals.map((p) => p.signal))}`);
  assert.equal(steer.proposals.length, 1);
  assert.equal(steer.proposals[0].signal.type, "kill");
  assert.equal(steer.proposals[0].loosens, false);
  assert.notEqual(cells.get(first.id)!.state, "killed");
});

test("for large work with a model that costs money and no limit of tokens given, the Demiurge asks one question before it proposes the spawn", { skip: !modelAnswers && "no model server answers", timeout: 600_000 }, async () => {
  models.save({ id: "costs-money", provider: "openai_compatible", base_url: "https://api.example.com/v1", model: "m", key_credential: "", context_tokens: 200000, extra_body: {} });
  forgetTheConversationWithTheDemiurge();
  try {
    const small = (await compileSignal("Use the model costs-money to correct the spelling in the README of this repository.", repo)).proposals.find((proposal) => proposal.signal.type === "spawn");
    assert.equal(small?.plan?.limits.max_tokens, 4_000_000, `small work gets the limit of a model that costs money with no question: ${JSON.stringify(small?.signal)}`);
    const asked = await compileSignal("Build a full accounting product in this repository, with a web app, reports and an importer for bank files. This is a big task of many days: use the model costs-money and let the agent use helpers.", repo);
    assert.equal(asked.proposals.filter((proposal) => proposal.signal.type === "spawn").length, 0, JSON.stringify(asked.proposals.map((proposal) => proposal.signal)));
    assert.match(asked.reply, /\?/);
    assert.match(asked.reply, /4[,.\s]?000[,.\s]?000|4 million|four million/i);
    const answered = await compileSignal("Give it 30 million tokens.", repo);
    const spawn = answered.proposals.find((proposal) => proposal.signal.type === "spawn");
    assert.ok(spawn, answered.reply);
    assert.equal(spawn!.signal.model, "costs-money");
    assert.equal(Number((spawn!.signal.limits as { max_tokens?: number }).max_tokens), 30_000_000);
  } finally { models.drop("costs-money"); }
});

test("how much to be asked is set in plain words, and nothing changes until the proposal is applied", { skip: !modelAnswers && "no model server answers", timeout: 300_000 }, async () => {
  const said = async (text: string) => {
    const compiled = await compileSignal(text, repo);
    console.log(`  "${text}"\n    → ${JSON.stringify(compiled.proposals.map((p) => p.error ? { ...p.signal, error: p.error } : p.signal))}${compiled.unclear ? `  unclear: ${compiled.unclear}` : ""}`);
    return compiled.proposals;
  };
  const stop = await said("Just let me do whatever the hell I want. Stop asking me.");
  assert.equal(stop.length, 1);
  assert.equal(stop[0].signal.type, "set_who_decides");
  assert.equal(stop[0].signal.cell, undefined, "it is for every workcell");
  assert.equal(stop[0].error, undefined);
  assert.match(stop[0].says, /^For every agent, now and later: every request that needs approval: nobody is asked/);
  assert.equal(stop[0].loosens, true, "and the interface will say that it widens access before it is applied");
  assert.deepEqual(standing().who_decides, {}, "compiling applies nothing");

  const delegate = await said("Set up an agent called Release Clerk to handle draft pull requests for me. It should allow the ones that only touch documentation or tests and ask me about anything else.");
  const define = delegate.find((p) => p.signal.type === "define_deciding_agent"), give = delegate.find((p) => p.signal.type === "set_who_decides");
  assert.ok(define && give, "an agent is defined and given the decision");
  assert.equal(define.error, undefined);
  assert.match(String(define.signal.instructions), /documentation|docs/i, "the instructions are the user's own");
  assert.equal(give.error, undefined, "the second signal can name the agent the first one creates");
  // The model writes the name as the user said it or as a name of an agent ("release-clerk"). The two are the same agent.
  assert.match(give.says, /the capability github\.pr\.create_draft: the deciding agent release[- ]clerk decides/i);
  assert.equal(decidingAgents.all().length, 1, "still only the reviewer exists");

  const one = await said(`Stop asking me about anything ${first.name} sends to the web.`);
  assert.equal(one.length, 1);
  assert.equal(one[0].signal.type, "set_who_decides");
  assert.ok([first.id, first.name].includes(String(one[0].signal.cell)));
  assert.match(one[0].says, /everything sent to or opened on the web: nobody is asked/);

  const repoOpen = await said(`Let ${first.name} do whatever it wants with this repository.`);
  assert.equal(repoOpen[0]?.signal.type, "allow_repository");
});
