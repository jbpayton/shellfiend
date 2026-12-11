// The dock turned to one workcell: how it stands, what it and the user last said to each other, and a box and a
// microphone whose words go straight to its agent. Nothing is compiled and nothing is proposed here, because a message
// to an agent moves no boundary. Harness signals (pause, kill, widen its network) are the buttons under the status, or
// are said to the signal console with no workcell selected.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Cell, Snapshot, TranscriptEntry } from "../api.ts";
import { changedFilesOf, go, goToTheNextThatNeedsYou, markSeen, noLongerWaitingToBeRead, selectCell, set, setWhatIsHeardForAnAgent, tellAWorkcell, useStore, workcellsThatNeedYou, type ToldAndNotYetRead } from "../store.ts";
import { useWhatWasSaid } from "../what_was_said.ts";
import { Button, DiffStat, Icon, Seal, StateMark, ago, clock, legsOfCell, useStickToBottom, useTick } from "../bits.tsx";
import { CellSignals, TestsMark, activityOf, isEnded, isLive, tokensOfLimit } from "./Grid.tsx";
import { Talk } from "./Talk.tsx";
import { ButtonToAddPictures, PicturesShown, usePicturesToGive } from "./PicturesToGive.tsx";

/** A message the control plane or another workcell put into the conversation says so in its first words. */
const NOT_FROM_THE_USER = /^\[from ([^,\]]+)[^\]]*\]\s*/;
type Line =
  | { kind: "goal" | "you" | "agent" | "done"; text: string; at?: string }
  | { kind: "not_the_user"; from: string; text: string; at?: string }
  | { kind: "commands"; count: number; last: string };

/** The words of a conversation. Commands are counted, not shown, and their output is left out: the workcell's own view has both. */
function wordsOf(list: TranscriptEntry[]): Line[] {
  const lines: Line[] = [];
  let goal = false;
  for (const entry of list) {
    if (entry.role === "system" || entry.role === "tool") continue;
    const text = (entry.content ?? "").trim();
    if (entry.role === "user") {
      const marked = NOT_FROM_THE_USER.exec(text);
      if (!goal) { goal = true; lines.push({ kind: "goal", text, at: entry.at }); }
      else if (marked) lines.push({ kind: "not_the_user", from: marked[1], text: text.slice(marked[0].length), at: entry.at });
      else lines.push({ kind: "you", text, at: entry.at });
      continue;
    }
    if (text) lines.push({ kind: "agent", text, at: entry.at });
    for (const call of entry.tool_calls ?? []) {
      const command = call.arguments?.command;
      const last = lines[lines.length - 1];
      if (typeof command === "string") {
        if (last?.kind === "commands") { last.count++; last.last = command; } else lines.push({ kind: "commands", count: 1, last: command });
      } else if (call.name === "finish") lines.push({ kind: "done", text: String(call.arguments?.summary ?? "").trim() || "It gave no summary.", at: entry.at });
    }
  }
  return lines;
}
const MOST_LINES = 60;

/** Text that is cut after a few lines until it is pressed. The newest thing said is never cut. */
function Words({ text, whole }: { text: string; whole: boolean }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 420 || text.split("\n").length > 6;
  if (whole || !long) return <div className="said-text">{text}</div>;
  return <div className={`said-text ${open ? "" : "cut"}`} role="button" tabIndex={0} title={open ? "Click to show less" : "Click to read all of it"}
    onClick={() => setOpen(!open)} onKeyDown={(e) => { if (e.key === "Enter") setOpen(!open); }}>{text}</div>;
}

function Said({ line, newest }: { line: Line; newest: boolean }) {
  if (line.kind === "commands") {
    return <div className="said said-commands" title={line.last}><span>{line.count === 1 ? "ran" : `ran ${line.count} commands, the last`}</span><code>$ {line.last.split("\n")[0]}</code></div>;
  }
  const who = line.kind === "goal" ? "Goal" : line.kind === "you" ? "You" : line.kind === "agent" ? "Agent" : line.kind === "done" ? "Agent, done" : line.kind === "not_the_user" ? (line.from === "the control plane" ? "The Demiurge" : line.from) : "";
  return (
    <div className={`said said-${line.kind}`}>
      <div className="said-who">{who}{line.at && <time>{clock(line.at)}</time>}</div>
      <Words text={line.text} whole={newest && line.kind !== "goal" && line.kind !== "not_the_user"} />
    </div>
  );
}

const whenItReadsIt = (cell: Cell): string =>
  cell.state === "killed" ? "It was stopped and reads no more messages. Fork it to continue from its last checkpoint."
    : cell.state === "running" ? "It reads this before its next step."
      : cell.state === "waiting" ? "It reads this when it gets what it waits for."
        : cell.state === "paused" ? "It is paused and reads this when it resumes."
          : cell.state === "created" ? "It did not start yet. This starts it."
            : "It stopped. This starts it again.";

