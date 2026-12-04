// The two wire formats that a model endpoint can speak, with a stand-in for the endpoint: a small server on this
// computer that records each request and answers from a script. No machine and no workcell is made here. What is
// tested is what differs between endpoints of the same format: the path, the header for the key, a parameter that
// an endpoint refuses, and the reasoning blocks that the Anthropic format wants back unchanged.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { chat, chatJson, addressOf } = await import("../server/agent/providers.ts");
const { credentials } = await import("../server/registry.ts");
type ModelConfig = import("../server/types.ts").ModelConfig;
type ChatMessage = import("../server/agent/providers.ts").ChatMessage;

type Request = { path: string; headers: Record<string, string | string[] | undefined>; body: any };
type Answer = { status?: number; body: unknown };
let requests: Request[] = [];
let answers: Answer[] = [];
let server: Server;
let base = "";

const KEY_NAME = "key_for_the_scripted_endpoint";
const TOOLS = [{ name: "bash", description: "Run a command.", parameters: { type: "object", required: ["command"], properties: { command: { type: "string" } } } }];

const endpoint = (provider: ModelConfig["provider"], more: Partial<ModelConfig> = {}): ModelConfig =>
  ({ id: `scripted-${provider}`, provider, base_url: base, model: "scripted", key_credential: "", context_tokens: 65536, extra_body: {}, ...more });

const openaiSays = (content: string, more: Record<string, unknown> = {}) =>
  ({ body: { choices: [{ finish_reason: "stop", message: { role: "assistant", content }, ...more }], usage: { prompt_tokens: 7, completion_tokens: 3 } } });
const anthropicSays = (content: unknown[], stop_reason = "end_turn") =>
  ({ body: { type: "message", role: "assistant", content, stop_reason, usage: { input_tokens: 5, cache_read_input_tokens: 2, output_tokens: 3 } } });

before(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({ path: request.url ?? "", headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString() || "{}") });
      const answer = answers.shift() ?? { status: 500, body: { error: "the script has no more answers" } };
      response.writeHead(answer.status ?? 200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  credentials.save({ name: KEY_NAME, description: "for a test", hosts: ["127.0.0.1"], secret: "sk-scripted-secret", placeholder: "PLACEHOLDER_SCRIPTED", gates: { read: "free", write: "free" }, rules: [], created_at: new Date().toISOString() });
});

