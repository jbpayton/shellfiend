// The agent loop with a stand-in for the model: a small server on this computer that speaks the chat API and
// answers from a script. So the paths a real model takes only now and then can be run every time: a finish that
// claims tests pass when they do not, a command that outlives its timeout, a tool that does not exist, a
// conversation that outgrows the model's context.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellDiff } = await import("../server/machines.ts");
const { machines, cells, models, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { startAgent, isRunning } = await import("../server/agent/loop.ts");
const { eventsFor, transcriptFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
type Machine = import("../server/types.ts").Machine;

type Step = { say?: string; bash?: string; timeout_seconds?: number; finish?: string; test_command?: string; tool?: string };
let script: Step[] = [];
let asked = 0;
/** The messages of the latest request, as the model would have read them. */
let lastMessages: { role: string; content: string }[] = [];
let server: Server;
let repo = "";
let machine: Machine;

const TESTS = "python3 -m unittest -q";
const FIX = `sed -i 's/return subtotal - discount_percent/return subtotal - subtotal * discount_percent \\/ 100/' pricing.py && git commit -qam "Apply the discount as a percentage"`;

before(async () => {
  ensureDefaults();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      lastMessages = JSON.parse(Buffer.concat(chunks).toString()).messages;
      const step = script[asked++] ?? { finish: "The script ran out." };
      const call = step.bash !== undefined ? { name: "bash", arguments: { command: step.bash, ...(step.timeout_seconds ? { timeout_seconds: step.timeout_seconds } : {}) } }
        : step.tool ? { name: step.tool, arguments: {} }
        : step.finish !== undefined ? { name: "finish", arguments: { summary: step.finish, ...(step.test_command ? { test_command: step.test_command } : {}) } } : null;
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
  models.save({ id: "scripted-small-context", provider: "openai_compatible", base_url: `http://127.0.0.1:${port}/v1`, model: "scripted", key_credential: "", context_tokens: 8000, extra_body: {} });

  repo = mkdtempSync(join(tmpdir(), "sf-test-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "pricing.py"), 'def total(prices, discount_percent=0):\n    subtotal = sum(prices)\n    return subtotal - discount_percent\n');
  writeFileSync(join(repo, "test_pricing.py"), "import unittest\nfrom pricing import total\n\nclass T(unittest.TestCase):\n    def test_discount(self):\n        self.assertEqual(total([100, 100], discount_percent=10), 180)\n");
  writeFileSync(join(repo, ".gitignore"), "__pycache__/\n");
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]);
  registerBuiltInCapabilities();
  await startChannel();
  machine = await createMachine({ name: "scripted-agent-test", network: { profile: "none" } });
});

after(async () => {
  models.drop("scripted");
  models.drop("scripted-small-context");
  server.close();
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  if (repo) rmSync(repo, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

async function runScript(name: string, steps: Step[], withRepo = true, model = "scripted") {
  script = steps; asked = 0;
  const cell = await createCell({ machine_id: machine.id, name, goal: "Make the tests pass and commit.", model, ...(withRepo ? { repo_path: repo } : {}), limits: { max_turns: 20, max_minutes: 5 } });
  startAgent(cell.id);
  while (isRunning(cell.id)) await new Promise((r) => setTimeout(r, 200));
  const toolResults = transcriptFor(cell.id).filter((m) => m.role === "tool").map((m) => String(m.content));
  return { cell: cells.get(cell.id)!, toolResults, events: eventsFor({ cell_id: cell.id, limit: 200 }).map((e) => `${e.type}: ${e.summary}`) };
}

test("a finish that claims passing tests is checked, and a failure goes back to the agent before the work is called done", { timeout: 120_000 }, async () => {
  const { cell, toolResults, events } = await runScript("claims-too-early", [
    { finish: "Fixed the discount. All tests pass.", test_command: TESTS },
    { bash: FIX },
    { finish: "Now the discount is a percentage of the subtotal; the tests pass.", test_command: TESTS },
  ]);
  assert.match(toolResults[0], /^Not finished yet\. The control plane ran `python3 -m unittest -q` itself/);
  assert.match(toolResults[0], /FAILED|AssertionError/, "the agent is shown what actually happened");
  assert.equal(toolResults.at(-1), "Recorded.");
  assert.equal(asked, 3, "the loop went on after the first finish");
  assert.equal(cell.state, "finished");
  assert.equal(cell.tests?.passed, true);
  assert.equal(events.filter((e) => e.startsWith("test.result: Tests failed")).length, 1);
  assert.equal(events.filter((e) => e.startsWith("test.result: Tests passed")).length, 1);
  assert.ok((await cellDiff(cell)).files.some((f) => f.path === "pricing.py"));
});

test("an agent that insists is not kept in a loop: the second finish stands, with the failed tests on the record", { timeout: 120_000 }, async () => {
  const { cell, toolResults } = await runScript("insists", [
    { finish: "All tests pass.", test_command: TESTS },
    { finish: "The tests still fail; I could not find the cause.", test_command: TESTS },
  ]);
  assert.match(toolResults[0], /^Not finished yet/);
  assert.equal(toolResults[1], "Recorded.");
  assert.equal(cell.state, "finished");
  assert.equal(cell.tests?.passed, false, "what the card shows is the control plane's run, not the agent's word");
  assert.equal(cell.result, "The tests still fail; I could not find the cause.");
});

test("a command that outlives its timeout is stopped with its whole process tree, and the agent is told", { timeout: 120_000 }, async () => {
  const { cell, toolResults } = await runScript("runs-too-long", [
    { bash: "sleep 300 & sleep 300; echo never", timeout_seconds: 2 },
    { bash: "pgrep -u \"$(id -u)\" -x sleep | wc -l" },
    { tool: "browse" },
    { finish: "Done." },
  ], false);
  assert.match(toolResults[0], /\[stopped after 2 seconds; run long commands in the background or pass a larger timeout_seconds\]/);
  assert.doesNotMatch(toolResults[0], /never/);
  assert.match(toolResults[1], /^0\n/, "nothing the command started is left running");
  assert.match(toolResults[2], /There is no tool named "browse"\. The tools are bash and finish\./);
  assert.equal(cell.state, "finished");
  assert.equal(cell.tests, null, "no test command, no test claim");
});

test("a conversation that outgrows the model's context loses old command output, oldest first, and keeps the recent", { timeout: 120_000 }, async () => {
  // Fourteen commands that each print about 3,000 characters, for a model with room for 8,000 tokens.
  const noisy = (n: number): Step => ({ bash: `echo output-${n}-starts; head -c 3000 /dev/zero | tr '\\0' x; echo; echo output-${n}-ends` });
  const { cell, toolResults } = await runScript("talks-too-much", [...Array.from({ length: 14 }, (_, n) => noisy(n)), { finish: "Done." }], false, "scripted-small-context");
  assert.equal(cell.state, "finished");
  assert.equal(toolResults.length, 15);
  const sent = lastMessages.filter((m) => m.role === "tool").map((m) => m.content);
  assert.equal(sent.length, 14, "no message was removed, so every tool call still has its answer");
  assert.match(sent[0], /^output-0-starts/);
  assert.match(sent[0], /\[the rest of this older output was dropped to save space\]$/);
  assert.ok(sent[0].length < 400);
  assert.match(sent[13], /output-13-ends/, "the newest output is whole");
  assert.equal(lastMessages[0].role, "system");
  assert.match(lastMessages[1].content, /Make the tests pass and commit\./, "the goal is never cut");
  const total = lastMessages.reduce((sum, m) => sum + (m.content ?? "").length, 0);
  assert.ok(total / 3 < 8000, `what was sent fits the model (about ${Math.round(total / 3)} tokens)`);
});
