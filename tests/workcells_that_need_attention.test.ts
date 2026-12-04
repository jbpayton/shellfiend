// Which workcells need the user, and how the user is told. No Docker here: the control plane reads this from its own
// records, so the records are written directly. The ways out of the cockpit are tried against a web server and a
// command on this computer.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { cells, approvals, ensureDefaults } = await import("../server/registry.ts");
const { emit, eventsFor, newId, now, put, remove } = await import("../server/store.ts");
const { theCockpitIsAt } = await import("../server/the_cockpit_on_other_devices.ts");
const { publish } = await import("../server/live.ts");
const { applySignal, describeSignal, loosens } = await import("../server/signals.ts");
const attention = await import("../server/workcells_that_need_attention.ts");
type Cell = import("../server/types.ts").Cell;

const MACHINE = "m_no_machine_for_attention_tests";
const made: string[] = [];
const AGENT_WROTE = "TEXT-THE-AGENT-WROTE";

function record(name: string, more: Partial<Cell> = {}): Cell {
  const cell: Cell = {
    id: newId("wc"), machine_id: MACHINE, name, goal: `goal with ${AGENT_WROTE}`, unix_user: `cell-${name}`, uid: 0, proxy_token: "", workspace: null, model: "local",
    capabilities: {}, credentials: [], task_grants: [], who_decides: {}, who_decides_for_its_line: {}, group: null, open_repositories: [], memory: { reads: [], writes: [] },
    limits: { max_turns: 30, max_minutes: 60, max_tokens: 4_000_000, max_workcells_stood_up: 4 }, state: "running", status_line: "", waiting_on: null,
    usage: { turns: 1, prompt_tokens: 1000, completion_tokens: 100, upload_bytes: 0, download_bytes: 0, requests: 0 },
    tests: null, result: null, created_at: now(), started_at: now(), ended_at: null, parent_cell: null, stood_up_by: null, ...more,
  };
  made.push(cell.id);
  return cells.save(cell);
}
/** A request of this workcell that waits for the user. */
function heldForTheUser(cell: Cell) {
  return approvals.save({
    id: newId("ap"), cell_id: cell.id, machine_id: MACHINE, level: "approval", clearance: null, status: "pending", decision: null, decided_by: null, note: "", created_at: now(), decided_at: null,
    crossing: { key: "web.send:example.com", kind: "network", title: `a send with ${AGENT_WROTE}`, explanation: "", risk: "write_external", details: {} },
  });
}
/** The workcells of the tests before are put away, so that a look at a later hour finds nothing new about them. */
function putAwayWhatCameBefore() {
  for (const id of made) {
    const cell = cells.get(id);
    if (cell) cells.save({ ...cell, state: "killed" });
    for (const approval of approvals.all()) if (approval.cell_id === id) approvals.drop(approval.id);
  }
  attention.lookForWhatNeedsAttention();
}
const timeOfDay = (at: number) => { const here = new Date(at); return `${String(here.getHours()).padStart(2, "0")}:${String(here.getMinutes()).padStart(2, "0")}`; };
const HOUR = 3_600_000, MINUTE = 60_000;
/** For a workcell that a test looks at hours later: limits it is nowhere near. */
const NO_RUSH = { limits: { max_turns: 30, max_minutes: 100_000, max_tokens: 4_000_000, max_workcells_stood_up: 4 } };
const kinds = (cell: Cell, at = Date.now()) => attention.reasonsFor(cells.get(cell.id)!, at).map((reason) => reason.kind);
const minutesFromNow = (minutes: number) => Date.now() + minutes * 60_000;
const until = async (holds: () => boolean, what: string, ms = 5000) => {
  for (const started = Date.now(); Date.now() - started < ms;) { if (holds()) return; await new Promise((done) => setTimeout(done, 40)); }
  assert.fail(`never happened: ${what}`);
};

// A web server that keeps what it is sent.
const got: { path: string; headers: IncomingMessage["headers"]; body: string }[] = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => { got.push({ path: request.url ?? "", headers: request.headers, body }); response.statusCode = request.url === "/broken" ? 500 : 200; response.end("ok"); });
});
let address = "";
const scratch = mkdtempSync(join(tmpdir(), "shellfiend-attention-"));
const waysBefore = attention.waysToBeTold();
let watch: { stop: () => void };

before(async () => {
  ensureDefaults();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  attention.setWaysToBeTold({ sound: "now", desktop_notification: "off", spoken: "off", command: { tell: "off", command: "" }, web_addresses: [], quiet_minutes: 10, nearly_out_percent: 85, same_command_times: 4, refusals: 3 });
  // A slow tick: these tests look when they mean to.
  watch = attention.startWatchingForAttention(3600);
});

