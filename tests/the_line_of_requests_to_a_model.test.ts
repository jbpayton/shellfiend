// The line of requests to a model endpoint, with a stand-in for the endpoint: a small server on this computer that
// holds each request until the test lets it go. No machine and no workcell is made here. What is tested: an endpoint
// on this computer gets one request at a time, a request that the user waits for goes before the requests of agents,
// a request that is stopped while it waits leaves the line, and the cockpit can see who is served and who waits.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { chat, requestsInLine, requestsAtATime, onLineOfRequests } = await import("../server/agent/providers.ts");
type ModelConfig = import("../server/types.ts").ModelConfig;

let server: Server;
let base = "";
/** The requests that the stand-in holds, in the sequence in which it got them. */
let held: { who: string; response: ServerResponse }[] = [];
const got: string[] = [];

const endpoint = (more: Partial<ModelConfig> = {}): ModelConfig =>
  ({ id: "held", provider: "openai_compatible", base_url: base, model: "held", key_credential: "", context_tokens: 65536, extra_body: {}, ...more });
const ask = (who: string, model: ModelConfig, more: { first?: boolean; signal?: AbortSignal } = {}) =>
  chat(model, [{ role: "user", content: who }], [], { who, ...more });
const letGo = (who: string): void => {
  const one = held.find((request) => request.who === who);
  assert.ok(one, `the endpoint does not hold a request of ${who}`);
  held = held.filter((request) => request !== one);
  one.response.writeHead(200, { "Content-Type": "application/json" });
  one.response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: `answer for ${who}` } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
};
const until = async (holds: () => boolean, what: string): Promise<void> => {
  for (let n = 0; n < 200; n++) { if (holds()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
  assert.fail(`this did not occur: ${what}`);
};
const line = () => requestsInLine().map((one) => `${one.who}:${one.served_since ? "served" : "waits"}`);

before(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const who = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content as string;
      got.push(who);
      held.push({ who, response });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
after(() => { server.closeAllConnections(); server.close(); });

test("an endpoint on this computer gets one request at a time, and one on a different computer has no limit unless the user sets one", () => {
  assert.equal(requestsAtATime(endpoint()), 1);
  assert.equal(requestsAtATime(endpoint({ base_url: "http://localhost:8090/v1" })), 1);
  assert.equal(requestsAtATime(endpoint({ base_url: "https://api.example.com/v1" })), 0);
  assert.equal(requestsAtATime(endpoint({ base_url: "https://api.example.com/v1", requests_at_a_time: 2 })), 2);
  assert.equal(requestsAtATime(endpoint({ requests_at_a_time: 0 })), 0);
});

test("requests wait in a line, the request that the user waits for goes before the requests of agents, and the cockpit sees who is served and who waits", async () => {
  const model = endpoint();
  const seen: string[][] = [];
  const stop = onLineOfRequests((now) => seen.push(now.map((one) => `${one.who}:${one.served_since ? "served" : "waits"}`)));
  const coder = ask("coder", model), tester = ask("tester", model), writer = ask("writer", model);
  await until(() => held.length === 1, "the endpoint has the first request");
  assert.deepEqual(line(), ["coder:served", "tester:waits", "writer:waits"]);
  assert.deepEqual(got, ["coder"], "the endpoint got only the request that is served");

  // The user says something to the Demiurge while two agents wait.
  const demiurge = ask("the Demiurge", model, { first: true });
  await until(() => requestsInLine().length === 4, "the request of the Demiurge is in the line");
  assert.deepEqual(got, ["coder"], "a request that goes first does not stop the request that the endpoint serves now");

  letGo("coder");
  assert.equal((await coder).message.content, "answer for coder");
  await until(() => held.length === 1, "the endpoint has the next request");
  assert.deepEqual(got, ["coder", "the Demiurge"], "the Demiurge went before the two agents that waited longer");
  assert.deepEqual(line(), ["tester:waits", "writer:waits", "the Demiurge:served"]);

  letGo("the Demiurge");
  await demiurge;
  await until(() => held.length === 1, "the endpoint has the next request");
  assert.deepEqual(got.slice(2), ["tester"], "then the agents, in the sequence in which they came");
  letGo("tester"); await tester;
  await until(() => held.length === 1, "the endpoint has the last request");
  letGo("writer"); await writer;
  assert.deepEqual(requestsInLine(), []);
  stop();
  assert.ok(seen.some((now) => now.includes("the Demiurge:waits")) && seen.some((now) => now.includes("the Demiurge:served")), "a listener was told when the line changed");
  assert.deepEqual(seen.at(-1), []);
});

test("a request that is stopped while it waits leaves the line and never reaches the endpoint", async () => {
  got.length = 0;
  const model = endpoint();
  const first = ask("coder", model);
  await until(() => held.length === 1, "the endpoint has the first request");
  const stopIt = new AbortController();
  const stopped = ask("tester", model, { signal: stopIt.signal });
  await until(() => requestsInLine().length === 2, "the second request waits");
  stopIt.abort();
  await assert.rejects(stopped, /stopped while it waited/);
  assert.deepEqual(line(), ["coder:served"]);
  letGo("coder"); await first;
  assert.deepEqual(got, ["coder"]);
  assert.deepEqual(requestsInLine(), []);
});

test("an endpoint with no limit gets all the requests at the same time", async () => {
  got.length = 0;
  const model = endpoint({ id: "no-limit", requests_at_a_time: 0 });
  const all = [ask("coder", model), ask("tester", model), ask("writer", model)];
  await until(() => held.length === 3, "the endpoint has the three requests");
  assert.deepEqual(line(), ["coder:served", "tester:served", "writer:served"]);
  for (const who of ["writer", "coder", "tester"]) letGo(who);
  await Promise.all(all);
  assert.deepEqual(requestsInLine(), []);
});