after(async () => {
  credentials.drop(KEY_NAME);
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => { requests = []; answers = []; });

test("the address of an endpoint works with or without the last parts of the path", () => {
  const openai = (base_url: string) => addressOf(endpoint("openai_compatible", { base_url }));
  assert.equal(openai("https://api.openai.com"), "https://api.openai.com/v1/chat/completions");
  assert.equal(openai("https://api.openai.com/v1"), "https://api.openai.com/v1/chat/completions");
  assert.equal(openai("https://api.openai.com/v1/chat/completions"), "https://api.openai.com/v1/chat/completions");
  assert.equal(openai("http://127.0.0.1:8090/v1/"), "http://127.0.0.1:8090/v1/chat/completions");
  assert.equal(openai("https://generativelanguage.googleapis.com/v1beta/openai"), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  assert.equal(openai("https://name.openai.azure.com/openai/deployments/gpt?api-version=2024-10-21"), "https://name.openai.azure.com/openai/deployments/gpt/chat/completions?api-version=2024-10-21");
  const anthropic = (base_url: string) => addressOf(endpoint("anthropic", { base_url }));
  assert.equal(anthropic("https://api.anthropic.com"), "https://api.anthropic.com/v1/messages");
  assert.equal(anthropic("https://api.anthropic.com/v1"), "https://api.anthropic.com/v1/messages");
  assert.equal(anthropic("https://api.anthropic.com/v1/messages"), "https://api.anthropic.com/v1/messages");
  assert.equal(anthropic("https://gateway.example/api/anthropic"), "https://gateway.example/api/anthropic/v1/messages");
  assert.throws(() => openai("not an address"), /is not a URL/);
});

test("an OpenAI-compatible endpoint gets the key as a Bearer header, and no header when there is no key", async () => {
  answers = [openaiSays("one"), openaiSays("two")];
  const first = await chat(endpoint("openai_compatible", { key_credential: KEY_NAME }), [{ role: "user", content: "hello" }], []);
  assert.equal(first.message.content, "one");
  assert.equal(first.prompt_tokens, 7);
  assert.equal(requests[0].path, "/v1/chat/completions");
  assert.equal(requests[0].headers.authorization, "Bearer sk-scripted-secret");
  await chat(endpoint("openai_compatible"), [{ role: "user", content: "hello" }], []);
  assert.equal(requests[1].headers.authorization, undefined);
});

test("an extra header that has {key} in it is the only place the key goes", async () => {
  answers = [openaiSays("azure"), anthropicSays([{ type: "text", text: "gateway" }])];
  await chat(endpoint("openai_compatible", { key_credential: KEY_NAME, extra_headers: { "api-key": "{key}", "X-Title": "Shellfiend" } }), [{ role: "user", content: "hello" }], []);
  assert.equal(requests[0].headers["api-key"], "sk-scripted-secret");
  assert.equal(requests[0].headers["x-title"], "Shellfiend");
  assert.equal(requests[0].headers.authorization, undefined);
  await chat(endpoint("anthropic", { key_credential: KEY_NAME, extra_headers: { Authorization: "Bearer {key}" } }), [{ role: "user", content: "hello" }], []);
  assert.equal(requests[1].headers.authorization, "Bearer sk-scripted-secret");
  assert.equal(requests[1].headers["x-api-key"], undefined);
  assert.equal(requests[1].headers["anthropic-version"], "2023-06-01");
});

test("an endpoint that refuses max_tokens gets max_completion_tokens, and Shellfiend remembers that", async () => {
  const model = endpoint("openai_compatible", { model: "wants-the-newer-name" });
  answers = [
    { status: 400, body: { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } } },
    openaiSays("now it works"),
    openaiSays("and again"),
  ];
  const result = await chat(model, [{ role: "user", content: "hello" }], [], { max_tokens: 900 });
  assert.equal(result.message.content, "now it works");
  assert.equal(requests[0].body.max_tokens, 900);
  assert.equal(requests[1].body.max_tokens, undefined);
  assert.equal(requests[1].body.max_completion_tokens, 900);
  await chat(model, [{ role: "user", content: "hello" }], [], { max_tokens: 900 });
  assert.equal(requests.length, 3, "the third request is right the first time");
  assert.equal(requests[2].body.max_completion_tokens, 900);
});

test("an endpoint that refuses the temperature gets the request again with no temperature", async () => {
  const model = endpoint("openai_compatible", { model: "fixed-temperature" });
  answers = [
    { status: 400, body: { error: { message: "Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported." } } },
    openaiSays('{"ok": true}'),
  ];
  assert.deepEqual(await chatJson(model, [{ role: "user", content: "Give the object." }]), { ok: true });
  assert.equal(requests[0].body.temperature, 0);
  assert.equal("temperature" in requests[1].body, false);
});

test("a refusal that is not about a parameter is an error that says what the endpoint said", async () => {
  answers = [{ status: 401, body: { error: { message: "Incorrect API key provided" } } }];
  await assert.rejects(chat(endpoint("openai_compatible"), [{ role: "user", content: "hello" }], []), /refused the request with status 401: .*Incorrect API key/);
  assert.equal(requests.length, 1, "a 401 is not tried again");
});

test("the Anthropic format: the system text, the tools, a tool call, and the result that goes back", async () => {
  const model = endpoint("anthropic", { key_credential: KEY_NAME });
  const reasoning = { type: "thinking", thinking: "The user wants the files.", signature: "signed-by-the-endpoint" };
  const use = { type: "tool_use", id: "toolu_1", name: "bash", input: { command: "ls" } };
  answers = [anthropicSays([reasoning, { type: "text", text: "I look at the files." }, use], "tool_use"), anthropicSays([{ type: "text", text: "There are two files." }])];
  const messages: ChatMessage[] = [{ role: "system", content: "You work in a workspace." }, { role: "user", content: "What is here?" }];
  const first = await chat(model, messages, TOOLS, { max_tokens: 2000, temperature: 0 });
  assert.equal(requests[0].path, "/v1/messages");
  assert.equal(requests[0].headers["x-api-key"], "sk-scripted-secret");
  assert.equal(requests[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(requests[0].body.system, "You work in a workspace.");
  assert.equal(requests[0].body.max_tokens, 2000);
  assert.equal("temperature" in requests[0].body, false, "the newest models refuse a temperature, so none is sent");
  assert.deepEqual(requests[0].body.tools, [{ name: "bash", description: "Run a command.", input_schema: TOOLS[0].parameters }]);
  assert.deepEqual(requests[0].body.messages, [{ role: "user", content: [{ type: "text", text: "What is here?" }] }]);
  assert.equal(first.message.content, "I look at the files.");
  assert.equal(first.finish, "tool_calls");
  assert.equal(first.prompt_tokens, 7);
  assert.deepEqual(first.message.tool_calls, [{ id: "toolu_1", name: "bash", arguments: { command: "ls" }, raw: '{"command":"ls"}' }]);

  messages.push(first.message, { role: "tool", tool_call_id: "toolu_1", content: "a.txt\nb.txt\n[exit code 0]" }, { role: "user", content: "Count them also." });
  const second = await chat(model, messages, TOOLS);
  assert.equal(second.finish, "stop");
  assert.deepEqual(requests[1].body.messages, [
    { role: "user", content: [{ type: "text", text: "What is here?" }] },
    { role: "assistant", content: [reasoning, { type: "text", text: "I look at the files." }, use] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "a.txt\nb.txt\n[exit code 0]" }, { type: "text", text: "Count them also." }] },
  ], "the reasoning block goes back unchanged, and the result and the next message are one user turn");
});

test("the Anthropic format: no key header when there is no key", async () => {
  answers = [anthropicSays([{ type: "text", text: "local" }])];
  await chat(endpoint("anthropic", { base_url: `${base}/v1` }), [{ role: "user", content: "hello" }], []);
  assert.equal(requests[0].path, "/v1/messages");
  assert.equal("x-api-key" in requests[0].headers, false);
});

test("reasoning blocks of one endpoint do not go to a different endpoint", async () => {
  const reasoning = { type: "thinking", thinking: "…", signature: "from-a-different-endpoint" };
  const use = { type: "tool_use", id: "toolu_2", name: "bash", input: { command: "pwd" } };
  const messages: ChatMessage[] = [
    { role: "user", content: "Where are you?" },
    { role: "assistant", content: "I look.", tool_calls: [{ id: "toolu_2", name: "bash", arguments: { command: "pwd" }, raw: '{"command":"pwd"}' }], blocks: [reasoning, { type: "text", text: "I look." }, use], blocks_from: "https://a-different-endpoint.example" },
    { role: "tool", tool_call_id: "toolu_2", content: "/home/w" },
  ];
  answers = [anthropicSays([{ type: "text", text: "In /home/w." }])];
  await chat(endpoint("anthropic"), messages, TOOLS);
  assert.deepEqual(requests[0].body.messages[1], { role: "assistant", content: [{ type: "text", text: "I look." }, use] });
});

test("when the endpoint refuses a reasoning block, the request goes one more time with no reasoning blocks", async () => {
  const model = endpoint("anthropic");
  const reasoning = { type: "thinking", thinking: "…", signature: "bound-to-the-older-messages" };
  const use = { type: "tool_use", id: "toolu_3", name: "bash", input: { command: "date" } };
  const messages: ChatMessage[] = [
    { role: "user", content: "What is the date?" },
    { role: "assistant", content: "", tool_calls: [{ id: "toolu_3", name: "bash", arguments: { command: "date" }, raw: '{"command":"date"}' }], blocks: [reasoning, use], blocks_from: base },
    { role: "tool", tool_call_id: "toolu_3", content: "Thu Nov 26" },
  ];
  answers = [
    { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation." } } },
    anthropicSays([{ type: "text", text: "It is Thursday." }]),
  ];
  const result = await chat(model, messages, TOOLS);
  assert.equal(result.message.content, "It is Thursday.");
  assert.deepEqual(requests[0].body.messages[1].content, [reasoning, use]);
  assert.deepEqual(requests[1].body.messages[1].content, [use]);
  assert.deepEqual(messages[1].blocks, [use], "the blocks stay out for the requests after this one");
});

test("the Anthropic format: an answer that was cut off, an answer that is reasoning only, and a refusal", async () => {
  const model = endpoint("anthropic");
  answers = [
    anthropicSays([{ type: "thinking", thinking: "I think and think", signature: "" }], "max_tokens"),
    anthropicSays([], "refusal"),
  ];
  const cut = await chat(model, [{ role: "user", content: "hello" }], TOOLS);
  assert.equal(cut.finish, "length");
  assert.equal(cut.message.content, "");
  assert.equal(cut.message.blocks, undefined, "an assistant turn cannot end in a reasoning block, so this one is not kept to send back");
  const refused = await chat(model, [{ role: "user", content: "hello" }], TOOLS);
  assert.equal(refused.finish, "refusal");
  await assert.rejects(async () => { answers = [anthropicSays([], "refusal")]; await chatJson(model, [{ role: "user", content: "Give the object." }]); }, /refused the request/);
});

test("a JSON answer that was cut off in the reasoning gets one more try with more room", async () => {
  const model = endpoint("anthropic");
  answers = [anthropicSays([{ type: "thinking", thinking: "long", signature: "" }], "max_tokens"), anthropicSays([{ type: "text", text: 'Here it is: {"decision": "allow"}' }])];
  assert.deepEqual(await chatJson(model, [{ role: "user", content: "Decide." }]), { decision: "allow" });
  assert.equal(requests[0].body.max_tokens, 1200);
  assert.equal(requests[1].body.max_tokens, 8000);
});

test("a request in the Anthropic format asks the endpoint to keep the start of the conversation in its cache; an endpoint that refuses the field gets the request again without it, and is not asked again", async () => {
  const model = endpoint("anthropic", { model: "scripted-for-the-cache" });
  answers = [anthropicSays([{ type: "text", text: "one" }])];
  await chat(model, [{ role: "system", content: "You are an agent." }, { role: "user", content: "hello" }], TOOLS);
  assert.deepEqual(requests[0].body.cache_control, { type: "ephemeral" });

  answers = [{ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "cache_control: Extra inputs are not permitted" } } }, anthropicSays([{ type: "text", text: "two" }]), anthropicSays([{ type: "text", text: "three" }])];
  const reply = await chat(model, [{ role: "user", content: "hello" }], TOOLS);
  assert.equal(reply.message.content, "two");
  assert.equal(requests[2].body.cache_control, undefined);
  await chat(model, [{ role: "user", content: "hello" }], TOOLS);
  assert.equal(requests[3].body.cache_control, undefined, "it is not asked again");
});

