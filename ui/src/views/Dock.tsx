// The dock is on every view: approvals and questions that are waiting, and under them a place to type and to speak.
// With no workcell selected that place is the signal console: what is said is compiled into signals to the harness and
// nothing is applied until it is confirmed. With one selected (one click on its card or frame) the dock is turned to it,
// and what is said goes to its agent as a message.
import { useEffect, useRef, useState } from "react";
import type { Cell, PostureLevel, Proposal, RequestInLine, Signal, Snapshot } from "../api.ts";
import { choose, compile, givePictureWith, confirm, dismiss, go, goToTheNextThatNeedsYou, selectCell, set, setDock, setSpeakApprovals, heardForAWorkcell, useStore, workcellsThatNeedYou, type ConsoleEntry } from "../store.ts";
import { ButtonToAddPictures, PicturesShown, usePicturesToGive } from "./PicturesToGive.tsx";
import { DockForOneWorkcell } from "./DockForOneWorkcell.tsx";
import { Talk } from "./Talk.tsx";
import { PluginsInTheDock } from "./Plugins.tsx";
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
      <div className="proposal-says">{proposal.says || type}
        {open && !proposal.error && proposal.pictures_offered?.map((picture) => (
          <label key={picture.id} className="check proposal-picture" title="With the mark, the picture becomes a file in the workcell of the agent, and the agent is told where it is.">
            <input type="checkbox" checked={Array.isArray(proposal.signal.pictures) && proposal.signal.pictures.includes(picture.id)} onChange={(e) => void givePictureWith(entry.id, index, picture.id, e.target.checked)} />
            Give it your picture {picture.name}
          </label>
        ))}
      </div>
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