after(async () => {
  watch.stop();
  for (const id of made) { cells.drop(id); for (const approval of approvals.all()) if (approval.cell_id === id) approvals.drop(approval.id); }
  put("setting", "ways_to_be_told", { value: waysBefore });
  await new Promise((done) => server.close(done));
  rmSync(scratch, { recursive: true, force: true });
});

test("a running workcell that shows nothing is quiet, unless it is waiting for the workcells it stood up", () => {
  const cell = record("quiet-one");
  emit("agent.message", "quiet-one: thinking", { cell_id: cell.id });
  assert.deepEqual(kinds(cell), []);
  assert.deepEqual(kinds(cell, minutesFromNow(9)), [], "nine minutes is under the ten that are set");
  const [reason] = attention.reasonsFor(cell, minutesFromNow(12));
  assert.equal(reason.kind, "quiet");
  assert.equal(reason.urgency, "soon");
  assert.match(reason.says, /^showed nothing for 12 minutes, and waits for its model$/);

  // A sign of life ends it, and it begins again from there.
  publish("shell.started", { command: "make everything" }, cell.id);
  assert.deepEqual(kinds(cell, minutesFromNow(9)), []);
  const during = attention.reasonsFor(cell, minutesFromNow(15))[0];
  assert.match(during.says, /during one command$/);
  assert.equal(during.detail, "$ make everything");

  publish("shell.started", { command: "sf call workcell.results wait_seconds=1700" }, cell.id);
  assert.deepEqual(kinds(cell, minutesFromNow(25)), [], "waiting for its own workcells is quiet on purpose");

  // Paused, or ended: not quiet.
  cells.save({ ...cells.get(cell.id)!, state: "paused" });
  publish("shell.started", { command: "sleep 9999" }, cell.id);
  assert.deepEqual(kinds(cell, minutesFromNow(25)), []);

  attention.setWaysToBeTold({ quiet_minutes: 2 });
  cells.save({ ...cells.get(cell.id)!, state: "running" });
  assert.deepEqual(kinds(cell, minutesFromNow(3)), ["quiet"]);
  attention.setWaysToBeTold({ quiet_minutes: 10 });
});

test("an agent that only reads for its last thirty commands is marked, and one that writes between them is not", () => {
  const { onlyReads } = attention;
  for (const reads of ["cd /home/a/work && sed -n '61,215p' src/game/ships.js", "cat a.js | head -40; grep -n export b.js", "git log --oneline -5 && git status --short", "ls src 2>/dev/null; echo ---; wc -l src/*.js"]) assert.equal(onlyReads(reads), true, reads);
  for (const writes of ["cat > a.js <<'EOF'\nx\nEOF", "sed -i 's/a/b/' a.js", "npm test", "node -e \"import('./a.js')\"", "grep -n x a.js > found.txt", "git add -A && git commit -m x", "python3 - <<'EOF'\nprint(1)\nEOF"]) assert.equal(onlyReads(writes), false, writes);
  const reader = record("reads-and-reads");
  for (let n = 0; n < 29; n++) emit("shell.command", "$ sed → exit 0", { cell_id: reader.id }, { command: `cd ~/work && sed -n '${n},${n + 40}p' src/game.js`, code: 0 });
  assert.deepEqual(kinds(reader), []);
  emit("shell.command", "$ grep → exit 0", { cell_id: reader.id }, { command: "grep -n export src/world.js", code: 0 });
  const [reading] = attention.reasonsFor(cells.get(reader.id)!);
  assert.deepEqual([reading.kind, reading.urgency, reading.says, reading.detail], ["only_reads", "soon", "read files for its last 30 commands and changed nothing", "$ grep -n export src/world.js"]);
  // Four commands that write, among the last thirty: the agent works.
  for (let n = 0; n < 4; n++) emit("shell.command", "$ cat → exit 0", { cell_id: reader.id }, { command: `cat > part${n}.js <<'EOF'\nx\nEOF`, code: 0 });
  assert.deepEqual(kinds(reader), []);
});

