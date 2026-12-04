// Plugins add to the Demiurge and to the cockpit, and they are found while the Demiurge runs. The work list is the
// first one. The model is a stand-in that answers each agent from a script of its own.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellShell } = await import("../server/machines.ts");
const { machines, cells, models, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { registerCapabilitiesForStandingUpWorkcells } = await import("../server/workcells_standing_up_workcells.ts");
const { findPlugins, setPlugin, answerOfAPlugin, cockpitPartOf, linesOfPluginsFor } = await import("../server/plugins.ts");
const { DATA_DIR } = await import("../server/store.ts");
const { startAgent, isRunning, kill } = await import("../server/agent/loop.ts");
const { applySignal } = await import("../server/signals.ts");
const { eventsFor, transcriptFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
type Machine = import("../server/types.ts").Machine;
type Cell = import("../server/types.ts").Cell;

type Step = { bash?: string; finish?: string; test_command?: string };
/** A script for every workcell whose first goal contains the marker. A workcell with no script finishes at once. */
const scripts = new Map<string, { steps: Step[]; asked: number; largest_request?: number; last_messages?: { role: string; content: string }[] }>();
let server: Server;
let repo = "", repoWithAnOldFailure = "";
let machine: Machine;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function repository(files: Record<string, string>): string {
  const path = mkdtempSync(join(tmpdir(), "sf-test-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", path]);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
  execFileSync("git", ["-C", path, "add", "-A"]);
  execFileSync("git", ["-C", path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]);
  return path;
}

before(async () => {
  ensureDefaults();
  for (const cell of cells.all()) if (machines.get(cell.machine_id)?.state !== "running") cells.drop(cell.id);
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const messages: { role: string; content: string }[] = JSON.parse(Buffer.concat(chunks).toString()).messages;
      const goal = messages[1]?.content ?? "";
      const script = [...scripts.entries()].find(([marker]) => goal.includes(marker))?.[1];
      if (script) {
        script.largest_request = Math.max(script.largest_request ?? 0, messages.reduce((sum, m: any) => sum + (m.content ?? "").length + (m.tool_calls ?? []).reduce((s: number, c: any) => s + c.function.arguments.length, 0), 0));
        script.last_messages = messages;
      }
      const step: Step = script?.steps[script.asked++] ?? { finish: "Done." };
      const call = step.bash !== undefined ? { name: "bash", arguments: { command: step.bash } }
        : { name: "finish", arguments: { summary: step.finish ?? "Done.", ...(step.test_command ? { test_command: step.test_command } : {}) } };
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
  models.save({ id: "scripted-small", provider: "openai_compatible", base_url: `http://127.0.0.1:${port}/v1`, model: "scripted", key_credential: "", context_tokens: 6000, extra_body: {} });
  repo = repository({ "pricing.py": "def total(prices):\n    return sum(prices)\n" });
  // The test of this repository fails from the start: the file that it looks for was never there.
  repoWithAnOldFailure = repository({ "pricing.py": "def total(prices):\n    return sum(prices)\n", "check.sh": "echo looked for never-there.txt; test -f never-there.txt\n" });
  registerBuiltInCapabilities();
  registerCapabilitiesForStandingUpWorkcells();
  await startChannel();
  machine = await createMachine({ name: "plugins-test", network: { profile: "none" } });
});

after(async () => {
  for (const cell of cells.all()) if (isRunning(cell.id)) await kill(cell.id, "the test ended").catch(() => {});
  models.drop("scripted");
  models.drop("scripted-small");
  server.close();
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  for (const path of [repo, repoWithAnOldFailure]) if (path) rmSync(path, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

async function agent(name: string, marker: string, steps: Step[], more: Partial<Parameters<typeof createCell>[0]> = {}): Promise<Cell> {
  scripts.set(marker, { steps, asked: 0 });
  const cell = await createCell({ machine_id: machine.id, name, goal: `${marker}: do the work.`, model: "scripted", repo_path: repo, limits: { max_minutes: 5 }, ...more });
  startAgent(cell.id);
  return cell;
}
const untilEnded = async (cell: Cell) => { while (isRunning(cell.id)) await sleep(200); return cells.get(cell.id)!; };
const toolResults = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "tool").map((m) => String(m.content));
const userMessages = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "user").map((m) => String(m.content));
const inWorkcell = async (cell: Cell, command: string) => (await cellShell(cell, command, { timeout_ms: 30_000 })).output.trim();


const say = (cell: Cell, n: number) => toolResults(cell)[n];

test("a plugin that is off does not exist for an agent; turned on, each agent has its commands with no change to the agent; turned off, they are gone", { timeout: 180_000 }, async () => {
  await setPlugin("work-list", false);
  const found = findPlugins().find((plugin) => plugin.id === "work-list")!;
  assert.deepEqual([found.name, found.shipped, found.on, found.problem], ["Work list", true, false, undefined]);
  const before = await untilEnded(await agent("no-plugin", "NO-PLUGIN", [{ bash: "sf caps | grep -c work[.]list; sf call work.list" }, { finish: "Done." }]));
  assert.match(say(before, 0), /^0\n[\s\S]*There is no capability named \\"work\.list\\"/);
  assert.doesNotMatch(String(transcriptFor(before.id)[0].content), /Work list/);

  await setPlugin("work-list", true);
  assert.deepEqual(findPlugins().find((plugin) => plugin.id === "work-list")!.capabilities, ["work.list", "work.show", "work.help", "work.add", "work.take", "work.give", "work.move", "work.wait", "work.drop", "work.back", "work.note"]);
  // The agent that existed before gets the commands too, and it is told one time.
  scripts.set("NO-PLUGIN", { asked: 0, steps: [{ bash: "sf caps | grep -c work[.]list; sf call work.list" }, { finish: "Done again." }] });
  await applySignal({ type: "tell", cell: before.id, text: "Look again." });
  const after = await untilEnded(before);
  assert.match(toolResults(after).at(-2)!, /^1\nThe work list of no-plugin has no items\. Add one: sf call work\.add text="…"\n/);
  assert.equal(userMessages(after).filter((text) => text.includes("The user changed what you can use. This holds now:\nWork list: your workcell has a list of its work")).length, 1);

  await setPlugin("work-list", false);
  assert.equal(linesOfPluginsFor(after), "");
  assert.equal(await answerOfAPlugin("work-list", "GET", "lists", new URLSearchParams(), {}), null);
});

test("the work list: small answers; guidance comes when the agent asks and when an item comes into a state; no move is refused; a name that a command does not have is not ignored; a helper knows of its item and its lead is told of an item that needs a reviewer; items wait for other items; the user sees and moves items", { timeout: 180_000 }, async () => {
  await setPlugin("work-list", true);
  try {
    await answerOfAPlugin("work-list", "POST", "settings", new URLSearchParams(), { guidance: "", line: "", line_for_a_helper: "" });
    scripts.set("LIST-CHECKER", { asked: 0, steps: [{ bash: 'sf call work.take item=1; sf call work.note item=1 text="the map has 90 systems, all of them can be reached"; sf call work.move item=1 to=done; sf call work.move item=3 state=done; sf call work.take item=3; sf call work.move item=3' }, { finish: "Item 1 is right." }] });
    const lead = await untilEnded(await agent("list-lead", "LIST-LEAD", [
      { bash: 'sf call work.add text="Star map\nShip fitting\n- Story\nStar map again"; sf call work.add text="Travel on the map" after=1; sf call work.wait item=1 for=5; sf call work.drop item=4 note="a duplicate of item 1"; sf call work.take item=5; sf call work.take item=1; sf call work.move item=1' },
      { bash: 'sf call workcell.start_helper name=list-checker goal="LIST-CHECKER: look at item 1."; sf call workcell.results workcell=list-checker wait_seconds=40 > /dev/null; sf call work.list; sf call work.show item=1; sf call work.give item=2 to=list-checker; sf call work.move item=2 to=done' },
      { bash: "sf call work.help" },
      { finish: "Done." },
    ], { capabilities: { "workcell.start_helper": "free" } }));
    const first = say(lead, 0);
    // The agent gets one short line at its start. The guidance is not in its conversation until it asks.
    const start = String(transcriptFor(lead.id)[0].content);
    assert.match(start, /Work list: your workcell has a list of its work[^\n]*`sf call work\.help` says how to use it\. For a small task you do not need it\./);
    assert.doesNotMatch(start, /not done until it is verified|work\.take/);
    assert.match(say(lead, 2), /^How to use the work list\n[\s\S]*Work is not done until it is verified\.[\s\S]*The best reviewer is a new helper[\s\S]*The states are: "open", "in work", "to verify", "done"\./);
    // Items that wait for other items. Two items that wait for each other could not start, so that is not accepted.
    assert.match(first, /^Added the items 1 to 4\. The list has 4 items: open 4 · in work 0 · to verify 0 · done 0\.\nAdded item 5\./);
    assert.match(first, /item 1 cannot wait for item 5: item 5 waits for item 1, so no one of them could start/);
    assert.match(first, /\nItem 4 is no longer on the list\.\nYou have item 5\. Item 5 is now in the state "in work"\. It waits for item 1, which is not done\.\n/);
    // The state says what the agent must do when an item comes into it.
    assert.match(first, /Item 1 is now in the state "to verify"\. It is not done until an agent that did not do the work verified it\. If you can start a helper, you are responsible to start a new one as the reviewer[^\n]*does this\.\n/);
    // A helper gets a line that sends it to its item. A name that a command does not have is not ignored.
    const checker = cells.all().find((cell) => cell.name === "list-checker")!;
    // The reviewer can take an item that its holder brought to "to verify", also while that holder runs.
    assert.match(say(checker, 0), /You have item 1\. It stays in the state "to verify"\./);
    assert.match(String(transcriptFor(checker.id)[0].content), /Work list: this workcell has a list of its work\.[^\n]*Your task is usually one item of it: find it with `sf call work\.list`, take it before you start/);
    assert.match(say(checker, 0), /work\.move has no \\"state\\", so nothing was done\. It takes: item \(its number\); to \(optional: the name of a state, or next\); note /);
    // The helper cannot start a reviewer for the item that it brings to "to verify": the lead is told. An agent that gets an item is told.
    assert.match(say(checker, 0), /Item 3 is now in the state "to verify"\. It is not done until[^\n]*the agent that started you does this\. list-lead was told of this item\./);
    assert.ok(transcriptFor(lead.id).some((message) => /Work list: list-checker brought item 3 to the state "to verify" and cannot start a helper\. It is not done until[^\n]*\nItem 3: Story/.test(String(message.content))));
    assert.ok(transcriptFor(checker.id).some((message) => /Work list: list-lead gave you item 2: Ship fitting\nMove it when its state changes: sf call work\.move item=2/.test(String(message.content))));
    // The helper verifies the item, and the item that waited can start. No move is refused: the lead moves item 2 from "open" to "done".
    const second = say(lead, 1);
    assert.match(second, /Work list of list-lead: 4 items\. open 1 · in work 1 · to verify 1 · done 1\. 1 can start now\.\n  2 \[open\] Ship fitting\n  3 \[to verify: list-checker, which finished\] Story\n  5 \[in work: list-lead\] Travel on the map\n/);
    assert.match(second, /Item 1 \[done: list-checker, which finished\]/);
    assert.match(second, /- list-checker: the map has 90 systems, all of them can be reached/);
    assert.match(second, /Moves: added in "open" by list-lead; "open" to "in work" by list-lead; "in work" to "to verify" by list-lead; "to verify" to "done" by list-checker/);
    assert.match(second, /list-checker has item 2 now, and was told\.\nItem 2 is now in the state "done"\. Done means that an agent that did not do the work verified it\. If you did this work and no other agent examined it, move the item to "to verify"\.\n/);
    assert.ok(eventsFor({ cell_id: lead.id, type_prefix: "plugin.work-list.moved", limit: 20 }).some((event) => /list-checker moved item 1 of the work list of list-lead from "to verify" to "done": Star map/.test(event.summary)));
    // The user sees the list, moves an item, and changes the guidance.
    const lists = (await answerOfAPlugin("work-list", "GET", "lists", new URLSearchParams(), {}))!.answer as { lists: { owner: string; items: { n: number; state: string; holder_name: string | null }[] }[] };
    const mine = lists.lists.find((list) => list.owner === lead.id)!;
    assert.deepEqual(mine.items.map((item) => [item.n, item.state, item.holder_name]), [[1, "done", "list-checker"], [2, "done", "list-checker"], [3, "to verify", "list-checker"], [5, "in work", "list-lead"]]);
    await answerOfAPlugin("work-list", "POST", "add", new URLSearchParams(), { owner: lead.id, text: "Sound" });
    assert.match(((await answerOfAPlugin("work-list", "POST", "move", new URLSearchParams(), { owner: lead.id, item: 6, to: "done" }))!.answer as { said: string }).said, /^Item 6 is now in the state "done"\.$/);
    const set = await answerOfAPlugin("work-list", "POST", "settings", new URLSearchParams(), { states: [{ name: "open" }, { name: "done" }], guidance: "Use the list as you like." });
    const settings = (set!.answer as { settings: { states: unknown; guidance: string; line: string } }).settings;
    assert.deepEqual([settings.states, settings.guidance], [[{ name: "open" }, { name: "done" }], "Use the list as you like."]);
    assert.match(settings.line, /^Work list: your workcell has a list/);
  } finally {
    await answerOfAPlugin("work-list", "POST", "settings", new URLSearchParams(), { guidance: "", line: "", line_for_a_helper: "" });
    await setPlugin("work-list", false);
  }
});

test("an item that a reviewer moves back goes to the agent that did the work: each move makes a save state of the agent, and when that agent is gone the reviewer brings it back with what it knew then and with the finding as its task", { timeout: 180_000 }, async () => {
  await setPlugin("work-list", true);
  try {
    await answerOfAPlugin("work-list", "POST", "settings", new URLSearchParams(), { guidance: "", line: "", line_for_a_helper: "" });
    // The maker has one script. The agent that comes back has the goal of the maker, so it continues with the same script.
    scripts.set("BACK-MAKER", { asked: 0, steps: [{ bash: "echo the map is made > map.txt; sf call work.take item=1; sf call work.move item=1" }, { finish: "The map is made." },
      { bash: "cat map.txt; echo the gate is there >> map.txt; sf call work.move item=1" }, { finish: "The gate is there now." }] });
    scripts.set("BACK-JUDGE", { asked: 0, steps: [{ bash: 'sf call work.move item=1 to="in work" note="the map has no gate: add one in map.txt"; sf call work.back item=1' }, { finish: "Item 1 has a fault. Its maker is back." }] });
    const lead = await untilEnded(await agent("back-lead", "BACK-LEAD", [
      { bash: 'sf call work.add text="Star map"; sf call workcell.start_helper name=back-maker goal="BACK-MAKER: make item 1."; sf call workcell.results workcell=back-maker wait_seconds=40 > /dev/null' },
      { bash: 'sf call workcell.start_helper name=back-judge goal="BACK-JUDGE: examine item 1."; sf call workcell.results workcell=back-judge wait_seconds=40 > /dev/null; sf call workcell.results workcell=back-maker-back wait_seconds=40 > /dev/null; sf call work.show item=1' },
      { finish: "Done." },
    ], { capabilities: { "workcell.start_helper": "free" } }));
    const named = (name: string) => cells.all().filter((cell) => cell.name === name).at(-1)!;
    const maker = named("back-maker"), judge = named("back-judge"), back = named("back-maker-back");
    // A helper of an agent that can start helpers has the narrow permit, and not the permit to start a helper.
    assert.deepEqual(["workcell.load_save_state" in judge.capabilities, "workcell.start_helper" in judge.capabilities], [true, false]);
    // The move back says who did the work, that it is gone, and the one command that brings it back.
    assert.match(say(judge, 0), /Item 1 is now in the state "in work"\. back-maker did this work and is no longer there\. To bring it back with what it knew then, with the notes of this item as its task: sf call work\.back item=1\n/);
    assert.match(say(judge, 0), /back-maker-back continues the work of back-maker from the save state back-maker@item-1-to-verify(-\d+)?, and has item 1\. Item 1 came back one time now\./);
    // The agent that came back has the conversation of the maker up to the move, and then the reason that it is back.
    assert.ok(back, "the maker is back");
    assert.equal(back.state, "finished");
    const itKnows = transcriptFor(back.id).map((message) => String(message.content ?? ""));
    assert.match(itKnows[1], /BACK-MAKER: make item 1\./);
    assert.ok(transcriptFor(back.id).some((message) => message.role === "assistant" && JSON.stringify(message.tool_calls ?? "").includes("the map is made")), "its first command is in its conversation");
    assert.ok(itKnows.some((text) => /^\[This ran at the moment of the save state\./.test(text)), "the command that made the save state has no result in it");
    assert.ok(!itKnows.some((text) => /The map is made\.$/.test(text)), "what the maker did after the save state is not in it");
    const why = itKnows.find((text) => /You are now back-maker-back\./.test(text))!;
    assert.match(why, /You continue the work of the agent back-maker from a save state of [-0-9: ]+ UTC \(item 1 to verify\)\. All that is above this message is what back-maker did and learned up to that moment\./);
    assert.match(why, /Why you are back:\nItem 1 of the work list is yours again: Star map\nA different agent examined the work and found a fault\.\nThe notes of the item:\n- back-judge: the map has no gate: add one in map\.txt\nCorrect it\. Then move the item, so that it is examined again: sf call work\.move item=1\n\nThis is your one task now\./);
    // It has one task and then it stops. Its limits are what the maker did not use, not a second set of the same size.
    assert.match(why, /This is your one task now\. The goal above was the goal of back-maker, and the other parts of it are not yours to continue\./);
    assert.match(back.goal, /^Continue the work of back-maker from the save state back-maker@item-1-to-verify(-\d+)?, for this one task: Item 1 of the work list is yours again/);
    assert.ok(back.limits.max_minutes <= maker.limits.max_minutes && back.limits.max_minutes >= maker.limits.max_minutes / 4, `${back.limits.max_minutes} of ${maker.limits.max_minutes} minutes`);
    assert.equal(back.stood_up_by, lead.id, "its tokens count for the limit of the lead, as those of each agent that the lead started");
    // It works on the files of the workcell, and the item goes to a reviewer again.
    assert.match(say(back, 1), /the map is made\n/);
    const shown = say(lead, 1);
    assert.match(shown, /Item 1 \[to verify: back-maker-back, which finished\]/);
    assert.match(shown, /- back-judge: brought back-maker back as back-maker-back, from the save state back-maker@item-1-to-verify(-\d+)?/);
    // The records say what occurred, and the user sees how many times the item came back.
    assert.ok(eventsFor({ cell_id: maker.id, type_prefix: "save_state.made", limit: 10 }).some((event) => /A save state of back-maker was made: back-maker@item-1-to-verify(-\d+)? \(\d+ messages\)/.test(event.summary)));
    assert.ok(eventsFor({ cell_id: lead.id, type_prefix: "save_state.loaded", limit: 10 }).some((event) => /^back-judge brought back-maker back as back-maker-back from the save state back-maker@item-1-to-verify(-\d+)?/.test(event.summary)));
    const lists = (await answerOfAPlugin("work-list", "GET", "lists", new URLSearchParams(), {}))!.answer as { lists: { owner: string; items: { n: number; came_back?: number }[] }[] };
    assert.equal(lists.lists.find((list) => list.owner === lead.id)!.items[0].came_back, 1);
    // A save state can be made for a moment in the past, of an agent that is gone: the records hold what is necessary.
    const { makeSaveState } = await import("../server/save_states_of_agents.ts");
    const atItsStart = makeSaveState(maker, "its start", "user", String(transcriptFor(maker.id)[1].at));
    assert.deepEqual(["back-maker@its-start", atItsStart.messages], [atItsStart.name.replace(/-\d+$/, ""), 2]);
    // An agent that is still there is not brought back: it is told. Here the lead is the agent that did the work of item 2.
    scripts.set("BACK-SECOND-JUDGE", { asked: 0, steps: [{ bash: 'sf call work.move item=1 to=in-work note="no sound comes"' }, { finish: "A fault." }] });
    const stays = await untilEnded(await agent("back-stays", "BACK-STAYS", [{ bash: 'sf call work.add text="Sound"; sf call work.take item=1; sf call work.move item=1; sf call workcell.start_helper name=back-second-judge goal="BACK-SECOND-JUDGE: examine item 1."; sf call workcell.results workcell=back-second-judge wait_seconds=40 > /dev/null' }, { bash: "sf call work.list" }, { finish: "Done." }], { capabilities: { "workcell.start_helper": "free" } }));
    assert.match(say(named("back-second-judge"), 0), /Item 1 is now in the state "in work"\. back-stays did this work, was told, and has the item again\.\n/);
    assert.ok(transcriptFor(stays.id).some((message) => /^[^\n]*Work list: back-second-judge moved item 1 back to "in work": no sound comes\nItem 1 is yours again: Sound/.test(String(message.content))));
  } finally {
    await answerOfAPlugin("work-list", "POST", "settings", new URLSearchParams(), { guidance: "", line: "", line_for_a_helper: "" });
    await setPlugin("work-list", false);
  }
});

test("a plugin that the user puts in the folder of the data is found and started with no build and no restart, and a change to its file is read when it is turned on again", { timeout: 60_000 }, async () => {
  const folder = join(DATA_DIR, "plugins", "greeting");
  mkdirSync(folder, { recursive: true });
  try {
    writeFileSync(join(folder, "plugin.json"), JSON.stringify({ id: "greeting", name: "Greeting", description: "Says a word.", server: "server.js", cockpit: "cockpit.js", rail: { label: "Greeting" } }));
    writeFileSync(join(folder, "cockpit.js"), "export function mount(element) { element.textContent = 'hello'; }\n");
    const server = (word: string) => `export default function (host) { host.capability({ name: "greeting.say", description: "Say the word.", arguments: {}, answers_in_text: true, handle: async (cell) => "${word}, " + cell.name }); host.route("GET", "word", () => ({ word: "${word}" })); }\n`;
    writeFileSync(join(folder, "server.js"), server("hello"));
    assert.deepEqual(findPlugins().filter((plugin) => plugin.id === "greeting").map((plugin) => [plugin.shipped, plugin.on]), [[false, false]]);
    await setPlugin("greeting", true);
    assert.deepEqual((await answerOfAPlugin("greeting", "GET", "word", new URLSearchParams(), {}))!.answer, { word: "hello" });
    assert.match(cockpitPartOf("greeting").code, /export function mount/);
    const greeter = await untilEnded(await agent("greeter", "GREETER", [{ bash: "sf call greeting.say" }, { finish: "Done." }]));
    assert.equal(say(greeter, 0), "hello, greeter\n\n[exit code 0]");
    // The user changes the file and turns the plugin off and on.
    await sleep(20);
    writeFileSync(join(folder, "server.js"), server("good day"));
    await setPlugin("greeting", false);
    await setPlugin("greeting", true);
    assert.deepEqual((await answerOfAPlugin("greeting", "GET", "word", new URLSearchParams(), {}))!.answer, { word: "good day" });
    // A plugin that does not start says why, and stays off for agents.
    writeFileSync(join(folder, "server.js"), "export default function () { throw new Error('no good'); }\n");
    await setPlugin("greeting", false);
    await assert.rejects(setPlugin("greeting", true), /the plugin Greeting did not start: no good/);
    assert.match(findPlugins().find((plugin) => plugin.id === "greeting")!.problem ?? "", /It did not start: no good/);
  } finally {
    await setPlugin("greeting", false).catch(() => {});
    rmSync(folder, { recursive: true, force: true });
  }
});