const NONE: ToldAndNotYetRead[] = [];

export function DockForOneWorkcell({ cell, snapshot }: { cell: Cell; snapshot: Snapshot }) {
  useTick(20000);
  const said = useWhatWasSaid(cell);
  const told = useStore((s) => s.toldAndNotYetRead[cell.id]) ?? NONE;
  const doing = useStore((s) => s.doing[cell.id]);
  const diffs = useStore((s) => s.diffs), diffsOfMore = useStore((s) => s.diffsOfMore);
  const files = changedFilesOf({ diffs, diffsOfMore }, cell);
  const [text, setText] = useState("");
  const heardGoesAtOnce = useStore((s) => s.whatIsHeardForAnAgent) === "goes at once";
  const heardElsewhere = useStore((s) => s.heardForTheBox);
  const input = useRef<HTMLTextAreaElement>(null);
  const lines = useMemo(() => wordsOf(said.list), [said.list]);
  const shown = lines.length > MOST_LINES ? [lines[0], ...lines.slice(-MOST_LINES + 1)] : lines;
  const box = useStickToBottom<HTMLDivElement>([cell.id, lines.length, told.length, said.live?.command]);
  // With a mouse and keys, the box is ready to type in as soon as the dock turns here. On a touch screen that would raise the keyboard over what there is to read.
  useEffect(() => { if (window.matchMedia("(pointer: fine)").matches) input.current?.focus(); setText(""); }, [cell.id]);
  // What was told is shown at once, marked as not read, until it turns up in the agent's conversation.
  useEffect(() => {
    const read = told.filter((one) => !one.problem && said.list.some((entry, index) => index >= one.after && entry.role === "user" && ((entry.content ?? "").trim() === one.text || (!!one.pictures && (entry.content ?? "").trim().startsWith(`${one.text}\n\n[The user gave you `)))));
    if (read.length) noLongerWaitingToBeRead(cell.id, read.map((one) => one.id));
  }, [said.list, told, cell.id]);

  const reasons = snapshot.attention.by_workcell[cell.id] ?? [];
  const others = workcellsThatNeedYou().filter((id) => id !== cell.id);
  const activity = activityOf(cell, doing);
  const killed = cell.state === "killed";
  const give = usePicturesToGive();
  const tell = (words: string, source: "typed" | "voice") => void tellAWorkcell(cell.id, words, source, said.list.length, give.take());
  // Heard while speech waits: it joins what is in the box, and the box is where the keys go, so Enter sends it.
  const intoTheBox = (heard: string) => { setText((had) => (had.trim() ? `${had.trimEnd()} ${heard}` : heard)); input.current?.focus(); };
  useEffect(() => { if (heardElsewhere?.cell === cell.id) { intoTheBox(heardElsewhere.text); set({ heardForTheBox: null }); } }, [heardElsewhere, cell.id]);
  const send = () => { const words = text.trim(); if (!words || killed || give.sending) return; setText(""); tell(words, "typed"); };
  const ended = cell.ended_at && isEnded(cell) ? `${cell.state} ${ago(cell.ended_at)}` : "";

  return (
    <div className="console dock-cell">
      <div className="dock-head dock-cell-head">
        <Seal legs={legsOfCell(cell)} level={cell.posture_level} size={18} />
        <button type="button" className="linkish mono dock-cell-name" title={`Open ${cell.name}: its full conversation, its diff and its terminal`} onClick={() => go("workcell", cell.id)}>{cell.name}</button>
        <StateMark state={cell.state} stays={cell.stays} />
        <span className="grow" />
        <Button kind="ghost" small icon="x" title="Go back to the Demiurge. There you type and say what you want." onClick={() => selectCell("")}>Demiurge</Button>
      </div>
      <div className="dock-cell-status">
        <div className={`card-doing ${activity[0] === "result" || activity[0] === "" ? "is-result" : ""}`} title={activity[1]}>{activity[0] && <b>{activity[0]}</b>}<span>{activity[1]}</span></div>
        <div className="dock-cell-facts">
          <span title={cell.tests?.command}>tests <TestsMark tests={cell.tests} /></span>
          {files && <span><DiffStat files={files} /></span>}
          <span>{tokensOfLimit(cell)}</span>
          <span>{cell.usage.turns} turns</span>
          {ended && <span>{ended}</span>}
        </div>
        {reasons.length > 0 && (
          <div className="dock-cell-reasons">
            {reasons.map((reason) => <span key={reason.key} className={`chip ${reason.urgency === "now" ? "wait" : reason.urgency === "soon" ? "bad" : "good"}`} title={reason.detail || undefined}>{reason.says}</span>)}
            {reasons.some((reason) => reason.can_be_marked_seen) && <button type="button" className="chip" style={{ cursor: "pointer" }} title="You saw this. The Demiurge removes it from the list and sends no more alerts about it." onClick={() => void markSeen(cell.id)}>seen</button>}
          </div>
        )}
        <CellSignals cell={cell} withoutTell />
      </div>
      <div className="console-log dock-said" ref={box}>
        {!said.loaded && <span className="working">Loading what was said</span>}
        {said.loaded && lines.length === 0 && told.length === 0 && <div className="dock-quiet">{cell.state === "created" ? "Nothing was said. The agent did not start yet." : "This agent said nothing, and nobody told it something."}</div>}
        {shown.map((line, index) => (
          <div key={index} style={{ display: "contents" }}>
            <Said line={line} newest={index === shown.length - 1} />
            {index === 0 && lines.length > MOST_LINES && <button type="button" className="linkish said-earlier" onClick={() => go("workcell", cell.id)}>The page of the agent shows the lines between</button>}
          </div>
        ))}
        {said.live && isLive(cell) && <div className="said said-commands" title={said.live.command}><span className="working">running</span><code>$ {said.live.command.split("\n")[0]}</code></div>}
        {cell.state === "running" && !said.live && said.loaded && told.length === 0 && <div className="said said-commands"><span className="working">{cell.status_line || "the model thinks"}</span></div>}
        {told.map((one) => (
          <div key={one.id} className={`said said-you ${one.problem ? "said-did-not-go" : "said-not-read"}`}>
            <div className="said-who">{one.spoken && <Icon name="mic" size={11} />}You{one.spoken ? ", as the Demiurge heard it" : ""}<time>{clock(one.at)}</time>
              <span className="grow" />{one.problem ? "did not go" : "not read yet"}</div>
            <div className="said-text">{one.text}</div>
            {one.pictures && <PicturesShown pictures={one.pictures.map((name) => ({ id: name, name }))} />}
            {one.problem && (
              <div className="row tight">
                <span className="result-bad grow">{one.problem}</span>
                <Button small kind="ghost" onClick={() => { setText(one.text); noLongerWaitingToBeRead(cell.id, [one.id]); input.current?.focus(); }}>Put it back in the box</Button>
                <Button small kind="ghost" icon="x" title="Remove it" onClick={() => noLongerWaitingToBeRead(cell.id, [one.id])} />
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="console-input">
        <textarea ref={input} value={text} disabled={killed} placeholder={killed ? "This agent was stopped" : `Say or type a message for ${cell.name}`} onChange={(e) => setText(e.target.value)} onPaste={give.onPaste} onDrop={give.onDrop} onDragOver={give.onDragOver}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <PicturesShown pictures={give.pictures} give={give} sending={give.sending} />
        <div className="row">
          {!killed && <Talk label="Speak" title={heardGoesAtOnce ? `Speak to ${cell.name}. The agent gets the text as the Demiurge heard it` : `Speak to ${cell.name}. The text goes into the box. Push Enter or Send to send it`}
            onHeard={(heard) => (heardGoesAtOnce ? tell(heard, "voice") : intoTheBox(heard))} />}
          <Button kind="primary" small icon="tell" disabled={!text.trim() || killed || give.sending} onClick={send}>Send</Button>
          {!killed && <ButtonToAddPictures give={give} />}
          <span className="grow" />
          <Button small disabled={!others.length} title={others.length ? "You saw this agent. Turn the dock to the next agent that needs you, the most urgent first." : "No other agent needs you"}
            onClick={() => goToTheNextThatNeedsYou()}>Next{others.length ? ` · ${others.length}` : ""}<Icon name="right" size={12} /></Button>
        </div>
        <div className="console-hint">{give.pictures.length ? "The picture becomes a file in its workcell, and the agent asks a model about it. " : ""}{whenItReadsIt(cell)}{killed ? "" : " Enter sends. "}
          {!killed && <button type="button" className="linkish heard-how" title={heardGoesAtOnce ? "What you say goes to the agent immediately, as the Demiurge heard it, with any errors. Push to make the text go into the box first." : "What you say goes into the box as text. It goes to the agent when you push Enter or Send. Push to make it go immediately."}
            onClick={() => setWhatIsHeardForAnAgent(heardGoesAtOnce ? "waits in the box" : "goes at once")}>{heardGoesAtOnce ? "Speech goes as heard" : "Speech waits in the box"}</button>}</div>
      </div>
    </div>
  );
}