test("the same command four times in a row, nearly out of a limit, and refused at the boundary", () => {
  const cell = record("circling");
  for (let n = 0; n < 3; n++) emit("shell.command", "$ npm test → exit 1", { cell_id: cell.id }, { command: "npm test", code: 1 });
  assert.deepEqual(kinds(cell), []);
  emit("shell.command", "$ npm test → exit 1", { cell_id: cell.id }, { command: "npm test", code: 1 });
  const [repeating] = attention.reasonsFor(cells.get(cell.id)!);
  assert.equal(repeating.kind, "repeating_itself");
  assert.equal(repeating.says, "ran the same command 4 times in a row");
  assert.equal(repeating.detail, "$ npm test");
  emit("shell.command", "$ cat package.json → exit 0", { cell_id: cell.id }, { command: "cat package.json", code: 0 });
  assert.deepEqual(kinds(cell), [], "another command ends it");

  cells.save({ ...cells.get(cell.id)!, usage: { ...cell.usage, turns: 25 } });
  assert.deepEqual(kinds(cell), [], "25 of 30 turns is under 85 percent");
  cells.save({ ...cells.get(cell.id)!, usage: { ...cell.usage, turns: 26 } });
  const [out] = attention.reasonsFor(cells.get(cell.id)!);
  assert.equal(out.kind, "nearly_out");
  assert.equal(out.says, "used 26 of its 30 turns");
  cells.save({ ...cells.get(cell.id)!, usage: { ...cell.usage, turns: 2, prompt_tokens: 3_900_000 } });
  assert.match(attention.reasonsFor(cells.get(cell.id)!)[0].says, /^used 3900k of its 4000k tokens$/);
  cells.save({ ...cells.get(cell.id)!, usage: { ...cell.usage, turns: 2 }, limits: { ...cell.limits, max_minutes: 10 } });
  // The minutes are the minutes of work, as the limit counts them: the time in the line for the model is not in them.
  cells.save({ ...cells.get(cell.id)!, minutes_worked: 8 });
  assert.deepEqual(kinds(cells.get(cell.id)!, minutesFromNow(9)), [], "eight of ten minutes of work, after nine minutes on the clock");
  cells.save({ ...cells.get(cell.id)!, minutes_worked: 9 });
  assert.match(attention.reasonsFor(cells.get(cell.id)!, minutesFromNow(9))[0].says, /^used 9 of its 10 minutes$/);
  cells.save({ ...cells.get(cell.id)!, minutes_worked: 0 });
  cells.save({ ...cells.get(cell.id)!, limits: cell.limits });

  for (let n = 0; n < 2; n++) emit("boundary.denied", "Denied: a send", { cell_id: cell.id });
  assert.deepEqual(kinds(cell), []);
  emit("network.denied", "Denied: another", { cell_id: cell.id });
  const [refused] = attention.reasonsFor(cells.get(cell.id)!);
  assert.equal(refused.kind, "refused_at_the_boundary");
  assert.equal(refused.says, "was refused at the boundary 3 times");
  assert.equal(attention.markSeen(cell.id), 1);
  assert.deepEqual(kinds(cell), [], "seen: the count starts again");
  emit("boundary.denied", "Denied: one more", { cell_id: cell.id });
  assert.deepEqual(kinds(cell), []);
});

test("a decision that waits cannot be marked seen; how a workcell ended can; one stood up by a workcell reports to that workcell", () => {
  const cell = record("asker", { state: "waiting" });
  const approval = approvals.save({
    id: newId("ap"), cell_id: cell.id, machine_id: MACHINE, level: "approval", clearance: null, status: "pending", decision: null, decided_by: null, note: "", created_at: now(), decided_at: null,
    crossing: { key: "capability:github.pr.create_draft", kind: "capability", title: `asker opens a pull request: ${AGENT_WROTE}`, explanation: "", risk: "user_visible", details: {} },
  });
  const [waiting] = attention.reasonsFor(cell);
  assert.equal(waiting.kind, "waiting_for_your_decision");
  assert.equal(waiting.urgency, "now");
  assert.equal(waiting.says, "waits for your decision (the capability github.pr.create_draft)");
  assert.ok(waiting.detail.includes(AGENT_WROTE), "what the agent wrote is in the detail, which stays in the cockpit");
  assert.ok(!waiting.says.includes(AGENT_WROTE));
  attention.markSeen(cell.id);
  assert.deepEqual(kinds(cell), ["waiting_for_your_decision"]);
  approvals.save({ ...approval, status: "allowed", decision: "allow_once", decided_by: "user", decided_at: now() });
  assert.deepEqual(kinds(cell), []);

  const done = record("done-one", { state: "finished", ended_at: now(), result: `summary with ${AGENT_WROTE}`, tests: { command: "npm test", passed: false, summary: "", at: now() } });
  const [finished] = attention.reasonsFor(done);
  assert.deepEqual([finished.kind, finished.urgency, finished.says], ["finished", "when_you_can", "finished, and its tests fail"]);
  const broke = record("broke-one", { state: "failed", ended_at: now() });
  emit("cell.failed", "Workcell broke-one failed: out of turns", { cell_id: broke.id });
  const [failed] = attention.reasonsFor(broke);
  assert.deepEqual([failed.kind, failed.urgency, failed.says, failed.detail], ["failed", "soon", "failed", "Workcell broke-one failed: out of turns"]);
  const child = record("its-child", { state: "finished", ended_at: now(), stood_up_by: done.id });
  assert.deepEqual(kinds(child), [], "its parent reads how it ended");
  assert.deepEqual(kinds(record("killed-one", { state: "killed", ended_at: now() })), [], "the user killed it; nothing to tell");

  // The most urgent first, for the cockpit.
  const all = attention.attentionNow();
  assert.deepEqual(all[done.id].map((reason) => reason.kind), ["finished"]);
  assert.equal(all[child.id], undefined);

  // Seen ends it; continuing the workcell and ending again is a new reason.
  attention.markSeen(done.id);
  assert.deepEqual(kinds(done), []);
  cells.save({ ...cells.get(done.id)!, state: "finished", ended_at: new Date(Date.now() + 5000).toISOString() });
  assert.deepEqual(kinds(done), ["finished"]);
  assert.ok(attention.markSeen("all") >= 4);
  assert.deepEqual(kinds(broke), []);
  cells.save({ ...cells.get(done.id)!, state: "killed" });
});

