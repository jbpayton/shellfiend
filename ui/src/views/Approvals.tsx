// Approvals: what is waiting for the user to decide or to answer, said concretely, and what was decided lately.
import { useState } from "react";
import { post, type Approval, type Cell, type DecidingAgent, type Question } from "../api.ts";
import { attempt, go, useStore } from "../store.ts";
import { Button, Empty, GateChip, Panel, Seal, ago, clock, legsOfCell, useTick } from "../bits.tsx";

const KIND: Record<string, string> = { network: "Network", capability: "Capability", credential: "Credential", extension: "Extension", memory: "Memory" };
const DECISION: Record<string, string> = { allow_once: "allowed once", allow_for_task: "allowed for the task", deny: "denied" };

/** The values of a crossing worth reading: short ones as they are, long ones clipped. */
function detailRows(details: Record<string, unknown>): [string, string][] {
  const rows: [string, string][] = [];
  for (const [key, value] of Object.entries(details ?? {})) {
    if (value === null || value === undefined || value === "") continue;
    const text = typeof value === "string" ? value : JSON.stringify(value);
    rows.push([key.replace(/_/g, " "), text.length > 600 ? text.slice(0, 600) + " …" : text]);
  }
  return rows.slice(0, 8);
}

/** Who decided, in words: you, the standing policy, or a deciding agent by its name. */
export function deciderName(by: string | null, agents: DecidingAgent[]): string {
  return by === "user" ? "you" : by === "policy" ? "policy" : by ? agents.find((agent) => agent.id === by)?.name ?? by : "nobody";
}

export function ApprovalCard({ approval, cell, compact }: { approval: Approval; cell?: Cell; compact?: boolean }) {
  useTick(10000);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const decide = async (decision: "allow_once" | "allow_for_task" | "deny") => {
    setBusy(true);
    await attempt(() => post(`/api/approvals/${approval.id}`, { decision, note: note.trim() }), `${approval.crossing.title}: ${DECISION[decision]}`);
    setBusy(false);
  };
  const crossing = approval.crossing;
  const shown = new Set(["destination", "payload_sample"]);
  const rows = detailRows(crossing.details).filter(([key]) => !shown.has(key.replace(/ /g, "_")));
  return (
    <div className="approval">
      <div className="approval-top">
        {cell && <Seal legs={legsOfCell(cell)} level={cell.posture_level} size={18} />}
        {cell
          ? <button type="button" className="approval-who" onClick={() => go("workcell", cell.id, "boundary")}>{cell.name}</button>
          : <span className="approval-who">{approval.cell_id ?? "no agent"}</span>}
        <span className="chip">{KIND[crossing.kind] ?? crossing.kind}</span>
        <GateChip gate={approval.level} />
        <time title={new Date(approval.created_at).toLocaleString()}>{ago(approval.created_at)}</time>
      </div>
      <div className="approval-title">{crossing.title}</div>
      {crossing.explanation && <div className="approval-explanation" title={compact ? crossing.explanation : undefined}>{crossing.explanation}</div>}
      <dl className="approval-crossing">
        <div><dt>To</dt><dd>{crossing.destination || "stays inside Shellfiend"}</dd></div>
        {crossing.payload_sample && <div><dt>Carries</dt><dd className={!compact && crossing.payload_sample.split("\n").length > 8 ? "long" : undefined}>{crossing.payload_sample}</dd></div>}
        <div><dt>Risk</dt><dd>{String(crossing.risk).replace(/_/g, " ")}</dd></div>
        {!compact && rows.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
      </dl>
      {approval.clearance && (
        <div className="approval-review"><b>{approval.clearance.agent_name || "Reviewer"} ({approval.clearance.model}) {approval.clearance.verdict === "ask_human" ? "passed this on to you" : `said ${approval.clearance.verdict}`}</b>{approval.clearance.reason}</div>
      )}
      <div className="approval-actions">
        <input className="input small" placeholder="Note for the agent (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button kind="primary" small icon="check" disabled={busy} onClick={() => decide("allow_once")}>Allow once</Button>
        {approval.cell_id && <Button small disabled={busy} onClick={() => decide("allow_for_task")} title="Allow this request. Also allow the same request for the remainder of the task of this agent.">Allow for this task</Button>}
        <Button kind="danger" small icon="x" disabled={busy} onClick={() => decide("deny")}>Deny</Button>
      </div>
    </div>
  );
}

/** Something a workcell's agent asked you. Answering is not a decision at a gate: nothing is let through by it. */
export function QuestionCard({ question, cell, compact }: { question: Question; cell?: Cell; compact?: boolean }) {
  useTick(10000);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const name = cell?.name ?? "an agent";
  const send = async () => {
    if (!answer.trim()) return;
    setBusy(true);
    if (await attempt(() => post(`/api/questions/${question.id}/answer`, { text: answer.trim() }), `Your answer went to ${name}`)) setAnswer("");
    setBusy(false);
  };
  const close = async () => { setBusy(true); await attempt(() => post(`/api/questions/${question.id}/close`, {}), `The question is closed without an answer, and the Demiurge tells ${name}`); setBusy(false); };
  return (
    <div className="approval question">
      <div className="approval-top">
        {cell && <Seal legs={legsOfCell(cell)} level={cell.posture_level} size={18} />}
        {cell
          ? <button type="button" className="approval-who" onClick={() => go("workcell", cell.id)}>{cell.name}</button>
          : <span className="approval-who">{question.cell_id}</span>}
        <span className="chip">{question.for_the_display ? "Asks for you at its display" : "Question"}</span>
        <time title={new Date(question.asked_at).toLocaleString()}>{ago(question.asked_at)}</time>
      </div>
      <div className="question-asked" title={compact ? question.question : undefined}>{question.question}</div>
      <div className="approval-explanation">{question.the_workcell_waits
        ? "The agent wrote this. The agent waits for your answer and does no other work until it gets one."
        : cell?.agent_running ? "The agent wrote this and then continued with other work. The agent gets your answer as a message."
        : "The agent wrote this and then stopped. Your answer starts the agent again."}</div>
      <div className="approval-actions">
        {question.for_the_display && cell?.application && <Button kind="primary" small icon="play" onClick={() => go("browsers", cell.id)} title="Open the live view of the display of this agent. There you can take the controls, do the step, and give them back.">Open its display</Button>}
        <textarea className="input small" rows={compact ? 2 : 3} placeholder="Your answer" value={answer} onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }} />
        <Button kind="primary" small icon="check" disabled={busy || !answer.trim()} onClick={() => void send()}>Answer</Button>
        <Button small disabled={busy} onClick={() => void close()} title="Close the question and give no answer. The Demiurge tells the agent that no answer will come.">Close without an answer</Button>
      </div>
    </div>
  );
}

