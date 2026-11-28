// A workcell's agent asks the user a question. The model is a stand-in that answers from a script, so each path
// runs every time: a call that waits and gets its answer, an answer that comes after the workcell finished and
// starts it again, one question at a time, a question taken back, a question closed, a workcell killed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell } = await import("../server/machines.ts");
const { machines, cells, models, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { registerCapabilityForAskingTheUser, answerQuestion, closeQuestion, questions, questionsForTheCockpit } = await import("../server/a_workcell_asks_for_the_user.ts");
const { startAgent, isRunning } = await import("../server/agent/loop.ts");
const { applySignal, describeSignal, loosens } = await import("../server/signals.ts");
const attention = await import("../server/workcells_that_need_attention.ts");
const { eventsFor, transcriptFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
type Machine = import("../server/types.ts").Machine;
type Cell = import("../server/types.ts").Cell;

type Step = { bash?: string; timeout_seconds?: number; finish?: string };
let script: Step[] = [];
let asked = 0;
/** The messages of the latest request, as the model would have read them. */
let lastMessages: { role: string; content: string }[] = [];
let server: Server;
let machine: Machine;

before(async () => {
  ensureDefaults();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      lastMessages = JSON.parse(Buffer.concat(chunks).toString()).messages;
      const step = script[asked++] ?? { finish: "The script ran out." };
      const call = step.bash !== undefined ? { name: "bash", arguments: { command: step.bash, ...(step.timeout_seconds ? { timeout_seconds: step.timeout_seconds } : {}) } }
        : { name: "finish", arguments: { summary: step.finish } };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: [{ id: `call_${asked}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  models.save({ id: "scripted", provider: "openai_compatible", base_url: `http://127.0.0.1:${port}/v1`, model: "scripted", key_credential: "", context_tokens: 65536, extra_body: {} });
  registerBuiltInCapabilities();
  registerCapabilityForAskingTheUser();
  await startChannel();
  machine = await createMachine({ name: "asks-for-the-user-test", network: { profile: "none" } });
});

after(async () => {
  models.drop("scripted");
  server.close();
  for (const question of questions.all()) if (question.status === "open") closeQuestion(question.id, "the workcell is gone");
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

async function begin(name: string, steps: Step[], mayAsk = true): Promise<Cell> {
  script = steps; asked = 0;
  const cell = await createCell({ machine_id: machine.id, name, goal: "Set up the service.", model: "scripted", ...(mayAsk ? { capabilities: { "user.ask": "free" } } : {}), limits: { max_turns: 20, max_minutes: 5 } });
  startAgent(cell.id);
  return cell;
}
const ended = async (cell: Cell) => { while (isRunning(cell.id)) await new Promise((r) => setTimeout(r, 150)); return cells.get(cell.id)!; };
const toolResults = (cell: Cell) => transcriptFor(cell.id).filter((m) => m.role === "tool").map((m) => String(m.content));
/** What `sf call` printed, without the line about the exit code that follows it. */
const printed = (output: string) => JSON.parse(output.slice(0, output.lastIndexOf("}") + 1));
const until = async (holds: () => boolean, what: string, ms = 30_000) => {
  for (const started = Date.now(); Date.now() - started < ms;) { if (holds()) return; await new Promise((done) => setTimeout(done, 100)); }
  assert.fail(`never happened: ${what}`);
};
const reasons = (cell: Cell) => attention.reasonsFor(cells.get(cell.id)!).map((reason) => `${reason.kind}: ${reason.says}`);

test("a workcell that was not given it cannot ask, and is not told that it could", { timeout: 120_000 }, async () => {
  const cell = await begin("may-not-ask", [{ bash: 'sf call user.ask question="Which port?"' }, { finish: "Went on without asking." }], false);
  await ended(cell);
  assert.match(printed(toolResults(cell)[0]).reason, /does not have "user\.ask"/);
  assert.ok(!lastMessages[0].content.includes("Asking the user"), "the system prompt says nothing of asking");
  assert.equal(questions.openOf(cell.id), null);
  // Giving it is marked as widening, like any capability that was not there.
  const give = { type: "set_capability_gate", cell: cell.name, capability: "user.ask", gate: "free" };
  assert.equal(describeSignal(give), 'Gate user.ask as "free" for may-not-ask (now "denied")');
  assert.equal(loosens(give), true);

  // Given while its agent is at work, the agent is told once that it may ask now, and how.
  const later = await begin("may-ask-later", [{ bash: "sleep 4" }, { bash: 'sf call user.ask question="May I now?" wait_seconds=0' }, { bash: "true" }, { finish: "Asked." }], false);
  await until(() => transcriptFor(later.id).some((m) => m.role === "assistant"), "the agent is at its first command");
  await applySignal({ type: "set_capability_gate", cell: later.name, capability: "user.ask", gate: "free" }, "test");
  await ended(later);
  assert.equal(printed(toolResults(later)[1]).result.answered, false);
  assert.equal(lastMessages.filter((m) => typeof m.content === "string" && m.content.includes("Asking the user: the user has allowed you")).length, 1);
  closeQuestion(questions.openOf(later.id)!.id, "the user");
});

test("the call waits, the workcell shows that it waits for the user, and the answer comes back through the call", { timeout: 120_000 }, async () => {
  const QUESTION = "Which port should the service listen on?";
  const cell = await begin("asks-and-waits", [{ bash: `sf call user.ask question="${QUESTION}"`, timeout_seconds: 60 }, { finish: "The service listens on the port the user named." }]);
  await until(() => questions.openOf(cell.id) !== null && cells.get(cell.id)!.state === "waiting", "the question is open and the workcell waits");
  assert.match(lastMessages[0].content, /Asking the user: the user has allowed you to ask them a question/);
  const question = questions.openOf(cell.id)!;
  assert.equal(question.question, QUESTION);
  assert.equal(cells.get(cell.id)!.waiting_on, question.id);
  assert.deepEqual(questionsForTheCockpit().filter((q) => q.cell_id === cell.id).map((q) => [q.question, q.the_workcell_waits]), [[QUESTION, true]]);
  assert.deepEqual(reasons(cell), ["asks_for_you: asks for you, and waits for the answer"]);
  assert.ok(eventsFor({ cell_id: cell.id, limit: 50 }).some((event) => event.type === "question.asked" && event.details.question === QUESTION));

  assert.throws(() => answerQuestion(question.id, "   "), /an answer needs some text/);
  assert.equal(answerQuestion(question.id, "Port 9090, and bind to localhost only.").status, "answered");
  assert.throws(() => answerQuestion(question.id, "8080"), /answered already/);
  const after = await ended(cell);
  assert.deepEqual(printed(toolResults(cell)[0]).result, { answer: "Port 9090, and bind to localhost only.", from: "the user" });
  assert.equal(after.state, "finished");
  assert.equal(after.waiting_on, null);
  assert.ok(!transcriptFor(cell.id).some((m) => m.role === "user" && String(m.content).includes("[your answer")), "the answer went through the call, and not as a message as well");
  assert.deepEqual(reasons(cell), ["finished: finished"]);
});

test("an answer that comes after the workcell finished starts it again with the answer as a message", { timeout: 120_000 }, async () => {
  const QUESTION = "Keep the old config file or replace it?";
  const cell = await begin("asks-and-goes-on", [
    { bash: `sf call user.ask question="${QUESTION}" wait_seconds=2` },
    { bash: 'sf call user.ask question="And another thing: which colour?" wait_seconds=0' },
    { bash: `sf call user.ask question="${QUESTION}" wait_seconds=0` },
    { finish: "Kept the old config for now; I asked the user." },
  ]);
  const first = await ended(cell);
  const results = toolResults(cell);
  const waited = printed(results[0]).result;
  assert.equal(waited.answered, false);
  assert.match(waited.note, /^There is no answer after \d+ seconds\. Shellfiend told the user that you ask for them/);
  assert.match(printed(results[1]).reason, /^You already have an open question, and you can ask the user only one question at a time: "Keep the old config file or replace it\?"/);
  assert.match(printed(results[2]).result.note, /^There is no answer yet\./);
  assert.equal(questions.all().filter((q) => q.cell_id === cell.id).length, 1, "asking the same again is still one question");
  assert.equal(first.state, "finished");
  assert.deepEqual(reasons(cell).sort(), ["asks_for_you: asks for you", "finished: finished"]);
  assert.equal(questionsForTheCockpit().find((q) => q.cell_id === cell.id)!.the_workcell_waits, false);

  script = [{ finish: "Replaced the config, as the user said." }]; asked = 0;
  answerQuestion(questions.openOf(cell.id)!.id, "Replace it.");
  await until(() => isRunning(cell.id) || cells.get(cell.id)!.result === "Replaced the config, as the user said.", "the answer started the workcell again");
  const second = await ended(cell);
  assert.equal(second.result, "Replaced the config, as the user said.");
  assert.ok(lastMessages.some((m) => m.role === "user" && m.content.includes(`[your answer to its question "${QUESTION}"] Replace it.`)), "the agent read the answer as a message");
  assert.ok(!reasons(cell).some((reason) => reason.startsWith("asks_for_you")));
});

test("a question is taken back by the workcell, closed by the user, or closed because the workcell was killed", { timeout: 120_000 }, async () => {
  const cell = await begin("changes-its-mind", [
    { bash: 'sf call user.ask question="First question?" wait_seconds=0' },
    { bash: "sf call user.ask withdraw=true" },
    { bash: 'sf call user.ask question="Second question?"', timeout_seconds: 60 },
    { bash: 'sf call user.ask question="Third question?" wait_seconds=0' },
    { bash: "sleep 300", timeout_seconds: 400 },
  ]);
  await until(() => questions.openOf(cell.id)?.question === "Second question?" && cells.get(cell.id)!.state === "waiting", "the second question waits");
  assert.deepEqual(printed(toolResults(cell)[1]).result, { withdrawn: "First question?" });
  const taken = questions.all().find((q) => q.cell_id === cell.id && q.question === "First question?")!;
  assert.equal(taken.status, "closed");

  // The user closes it without answering: the call returns and says so.
  closeQuestion(questions.openOf(cell.id)!.id, "the user");
  await until(() => questions.openOf(cell.id)?.question === "Third question?", "the agent went on and asked a third");
  assert.equal(printed(toolResults(cell)[2]).result.closed_without_an_answer, true);
  assert.equal(cells.get(cell.id)!.state, "running");

  // Killed while a question is open: nobody is left to hear an answer.
  const third = questions.openOf(cell.id)!;
  await applySignal({ type: "kill", cell: cell.name }, "test");
  await ended(cell);
  assert.equal(questions.get(third.id)!.status, "closed");
  assert.throws(() => answerQuestion(third.id, "too late"), /this question was closed/);
  assert.ok(eventsFor({ type_prefix: "question.closed", limit: 5 }).some((event) => event.details.question_id === third.id && event.details.by === "the workcell is gone"));
  await applySignal({ type: "remove", cell: cell.id }, "test");
  assert.equal(questions.all().filter((q) => q.cell_id === cell.id).length, 0, "removing the workcell removes its questions");
});