test("each new reason is raised once, through the ways whose urgency admits it, and nothing an agent wrote leaves the cockpit", async () => {
  const envFile = join(scratch, "what-the-command-saw.txt");
  // Whatever the tests before left is raised now, while there is no way out of the cockpit.
  attention.lookForWhatNeedsAttention();
  attention.setWaysToBeTold({
    command: { tell: "soon", command: `printf '%s|%s|%s|%s\\n' "$SHELLFIEND_ALERT_URGENCY" "$SHELLFIEND_ALERT_WORKCELL" "$SHELLFIEND_ALERT_KIND" "$SHELLFIEND_ALERT_TEXT" >> ${envFile}` },
    web_addresses: [
      { name: "My Phone", url: `${address}/phone`, format: "ntfy", tell: "now" },
      { name: "room", url: `${address}/room`, format: "slack", tell: "when_you_can" },
      { name: "other-room", url: `${address}/other`, format: "discord", tell: "soon" },
      { name: "listener", url: `${address}/listener`, format: "json", tell: "off" },
      { name: "broken", url: `${address}/broken`, format: "json", tell: "now" },
    ],
  });
  assert.deepEqual(attention.namesOfWays(), ["sound", "desktop_notification", "spoken", "command", "my_phone", "room", "other_room", "listener", "broken"]);
  attention.lookForWhatNeedsAttention();
  got.length = 0;
  const raisedBefore = eventsFor({ limit: 1 })[0]?.seq ?? 0;
  const raisedSince = () => eventsFor({ type_prefix: "attention.raised", after: raisedBefore, limit: 1000 });

  // "now": a decision waits. The phone, both rooms and the command's urgency "soon" all admit it.
  const cell = record("needs-a-decision", { state: "waiting" });
  approvals.save({
    id: newId("ap"), cell_id: cell.id, machine_id: MACHINE, level: "approval", clearance: null, status: "pending", decision: null, decided_by: null, note: "", created_at: now(), decided_at: null,
    crossing: { key: "web.send:example.com", kind: "network", title: `a send with ${AGENT_WROTE}`, explanation: "", risk: "write_external", details: {} },
  });
  emit("approval.requested", `Waiting for approval: a send with ${AGENT_WROTE}`, { cell_id: cell.id });
  await until(() => got.length >= 4 && existsSync(envFile), "the ways were used for the decision");
  const line = "needs-a-decision waits for your decision (sends to example.com)";
  const phone = got.find((request) => request.path === "/phone")!;
  assert.equal(phone.body, line);
  assert.equal(phone.headers.title, "Shellfiend: needs-a-decision");
  assert.equal(phone.headers.priority, "high");
  assert.deepEqual(JSON.parse(got.find((request) => request.path === "/room")!.body), { text: line });
  assert.deepEqual(JSON.parse(got.find((request) => request.path === "/other")!.body), { content: line });
  assert.ok(got.some((request) => request.path === "/broken"));
  assert.ok(!got.some((request) => request.path === "/listener"), "a way that is off is not used");
  assert.equal(readFileSync(envFile, "utf8"), `now|needs-a-decision|waiting_for_your_decision|${line}\n`);
  assert.ok(!JSON.stringify(got).includes(AGENT_WROTE), "what goes out is written by the control plane");
  const [event] = raisedSince();
  assert.equal(event.summary, line);
  assert.equal(event.cell_id, cell.id);
  assert.deepEqual([event.details.urgency, event.details.kind], ["now", "waiting_for_your_decision"]);
  assert.ok(String(event.details.detail).includes(AGENT_WROTE), "the cockpit gets the detail");
  await until(() => eventsFor({ type_prefix: "attention.way_failed", limit: 5 }).some((failed) => failed.details.way === "broken" && failed.details.said === "HTTP 500"), "the way that failed is said");

  // Looking again raises nothing new.
  got.length = 0;
  attention.lookForWhatNeedsAttention();
  emit("agent.message", "needs-a-decision: still here", { cell_id: cell.id });
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(raisedSince().length, 1);
  assert.equal(got.length, 0);

  // "when_you_can": only the room that hears everything.
  const done = record("done-quietly", { state: "finished", ended_at: now(), result: AGENT_WROTE });
  emit("cell.finished", `Workcell done-quietly finished: ${AGENT_WROTE}`, { cell_id: done.id });
  await until(() => got.length >= 1, "the room heard of the finished workcell");
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(got.map((request) => request.path), ["/room"]);
  assert.deepEqual(JSON.parse(got[0].body), { text: "done-quietly finished" });
  assert.equal(readFileSync(envFile, "utf8").split("\n").filter(Boolean).length, 1, "the command is not run for a workcell that finished");

  // "soon": the command, the room and the other room, not the phone.
  got.length = 0;
  const broke = record("broke-loudly", { state: "failed", ended_at: now() });
  emit("cell.failed", "Workcell broke-loudly failed: the model did not answer", { cell_id: broke.id });
  await until(() => got.length >= 2 && readFileSync(envFile, "utf8").split("\n").filter(Boolean).length === 2, "the command and the rooms heard of the failure");
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(got.map((request) => request.path).sort(), ["/other", "/room"]);
  assert.match(readFileSync(envFile, "utf8"), /soon\|broke-loudly\|failed\|broke-loudly failed\n$/);

  // A test alert goes through every way that is on, whatever its urgency, and says what each did.
  got.length = 0;
  const did = await attention.tellATestAlert("when_you_can");
  assert.deepEqual(did.map((one) => [one.way, one.ok]).sort(), [["broken", false], ["command", true], ["my_phone", true], ["other_room", true], ["room", true]]);
  assert.equal(did.find((one) => one.way === "broken")!.said, "HTTP 500");
  assert.equal(raisedSince().at(-1)!.details.test, true);

  // A command that cannot run says so.
  attention.setWaysToBeTold({ command: { tell: "now", command: "exit 3" }, web_addresses: [] });
  assert.deepEqual(await attention.tellATestAlert(), [{ way: "command", ok: false, said: "exit 3" }]);
});

