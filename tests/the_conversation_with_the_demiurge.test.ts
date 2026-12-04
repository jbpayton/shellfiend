// The conversation with the Demiurge, with a stand-in for the model: a small server that keeps what it was sent and
// answers from a script. No machine is made here. What is tested: the Demiurge answers in words and proposes signals,
// nothing changes until the user confirms, the next sentence goes to the model with what was said and what was
// confirmed before, a persona of the Demiurge is the last thing in its instructions, and the conversation can be forgotten.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";
const library = mkdtempSync(join(tmpdir(), "sf-test-library-"));
process.env.SHELLFIEND_LIBRARY_DIR = library;

const { models, ensureDefaults } = await import("../server/registry.ts");
const { get, put } = await import("../server/store.ts");
const { compileSignal, applySignal, appliedFromATurn, conversationWithTheDemiurge, forgetTheConversationWithTheDemiurge } = await import("../server/signals.ts");
const { savePersona, personaOfTheDemiurge, setPersonaOfTheDemiurge } = await import("../server/the_library_of_personas_and_skills.ts");

let server: Server;
/** What the stand-in answers next, and the messages of each request that it got. */
let answers: object[] = [];
const got: { role: string; content: string }[][] = [];
const modelBefore = get<{ id: string }>("setting", "signal_model");

before(async () => {
  ensureDefaults();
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
  models.save({ id: "stand-in-demiurge", provider: "openai_compatible", base_url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, model: "stand-in", key_credential: "", context_tokens: 65536, extra_body: {} });
  put("setting", "signal_model", { id: "stand-in-demiurge" });
  forgetTheConversationWithTheDemiurge();
  setPersonaOfTheDemiurge("none");
  savePersona({ name: "Ship's cook", description: "Gruff", text: "You are the cook of an old ship." });
});
after(() => {
  put("setting", "signal_model", modelBefore ?? { id: "" });
  models.drop("stand-in-demiurge");
  setPersonaOfTheDemiurge("none");
  forgetTheConversationWithTheDemiurge();
  server.closeAllConnections(); server.close();
  rmSync(library, { recursive: true, force: true });
});

test("the Demiurge answers in words and proposes, nothing changes until the user confirms, and the next sentence carries what was said and confirmed", async () => {
  answers = [{ reply: "I will talk like the cook.", signals: [{ type: "set_persona_of_the_demiurge", persona: "ship-s-cook" }] }];
  const first = await compileSignal("Talk to me like the ship's cook.");
  assert.equal(first.reply, "I will talk like the cook.");
  assert.deepEqual(first.proposals.map((p) => [p.signal.type, p.loosens, p.error]), [["set_persona_of_the_demiurge", false, undefined]]);
  assert.match(first.proposals[0].says, /^Give the Demiurge the persona Ship's cook/);
  assert.equal(personaOfTheDemiurge(), null, "a proposal changes nothing");
  assert.equal(got[0].length, 2, "the first sentence goes with the instructions and nothing before it");
  assert.match(got[0][1].content, /^Current state:[\s\S]*The user says:\nTalk to me like the ship's cook\.$/);
  assert.doesNotMatch(got[0][0].content, /Your persona: the user gave you this persona/);

  // The user confirms. The cockpit applies the signal and says so for the turn.
  const done = await applySignal(first.proposals[0].signal, "console");
  appliedFromATurn(first.turn, [done.did]);
  assert.equal(personaOfTheDemiurge()?.id, "ship-s-cook");

  answers = [{ reply: "Nothing waits on ye.", signals: [] }];
  const second = await compileSignal("And what waits for me?");
  assert.deepEqual([second.reply, second.proposals.length, second.unclear], ["Nothing waits on ye.", 0, "Nothing waits on ye."], "an answer with no signal is only a reply");
  const sent = got[1];
  assert.deepEqual(sent.map((m) => m.role), ["system", "user", "assistant", "user", "user"]);
  assert.equal(sent[1].content, "Talk to me like the ship's cook.");
  assert.deepEqual(JSON.parse(sent[2].content), { reply: "I will talk like the cook.", signals: [{ type: "set_persona_of_the_demiurge", persona: "ship-s-cook" }] });
  assert.match(sent[3].content, /^\[The cockpit, not the user\] The user confirmed these, and they were applied: Give the Demiurge the persona Ship's cook/);
  assert.match(sent[4].content, /Your persona, the persona of the Demiurge: ship-s-cook[\s\S]*The user says:\nAnd what waits for me\?$/);
  assert.match(sent[0].content, /Your persona: the user gave you this persona[^\n]*\nYou are the cook of an old ship\.$/, "the persona is the last thing in the instructions");
});

test("a signal that cannot be done comes back with the reason and stops nothing, and the conversation can be forgotten", async () => {
  answers = [{ reply: "Two things.", signals: [{ type: "set_persona_of_the_demiurge", persona: "the-admiral" }, { type: "set_persona_of_the_demiurge", persona: "none" }] }];
  const mixed = await compileSignal("Be the admiral, or else talk as you did before.");
  assert.match(String(mixed.proposals[0].error), /there is no persona "the-admiral"/);
  assert.match(mixed.proposals[1].says, /^Take the persona away from the Demiurge \(now: Ship's cook\)$/);
  assert.deepEqual(conversationWithTheDemiurge().at(-1)!.signals, [{ type: "set_persona_of_the_demiurge", persona: "none" }], "only the signals that can be done are kept for the next sentence");

  assert.deepEqual(forgetTheConversationWithTheDemiurge(), { forgotten: 3 });
  answers = [{ reply: "Hello.", signals: [] }];
  await compileSignal("Hello.");
  assert.deepEqual(got.at(-1)!.map((m) => m.role), ["system", "user"], "after it is forgotten, nothing from before goes to the model");
});
