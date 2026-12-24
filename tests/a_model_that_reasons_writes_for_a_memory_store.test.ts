// A model that reasons first can use all the tokens of a request before it writes a word. The text for a consolidation
// pass must not be lost then with nobody told.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { textFrom } from "../server/the_models_of_a_memory_store.ts";
import type { ModelConfig } from "../server/types.ts";

let server: Server, port = 0, needs = 0, refusesTheEffort = false;
let requests: { max_tokens: number; reasoning_effort?: string }[] = [];

before(async () => {
  server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => { text += chunk; });
    request.on("end", () => {
      const body = JSON.parse(text);
      requests.push(body);
      const refused = refusesTheEffort && "reasoning_effort" in body;
      response.writeHead(refused ? 400 : 200, { "Content-Type": "application/json" });
      if (refused) return response.end(JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort" } }));
      const enough = body.max_tokens >= needs;
      response.end(JSON.stringify({ choices: [{ finish_reason: enough ? "stop" : "length", message: { role: "assistant", content: enough ? "Ada | owns | a kiln" : "", reasoning_content: "Let me see." } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
});
after(() => server.close());

const endpoint = (model: string, extra_body: Record<string, unknown> = {}): ModelConfig =>
  ({ id: model, provider: "openai_compatible", base_url: `http://127.0.0.1:${port}/v1`, model, key_credential: "", context_tokens: 0, extra_body }) as ModelConfig;
const write = (one: ModelConfig) => { requests = []; return textFrom(one, "", "Extract facts", 1600, {}); };

test("it asks for little reasoning, and one time is enough when the text comes", async () => {
  needs = 0;
  assert.equal(await write(endpoint("a")), "Ada | owns | a kiln");
  assert.deepEqual(requests.map((r) => [r.max_tokens, r.reasoning_effort]), [[1600, "low"]]);
});

test("what the user set for reasoning stays", async () => {
  await write(endpoint("b", { reasoning_effort: "high" }));
  assert.equal(requests[0].reasoning_effort, "high");
  await write(endpoint("c", { chat_template_kwargs: { enable_thinking: false } }));
  assert.equal(requests[0].reasoning_effort, undefined);
});

test("an endpoint that refuses the field is asked without it, and is not asked with it again", async () => {
  refusesTheEffort = true;
  assert.equal(await write(endpoint("d")), "Ada | owns | a kiln");
  assert.equal(await write(endpoint("d")), "Ada | owns | a kiln");
  assert.deepEqual(requests.map((r) => r.reasoning_effort), [undefined]);
  refusesTheEffort = false;
});

test("an answer that was cut off is asked for again with more room, and no text at all is an error", async () => {
  needs = 5000;
  assert.equal(await write(endpoint("e")), "Ada | owns | a kiln");
  assert.deepEqual(requests.map((r) => r.max_tokens), [1600, 8000]);
  needs = 1_000_000;
  await assert.rejects(write(endpoint("e")), /used all of its tokens for reasoning/);
});