test("the ways are checked when they are set, and one can be changed in plain words", async () => {
  attention.setWaysToBeTold({ command: { tell: "off", command: "" }, web_addresses: [{ name: "phone", url: `${address}/phone`, format: "ntfy", tell: "now" }] });
  assert.throws(() => attention.setWaysToBeTold({ sound: "loud" }), /sound must be off, now, soon or when_you_can/);
  assert.throws(() => attention.setWaysToBeTold({ command: { tell: "now" } }), /there is no command to run yet/);
  assert.throws(() => attention.setWaysToBeTold({ web_addresses: [{ name: "x", url: "ftp://example.com" }] }), /must start with http/);
  assert.throws(() => attention.setWaysToBeTold({ web_addresses: [{ name: "sound", url: "http://example.com" }] }), /already the name of another way/);
  assert.throws(() => attention.setWaysToBeTold({ web_addresses: [{ name: "a", url: "http://example.com" }, { name: "A", url: "http://example.com" }] }), /same name/);
  assert.throws(() => attention.setWaysToBeTold({ web_addresses: [{ name: "a", url: "http://example.com", format: "carrier pigeon" }] }), /format/);
  assert.throws(() => attention.setWaysToBeTold({ quiet_minutes: 0 }), /quiet_minutes must be a number from 1 to 600/);
  assert.equal(attention.waysToBeTold().web_addresses.length, 1, "a refused change changes nothing");

  const signal = { type: "set_how_i_am_told", way: "phone", about: "trouble" };
  assert.equal(describeSignal(signal), "Tell me through phone also when one has a problem (so far: only when an agent waits for you)");
  assert.equal(loosens(signal), false);
  await applySignal(signal, "test");
  assert.equal(attention.waysToBeTold().web_addresses[0].tell, "soon");
  await applySignal({ type: "set_how_i_am_told", way: "desktop notification", about: "everything" }, "test");
  assert.equal(attention.waysToBeTold().desktop_notification, "when_you_can");
  await applySignal({ type: "set_how_i_am_told", way: "sound", about: "nothing" }, "test");
  assert.equal(attention.waysToBeTold().sound, "off");
  assert.throws(() => describeSignal({ type: "set_how_i_am_told", way: "pager", about: "trouble" }), /there is no way to be told called "pager". There are: sound, desktop_notification, spoken, command, phone/);
  assert.throws(() => describeSignal({ type: "set_how_i_am_told", way: "sound", about: "sometimes" }), /"about" must be nothing, waiting_on_me, trouble or everything/);
  assert.throws(() => describeSignal({ type: "set_how_i_am_told", way: "command", about: "trouble" }), /there is no command to run yet/);
});

