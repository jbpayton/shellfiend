// A workcell asks for the user.
//
// An agent is told that nobody watches each step and that it should not ask for permission. Some things only the
// user can say, though: which of two directions they meant, a fact that is nowhere to be found, whether to go on
// after a surprise. For a workcell the user allowed it for, the capability `user.ask` puts one question in front of
// the user: it shows in the cockpit, and the user is told the workcell asks for them through the ways they set up.
//
//   - It is off unless the user gives it, and a workcell that another workcell stood up does not get it from that
//     workcell: it asks the one that wrote its goal.
//   - One question at a time for each workcell, so that an agent cannot fill the user's day with them.
//   - The call waits for the answer as long as the bash command it was made from allows. An answer that comes later
//     reaches the agent as a message from the user, and starts a workcell that has ended again.
//   - The question is the agent's own text. It is shown in the cockpit and is in no alert that leaves this computer.
//     One exception, which the user sets up: a channel where the Demiurge listens gets the question, and with it
//     the Telegram chat of that channel (see the_demiurge_on_a_channel.ts).
import type { Cell, QuestionForTheUser } from "./types.ts";
import { emit, get, list, newId, now, onEvent, put, remove } from "./store.ts";
import { announceChange, cells, setCellState } from "./registry.ts";
import { registerCapability, requireString } from "./broker.ts";
import { ASK_THE_USER } from "./machines.ts";
import { deliver, secondsLeftForCommand, tell } from "./agent/loop.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const truthy = (value: unknown): boolean => value === true || ["true", "yes", "1"].includes(String(value ?? "").toLowerCase());

export const questions = {
  all: (): QuestionForTheUser[] => list<QuestionForTheUser>("question").sort((a, b) => a.asked_at.localeCompare(b.asked_at)),
  get: (id: string): QuestionForTheUser | null => get<QuestionForTheUser>("question", id),
  open: (): QuestionForTheUser[] => questions.all().filter((question) => question.status === "open"),
  openOf: (cellId: string): QuestionForTheUser | null => questions.open().find((question) => question.cell_id === cellId) ?? null,
};
const save = (question: QuestionForTheUser): QuestionForTheUser => { put("question", question.id, question); announceChange("question", question.id); return question; };

/** The questions whose call is still waiting, so that an answer goes back through the call and not as a message as well. */
const callsWaiting = new Map<string, number>();
/** How an answer or a closing reached the agent, for a call that is waiting to read. */
const wentThroughTheCall = new Set<string>();
export const aCallIsWaitingFor = (questionId: string): boolean => (callsWaiting.get(questionId) ?? 0) > 0;

function end(question: QuestionForTheUser, status: "answered" | "closed", answer = ""): QuestionForTheUser {
  return save({ ...question, status, answer, ended_at: now() });
}

/** The user answers. A call that waits returns the answer; otherwise it goes to the agent as a message, which starts an ended workcell again. */
export function answerQuestion(id: string, text: unknown): QuestionForTheUser {
  const question = questions.get(id);
  if (!question) throw new Error("there is no such question");
  if (question.status !== "open") throw new Error(question.status === "answered" ? "this question was answered already" : "this question was closed");
  const answer = String(text ?? "").trim();
  if (!answer) throw new Error("an answer needs some text");
  if (answer.length > 8000) throw new Error("an answer can be at most 8000 characters");
  const cell = cells.get(question.cell_id);
  if (!cell) { end(question, "closed"); throw new Error("the agent that asked is gone"); }
  if (aCallIsWaitingFor(id)) wentThroughTheCall.add(id);
  else tell(cell.id, `[your answer to its question "${question.question.slice(0, 300)}"] ${answer}`);
  const answered = end(question, "answered", answer);
  emit("question.answered", `You answered ${cell.name}: ${answer.slice(0, 200)}`, { machine_id: cell.machine_id, cell_id: cell.id }, { question_id: id, question: question.question, answer });
  return answered;
}

/** The question is closed without an answer: by the user, by the workcell taking it back, or because the workcell is gone. */
export function closeQuestion(id: string, by: "the user" | "the agent" | "the agent is gone" = "the user"): QuestionForTheUser {
  const question = questions.get(id);
  if (!question) throw new Error("there is no such question");
  if (question.status !== "open") return question;
  const cell = cells.get(question.cell_id);
  if (by === "the user" && cell) {
    if (aCallIsWaitingFor(id)) wentThroughTheCall.add(id);
    else deliver(cell.id, `[from the control plane, not typed by the user] The user closed your question without answering it: "${question.question.slice(0, 300)}". Go on without an answer, and say in your summary what you assumed.`);
  }
  const closed = end(question, "closed");
  emit("question.closed", by === "the user" ? `You closed the question of ${cell?.name ?? "an agent that is gone"} without an answer` : by === "the agent" ? `${cell?.name ?? "an agent that is gone"} took its question back, without an answer` : `The Demiurge closed the question of ${cell?.name ?? "an agent that is gone"} without an answer (${by})`,
    { machine_id: question.machine_id, cell_id: cell ? question.cell_id : null }, { question_id: id, by });
  return closed;
}