export function ApprovalsView() {
  const snapshot = useStore((s) => s.snapshot);
  if (!snapshot) return null;
  const cellOf = (id: string | null) => snapshot.cells.find((c) => c.id === id);
  const { pending, recent } = snapshot.approvals;
  const questions = snapshot.questions ?? [];
  return (
    <div className="view">
      <div className="view-head"><h1>Approvals</h1><span className="sub">Requests that wait for your approval, and questions that agents asked you. A request below does not occur until you allow it.</span>
        <span className="grow" /><button type="button" className="linkish" onClick={() => go("broker", "deciding")}>Who decides what</button></div>
      <div className="stack">
        {questions.length > 0 && <div className="approval-list">{questions.map((question) => <QuestionCard key={question.id} question={question} cell={cellOf(question.cell_id)} />)}</div>}
        {pending.length === 0
          ? <Panel><Empty title={questions.length ? "No request waits for approval" : "Nothing is waiting"}>A request comes here when its gate says that it needs approval and you decide, or when a deciding agent passes it on. Memory notes and draft pull requests do not come here. You can undo a note, and a draft pull request is a review. A question comes here when an agent that has “user.ask” asks one.</Empty></Panel>
          : <div className="approval-list">{pending.map((approval) => <ApprovalCard key={approval.id} approval={approval} cell={cellOf(approval.cell_id)} />)}</div>}
        <Panel title="Recent decisions" aside={recent.length ? `${recent.length} shown` : undefined}>
          {recent.length === 0 && <Empty title="No decisions yet">When you or a deciding agent that you made decides a request, the decision comes here.</Empty>}
          {recent.map((approval) => (
            <div key={approval.id} className="decision">
              <time title={approval.decided_at ? new Date(approval.decided_at).toLocaleString() : ""}>{approval.decided_at ? clock(approval.decided_at) : ""}</time>
              <span className={`verdict ${approval.status}`}>{approval.decision ? DECISION[approval.decision] : approval.status}</span>
              <span className="mono dim nowrap">{cellOf(approval.cell_id)?.name ?? "removed agent"} · by {deciderName(approval.decided_by, snapshot.deciding_agents)}</span>
              <span>{approval.crossing.title}{approval.crossing.destination ? <span className="mono dim"> → {approval.crossing.destination}</span> : null}{approval.note ? <span className="dim"> · “{approval.note}”</span> : null}</span>
            </div>
          ))}
        </Panel>
      </div>
    </div>
  );
}