test("an alert that leaves the cockpit carries a link to the workcell, and no token", async () => {
  putAwayWhatCameBefore();
  const envFile = join(scratch, "the-link-the-command-saw.txt");
  attention.setWaysToBeTold({
    command: { tell: "when_you_can", command: `printf '%s\\n' "$SHELLFIEND_ALERT_LINK" >> ${envFile}` },
    web_addresses: ["ntfy", "slack", "discord", "json"].map((format) => ({ name: `as-${format}`, url: `${address}/${format}`, format, tell: "when_you_can" })),
  });
  try {
    theCockpitIsAt({ on_this_computer: "http://127.0.0.1:8667", on_the_local_network: "" });
    got.length = 0;
    const here = record("ended-while-you-were-here", { state: "failed", ended_at: now() });
    emit("cell.failed", "Workcell ended-while-you-were-here failed", { cell_id: here.id });
    await until(() => got.length >= 4 && existsSync(envFile), "every way was used");
    const link = `http://127.0.0.1:8667/#/workcell/${here.id}`, line = "ended-while-you-were-here failed";
    const sent = (format: string) => got.find((request) => request.path === `/${format}`)!;
    assert.equal(sent("ntfy").headers.click, link, "ntfy opens the link when the notification is tapped");
    assert.equal(sent("ntfy").body, line);
    assert.deepEqual(JSON.parse(sent("slack").body), { text: `${line}\n${link}` });
    assert.deepEqual(JSON.parse(sent("discord").body), { content: `${line}\n${link}` });
    assert.equal(JSON.parse(sent("json").body).link, link);
    assert.equal(readFileSync(envFile, "utf8"), `${link}\n`);
    assert.equal(eventsFor({ type_prefix: "attention.raised", limit: 1 })[0].details.link, link);
    assert.equal(attention.linkToTheCockpit(null), "http://127.0.0.1:8667/");

    // With the door for other devices open, the link is the one a phone on the same network can open.
    theCockpitIsAt({ on_the_local_network: "https://192.168.2.200:8667" });
    got.length = 0;
    const away = record("ended-while-you-were-away", { state: "failed", ended_at: now() });
    emit("cell.failed", "Workcell ended-while-you-were-away failed", { cell_id: away.id });
    await until(() => got.length >= 4, "every way was used again");
    assert.equal(got.find((request) => request.path === "/ntfy")!.headers.click, `https://192.168.2.200:8667/#/workcell/${away.id}`);
    assert.ok(!JSON.stringify(got).includes("token"), "a link lets nobody in by itself: whoever opens it still needs the token");
  } finally {
    theCockpitIsAt({ on_this_computer: "", on_the_local_network: "" });
  }
});