export const askTheUser = ask;
async function ask(caller: Cell, args: Record<string, unknown>, more: Partial<QuestionForTheUser> = {}) {
  const open = questions.openOf(caller.id);
  if (truthy(args.withdraw)) {
    if (!open) return { note: "You have no question open." };
    closeQuestion(open.id, "the agent");
    return { withdrawn: open.question };
  }
  const text = requireString(args, "question", 2000).trim();
  if (!text) throw new Error("the question is empty");
  if (open && open.question !== text) {
    throw new Error(`You already have an open question, and you can ask the user only one question at a time: "${open.question.slice(0, 200)}". To continue to wait for its answer, call again with that same question. Or take it back with withdraw=true and ask the new question.`);
  }
  const question = open ?? save({ id: newId("q"), cell_id: caller.id, machine_id: caller.machine_id, question: text, asked_at: now(), status: "open", answer: "", ended_at: null, ...more });
  if (!open) emit("question.asked", `${caller.name} asks you: ${text.slice(0, 200)}`, { machine_id: caller.machine_id, cell_id: caller.id }, { question_id: question.id, question: text });

  // The call is made from a bash command that has a timeout of its own; it has to be back before that.
  const left = secondsLeftForCommand(caller.id);
  const asked = args.wait_seconds === undefined || args.wait_seconds === "" ? 1700 : Math.max(0, Math.min(1700, Number(args.wait_seconds) || 0));
  const wait = left === null ? asked : Math.max(0, Math.min(asked, left - 8));
  const began = Date.now();
  if (wait > 0) {
    callsWaiting.set(question.id, (callsWaiting.get(question.id) ?? 0) + 1);
    const before = cells.get(caller.id);
    if (before?.state === "running") setCellState(before, "waiting", `${before.name} asks for you and waits for the answer`, { waiting_on: question.id });
    try {
      while (questions.get(question.id)?.status === "open" && Date.now() - began < wait * 1000 && cells.get(caller.id)?.state !== "killed") await sleep(300);
    } finally {
      const others = (callsWaiting.get(question.id) ?? 1) - 1;
      if (others > 0) callsWaiting.set(question.id, others); else callsWaiting.delete(question.id);
      const current = cells.get(caller.id);
      if (current && current.waiting_on === question.id) {
        setCellState(current, current.state === "waiting" ? "running" : current.state, `${current.name} continues`, { waiting_on: null });
      }
    }
  }
  const after = questions.get(question.id);
  const throughThisCall = wentThroughTheCall.has(question.id);
  if (after?.status === "answered" && throughThisCall) return { answer: after.answer, from: "the user" };
  if (after?.status === "answered") return { note: "The user answered at the end of this call. The answer is in a message to you." };
  if (after?.status === "closed") return { closed_without_an_answer: true, note: "The user closed the question and gave no answer. Continue without an answer. Say in your summary what you assumed." };
  const waited = Math.round((Date.now() - began) / 1000);
  return {
    question_id: question.id, answered: false, ...(wait > 0 ? { waited_seconds: waited } : {}),
    note: `There is no answer ${wait > 0 ? `after ${waited} seconds` : "yet"}. Shellfiend told the user that you ask for them. It is possible that the user is away for hours. The answer comes to you as a message when the user gives it, also after you are finished. ` +
      `Continue with the work that you can do without it. To wait longer in one call, call again with the same question and give the bash tool a timeout_seconds up to 1800.`,
  };
}

export function registerCapabilityForAskingTheUser(): void {
  registerCapability({
    name: ASK_THE_USER,
    description: "Ask the user one question that only the user can answer. The cockpit shows the question, and the Demiurge tells the user that you ask for them. The call waits for the answer as long as your bash call lets it. An answer that comes later comes to you as a message.",
    arguments: {
      question: "the question. Write it so that a person who did not follow your work can answer it in one sentence",
      wait_seconds: "optional, at most 1700: the number of seconds to wait for the answer. If you leave it out, the call waits as long as the bash call lets it (give the bash tool a timeout_seconds up to 1800). With 0, the call returns immediately",
      withdraw: "optional: true takes back your open question and asks nothing",
    },
    risk: "read_only", default_gate: "free",
    describe: (cell, args) => truthy(args.withdraw)
      ? { title: "Take back its question to you", explanation: "" }
      : { title: "Ask you a question", explanation: requireString(args, "question", 2000).trim().slice(0, 400) },
    handle: (cell, args) => ask(cell, args),
  });

  // A workcell that is killed or removed has nobody left to hear an answer.
  onEvent((event) => {
    if (!event.cell_id || (event.type !== "cell.killed" && event.type !== "cell.removed")) return;
    for (const question of questions.all()) {
      if (question.cell_id !== event.cell_id) continue;
      if (question.status === "open") closeQuestion(question.id, "the agent is gone");
      if (event.type === "cell.removed") { remove("question", question.id); announceChange("question", question.id); }
    }
  });
}

/** For the cockpit: the open questions, oldest first, with whether the workcell stands still for the answer. */
export function questionsForTheCockpit(): (QuestionForTheUser & { the_workcell_waits: boolean })[] {
  return questions.open().filter((question) => cells.get(question.cell_id)).map((question) => ({ ...question, the_workcell_waits: aCallIsWaitingFor(question.id) }));
}
