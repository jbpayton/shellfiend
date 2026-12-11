// The repositories of the user: the list, and the ways to add one. What is tested, with a real machine and a stand-in
// for the model of the Demiurge: a new repository is made in the folder for repositories with a first commit, and a
// name that is not one folder name is refused. A repository on this computer is added by a path inside it. An
// address that is not https, or that has a password in it, is refused, and a fetch that fails leaves no folder. The
// work of an agent that began with no repository becomes a repository, and after that its work folder has a diff and
// lands as each other workspace does. An agent asks for a new repository, the request needs approval by default, and
// after it the agent has a clone. The list says how each repository came and which agents work on it. The Demiurge
// proposes a new repository and an agent on it in one answer.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";
const folder = mkdtempSync(join(tmpdir(), "sf-test-repositories-"));
process.env.SHELLFIEND_REPOSITORIES_DIR = folder;

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellShell, landBranch, removeCell, workspacesOf } = await import("../server/machines.ts");
const { machines, cells, models, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { capability } = await import("../server/broker.ts");
const { get, put, remove, list, eventsFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
const { compileSignal, applySignal, describeSignal, forgetTheConversationWithTheDemiurge } = await import("../server/signals.ts");
const repositories = await import("../server/the_repositories_of_the_user.ts");
type Cell = import("../server/types.ts").Cell;
type Machine = import("../server/types.ts").Machine;

let server: Server;
let machine: Machine;
let answers: object[] = [];
const got: any[] = [];
const modelBefore = get<{ id: string }>("setting", "signal_model");
const gitIn = (path: string, ...args: string[]): string => execFileSync("git", ["-C", path, ...args], { encoding: "utf8" }).trim();
const onTheList = async (name: string) => (await repositories.listRepositories()).repositories.find((one) => one.name === name);

before(async () => {
  ensureDefaults();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      got.push(JSON.parse(Buffer.concat(chunks).toString() || "{}"));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(answers.shift() ?? { reply: "The script ran out.", signals: [] }) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  models.save({ id: "stand-in-for-repositories", provider: "openai_compatible", base_url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, model: "stand-in", key_credential: "", context_tokens: 65536, extra_body: {} });
  put("setting", "signal_model", { id: "stand-in-for-repositories" });
  forgetTheConversationWithTheDemiurge();
  registerBuiltInCapabilities();
  repositories.registerRepositoriesForAgents();
  await startChannel();
  machine = await createMachine({ name: "repositories-test", network: { profile: "none" } });
});

after(async () => {
  put("setting", "signal_model", modelBefore ?? { id: "" });
  forgetTheConversationWithTheDemiurge();
  models.drop("stand-in-for-repositories");
  // The records of this test go: the folder for repositories of the test is removed.
  for (const one of list<{ id: string; path: string }>("repository_of_the_user")) if (one.path.startsWith(folder)) remove("repository_of_the_user", one.id);
  server.closeAllConnections(); server.close();
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  rmSync(folder, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("a new repository is made in the folder for repositories with a first commit, and a name that is not one folder name is refused", async () => {
  const made = await repositories.makeRepository("tide engine");
  assert.deepEqual([made.name, made.path, made.how], ["tide-engine", join(folder, "tide-engine"), "made"]);
  assert.equal(gitIn(made.path, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(gitIn(made.path, "log", "--format=%s"), "Start of the repository", "an agent can start on it: it has a commit");
  const listed = (await onTheList("tide-engine"))!;
  assert.deepEqual([listed.how, listed.branch, listed.head?.subject, listed.uncommitted, listed.agents.length, listed.in_the_folder_for_repositories], ["made", "main", "Start of the repository", 0, 0, true]);
  await assert.rejects(repositories.makeRepository("tide-engine"), /there is a folder .*tide-engine already\. Give the new repository a different name/);
  for (const bad of ["", "../outside", "a/b", ".hidden", "x".repeat(61)]) await assert.rejects(repositories.makeRepository(bad), /cannot be the name of a repository/, bad);
  assert.equal(describeSignal({ type: "make_repository", name: "star atlas" }), `Make a new, empty repository star-atlas at ${join(folder, "star-atlas")}`);
  assert.ok(!existsSync(join(folder, "star-atlas")), "a description makes nothing");
});

test("a repository on this computer is added by a path inside it, and the user takes one off the list with its files left", async () => {
  const elsewhere = mkdtempSync(join(tmpdir(), "sf-test-own-repository-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "main", elsewhere]);
    mkdirSync(join(elsewhere, "src"));
    const added = await repositories.addRepositoryFromAFolder(join(elsewhere, "src"));
    assert.deepEqual([added.path, added.how], [elsewhere, "from_a_folder"]);
    assert.equal((await onTheList(added.name))!.in_the_folder_for_repositories, false);
    await assert.rejects(repositories.addRepositoryFromAFolder(tmpdir()), /is not a git repository on this computer/);
    repositories.takeOffTheList(added.id);
    assert.equal(await onTheList(added.name), undefined);
    assert.ok(existsSync(join(elsewhere, ".git")), "the files stay");
    assert.ok(!repositories.repositoriesInBrief().some((one) => one.path === elsewhere));
    // An agent that is started on it puts it back.
    repositories.anAgentWorksOn(elsewhere);
    assert.ok(await onTheList(added.name));
    remove("repository_of_the_user", added.id);
  } finally { rmSync(elsewhere, { recursive: true, force: true }); }
});

test("only a public https address is fetched, and a fetch that fails leaves no folder", { timeout: 60_000 }, async () => {
  assert.deepEqual(repositories.addressOfARepository("github.com/example/star-map.git"), { address: "https://github.com/example/star-map.git", name: "star-map" });
  assert.deepEqual(repositories.addressOfARepository("https://example.org/a/tide.tables/?tab=readme#top"), { address: "https://example.org/a/tide.tables/", name: "tide.tables" });
  assert.throws(() => repositories.addressOfARepository("http://example.org/a/b"), /from an https address only/);
  assert.throws(() => repositories.addressOfARepository("file:///etc"), /from an https address only/);
  assert.throws(() => repositories.addressOfARepository("ssh://git@example.org/a/b"), /from an https address only/);
  assert.throws(() => repositories.addressOfARepository("https://user:secret@example.org/a/b"), /a name or a password in it/);
  assert.throws(() => repositories.addressOfARepository("https://example.org/"), /has no repository in it/);
  assert.throws(() => repositories.addressOfARepository("--upload-pack=touch /tmp/x"), /is not a web address|https address only/);
  await assert.rejects(repositories.addRepositoryFromAnAddress("https://127.0.0.1:1/nobody/nothing.git"), /the Demiurge could not fetch https:\/\/127\.0\.0\.1:1\/nobody\/nothing\.git/);
  assert.ok(!existsSync(join(folder, "nothing")));
  assert.equal(await onTheList("nothing"), undefined);
  assert.match(describeSignal({ type: "add_repository_from_address", address: "github.com/example/star-map" }), new RegExp(`^Fetch the repository at https://github\\.com/example/star-map to ${join(folder, "star-map")} and put it on your list as star-map\\. The Demiurge fetches it\\. Nothing in it is run$`));
});

test("the work of an agent that began with no repository becomes a repository, and its later work has a diff and lands", { timeout: 180_000 }, async () => {
  const cell = await createCell({ machine_id: machine.id, name: "signal-decoder", goal: "Build a decoder.", model: "stand-in-for-repositories" });
  assert.equal(cell.workspace, null);
  await cellShell(cell, "cd ~/work && echo 'print(\"decoded\")' > decoder.py && git add decoder.py && git commit -q -m 'A decoder' && echo 'not committed yet' > notes.txt");
  assert.equal(describeSignal({ type: "save_work_as_repository", cell: cell.name }), `Keep the work of signal-decoder as the new repository signal-decoder at ${join(folder, "signal-decoder")}. What is not committed in its work folder is committed first`);
  await applySignal({ type: "save_work_as_repository", cell: cell.name, name: "decoder" }, "console");
  const path = join(folder, "decoder");
  assert.equal(readFileSync(join(path, "decoder.py"), "utf8"), 'print("decoded")\n');
  assert.equal(readFileSync(join(path, "notes.txt"), "utf8"), "not committed yet\n", "what was not committed came with it");
  assert.equal(gitIn(path, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(gitIn(path, "remote"), "", "the new repository points at no folder of the Demiurge");
  const listed = (await onTheList("decoder"))!;
  assert.deepEqual([listed.how, listed.agent, listed.agents.map((one) => one.name)], ["from_the_work_of_an_agent", "signal-decoder", ["signal-decoder"]]);
  // The work folder is a clone of the new repository now: more work lands in it as a branch.
  const now = cells.get(cell.id)!;
  assert.deepEqual([now.workspace!.repo_path, now.workspace!.base_branch, now.workspace!.base_commit], [path, "main", gitIn(path, "rev-parse", "HEAD")]);
  await cellShell(now, "cd ~/work && echo '# faster' >> decoder.py && git commit -qam 'Faster'");
  const landed = await landBranch(now);
  assert.equal(gitIn(path, "log", "-1", "--format=%s", landed.branch), "Faster");
  assert.equal((await onTheList("decoder"))!.branches_from_agents, 1);
  // A second time is refused, and so is an agent that has a repository.
  assert.throws(() => describeSignal({ type: "save_work_as_repository", cell: cell.name }), /is a clone of the repository decoder already\. Land its branch there/);
  assert.throws(() => repositories.takeOffTheList(listed.id), /signal-decoder works on decoder\. Remove that agent first/);
  await removeCell(cells.get(cell.id)!);
  assert.equal(repositories.takeOffTheList(listed.id).name, "decoder");
});

test("an agent asks for a new repository: the request needs approval by default, and after it the agent has a clone", { timeout: 180_000 }, async () => {
  const definition = capability(repositories.MAKE_A_REPOSITORY)!;
  assert.deepEqual([definition.default_gate, definition.for_each_agent], ["approval", true]);
  const cell: Cell = await createCell({ machine_id: machine.id, name: "relay-team-lead", goal: "Build a relay with your helpers.", model: "stand-in-for-repositories" });
  const asked = definition.describe(cell, { name: "relay-protocol", why: "The three of us need one place for the protocol and its tests." });
  assert.equal(asked.title, "relay-team-lead asks for a new repository: relay-protocol");
  assert.match(asked.explanation, new RegExp(`makes an empty repository at ${join(folder, "relay-protocol")} and puts it on your list`));
  assert.equal(asked.payload_sample, "The three of us need one place for the protocol and its tests.");
  // The user set the gate of this agent to "free": the call goes through.
  cells.save({ ...cells.get(cell.id)!, capabilities: { ...cells.get(cell.id)!.capabilities, [repositories.MAKE_A_REPOSITORY]: "free" } });
  const out = (await cellShell(cell, 'sf call repository.make name=relay-protocol why="The three of us need one place for the protocol and its tests." 2>&1')).output;
  assert.match(out, /The repository relay-protocol is made\. Your clone of it is in \/home\/[\w-]+\/relay-protocol, on the branch shellfiend\/relay-team-lead-/);
  assert.match(out, /An agent in a different workcell gets a clone of its own when the user gives it this repository/);
  assert.equal((await cellShell(cell, "cd ~/relay-protocol && git log --format=%s")).output.trim(), "Start of the repository");
  assert.deepEqual(workspacesOf(cells.get(cell.id)!).map((one) => one.repo_path), [join(folder, "relay-protocol")]);
  const listed = (await onTheList("relay-protocol"))!;
  assert.deepEqual([listed.how, listed.agent, listed.agents.map((one) => one.name)], ["made", "relay-team-lead", ["relay-team-lead"]]);
  assert.ok(eventsFor({ limit: 100 }).some((event) => event.type === "repository.made" && event.summary.startsWith("The agent relay-team-lead asked for a new repository, and it is made: relay-protocol")));
  assert.match((await cellShell(cell, 'sf call repository.make name=relay-protocol why="again" 2>&1')).output, /there is a folder .* already\. Give the new repository a different name/);
});

test("the Demiurge knows the repositories of the user, and proposes a new repository and an agent on it in one answer", { timeout: 120_000 }, async () => {
  got.length = 0;
  answers = [{ reply: "I propose a new repository and an agent on it.", signals: [{ type: "make_repository", name: "orbit-ledger" }, { type: "spawn", goals: ["Write the first version of the ledger."], repo_path: join(folder, "orbit-ledger"), network: "none", model: "stand-in-for-repositories", names: ["ledger-writer"], placement: machine.id }] }];
  const compiled = await compileSignal("Make a repository called orbit-ledger and put an agent on it.");
  const state = String(got[0].messages.at(-1).content);
  assert.match(state, new RegExp(`The repositories of the user: [^\\n]*tide-engine \\(${join(folder, "tide-engine")}\\)`));
  assert.match(state, new RegExp(`New repositories go into the folder ${folder}\\n`));
  assert.deepEqual(compiled.proposals.map((one) => [one.signal.type, one.error ?? "", one.after_step ?? 0]), [["make_repository", "", 0], ["spawn", "", 1]]);
  // The user confirms: the steps are applied in their order, and the agent starts on the new repository.
  await applySignal(compiled.proposals[0].signal, "console");
  const made = (await applySignal({ ...compiled.proposals[1].signal, start: false }, "console")).result as { cells: { id: string }[] };
  assert.equal(cells.get(made.cells[0].id)!.workspace!.repo_path, join(folder, "orbit-ledger"));
  assert.deepEqual((await onTheList("orbit-ledger"))!.agents.map((one) => one.name), ["ledger-writer"]);
});