test("in the quiet hours nothing tells the user, the marks still appear, and one alert at their end says what still holds", async () => {
  putAwayWhatCameBefore();
  const nowIs = Date.now();
  attention.setWaysToBeTold({
    command: { tell: "off", command: "" }, web_addresses: [{ name: "listener", url: `${address}/listener`, format: "json", tell: "when_you_can" }],
    quiet_hours: { on: true, from: timeOfDay(nowIs - HOUR), until: timeOfDay(nowIs + HOUR), lets_through_what_waits_on_you: false }, repeat_unanswered: { every_minutes: 0 },
  });
  assert.equal(attention.inQuietHours(), true);
  assert.equal(attention.inQuietHours(attention.waysToBeTold(), nowIs + 2 * HOUR), false);
  // Hours that pass midnight, and hours that do not.
  const at = (hour: number, minute: number) => new Date(2026, 10, 25, hour, minute).getTime();
  const night = { ...attention.waysToBeTold(), quiet_hours: { on: true, from: "22:00", until: "07:00", lets_through_what_waits_on_you: false } };
  assert.deepEqual([at(21, 59), at(22, 0), at(23, 30), at(3, 0), at(6, 59), at(7, 0), at(12, 0)].map((time) => attention.inQuietHours(night, time)), [false, true, true, true, true, false, false]);
  const day = { ...night, quiet_hours: { ...night.quiet_hours, from: "09:00", until: "17:30" } };
  assert.deepEqual([at(8, 59), at(9, 0), at(17, 29), at(17, 30), at(23, 0)].map((time) => attention.inQuietHours(day, time)), [false, true, true, false, false]);
  assert.equal(attention.inQuietHours({ ...night, quiet_hours: { ...night.quiet_hours, on: false } }, at(23, 30)), false);
  assert.throws(() => attention.setWaysToBeTold({ quiet_hours: { from: "25:00" } }), /quiet_hours\.from must be a time of day such as 22:00/);
  assert.throws(() => attention.setWaysToBeTold({ quiet_hours: { from: "08:00", until: "08:00" } }), /cannot start and stop at the same time/);

  got.length = 0;
  const raisedBefore = eventsFor({ limit: 1 })[0]?.seq ?? 0;
  const raisedSince = () => eventsFor({ type_prefix: "attention.raised", after: raisedBefore, limit: 1000 });
  const broke = record("broke-at-night", { state: "failed", ended_at: now() });
  const asks = record("asks-at-night", { state: "waiting", ...NO_RUSH });
  heldForTheUser(asks);
  attention.lookForWhatNeedsAttention();
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(got.length, 0, "nothing left the cockpit, not even for the workcell that waits on the user");
  assert.deepEqual(raisedSince().map((event) => [event.details.kind, event.details.kept_back_for_quiet_hours]).sort(), [["failed", true], ["waiting_for_your_decision", true]]);
  assert.deepEqual(attention.attentionNow()[asks.id].map((reason) => reason.kind), ["waiting_for_your_decision"], "the mark is on the card all the same");

  // The hours end: one alert for both, the most urgent urgency, and then nothing more.
  attention.lookForWhatNeedsAttention(nowIs + 2 * HOUR);
  await until(() => got.length >= 1, "the alert at the end of the quiet hours went out");
  attention.lookForWhatNeedsAttention(nowIs + 2 * HOUR + MINUTE);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(got.length, 1, got.map((request) => request.body).join(" || "));
  const after = JSON.parse(got[0].body);
  assert.deepEqual([after.kind, after.urgency, after.workcell], ["after_quiet_hours", "now", "2 agents"]);
  assert.match(after.text, /^During the quiet hours: /);
  assert.ok(after.text.includes("broke-at-night failed") && after.text.includes("asks-at-night waits for your decision (sends to example.com)"));
  assert.ok(!after.text.includes(AGENT_WROTE));
  const last = raisedSince().at(-1)!;
  assert.deepEqual([last.details.after_quiet_hours, (last.details.workcells as string[]).sort()], [true, [broke.id, asks.id].sort()]);

  // Told to, the quiet hours let through a workcell that stands still until the user acts, and nothing else.
  attention.setWaysToBeTold({ quiet_hours: { lets_through_what_waits_on_you: true } });
  got.length = 0;
  const alsoBroke = record("also-broke-at-night", { state: "failed", ended_at: now() });
  const alsoAsks = record("also-asks-at-night", { state: "waiting", ...NO_RUSH });
  heldForTheUser(alsoAsks);
  attention.lookForWhatNeedsAttention();
  await until(() => got.length >= 1, "the one that waits on the user was let through");
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(got.map((request) => JSON.parse(request.body).text), ["also-asks-at-night waits for your decision (sends to example.com)"]);

  // Switched off in the middle of them: what was kept back is said then.
  got.length = 0;
  await applySignal({ type: "set_quiet_hours", on: false }, "test");
  assert.equal(attention.waysToBeTold().quiet_hours.on, false);
  attention.lookForWhatNeedsAttention();
  await until(() => got.length >= 1, "what was kept back was said when the quiet hours were switched off");
  const said = JSON.parse(got[0].body);
  assert.deepEqual([said.text, said.urgency, said.workcell], ["During the quiet hours: also-broke-at-night failed", "soon", "also-broke-at-night"]);
  assert.equal(got.length, 1);
  void alsoBroke;

  // In plain words, through a signal.
  const signal = { type: "set_quiet_hours", on: true, from: "23:00", until: "06:30", lets_through_what_waits_on_me: true };
  assert.match(describeSignal(signal), /^Quiet hours from 23:00 until 06:30 by this computer's clock: nothing tells you then, except an agent that stands still until you act\./);
  assert.equal(loosens(signal), false);
  await applySignal(signal, "test");
  assert.deepEqual(attention.waysToBeTold().quiet_hours, { on: true, from: "23:00", until: "06:30", lets_through_what_waits_on_you: true });
  assert.throws(() => describeSignal({ type: "set_quiet_hours", on: true, from: "late" }), /"from" must be a time of day such as 22:00/);
  attention.setWaysToBeTold({ quiet_hours: { on: false, from: "22:00", until: "07:00", lets_through_what_waits_on_you: false } });
});

test("what waits on the user is said again while nobody answers, a set number of times; what only looks wrong is said once", async () => {
  putAwayWhatCameBefore();
  attention.setWaysToBeTold({ command: { tell: "off", command: "" }, web_addresses: [{ name: "listener", url: `${address}/listener`, format: "json", tell: "soon" }], repeat_unanswered: { every_minutes: 20, times: 2 } });
  assert.throws(() => attention.setWaysToBeTold({ repeat_unanswered: { every_minutes: 9000 } }), /repeat_unanswered\.every_minutes/);
  got.length = 0;
  const texts = () => got.map((request) => JSON.parse(request.body).text);
  const nowIs = Date.now();
  const asks = record("nobody-answers-it", { state: "waiting", ...NO_RUSH });
  const held = heldForTheUser(asks);
  const broke = record("broke-and-stays-broken", { state: "failed", ended_at: now() });
  attention.lookForWhatNeedsAttention(nowIs);
  await until(() => got.length >= 2, "both were told the first time");
  const line = "nobody-answers-it waits for your decision (sends to example.com)";
  assert.deepEqual(texts().sort(), ["broke-and-stays-broken failed", line]);

  got.length = 0;
  attention.lookForWhatNeedsAttention(nowIs + 19 * MINUTE);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(got.length, 0, "not before the twenty minutes are over");
  attention.lookForWhatNeedsAttention(nowIs + 20 * MINUTE);
  await until(() => got.length >= 1, "it was said again");
  attention.lookForWhatNeedsAttention(nowIs + 30 * MINUTE);
  attention.lookForWhatNeedsAttention(nowIs + 41 * MINUTE);
  await until(() => got.length >= 2, "and a second time");
  attention.lookForWhatNeedsAttention(nowIs + 62 * MINUTE);
  attention.lookForWhatNeedsAttention(nowIs + 300 * MINUTE);
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(texts(), [`There is still no answer after 20 minutes: ${line}`, `There is still no answer after 41 minutes: ${line}`], "twice, as set, and the failed one never again");
  assert.equal(eventsFor({ type_prefix: "attention.raised", limit: 1 })[0].details.again, 2);

  // Answered: it ends. A new request that waits starts counting afresh.
  approvals.save({ ...held, status: "denied", decision: "deny", decided_by: "user", decided_at: now() });
  attention.lookForWhatNeedsAttention(nowIs + 301 * MINUTE);
  got.length = 0;
  heldForTheUser(asks);
  attention.lookForWhatNeedsAttention(nowIs + 302 * MINUTE);
  await until(() => got.length >= 1, "the new request was told");
  assert.deepEqual(texts(), [line]);

  // Set to zero minutes, nothing is said twice.
  attention.setWaysToBeTold({ repeat_unanswered: { every_minutes: 0 } });
  got.length = 0;
  attention.lookForWhatNeedsAttention(nowIs + 600 * MINUTE);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(got.length, 0);
  void broke;
});

test("a workcell whose agent asked the user something is marked until the question is answered, and the question stays in the cockpit", async () => {
  putAwayWhatCameBefore();
  attention.setWaysToBeTold({ web_addresses: [{ name: "listener", url: `${address}/listener`, format: "json", tell: "now" }], repeat_unanswered: { every_minutes: 0 } });
  got.length = 0;
  const cell = record("has-a-question", NO_RUSH);
  const question = { id: newId("q"), cell_id: cell.id, machine_id: MACHINE, question: `Which of the two? ${AGENT_WROTE}`, asked_at: now(), status: "open", answer: "", ended_at: null };
  put("question", question.id, question);
  const [reason] = attention.reasonsFor(cell);
  assert.deepEqual([reason.kind, reason.urgency, reason.says, reason.detail, reason.can_be_marked_seen], ["asks_for_you", "now", "asks for you", question.question, false]);
  attention.lookForWhatNeedsAttention();
  await until(() => got.length >= 1, "the user was told that it asks");
  assert.equal(JSON.parse(got[0].body).text, "has-a-question asks for you");
  assert.ok(!JSON.stringify(got).includes(AGENT_WROTE), "the question itself is the agent's text and does not leave the cockpit");

  // While its command waits for the answer, the card says so, and that is not "quiet".
  cells.save({ ...cells.get(cell.id)!, state: "waiting", waiting_on: question.id });
  assert.equal(attention.reasonsFor(cells.get(cell.id)!)[0].says, "asks for you, and waits for the answer");
  cells.save({ ...cells.get(cell.id)!, state: "running", waiting_on: null });
  publish("shell.started", { command: 'sf call user.ask question="Which of the two?"' }, cell.id);
  assert.deepEqual(kinds(cell, minutesFromNow(45)), ["asks_for_you"]);
  attention.markSeen(cell.id);
  assert.deepEqual(kinds(cell), ["asks_for_you"], "seen does not answer it");

  put("question", question.id, { ...question, status: "answered", answer: "the first", ended_at: now() });
  assert.deepEqual(kinds(cell), []);
  remove("question", question.id);
});