/** The time now, new each second while something is in the line of requests. */
function useSeconds(running: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}
const secondsSince = (time: string, now: number): string => { const s = Math.max(0, Math.round((now - Date.parse(time)) / 1000)); return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`; };
/** The requests in the sequence in which the endpoint gets them: the ones served now, then the ones the user waits for, then the others. */
const inSequence = (line: RequestInLine[]): RequestInLine[] => [...line.filter((one) => one.served_since), ...line.filter((one) => !one.served_since && one.first), ...line.filter((one) => !one.served_since && !one.first)];

/** One line that is always there: which request the model serves now, and how many wait. Push it to see each request. */
function LineOfRequests() {
  const line = useStore((s) => s.requestsInLine);
  const [open, setOpen] = useState(false);
  const now = useSeconds(line.length > 0);
  const served = line.filter((one) => one.served_since), waits = line.length - served.length;
  return (
    <div className={`model-line ${line.length ? "busy" : ""}`}>
      <button type="button" className="model-line-brief" aria-expanded={open} title="The requests to the model endpoints. Push to see each request." onClick={() => setOpen(!open)}>
        <span className="model-line-dot" />
        <span className="eyebrow">Model</span>
        {line.length === 0 ? <span className="dim">No request now.</span> : (
          <span className="model-line-says">
            {served.length === 1 ? <>serves <b>{served[0].who}</b> <span className="mono">{secondsSince(served[0].served_since!, now)}</span></> : served.length > 1 ? <>serves <b>{served.length}</b> requests</> : <>starts the next request</>}
            {waits > 0 && <span className="model-line-waits">{waits} wait{waits === 1 ? "s" : ""}</span>}
          </span>
        )}
      </button>
      {open && line.length > 0 && (
        <ol className="model-line-list">
          {inSequence(line).map((one) => (
            <li key={one.id} className={one.served_since ? "served" : ""}>
              <span className="grow">{one.who}</span>
              <span className="dim">{one.model}</span>
              <span className="mono">{one.served_since ? `served for ${secondsSince(one.served_since, now)}` : `waits ${secondsSince(one.since, now)}`}</span>
            </li>
          ))}
        </ol>
      )}
      {open && line.length === 0 && <div className="model-line-list dim">Each request of an agent, of a deciding agent and of the Demiurge shows here while it runs or waits. What you say to the Demiurge goes before the requests of agents.</div>}
    </div>
  );
}

/** What the console says while the Demiurge has not answered: where the sentence is in the line. */
function WhereMySentenceIs() {
  const line = useStore((s) => s.requestsInLine);
  const now = useSeconds(true);
  const mine = line.find((one) => one.who === "the Demiurge");
  if (!mine) return <span className="working">The sentence goes to the Demiurge.</span>;
  if (mine.served_since) return <span className="working">The Demiurge reads it. <span className="mono">{secondsSince(mine.served_since, now)}</span></span>;
  const ahead = inSequence(line.filter((one) => one.model === mine.model)).findIndex((one) => one.id === mine.id);
  const busyWith = line.find((one) => one.model === mine.model && one.served_since)?.who;
  return <span className="working">It is next in the line{ahead > 1 ? `, behind ${ahead} requests` : ""}. The model completes the request of {busyWith ?? "an agent"} first. <span className="mono">{secondsSince(mine.since, now)}</span></span>;
}

function Entry({ entry, snapshot }: { entry: ConsoleEntry; snapshot: Snapshot }) {
  const chosen = entry.proposals.filter((p, i) => entry.chosen[i] && !p.error).length;
  const widening = entry.proposals.some((p, i) => entry.chosen[i] && p.loosens);
  return (
    <div className={`entry status-${entry.status}`}>
      <div className="entry-heard">
        <Icon name={entry.source === "voice" ? "mic" : entry.source === "control" ? "shield" : "right"} size={13} />
        <div className="entry-heard-words"><p>{entry.heard}</p>{entry.pictures && <PicturesShown pictures={entry.pictures} />}</div>
        <time>{clock(entry.at)}</time>
      </div>
      {entry.status === "compiling" && <div className="entry-body"><WhereMySentenceIs /></div>}
      {entry.status === "earlier" && (
        <div className="entry-body">
          {entry.reply && <div className="demiurge-says"><span className="eyebrow">The Demiurge</span><div>{entry.reply}</div></div>}
          {entry.said_then?.proposed.map((says, index) => <div key={index} className="dim">Proposed: {says}</div>)}
          {entry.said_then?.applied.map((did, index) => <div key={index} className="result-ok"><Icon name="check" size={13} />{did}</div>)}
        </div>
      )}
      {entry.status === "failed" && <div className="entry-body"><div className="result-bad">{entry.error}</div></div>}
      {entry.status !== "compiling" && entry.status !== "earlier" && (entry.proposals.length > 0 || entry.reply || entry.unclear) && (
        <div className="entry-body">
          {(entry.reply || entry.unclear) && <div className="demiurge-says"><span className="eyebrow">The Demiurge</span><div>{entry.reply || entry.unclear}</div></div>}
          {entry.proposals.map((proposal, index) => <ProposalRow key={index} entry={entry} proposal={proposal} index={index} snapshot={snapshot} />)}
          {entry.status === "proposed" && entry.proposals.length > 0 && (
            <div className="row">
              <Button kind="primary" small icon="check" disabled={!chosen} onClick={() => confirm(entry.id)}>
                {chosen === 1 ? "Apply it" : `Apply ${chosen}`}{widening ? " and widen access" : ""}
              </Button>
              <Button kind="ghost" small onClick={() => dismiss(entry.id)}>Dismiss</Button>
              <span className="console-hint">The Demiurge applies nothing until you confirm. You can also type or say “yes” or “no”.</span>
            </div>
          )}
          {entry.status === "applying" && <div className="dim working">The Demiurge does it now.</div>}
          {entry.status === "dismissed" && <div className="dim">Dismissed. The Demiurge applied nothing.</div>}
          {entry.results?.map((result, index) => (
            <div key={index} className={result.ok ? "result-ok" : "result-bad"}><Icon name={result.ok ? "check" : "x"} size={13} />{result.ok ? result.did : `Not done${result.did ? `: ${result.did}` : ""}. ${result.error}`}</div>
          ))}
          {entry.report && (entry.results?.length ?? 0) > 1 && <div className="dim">The Demiurge looked at the result: {entry.report.not_done.length === 0 ? `all ${entry.results!.length} steps are done.` : `${entry.report.done.length} of ${entry.results!.length} steps ${entry.report.done.length === 1 ? "is" : "are"} done.`}</div>}
        </div>
      )}
      {entry.status === "proposed" && entry.proposals.length === 0 && !entry.unclear && !entry.reply && <div className="entry-body dim">The Demiurge gave no answer.</div>}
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
  const give = usePicturesToGive();
  const send = () => { const said = text.trim(); if (!said || give.sending) return; setText(""); void compile(said, "typed", give.take()); };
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
        <Button kind="ghost" icon="sidebar" title="Open the dock: approvals and the Demiurge" onClick={() => setDock(true)} />
        {waiting > 0 && <button type="button" className="strip-count" title={`${waiting} waiting for you`} onClick={() => setDock(true)} style={{ border: 0, cursor: "pointer" }}>{waiting}</button>}
        <Button kind="ghost" icon="tell" title={cell ? `Tell ${cell.name}` : "Talk to the Demiurge"} onClick={() => { setDock(true); window.setTimeout(() => input.current?.focus(), 50); }} />
        <Talk bare title={cell ? `Say it to ${cell.name}` : "Say it to the Demiurge"}
          onHeard={(heard) => { setDock(true); if (cell) heardForAWorkcell(cell.id, heard); else void compile(heard, "voice"); }} />
      </aside>
    );
  }
  return (
    <aside className="dock">
      <LineOfRequests />
      <div className="dock-head">
        <h3>Waiting for you</h3>
        {waiting > 0 && <span className="count">{waiting}</span>}
        <span className="grow" />
        {waiting > 0 && <Button kind="ghost" small onClick={() => go("approvals")}>All of them</Button>}
        {("speechSynthesis" in window || snapshot?.settings.speech?.speaks) && (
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
          <h3>The Demiurge</h3>
          <span className="grow" />
          {needing.length > 0 && (
            <Button kind="ghost" small title="Turn the dock to the agent that needs you most. The dock shows its condition and what it said, and has a box and a microphone to tell it something."
              onClick={() => goToTheNextThatNeedsYou()}>{needing.length} need{needing.length === 1 ? "s" : ""} you<Icon name="right" size={12} /></Button>
          )}
        </div>
        <PluginsInTheDock />
        <div className="console-log" ref={log}>
          {entries.length === 0 && (
            <div className="dock-quiet">
              Talk to the Demiurge as you talk to a person. Ask what an agent does or why one stopped, or say what you want changed or started.
              It answers in words. When you ask for a change, it shows what it will do, and does nothing until you confirm.
              It keeps the conversation in mind, so "do the same for the other one" works.
              <div style={{ marginTop: 8 }}>For example: "What is everyone doing?", or "Stop the tester, it goes in circles", or "Get two agents to write a changelog, no network".</div>
              <div style={{ marginTop: 8 }}>To talk to one agent, click its card or frame, and the dock turns to it.</div>
            </div>
          )}
          {snapshot && entries.map((entry) => <Entry key={entry.id} entry={entry} snapshot={snapshot} />)}
        </div>
        <div className="console-input">
          <textarea ref={input} value={text} placeholder="Talk to the Demiurge" onChange={(e) => setText(e.target.value)} onPaste={give.onPaste} onDrop={give.onDrop} onDragOver={give.onDragOver}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <PicturesShown pictures={give.pictures} give={give} sending={give.sending} />
          <div className="row">
            <Button kind="primary" small disabled={!text.trim() || give.sending} onClick={send}>Send</Button>
            <Talk onHeard={(heard) => void compile(heard, "voice", give.take())} />
            <ButtonToAddPictures give={give} />
            <span className="console-hint grow">{give.pictures.length && !text.trim() ? "Write or say a sentence about the picture." : "Enter sends."}</span>
          </div>
        </div>
      </div>
      )}
    </aside>
  );
}
