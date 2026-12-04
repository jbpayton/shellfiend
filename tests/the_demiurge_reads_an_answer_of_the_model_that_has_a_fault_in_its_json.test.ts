// A small model at times writes a JSON object with a fault in it. The Demiurge then could not answer the user at all.
// It now shows the model its answer and the fault, and asks one more time.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const { chatJson } = await import("../server/agent/providers.ts");

const asked: any[] = [];
let answers: string[] = [];
const endpoint = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    asked.push(JSON.parse(body));
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: answers.shift() ?? "{}" } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
  });
});
await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
const model = { id: "stand-in", provider: "openai_compatible" as const, base_url: `http://127.0.0.1:${(endpoint.address() as any).port}/v1`, model: "stand-in", key_credential: "", context_tokens: 32768, extra_body: {} } as any;
after(() => endpoint.close());

test("an answer with a fault in its JSON is asked for one more time, with the answer and the fault shown to the model", async () => {
  asked.length = 0;
  answers = ['{"reply": "I will set no limit of time", "signals": [{"type": "set_limits" "max_minutes": 0}]}', '{"reply": "I will set no limit of time", "signals": [{"type": "set_limits", "max_minutes": 0}]}'];
  const answer = await chatJson(model, [{ role: "user", content: "give no time limit" }]);
  assert.deepEqual(answer, { reply: "I will set no limit of time", signals: [{ type: "set_limits", max_minutes: 0 }] });
  assert.equal(asked.length, 2);
  const again = asked[1].messages;
  assert.equal(again.at(-2).role, "assistant");
  assert.match(again.at(-1).content, /^Your answer is not valid JSON \(.+\), so nothing could be read from it\. Give the same answer again as one valid JSON object and nothing else\./);
});

test("an answer that is valid is not asked for again, and a second answer with a fault is said in plain words", async () => {
  asked.length = 0;
  answers = ['Here it is: {"reply": "Done."}'];
  assert.deepEqual(await chatJson(model, [{ role: "user", content: "x" }]), { reply: "Done." });
  assert.equal(asked.length, 1);
  answers = ['{"reply": "a" "b"}', '{"reply": "a" "b"}'];
  await assert.rejects(chatJson(model, [{ role: "user", content: "x" }]), /The model "stand-in" did not give a JSON object that can be read \(/);
});

// Seen with a large hosted model on 2026-12-04: the answer was correct, but in plain words with no object.
test("an answer in plain words with no JSON object is asked for one more time", async () => {
  asked.length = 0;
  answers = ["No agent is running right now; all 13 have finished.", '{"reply": "No agent is running right now; all 13 have finished.", "signals": []}'];
  assert.deepEqual(await chatJson(model, [{ role: "user", content: "what are the agents doing?" }]), { reply: "No agent is running right now; all 13 have finished.", signals: [] });
  assert.equal(asked.length, 2);
  assert.match(asked[1].messages.at(-1).content, /^Your answer is not valid JSON \(it has no JSON object\)/);
});
