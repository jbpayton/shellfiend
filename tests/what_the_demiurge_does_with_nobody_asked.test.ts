// What the Demiurge does at once, what it asks about first, and what it does not do. What is tested, with a stand-in
// for the model of the Demiurge: each signal is in one kind of action, and the signal that changes the table is in
// none. Each kind starts with "asks". A change to fewer questions is one that widens, and a change to more is not.
// A sentence whose steps are all "at once" comes back marked, but only when the user said it in the cockpit. A step
// of a blocked kind is refused with words for the user, and the model is told what is blocked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { models, ensureDefaults } = await import("../server/registry.ts");
const { get, put } = await import("../server/store.ts");
const { SIGNALS, compileSignal, applySignal, describeSignal, loosens, forgetTheConversationWithTheDemiurge } = await import("../server/signals.ts");
const { KINDS_OF_ACTION, SIGNAL_THAT_CHANGES_THIS, howTheDemiurgeDoes, whatTheDemiurgeDoes } = await import("../server/what_the_demiurge_does_with_nobody_asked.ts");

let server: Server;
/** What the stand-in for the Demiurge answers next, and the body of each request that the stand-in got. */
let answers: object[] = [];
const got: any[] = [];
const modelBefore = get<{ id: string }>("setting", "signal_model");
const tableBefore = get<{ value: object }>("setting", "what_the_demiurge_does");
const aChannel = (name: string) => ({ type: "make_channel", name });
const quietHours = { type: "set_quiet_hours", on: true, from: "22:00", until: "07:00" };

before(async () => {
  ensureDefaults();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      got.push(JSON.parse(Buffer.concat(chunks).toString() || "{}"));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(answers.shift() ?? { reply: "The script ran out.", signals: [] }) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  models.save({ id: "stand-in-for-the-table", provider: "openai_compatible", base_url: `http://127.0.0.1:${port}/v1`, model: "stand-in", key_credential: "", context_tokens: 65536, extra_body: {} });
  put("setting", "signal_model", { id: "stand-in-for-the-table" });
  put("setting", "what_the_demiurge_does", { value: {} });
  forgetTheConversationWithTheDemiurge();
});

after(() => {
  put("setting", "signal_model", modelBefore ?? { id: "" });
  put("setting", "what_the_demiurge_does", tableBefore ?? { value: {} });
  forgetTheConversationWithTheDemiurge();
  models.drop("stand-in-for-the-table");
  server.closeAllConnections(); server.close();
});

test("each signal is in one kind of action, and the signal that changes the table is in none", () => {
  const inKinds = KINDS_OF_ACTION.flatMap((kind) => kind.signals);
  assert.equal(new Set(inKinds).size, inKinds.length, "a signal is in two kinds");
  const known = SIGNALS.map((signal) => signal.type);
  assert.deepEqual(inKinds.filter((type) => !known.includes(type)), [], "a kind has a signal that does not exist");
  assert.deepEqual(known.filter((type) => !inKinds.includes(type)), [SIGNAL_THAT_CHANGES_THIS]);
  assert.equal(howTheDemiurgeDoes(SIGNAL_THAT_CHANGES_THIS), "asks");
  assert.ok(whatTheDemiurgeDoes().every((kind) => kind.how === "asks"), "each kind starts with a question");
});

test("a change to fewer questions widens, and the table keeps what the user set", async () => {
  const atOnce = { type: "set_what_the_demiurge_does", kind: "change_how_you_are_told", how: "at_once" };
  assert.equal(loosens(atOnce), true);
  assert.match(describeSignal(atOnce), /For "Change how you are told", when you ask in the cockpit, the Demiurge does it at once, with no question \(so far, it asks you first\)/);
  await applySignal(atOnce);
  assert.equal(howTheDemiurgeDoes("set_quiet_hours"), "at_once");
  assert.equal(loosens({ ...atOnce, how: "asks" }), false);
  assert.equal(loosens({ ...atOnce, how: "blocked" }), false);
  await applySignal({ type: "set_what_the_demiurge_does", kind: "Change channels and Telegram", how: "blocked" });
  assert.equal(howTheDemiurgeDoes("make_channel"), "blocked");
  assert.equal(loosens({ type: "set_what_the_demiurge_does", kind: "change_channels_and_telegram", how: "asks" }), true);
  await assert.rejects(applySignal({ type: "set_what_the_demiurge_does", kind: "everything", how: "at_once" }), /is not a kind of action of the Demiurge/);
  await assert.rejects(applySignal({ type: "set_what_the_demiurge_does", kind: "start_agents", how: "always" }), /is not one of: at_once, asks, blocked/);
});

test("a sentence in the cockpit whose steps are all at once is marked, and a sentence from another place is not", async () => {
  answers = [{ reply: "I set the quiet hours.", signals: [quietHours] }];
  const inTheCockpit = await compileSignal("Quiet hours from ten in the evening to seven.", undefined, undefined, undefined, undefined, true);
  assert.equal(inTheCockpit.does_at_once, true);
  assert.equal(inTheCockpit.proposals.length, 1);
  // The model was told which signals are applied at once and which are blocked.
  const state = JSON.stringify(got.at(-1).messages);
  assert.match(state, /Signals that are applied at once[^"]*Change how you are told \(set_quiet_hours, set_how_i_am_told, set_persona_of_the_demiurge\)/);
  assert.match(state, /Signals that the user blocked for you: Change channels and Telegram/);

  answers = [{ reply: "I set the quiet hours.", signals: [quietHours] }];
  const onAChannel = await compileSignal("Quiet hours from ten in the evening to seven.");
  assert.equal(onAChannel.does_at_once, undefined);

  // One step that asks: the full answer waits for the user.
  answers = [{ reply: "I set the quiet hours and change the table.", signals: [quietHours, { type: "set_what_the_demiurge_does", kind: "start_agents", how: "at_once" }] }];
  const mixed = await compileSignal("Quiet hours, and stop asking me before you start agents.", undefined, undefined, undefined, undefined, true);
  assert.equal(mixed.does_at_once, undefined);
  assert.equal(mixed.proposals[1].loosens, true);
});

test("a step of a blocked kind is refused with words for the user", async () => {
  answers = [{ reply: "I make the channel.", signals: [aChannel("tide-room"), quietHours] }];
  const compiled = await compileSignal("Make a channel called tide-room, and set quiet hours.", undefined, undefined, undefined, undefined, true);
  assert.match(String(compiled.proposals[0].error), /You blocked this kind of action for the Demiurge: "Change channels and Telegram"/);
  assert.equal(compiled.proposals[1].error, undefined);
  assert.equal(compiled.does_at_once, undefined, "an answer with a refused step is not applied at once");
});
