// Memory stores: an entity the user makes, with tools that 1 to N workcells get when the store is attached to them.
// The folder kind needs nothing but this computer's disk, so those tests always run. The associative kind needs its
// Python environment and a server for embeddings; when one of them is not there, those tests are skipped and say so.
// The model is the stand-in that answers from a script, so what a workcell says is the same every time.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";
const MODEL_SERVER = "http://127.0.0.1:8090";
process.env.SHELLFIEND_ASSOCIATIVE_MEMORY_SETTINGS ??= JSON.stringify({ server_url: MODEL_SERVER, lmstudio_url: MODEL_SERVER, embed_model: "nomic-embed", decider_model: "qwen35-9b",
  sleep_model: "qwen/qwen4-35b-a3b", embed_api: "openai", decider_api: "openai", sleep_api: "openai", lms_cli: "" });

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellShell } = await import("../server/machines.ts");
const { machines, cells, models, memoryStores, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { startAgent, isRunning } = await import("../server/agent/loop.ts");
const { transcriptFor, eventsFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
const { planSpawn, spawn } = await import("../server/spawn.ts");
const { applySignal, describeSignal, loosens } = await import("../server/signals.ts");
const { associativeMemoryIsAvailable, stopTheMemoryService } = await import("../server/the_service_for_associative_memory.ts");
const stores = await import("../server/memory_stores.ts");
type Machine = import("../server/types.ts").Machine;
type Cell = import("../server/types.ts").Cell;

const embeddingsAnswer = await fetch(`${MODEL_SERVER}/v1/models`, { signal: AbortSignal.timeout(4000) }).then(async (r) => JSON.stringify(await r.json()).includes("nomic-embed"), () => false);
const associativeCannotRun = !associativeMemoryIsAvailable().available ? "the Python environment for associative stores is not installed"
  : !embeddingsAnswer ? "no server for embeddings answers" : false;

type Step = { say?: string; bash?: string; finish?: string };
let script: Step[] = [];
let asked = 0;
/** The messages of the latest request, as the model would have read them. */
let lastMessages: { role: string; content: string }[] = [];
let server: Server;
let machine: Machine;
const folders: string[] = [];
const made: string[] = [];

before(async () => {
  ensureDefaults();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      lastMessages = JSON.parse(Buffer.concat(chunks).toString()).messages;
      const step = script[asked++] ?? { finish: "The script ran out." };
      const call = step.bash !== undefined ? { name: "bash", arguments: { command: step.bash } } : step.finish !== undefined ? { name: "finish", arguments: { summary: step.finish } } : null;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        choices: [{ finish_reason: call ? "tool_calls" : "stop", message: { role: "assistant", content: step.say ?? "",
          ...(call ? { tool_calls: [{ id: `call_${asked}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } : {}) } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  models.save({ id: "scripted", provider: "openai_compatible", base_url: `http://127.0.0.1:${port}/v1`, model: "scripted", key_credential: "", context_tokens: 65536, extra_body: {} });
  registerBuiltInCapabilities();
  stores.registerCapabilitiesForMemoryStores();
  stores.startCapturingForMemoryStores();
  await startChannel();
  machine = await createMachine({ name: "memory-store-test", network: { profile: "none" } });
});

after(async () => {
  for (const id of made) {
    if (!memoryStores.get(id)) continue;
    const { kept_at } = await stores.removeMemoryStore(id);
    if (kept_at) rmSync(kept_at, { recursive: true, force: true });
  }
  models.drop("scripted");
  server.close();
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  stopTheMemoryService();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

function vault(files: Record<string, string>): string {
  const folder = mkdtempSync(join(tmpdir(), "sf-test-vault-"));
  folders.push(folder);
  for (const [file, text] of Object.entries(files)) { mkdirSync(join(folder, file, ".."), { recursive: true }); writeFileSync(join(folder, file), text); }
  return folder;
}
const idle = (name: string, goal = "Wait for the user.") => createCell({ machine_id: machine.id, name, goal, model: "scripted", limits: { max_turns: 20, max_minutes: 5 } });
const call = async (cell: Cell, words: string) => (await cellShell(cell, `sf call ${words} 2>&1`)).output;
const ended = async (cell: { id: string }) => { while (isRunning(cell.id)) await new Promise((r) => setTimeout(r, 150)); return cells.get(cell.id)!; };
const until = async (holds: () => boolean | Promise<boolean>, what: string, ms = 60_000) => {
  for (const started = Date.now(); Date.now() - started < ms;) { if (await holds()) return; await new Promise((done) => setTimeout(done, 400)); }
  assert.fail(`never happened: ${what}`);
};
const view = (id: string) => stores.listMemoryStores().find((store) => store.id === id)!;
const attachmentsIn = (cell: { id: string }) => cells.get(cell.id)!.memory.stores ?? [];

let theVault = "";
let vaultId = "";

test("a folder of markdown files becomes a memory store, and a workcell gets its tools only while the store is attached", { timeout: 180_000 }, async () => {
  theVault = vault({ "Inbox.md": "- Call the harbor office about the tide tables\n", "Projects/Tide tables.md": "# Tide tables\n\nThe almanac for the west pier is printed in March.\n", "picture.png": "not markdown" });
  const store = await stores.createMemoryStore({ kind: "folder_of_markdown_files", name: "Test vault", folder: theVault });
  made.push(vaultId = store.id);
  assert.equal(store.kind_name, "Folder of markdown files");
  assert.match(store.holds, /^2 files/, "only the markdown files count");
  assert.deepEqual([store.can_capture, store.can_inject, store.attached.length], [false, false, 0]);
  await assert.rejects(stores.createMemoryStore({ kind: "folder_of_markdown_files", name: "Second name", folder: theVault }), /is a memory store already/);
  await assert.rejects(stores.createMemoryStore({ kind: "folder_of_markdown_files", name: "test VAULT", folder: vault({}) }), /named "test VAULT" already/);
  await assert.rejects(stores.createMemoryStore({ kind: "folder_of_markdown_files", name: "Whole home", folder: homedir() }), /cannot be a memory store/);
  assert.equal(readFileSync(join(theVault, "Inbox.md"), "utf8"), "- Call the harbor office about the tide tables\n");
  assert.ok(!existsSync(join(theVault, ".git")), "nothing is written into the user's folder for the history");

  const cell = await idle("reads-the-vault");
  assert.match(await call(cell, "memory.files.list"), /does not have \\"memory\.files\.list\\"/);

  // Attaching gives the workcell something it did not have, so a spoken or typed signal becomes a proposal.
  const attach = { type: "attach_memory_store", cell: cell.name, store: "Test vault", tools: "read" };
  assert.equal(loosens(attach), true);
  assert.match(describeSignal(attach), /Test vault/);
  await applySignal(attach);
  assert.deepEqual(attachmentsIn(cell), [{ store: store.id, tools: "read", captures: false, injects: false }]);
  assert.equal(cells.get(cell.id)!.capabilities["memory.files.read"], "free");
  assert.equal(cells.get(cell.id)!.capabilities["memory.files.write"], undefined);
  assert.equal(cells.get(cell.id)!.capabilities["memory.recall"], undefined, "the tools of another kind of store do not come with it");
  assert.deepEqual(view(store.id).attached.map((a) => [a.cell_name, a.tools]), [["reads-the-vault", "read"]]);

  assert.match(await call(cell, "memory.files.list"), /Projects\/Tide tables\.md/);
  assert.match(await call(cell, 'memory.files.search text="harbor office"'), /Inbox\.md/);
  assert.match(await call(cell, 'memory.files.read file="Projects/Tide tables.md"'), /printed in March/);
  assert.match(await call(cell, "memory.files.read file=../../../etc/hostname"), /"status": "error"/);
  assert.match(await call(cell, "memory.files.read file=picture.png"), /"status": "error"/);
  assert.match(await call(cell, 'memory.files.append file=Inbox.md text="- Buy a tide clock"'), /does not have \\"memory\.files\.append\\"/);

  await applySignal({ type: "attach_memory_store", cell: cell.name, store: store.id, tools: "read_and_write" });
  assert.equal(cells.get(cell.id)!.capabilities["memory.files.append"], "logged");
  assert.doesNotMatch(await call(cell, 'memory.files.append file=Inbox.md text="- Buy a tide clock"'), /"status": "error"/);
  assert.match(readFileSync(join(theVault, "Inbox.md"), "utf8"), /harbor office[^]*Buy a tide clock/);

  // The write is a commit with the name of the workcell, and the user can put the folder back to how it was before it.
  const history = await stores.historyOfStore(store.id);
  assert.equal(history[0].cell_id, cell.id);
  assert.match(history[0].summary, /Inbox\.md/);
  assert.deepEqual((await stores.changeOfStore(store.id, history[0].commit)).files.map((f) => f.file), ["Inbox.md"]);
  await stores.putStoreBack(store.id, history[0].commit, false);
  assert.equal(readFileSync(join(theVault, "Inbox.md"), "utf8"), "- Call the harbor office about the tide tables\n");
  await stores.putStoreBack(store.id, history[0].commit, true);
  assert.match(readFileSync(join(theVault, "Inbox.md"), "utf8"), /Buy a tide clock/);

  await applySignal({ type: "detach_memory_store", cell: cell.name, store: "Test vault" });
  assert.deepEqual(attachmentsIn(cell), []);
  assert.equal(cells.get(cell.id)!.capabilities["memory.files.read"], undefined);
  assert.match(await call(cell, "memory.files.list"), /This workcell does not have/);
  assert.equal(view(store.id).attached.length, 0);
});

test("a spawn request attaches a store that exists and makes a new one; the new store is made one time for all the workcells", { timeout: 180_000 }, async () => {
  const request = { goal: "Sort the notes about the harbor.", count: 2, placement: machine.id, model: "scripted", start: false,
    memory: { stores: [{ store: "Test vault", tools: "read" }], new_store: { kind: "folder_of_markdown_files", name: "Fresh vault", folder: vault({ "Start.md": "Nothing yet.\n" }) } } };
  const plan = await planSpawn(request);
  assert.deepEqual(plan.memory_stores.map((s) => [s.name, s.is_new, s.tools]), [["Test vault", false, "read"], ["Fresh vault", true, "read_and_write"]]);
  assert.equal(plan.memory_stores[1].kind_name, "Folder of markdown files");
  assert.ok(!memoryStores.all().some((store) => store.name === "Fresh vault"), "a plan makes nothing");
  await assert.rejects(planSpawn({ ...request, memory: { stores: ["No such store"] } }), /no memory store/i);
  await assert.rejects(planSpawn({ ...request, memory: { new_store: { kind: "folder_of_markdown_files", name: "Test vault", folder: vault({}) } } }), /named "Test vault" already/);

  const { cells: spawned } = await spawn(request);
  assert.equal(spawned.length, 2);
  const fresh = memoryStores.all().filter((store) => store.name === "Fresh vault");
  assert.equal(fresh.length, 1);
  made.push(fresh[0].id);
  for (const cell of spawned) {
    assert.deepEqual(attachmentsIn(cell).map((a) => [a.store, a.tools]), [[vaultId, "read"], [fresh[0].id, "read_and_write"]]);
    assert.equal(cells.get(cell.id)!.capabilities["memory.files.write"], "logged");
  }
  // The new store is in the list of stores as any other store is, with both workcells on it.
  assert.equal(view(fresh[0].id).attached.length, 2);
  assert.equal(view(fresh[0].id).created_by, "the user");
  assert.equal(view(fresh[0].id).holds, "1 file");

  // With two folders attached, a write must say which one; a read looks in the one that is named.
  const first = cells.get(spawned[0].id)!;
  assert.match(await call(first, 'memory.files.read file=Start.md store="Fresh vault"'), /Nothing yet/);
  assert.match(await call(first, 'memory.files.write file=New.md text=hello store="Test vault"'), /can read the memory store \\"Test vault\\" but cannot write to it/);
  assert.doesNotMatch(await call(first, 'memory.files.write file=New.md text=hello store="Fresh vault"'), /"status": "error"/);
  assert.match(await call(cells.get(spawned[1].id)!, 'memory.files.read file=New.md store="Fresh vault"'), /hello/, "the other workcell reads what the first one wrote");
  assert.equal(view(fresh[0].id).holds, "2 files", "the list shows the new file with nobody opening the store");

  // A new name changes nothing else: the attachments are by id, and a workcell names the store by its new name.
  assert.throws(() => stores.renameMemoryStore(fresh[0].id, "test vault"), /named "test vault" already/);
  assert.equal(stores.renameMemoryStore(fresh[0].id, "Harbor vault").name, "Harbor vault");
  assert.equal(view(fresh[0].id).attached.length, 2);
  assert.match(stores.aboutItsStores(first), /"Harbor vault": a folder of markdown files/);
  assert.match(await call(first, 'memory.files.read file=Start.md store="Harbor vault"'), /Nothing yet/);
  assert.match(await call(first, 'memory.files.read file=Start.md store="Fresh vault"'), /"status": "error"/);
});

test("a workcell at work is told one time when a store is attached to it", { timeout: 120_000 }, async () => {
  script = [{ bash: "sleep 4" }, { bash: "true" }, { finish: "Done." }]; asked = 0;
  const cell = await idle("told-while-it-works", "Wait a moment, then finish.");
  startAgent(cell.id);
  await until(() => transcriptFor(cell.id).some((m) => m.role === "assistant"), "the agent is at its first command");
  assert.ok(!lastMessages[0].content.includes("Memory stores attached to you"), "a workcell with no store is told nothing about stores");
  await applySignal({ type: "attach_memory_store", cell: cell.name, store: "Test vault", tools: "read" });
  await ended(cell);
  const told = lastMessages.filter((m) => m.role === "user" && m.content.includes("The memory stores attached to you changed."));
  assert.equal(told.length, 1);
  assert.match(told[0].content, /"Test vault": a folder of markdown files[^]*sf call memory\.files\.read/);
  assert.doesNotMatch(told[0].content, /memory\.files\.write/, "it is not told of tools it does not have");
});

test("the work of a workcell is kept in an associative store with no tool call, and another workcell gets it with tools and with its message", { skip: associativeCannotRun, timeout: 600_000 }, async () => {
  // The store is made by the spawn request, as the user makes one in the spawn form.
  script = [{ say: "I will read the notice at the harbor.", bash: "echo 'Notice: the harbor gate opens at 0615 on weekdays.'" },
    { finish: "The harbor gate opens at 06:15 on weekdays. The pilot boat is named Kittiwake." }]; asked = 0;
  const { cells: [writer] } = await spawn({ goal: "Find when the harbor gate opens.", names: ["finds-the-gate-time"], placement: machine.id, model: "scripted", memory: { new_store: { name: "Harbor research" } } });
  const store = memoryStores.all().find((s) => s.name === "Harbor research")!;
  made.push(store.id);
  assert.equal(store.kind, "associative", "associative is the kind when the request names none");
  assert.deepEqual(attachmentsIn(writer), [{ store: store.id, tools: "read_and_write", captures: true, injects: true }]);
  await ended(writer);
  assert.match(lastMessages[0].content, /"Harbor research": an associative memory store[^]*What you say and do is kept in it for you/);
  assert.ok(!transcriptFor(writer.id).some((m) => m.role === "assistant" && JSON.stringify(m).includes("sf call memory.")), "the workcell called no memory tool");

  const recall = async (query: string) => JSON.stringify(await stores.useToolOfStore(store.id, "recall", { query }, "user"));
  await until(async () => (await recall("What is the pilot boat named?")).includes("Kittiwake"), "the work of the workcell is in the store", 90_000);
  assert.match(await recall("When does the harbor gate open?"), /0615|06:15/);

  // A second workcell reads the same store. It gets the tools that read, and nothing it does is kept.
  const { cells: [reader] } = await spawn({ goal: "What is the name of the pilot boat at the harbor?", names: ["asks-the-store"], placement: machine.id, model: "scripted", start: false,
    memory: { stores: [{ store: "Harbor research", tools: "read", captures: false }] } });
  assert.deepEqual(attachmentsIn(reader), [{ store: store.id, tools: "read", captures: false, injects: true }]);
  assert.equal(view(store.id).attached.length, 2);
  assert.match(await call(cells.get(reader.id)!, 'memory.recall query="the name of the pilot boat"'), /Kittiwake/);
  assert.match(await call(cells.get(reader.id)!, 'memory.remember content="The gate is painted green."'), /does not have \\"memory\.remember\\"/);

  // Related lines come with the goal, as a message of the control plane after it. The workcell asks for nothing.
  script = [{ finish: "The pilot boat is named Kittiwake." }]; asked = 0;
  startAgent(reader.id);
  await ended(reader);
  const given = lastMessages.find((m) => m.role === "user" && m.content.includes("Lines from your memory stores"));
  assert.ok(given, "the lines came with the goal");
  assert.match(given.content, /From the memory store "Harbor research"/);
  assert.match(given.content, /Kittiwake/);
  assert.doesNotMatch(given.content, /Sophia/, "the engine's own name is not shown to the workcell");

  // The history: the captured work is a change by the first workcell, and the store can go back to before it and forward again.
  await stores.checkpointNow(store.id, undefined, "A checkpoint for the test");
  const history = await stores.historyOfStore(store.id);
  const kept = history.find((change) => change.cell_id === writer.id && /of its work kept/.test(change.summary));
  assert.ok(kept, `a change by the workcell is in the history: ${history.map((c) => c.summary).join(" | ")}`);
  assert.match(view(store.id).holds, /^[1-9]\d* lines?, /, "the list of stores shows the lines, with nobody opening the store");
  assert.ok((await stores.changeOfStore(store.id, kept.commit)).tables.some((t) => t.lines_added > 0));
  await stores.putStoreBack(store.id, kept.commit, false);
  assert.match(view(store.id).holds, /^0 lines, /);
  assert.doesNotMatch(await recall("What is the pilot boat named?"), /Kittiwake/);
  await stores.putStoreBack(store.id, kept.commit, true);
  assert.match(await recall("What is the pilot boat named?"), /Kittiwake/);
  assert.ok(eventsFor({ limit: 400 }).some((e) => e.type === "memory_store.put_back"));

  // The settings are the engine's, with its names for things replaced by words that say what they are.
  const { fields } = await stores.settingsOfStore(store.id) as { fields: { key: string; label: string; description: string }[] };
  assert.ok(fields.length > 20);
  for (const field of fields) assert.doesNotMatch(`${field.label} ${field.description}`, /Sophia|\bNight\b|\bSleep\b|the night/, `the words of the setting ${field.key}`);

  // Removing the store takes it from each workcell with its tools. The files are kept in a place the answer names.
  const { kept_at } = await stores.removeMemoryStore(store.id);
  assert.deepEqual([attachmentsIn(writer), attachmentsIn(reader)], [[], []]);
  assert.equal(cells.get(reader.id)!.capabilities["memory.recall"], undefined);
  assert.equal(memoryStores.get(store.id), undefined);
  assert.ok(kept_at && existsSync(join(kept_at, "config.yaml")));
  rmSync(kept_at!, { recursive: true, force: true });
});
