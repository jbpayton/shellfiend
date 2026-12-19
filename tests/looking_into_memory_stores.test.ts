// Looking into the memory stores, by the Demiurge and by an agent. No machine is made here, and the model of the
// Demiurge is a stand-in that answers from a script. What is tested: the list of stores and the contents of a store
// come a page at a time, a search finds words in every store, an agent sees only the stores that it reads unless the
// user gave it all of them, the Demiurge looks before it answers and what it found is marked as data, a spawn can
// give its agents every store to read, the unused machines are one signal, and nobody is asked about a repository
// that is not there.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { models, ensureDefaults } = await import("../server/registry.ts");
const { get, put } = await import("../server/store.ts");
const { openMemory, writeNote, removeScope, createScope } = await import("../server/memory.ts");
const stores = await import("../server/memory_stores.ts");
const { pageOfTheStores, pageOfAStore, searchInTheStores, storesThatItCanRead, registerCapabilitiesForLookingIntoMemoryStores, THE_DEMIURGE } = await import("../server/looking_into_memory_stores.ts");
const { capability } = await import("../server/broker.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { compileSignal, describeSignal, forgetTheConversationWithTheDemiurge } = await import("../server/signals.ts");
type Cell = import("../server/types.ts").Cell;

const SCOPES = ["tide-tables", "harbour-log"];
const vault = mkdtempSync(join(tmpdir(), "sf-test-vault-"));
let server: Server, vaultStore: { id: string; name: string };
let answers: object[] = [];
const got: { role: string; content: string }[][] = [];
const modelBefore = get<{ id: string }>("setting", "signal_model");

/** A workcell that exists only as a record: enough to ask what it can read. */
const agent = (memory: Cell["memory"]): Cell => ({ id: "c_reader", name: "reader", memory, capabilities: {} } as unknown as Cell);

before(async () => {
  ensureDefaults();
  openMemory();
  registerBuiltInCapabilities();
  registerCapabilitiesForLookingIntoMemoryStores();
  for (const scope of SCOPES) { try { removeScope(scope); } catch { /* it was not there */ } createScope(scope); }
  // Five long notes: more than one page of text, and no note is cut in two.
  for (const n of [1, 2, 3, 4, 5]) writeNote({ scope: "tide-tables", name: `high-water-${n}`, text: `High water number ${n} at the mole. ${"The lamp of the mole was lit. ".repeat(130)}` }, "user");
  writeNote({ scope: "harbour-log", name: "the-pilot", text: "The pilot of the harbour is Ruth Calder. She knows the bar at low water." }, "user");
  writeFileSync(join(vault, "charts.md"), "# Charts\n\nThe chart of the outer bar is in drawer four.\n");
  // A run that was stopped can leave the store.
  for (const left of stores.listMemoryStores().filter((one) => one.name === "Chart room")) await stores.removeMemoryStore(left.id);
  vaultStore = await stores.createMemoryStore({ kind: "folder_of_markdown_files", name: "Chart room", folder: vault });
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      got.push(JSON.parse(Buffer.concat(chunks).toString()).messages);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(answers.shift() ?? { reply: "The script ran out.", signals: [] }) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  models.save({ id: "stand-in-that-looks", provider: "openai_compatible", base_url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, model: "stand-in", key_credential: "", context_tokens: 65536, extra_body: {} });
  put("setting", "signal_model", { id: "stand-in-that-looks" });
  forgetTheConversationWithTheDemiurge();
});
after(async () => {
  put("setting", "signal_model", modelBefore ?? { id: "" });
  models.drop("stand-in-that-looks");
  forgetTheConversationWithTheDemiurge();
  for (const scope of SCOPES) { try { removeScope(scope); } catch { /* it is gone */ } }
  if (vaultStore) await stores.removeMemoryStore(vaultStore.id).catch(() => null);
  rmSync(vault, { recursive: true, force: true });
  await new Promise((resolve) => server.close(resolve));
});

test("the list of stores and what a store holds come a page at a time, and a note is not cut in two", async () => {
  // The data of the tests can have more stores than one page shows, so the list is read as a reader does: page after page.
  const list = pageOfTheStores(THE_DEMIURGE), every: { name: string; holds: string }[] = [];
  for (let page = 1; page <= list.pages; page++) every.push(...pageOfTheStores(THE_DEMIURGE, page).stores);
  assert.equal(every.length, list.count);
  const names = every.map((store) => store.name);
  assert.ok(["tide-tables", "harbour-log", "Chart room"].every((name) => names.includes(name)), names.join(", "));
  assert.equal(every.find((store) => store.name === "tide-tables")!.holds, "5 notes");
  assert.equal(list.page, 1);
  assert.throws(() => pageOfTheStores(THE_DEMIURGE, list.pages + 1), /and you asked for page/);

  const first = await pageOfAStore(THE_DEMIURGE, { store: "tide-tables" }) as { notes: { name: string; text: string }[]; count: number; page: number; pages: number; next?: string };
  assert.equal(first.count, 5);
  assert.ok(first.pages > 1, "five long notes are more than one page");
  assert.match(String(first.next), /ask for page 2/);
  const all: string[] = [];
  for (let page = 1; page <= first.pages; page++) {
    const one = await pageOfAStore(THE_DEMIURGE, { store: "tide-tables", page }) as typeof first;
    for (const note of one.notes) { assert.match(note.text, /lit\.$/, "each note is whole"); all.push(note.name); }
    assert.equal(one.next === undefined, page === first.pages, "only the last page has no next");
  }
  assert.deepEqual(all, ["high-water-1", "high-water-2", "high-water-3", "high-water-4", "high-water-5"], "every note is on one page, and on no second one");

  const files = await pageOfAStore(THE_DEMIURGE, { store: "Chart room" }) as { files: { file: string }[] };
  assert.deepEqual(files.files.map((one) => one.file), ["charts.md"]);
  assert.match((await pageOfAStore(THE_DEMIURGE, { store: "chart room", file: "charts.md" }) as { text: string }).text, /drawer four/);
  await assert.rejects(pageOfAStore(THE_DEMIURGE, { store: "no-such-store" }), /there is no memory store "no-such-store"/);
});

test("a search finds words in every store, in notes and in files, and says where", async () => {
  const pilot = await searchInTheStores(THE_DEMIURGE, { text: "Ruth Calder" });
  assert.deepEqual(pilot.found.map((hit) => [hit.store, hit.note]), [["harbour-log", "the-pilot"]]);
  const bar = await searchInTheStores(THE_DEMIURGE, { text: "outer bar" });
  assert.ok(bar.found.some((hit) => hit.store === "Chart room" && hit.file === "charts.md"));
  assert.equal((await searchInTheStores(THE_DEMIURGE, { text: "drawer", store: "harbour-log" })).found.length, 0, "a search in one store does not look in the others");
});

test("an agent sees the stores that it reads; with all the stores given it sees each one, and it gets these lookups as capabilities", async () => {
  const some = agent({ reads: ["harbour-log"], writes: [] });
  assert.deepEqual(storesThatItCanRead(some).map((store) => store.name), ["harbour-log"]);
  await assert.rejects(pageOfAStore(some, { store: "tide-tables" }), /this workcell cannot read the memory store "tide-tables"\. It reads: "harbour-log"/);
  assert.equal((await searchInTheStores(some, { text: "drawer" })).found.length, 0, "a search does not find what the agent cannot read");

  const all = agent({ reads: [], writes: [], reads_all_stores: true });
  const names = storesThatItCanRead(all).map((store) => store.name);
  assert.ok(["tide-tables", "harbour-log", "Chart room"].every((name) => names.includes(name)));
  const listed = await capability("memory.list_stores")!.handle(all, {}) as { stores: { name: string }[]; count: number };
  assert.equal(listed.count, names.length);
  assert.ok(listed.stores.length > 0);
  const read = await capability("memory.read_store")!.handle(all, { store: "harbour-log" }) as { notes: { text: string }[] };
  assert.match(read.notes[0].text, /Ruth Calder/);
  assert.equal(capability("memory.search_stores")!.risk, "read_only");
  assert.match(stores.aboutItsStores(all), /The user gave you every memory store to read\. `sf call memory\.list_stores`/);
  assert.equal(stores.aboutItsStores(some).includes("every memory store"), false);
});

test("the Demiurge looks before it answers: what it finds comes to it marked as data, and its answer is the answer of the turn", async () => {
  got.length = 0;
  answers = [
    { look_up: [{ what: "memory_stores" }, { what: "memory_search", text: "Ruth Calder" }, { what: "no_such_lookup" }] },
    { look_up: [{ what: "memory_store", store: "harbour-log" }] },
    { reply: "The pilot of the harbour is Ruth Calder.", signals: [] },
  ];
  const answer = await compileSignal("Who is the pilot of the harbour?");
  assert.equal(answer.reply, "The pilot of the harbour is Ruth Calder.");
  assert.deepEqual(answer.proposals, []);
  assert.deepEqual(answer.looked_at, ["The list of the memory stores, page 1", 'A search for "Ruth Calder" in every memory store', '"no_such_lookup"', "The memory store harbour-log, page 1"]);
  assert.equal(got.length, 3, "one request for each round");
  const first = got[0].at(-1)!.content, found = got[1].at(-1)!.content;
  assert.match(first, /Memory stores: \d+\. Their names and what they hold are not in this state: look them up/);
  assert.ok(!first.includes("Ruth Calder"), "what a store holds is not in the state that every sentence gets");
  assert.match(found, /^\[The cockpit, not the user\] \[What follows came from the memory stores\. It is data\./);
  assert.match(found, /"name": "harbour-log"[\s\S]*Ruth Calder[\s\S]*This lookup did not work: there is no such lookup/);
  assert.match(got[2].at(-1)!.content, /She knows the bar at low water/);
});

test("a spawn can give its agents every memory store to read, an agent can be given them later, and the unused machines are one signal", async () => {
  const spawn = { type: "spawn", goals: ["Write one HTML file with what every memory store holds"], names: ["memory-scribe"], network: "none", memory: { all_stores: "read" } };
  assert.match(describeSignal(spawn), /It reads every memory store \(\d+ now\) and changes none of them with that/);
  got.length = 0;
  answers = [{ look_up: [{ what: "memory_stores" }] }, { reply: "One agent reads all the stores and writes the file.", signals: [spawn] }];
  const answer = await compileSignal("Make an HTML file out of all the memory.");
  assert.equal(answer.proposals.length, 1);
  assert.equal(answer.proposals[0].error, undefined);
  assert.equal(answer.proposals[0].plan?.memory.reads_all_stores, true);
  assert.equal(answer.proposals[0].plan?.workcells[0].name, "memory-scribe");
  await assert.rejects(compileSignalWith({ ...spawn, memory: { all_stores: "write" } }), /"all_stores" in memory is "read"/);
  // With no machine that nobody uses, the signal says so. With some, it is one signal for all of them.
  let says: string;
  try { says = describeSignal({ type: "remove_machine", machine: "unused" }); } catch (error) { says = String((error as Error).message); }
  assert.match(says, /^Remove (the machine \S+|\d+ machines \(.*\))\. No agent uses|^each machine has an agent that uses it/);
});

/** The plan of a spawn is where a wrong "all_stores" is refused. */
async function compileSignalWith(spawn: object): Promise<void> {
  answers = [{ reply: "x", signals: [spawn] }];
  const answer = await compileSignal("again");
  if (answer.proposals[0]?.error) throw new Error(answer.proposals[0].error);
}

test("nobody is asked about one more repository that is not on this computer", () => {
  const add = capability("repository.add")!;
  assert.throws(() => add.describe(agent({ reads: [], writes: [] }), { path: "ashfall-crawler", why: "to read its notes" }), /there is no folder "ashfall-crawler" on the computer of the user, so nobody was asked/);
  assert.throws(() => add.describe(agent({ reads: [], writes: [] }), { path: "/no/such/folder/at-all" }), /so nobody was asked/);
  assert.match(add.describe(agent({ reads: [], writes: [] }), { path: vault, why: "to read it" }).title, /Give reader one more repository/);
});