test("in the OpenAI format, a Claude model behind a gateway is asked to keep the start of the conversation in its cache, a model that does this by itself gets no field, and the tokens that came from the cache are counted", async () => {
  const cached = { body: { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 900, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 800 } } } };
  answers = [cached, openaiSays("ok")];
  const behindAGateway = await chat(endpoint("openai_compatible", { model: "anthropic/claude-for-the-cache" }), [{ role: "user", content: "hello" }], TOOLS, { cell_id: "wc_one" });
  assert.deepEqual(requests[0].body.cache_control, { type: "ephemeral" });
  assert.equal(requests[0].body.prompt_cache_key, undefined, "the key of the conversation goes only to a service that is known to take it");
  assert.equal(behindAGateway.cached_prompt_tokens, 800);
  const other = await chat(endpoint("openai_compatible", { model: "some-other-model" }), [{ role: "user", content: "hello" }], TOOLS, { cell_id: "wc_one" });
  assert.equal(requests[1].body.cache_control, undefined);
  assert.equal(other.cached_prompt_tokens, undefined);
  // A gateway that refuses the field gets the request again without it.
  answers = [{ status: 400, body: { error: { message: "Unrecognized request argument supplied: cache_control" } } }, openaiSays("again")];
  assert.equal((await chat(endpoint("openai_compatible", { model: "claude-behind-a-strict-gateway" }), [{ role: "user", content: "hello" }], TOOLS)).message.content, "again");
  assert.equal(requests[3].body.cache_control, undefined);
});
