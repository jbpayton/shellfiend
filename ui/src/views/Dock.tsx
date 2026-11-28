// The dock is on every view: approvals and questions that are waiting, and under them a place to type and to speak.
// With no workcell selected that place is the signal console: what is said is compiled into signals to the harness and
// nothing is applied until it is confirmed. With one selected (one click on its card or frame) the dock is turned to it,
// and what is said goes to its agent as a message.
import { useEffect, useRef, useState } from "react";
import type { Cell, PostureLevel, Proposal, Signal, Snapshot } from "../api.ts";
import { choose, compile, confirm, dismiss, go, goToTheNextThatNeedsYou, selectCell, set, setDock, setSpeakApprovals, heardForAWorkcell, useStore, workcellsThatNeedYou, type ConsoleEntry } from "../store.ts";
import { DockForOneWorkcell } from "./DockForOneWorkcell.tsx";
import { Talk } from "./Talk.tsx";
import { PlanBrief } from "./Plan.tsx";
import { Button, Icon, Seal, clock, legsOfCell, useStickToBottom } from "../bits.tsx";
import { ApprovalCard, QuestionCard } from "./Approvals.tsx";

/** The workcell whose boundary a signal would move: the one it names, or the most open one on the machine it names. */
function targetOf(signal: Signal, snapshot: Snapshot): Cell | undefined {
  const cells = snapshot.cells.filter((c) => !c.extension_id);
  if (signal.type === "decide") return cells.find((c) => c.id === snapshot.approvals.pending.find((a) => a.id === signal.approval)?.cell_id);
  if (signal.cell && signal.cell !== "all") return cells.find((c) => c.id === signal.cell || c.name === signal.cell);
  if (signal.machine) {
    const machine = snapshot.machines.find((m) => m.id === signal.machine || m.name === signal.machine);
    const order: PostureLevel[] = ["exposed", "bounded", "contained"];
    return cells.filter((c) => c.machine_id === machine?.id).sort((a, b) => order.indexOf(a.posture_level) - order.indexOf(b.posture_level))[0];
  }
  return undefined;
}

function ProposalRow({ entry, proposal, index, snapshot }: { entry: ConsoleEntry; proposal: Proposal; index: number; snapshot: Snapshot }) {
  const open = entry.status === "proposed";
  const target = targetOf(proposal.signal, snapshot);
  const plan = proposal.plan;
  const { type, ...rest } = proposal.signal;
  return (
    <div className="proposal">
      {open ? <input type="checkbox" checked={!!entry.chosen[index]} disabled={!!proposal.error} onChange={(e) => choose(entry.id, index, e.target.checked)} aria-label="apply this signal" /> : <span />}
      <div className="proposal-says">{proposal.says || type}</div>
      <div className="proposal-meta">
        {proposal.loosens && (
          <span className="widens">
            {plan ? <Seal legs={{ private_data: plan.posture.private_data.present, untrusted_input: plan.posture.untrusted_input.present, ways_out: plan.posture.ways_out.present }} level={plan.posture.level} size={16} />
              : target ? <Seal legs={legsOfCell(target)} level={target.posture_level} size={16} /> : <Icon name="warn" size={13} />}
            widens access
          </span>
        )}
        <span className="proposal-signal">{type}{Object.keys(rest).length ? " " + JSON.stringify(rest) : ""}</span>
      </div>
      {proposal.error && <div className="proposal-meta proposal-error">{proposal.error}</div>}
      {plan && (
        <div className="proposal-plan">
          <PlanBrief plan={plan} />
          {open && <button type="button" className="linkish" onClick={() => { set({ spawnDraft: proposal.signal }); dismiss(entry.id); go("spawn"); }}>Change it in the spawn form</button>}
        </div>
      )}
    </div>
  );
}

function Entry({ entry, snapshot }: { entry: ConsoleEntry; snapshot: Snapshot }) {
  const chosen = entry.proposals.filter((p, i) => entry.chosen[i] && !p.error).length;
  const widening = entry.proposals.some((p, i) => entry.chosen[i] && p.loosens);
  return (
    <div className={`entry status-${entry.status}`}>
      <div className="entry-heard">
        <Icon name={entry.source === "voice" ? "mic" : entry.source === "control" ? "shield" : "right"} size={13} />
        <p>{entry.heard}</p>
        <time>{clock(entry.at)}</time>
      </div>
      {entry.status === "compiling" && <div className="entry-body"><span className="working">The model reads it. The model answers one request at a time.</span></div>}
      {entry.status === "failed" && <div className="entry-body"><div className="result-bad">{entry.error}</div></div>}
      {entry.status !== "compiling" && (entry.proposals.length > 0 || entry.unclear) && (
        <div className="entry-body">
          {entry.proposals.map((proposal, index) => <ProposalRow key={index} entry={entry} proposal={proposal} index={index} snapshot={snapshot} />)}
          {entry.unclear && <div className="unclear"><span className="eyebrow">Unclear</span><div>{entry.unclear}</div></div>}
          {entry.status === "proposed" && (
            <div className="row">
              {entry.proposals.length > 0 && (
                <Button kind="primary" small icon="check" disabled={!chosen} onClick={() => confirm(entry.id)}>
                  {chosen === 1 ? "Apply it" : `Apply ${chosen}`}{widening ? " and widen access" : ""}
                </Button>
              )}
              <Button kind="ghost" small onClick={() => dismiss(entry.id)}>Dismiss</Button>
              <span className="console-hint">The Demiurge applies nothing until you confirm.</span>
            </div>
          )}
          {entry.status === "dismissed" && <div className="dim">Dismissed. The Demiurge applied nothing.</div>}
          {entry.results?.map((result, index) => (
            <div key={index} className={result.ok ? "result-ok" : "result-bad"}><Icon name={result.ok ? "check" : "x"} size={13} />{result.ok ? result.did : result.error}</div>
          ))}
        </div>
      )}
      {entry.status === "proposed" && entry.proposals.length === 0 && !entry.unclear && <div className="entry-body dim">The Demiurge made no signal from it.</div>}
    </div>
  );
}

export function Dock() {
  const snapshot = useStore((s) => s.snapshot);
  const entries = useStore((s) => s.console);
  const open = useStore((s) => s.dockOpen);
  const [text, setText] = useState("");
  const log = useStickToBottom<HTMLDivElement>(entries);
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = snapshot?.approvals.pending ?? [];
  const questions = snapshot?.questions ?? [];
  const waiting = pending.length + questions.length;
  const send = () => { const said = text.trim(); if (!said) return; setText(""); void compile(said, "typed"); };
  const speak = useStore((s) => s.speakApprovals);
  const selected = useStore((s) => s.selectedCell);
  const cell = snapshot?.cells.find((one) => one.id === selected && !one.extension_id);
  // A selected workcell that was removed leaves the dock as the signal console.
  const gone = !!selected && !!snapshot && !cell;
  useEffect(() => { if (gone) selectCell(""); }, [gone]);
  const needing = workcellsThatNeedYou();
  // The workcell the dock is turned to comes first among what waits.
  const itsOwnFirst = <T extends { cell_id: string | null }>(list: T[]): T[] => (cell ? [...list.filter((one) => one.cell_id === cell.id), ...list.filter((one) => one.cell_id !== cell.id)] : list);

  if (!open) {
    return (
      <aside className="dock-strip">
        <Button kind="ghost" icon="sidebar" title="Open the dock: approvals and the signal console" onClick={() => setDock(true)} />
        {waiting > 0 && <button type="button" className="strip-count" title={`${waiting} waiting for you`} onClick={() => setDock(true)} style={{ border: 0, cursor: "pointer" }}>{waiting}</button>}
        <Button kind="ghost" icon="tell" title={cell ? `Tell ${cell.name}` : "Signal console"} onClick={() => { setDock(true); window.setTimeout(() => input.current?.focus(), 50); }} />
        <Talk bare title={cell ? `Say it to ${cell.name}` : "Say a signal to the Demiurge"}
          onHeard={(heard) => { setDock(true); if (cell) heardForAWorkcell(cell.id, heard); else void compile(heard, "voice"); }} />
      </aside>
    );
  }
  return (
    <aside className="dock">
      <div className="dock-head">
        <h3>Waiting for you</h3>
        {waiting > 0 && <span className="count">{waiting}</span>}
        <span className="grow" />
        {waiting > 0 && <Button kind="ghost" small onClick={() => go("approvals")}>All of them</Button>}
        {"speechSynthesis" in window && (
          <button type="button" className={`button button-ghost small icon-only ${speak ? "lit" : ""}`} aria-pressed={speak}
            title={speak ? "The Demiurge reads new approvals aloud. Push to stop that." : "Read new approvals aloud (off)"} onClick={() => setSpeakApprovals(!speak)}>
            <Icon name="speaker" size={12} />
          </button>
        )}
        <Button kind="ghost" small icon="sidebar" title="Fold the dock away" onClick={() => setDock(false)} />
      </div>
      <div className={`dock-approvals ${waiting ? "has" : ""}`}>
        {waiting === 0 && <div className="dock-quiet">No approval and no question waits.</div>}
        {snapshot && itsOwnFirst(questions).map((question) => <QuestionCard key={question.id} question={question} cell={snapshot.cells.find((c) => c.id === question.cell_id)} compact />)}
        {snapshot && itsOwnFirst(pending).map((approval) => <ApprovalCard key={approval.id} approval={approval} cell={snapshot.cells.find((c) => c.id === approval.cell_id)} compact />)}
      </div>
      {cell && snapshot ? <DockForOneWorkcell cell={cell} snapshot={snapshot} /> : (
      <div className="console">
        <div className="dock-head">
          <h3>Signal console</h3>
          <span className="grow" />
          {needing.length > 0 && (
            <Button kind="ghost" small title="Turn the dock to the workcell that needs you most. The dock shows its condition and what it said, and has a box and a microphone to tell it something."
              onClick={() => goToTheNextThatNeedsYou()}>{needing.length} need{needing.length === 1 ? "s" : ""} you<Icon name="right" size={12} /></Button>
          )}
        </div>
        <div className="console-log" ref={log}>
          {entries.length === 0 && (
            <div className="dock-quiet">
              Say what you want, in your own words. The Demiurge makes signals from it, shows them here, and applies nothing until you confirm.
              To talk to one agent, click its card or frame, and the dock turns to it.
              <div className="mono" style={{ marginTop: 8 }}>pause browser-check<br />kill everything but attempt-2<br />spawn three workcells to fix the failing test, public web through the proxy, no secrets<br />stop asking me about anything<br />let attempt-1 do what it wants with this repository</div>
            </div>
          )}
          {snapshot && entries.map((entry) => <Entry key={entry.id} entry={entry} snapshot={snapshot} />)}
        </div>
        <div className="console-input">
          <textarea ref={input} value={text} placeholder="Type a signal, in plain words" onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <div className="row">
            <Button kind="primary" small disabled={!text.trim()} onClick={send}>Compile</Button>
            <Talk onHeard={(heard) => void compile(heard, "voice")} />
            <span className="console-hint grow">Enter compiles.</span>
          </div>
        </div>
      </div>
      )}
    </aside>
  );
}
