// The workcell grid: every agent at once. Two layouts of the same workcells:
//   party  a few of them, each a full card saying what it is doing, where it runs, what it can reach and what it has cost
//   raid   many of them, each a small frame (state, one line, how much of its limits is used), grouped by repository,
//          with the full card of the one you pick beside them
// Above both: the workcells that need you, the most urgent first. The control plane works that list out.
// One click on a card, a frame or a name in that list turns the dock to that workcell; a double click opens its own view.
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { Cell, DiffSummary, EventRecord, Machine, ReasonForAttention, Snapshot, Urgency } from "../api.ts";
import { go, markSeen, selectCell, setGridMode, signal, signalSeveral, useStore, whatItWaitsOn } from "../store.ts";
import { Button, Credentials, DiffStat, Empty, EventRow, Icon, Level, Profile, Seal, StateMark, Sure, ago, bytes, count, legsOfCell, useTick } from "../bits.tsx";

const ORDER: Record<string, number> = { waiting: 0, running: 1, paused: 2, created: 3, failed: 4, finished: 5, killed: 6 };
export const isEnded = (cell: Cell) => ["finished", "failed", "killed"].includes(cell.state);
export const isLive = (cell: Cell) => ["running", "waiting", "paused"].includes(cell.state);

export function TestsMark({ tests }: { tests: Cell["tests"] }) {
  if (!tests) return <span className="tests-none">not run</span>;
  if (tests.passed === true) return <span className="tests-passed">passed</span>;
  if (tests.passed === false) return <span className="tests-failed">failed</span>;
  return <span className="tests-failed">did not complete</span>;
}

/** The tokens that an agent used. */
export const tokensUsed = (cell: Cell): number => cell.usage.prompt_tokens + cell.usage.completion_tokens;
/** The tokens that an agent used, of its limit: "4.2k of 4M tokens". */
export const tokensOfLimit = (cell: Cell): string => `${count(tokensUsed(cell))}${cell.limits.max_tokens > 0 ? ` of ${count(cell.limits.max_tokens)}` : ""} tokens`;
/** "2 helpers · 1 workcell": the agents that an agent made, by what they are. */
export function countOfMade(made: Cell[]): string {
  const helpers = made.filter((other) => other.in_workcell_of).length, workcells = made.length - helpers;
  return [helpers ? `${helpers} helper${helpers === 1 ? "" : "s"}` : "", workcells ? `${workcells} workcell${workcells === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
}

type Ask = { kind: "tell" | "fork" | "checkpoint"; text: string } | null;
const ASK: Record<string, { placeholder: string; go: string }> = {
  tell: { placeholder: "Message for the agent", go: "Tell" },
  fork: { placeholder: "Goal of the new workcell", go: "Fork" },
  checkpoint: { placeholder: "What this state is (optional)", go: "Save" },
};

/** The signals of one workcell as buttons. Used on the card and at the top of the workcell's own view. */
export function CellSignals({ cell, small = true, withoutTell }: { cell: Cell; small?: boolean; /** Where a box for telling the agent is already on screen. */ withoutTell?: boolean }) {
  const [ask, setAsk] = useState<Ask>(null);
  const send = (type: string, more: Record<string, unknown> = {}) => signal({ type, cell: cell.id, ...more });
  const submit = async () => {
    if (!ask) return;
    const text = ask.text.trim();
    if (ask.kind !== "checkpoint" && !text) return;
    const sent = ask.kind === "tell" ? send("tell", { text }) : ask.kind === "fork" ? send("fork", { goal: text }) : send("checkpoint", { label: text || "saved from the cockpit" });
    setAsk(null);
    await sent;
  };
  const toggle = (kind: NonNullable<Ask>["kind"]) => setAsk(ask?.kind === kind ? null : { kind, text: "" });
  const repo = !!cell.workspace;
  return (
    <>
      <div className="card-signals" onClick={(e) => e.stopPropagation()}>
        {(cell.state === "created" || cell.state === "finished" || cell.state === "failed") && <Button small={small} icon="play" onClick={() => send("start")} title="Start or continue the agent">{cell.state === "created" ? "Start" : "Continue"}</Button>}
        {(cell.state === "running" || cell.state === "waiting") && <Button small={small} icon="pause" onClick={() => send("pause")} title="Pause the processes of the workcell and its agent">Pause</Button>}
        {cell.state === "paused" && <Button small={small} icon="play" onClick={() => send("resume")} title="Continue the paused workcell">Resume</Button>}
        {isLive(cell) && <Sure small={small} icon="stop" sure="Kill it" onConfirm={() => send("kill")} title="Stop the agent. Kill all processes of the workcell.">Kill</Sure>}
        {cell.state !== "killed" && !withoutTell && <Button small={small} icon="tell" onClick={() => toggle("tell")} title="Give the agent a message">Tell</Button>}
        {repo && <Button small={small} icon="flag" onClick={() => toggle("checkpoint")} title="Save the workspace outside the machine">Checkpoint</Button>}
        {repo && <Button small={small} icon="fork" onClick={() => toggle("fork")} title="Start another workcell from the state of this workcell">Fork</Button>}
        {repo && <Sure small={small} kind="plain" icon="land" sure="Land the branch" onConfirm={() => send("land")} title="Put the branch of this workcell into your repository as a branch. The Demiurge does not merge it and does not check it out.">Land</Sure>}
        <span className="spacer" />
        {!isLive(cell) && <Sure small={small} icon="trash" sure="Remove it" onConfirm={() => send("remove")} title="Remove this workcell, which has stopped, from its machine" />}
      </div>
      {ask && (
        <form className="card-ask" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input className="input small" autoFocus placeholder={ASK[ask.kind].placeholder} value={ask.text} onChange={(e) => setAsk({ ...ask, text: e.target.value })} onKeyDown={(e) => { if (e.key === "Escape") setAsk(null); }} />
          <Button small kind="primary" onClick={() => void submit()}>{ASK[ask.kind].go}</Button>
        </form>
      )}
    </>
  );
}

/** What a workcell is doing or how it ended, as a label and one line. */
export const activityOf = (cell: Cell, doing?: string): [string, string] =>
  cell.waiting_on ? ["waiting for", whatItWaitsOn(cell.waiting_on)] : isLive(cell) && cell.status_line ? ["status", cell.status_line] : isLive(cell) && doing ? [cell.state === "paused" ? "paused at" : "running", doing]
    : cell.result ? ["result", cell.result] : cell.status_line ? ["status", cell.status_line] : ["", cell.state === "created" ? "The workcell is not started." : "There is no report from the workcell."];

const URGENCY_ORDER: Record<Urgency, number> = { now: 0, soon: 1, when_you_can: 2 };
const URGENCY_TONE: Record<Urgency, string> = { now: "wait", soon: "bad", when_you_can: "good" };
/** The most urgent reason a workcell has, or 3 when it has none. */
const urgencyRank = (reasons?: ReasonForAttention[]): number => (reasons?.length ? URGENCY_ORDER[reasons[0].urgency] : 3);

/** When the dock turns to a workcell that is off the screen ("Next" does that), its card or frame is brought onto it. */
function useBroughtIntoView<T extends HTMLElement>(picked: boolean) {
  const element = useRef<T>(null);
  useEffect(() => { if (picked) element.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [picked]);
  return element;
}
/** Not a press on something that does its own thing. */
const onNothingOfItsOwn = (event: MouseEvent) => !(event.target as HTMLElement).closest("button, a, input, textarea, select, summary, form");

/** What the small cards of a team need from the grid. */
interface TeamOf { under: (id: string) => Cell[]; reasonsOf: (cell: Cell) => ReasonForAttention[] | undefined; pickedId: string }

/** One agent that a different agent started, as a small card. Two levels have boxes. Below that, the agents are only indented. */
function TeamMember({ cell, team, depth }: { cell: Cell; team: TeamOf; depth: number }) {
  const picked = cell.id === team.pickedId, first = team.reasonsOf(cell)?.[0], under = depth < 8 ? team.under(cell.id) : [];
  const element = useBroughtIntoView<HTMLButtonElement>(picked);
  return (
    <div className={`team-member state-${cell.state} ${depth > 2 ? "team-flat" : ""} ${first ? `attention-${first.urgency}` : ""} ${picked ? "picked" : ""}`}>
      <button ref={element} type="button" className="team-card" onClick={() => selectCell(cell.id)} onDoubleClick={() => go("workcell", cell.id)}
        title={`${cell.name}: ${cell.goal}${first ? `\n${cell.name} ${first.says}` : ""}\nClick one time to show it in the dock. Click two times to open it.`}>
        <StateMark state={cell.state} />
        <span className="team-name">{cell.name}</span>
        <span className="team-kind" title={cell.in_workcell_of ? "It works on the same files as the agent that started it." : "It is a separate workcell with its own files."}>{cell.in_workcell_of ? "helper" : "workcell"}</span>
        <span className="team-tokens" title={tokensOfLimit(cell)}>{count(tokensUsed(cell))}</span>
        <span className="team-line">{cell.status_line || cell.goal}</span>
      </button>
      {under.length > 0 && <div className="team-under">{under.map((other) => <TeamMember key={other.id} cell={other} team={team} depth={depth + 1} />)}</div>}
    </div>
  );
}

function Card({ cell, machine, sharedWith, events, diff, pending, doing, stoodUpBy, itStoodUp, team, reasons = [], picked }: {
  /** The dock is turned to this one. */
  picked: boolean;
  cell: Cell; machine?: Machine; sharedWith: number; events: EventRecord[]; diff?: DiffSummary; pending: number; doing?: string;
  /** The workcell that stood this one up, when one did, and the ones this one stood up. */
  stoodUpBy?: Cell; itStoodUp: Cell[];
  /** The agents that it started are small cards at the bottom of this card. */
  team: TeamOf;
  /** Why it needs you, when it does. */
  reasons?: ReasonForAttention[];
}) {
  const denials = events.filter((event) => /denied/.test(event.type)).length;
  const last = events.slice(-3);
  const activity = activityOf(cell, doing);
  // The decision that waits and the refusals have their own chips below.
  const told = reasons.filter((reason) => reason.kind !== "waiting_for_your_decision" && reason.kind !== "refused_at_the_boundary" && reason.kind !== "asks_for_you");
  const asks = reasons.find((reason) => reason.kind === "asks_for_you");
  const element = useBroughtIntoView<HTMLElement>(picked);
  return (
    <article ref={element} className={`card state-${cell.state} ${pending ? "needs-you" : ""} ${reasons.length ? `attention-${reasons[0].urgency}` : ""} ${picked ? "picked" : ""}`}
      onClick={(event) => { if (onNothingOfItsOwn(event)) selectCell(cell.id); }} onDoubleClick={(event) => { if (onNothingOfItsOwn(event)) go("workcell", cell.id); }}>
      <div className="card-head" title="Click one time to show this workcell in the dock. The dock shows its state and what it said, and has a field and a microphone for messages to it. Click two times to open it.">
        <Seal legs={legsOfCell(cell)} level={cell.posture_level} size={30} />
        <button type="button" className="card-name" title="Open this workcell" onClick={() => go("workcell", cell.id)}>{cell.name}</button>
        <StateMark state={cell.state} />
        <span className="card-goal" title={cell.goal}>{cell.goal}</span>
      </div>
      <div className={`card-doing ${activity[0] === "result" || activity[0] === "" ? "is-result" : ""}`} title={activity[1]}>{activity[0] && <b>{activity[0]}</b>}<span>{activity[1]}</span></div>
      <dl className="card-facts">
        <div className="span"><dt>Machine</dt><dd title={machine ? `${machine.name} (${machine.container})` : ""}><span className="mono">{machine?.name ?? "gone"}</span> <span className="dim">{sharedWith > 0 ? `shared with ${sharedWith} other${sharedWith > 1 ? "s" : ""}` : "not shared"}{machine?.cells_have_root ? " · root inside" : ""}</span></dd></div>
        <div className="span"><dt>Network</dt><dd>{machine ? <Profile profile={machine.network.profile} /> : <span className="dim">none</span>}</dd></div>
        {cell.stood_up_by && <div className="span"><dt>Made by</dt><dd>{stoodUpBy ? <button type="button" className="linkish mono" onClick={() => go("workcell", stoodUpBy.id)}>{stoodUpBy.name}</button> : <span className="dim">a workcell that is gone</span>} <span className="dim">which wrote its goal</span></dd></div>}
        {itStoodUp.length > 0 && <div className="span"><dt>It made</dt><dd title={itStoodUp.map((other) => `${other.name}: ${other.state}`).join("\n")}>{countOfMade(itStoodUp)}</dd></div>}
        <div><dt>Secrets</dt><dd><Credentials names={cell.credentials} /></dd></div>
        <div><dt>Posture</dt><dd><Level level={cell.posture_level} /></dd></div>
        <div><dt>Tests</dt><dd title={cell.tests?.command}><TestsMark tests={cell.tests} /></dd></div>
        <div><dt>Diff</dt><dd>{!cell.workspace ? <span className="dim">no repository</span> : diff ? <DiffStat files={diff.files} /> : <span className="dim">…</span>}</dd></div>
        <div className="span"><dt>Usage</dt><dd className="mono">{tokensOfLimit(cell)} · {cell.usage.turns} turns · {bytes(cell.usage.upload_bytes)} sent</dd></div>
      </dl>
      {(pending > 0 || denials > 0 || told.length > 0 || asks) && (
        <div className="card-alerts">
          {pending > 0 && <button type="button" className="chip wait" style={{ cursor: "pointer" }} onClick={() => go("approvals")}>{pending} waiting for you</button>}
          {asks && <button type="button" className="chip wait" style={{ cursor: "pointer" }} title={asks.detail || undefined} onClick={() => go("approvals")}>{asks.says}</button>}
          {denials > 0 && <button type="button" className="chip bad" style={{ cursor: "pointer" }} onClick={() => go("workcell", cell.id, "timeline")} title="The requests that the boundary refused">{denials} refused at the boundary</button>}
          {told.map((reason) => <span key={reason.key} className={`chip ${URGENCY_TONE[reason.urgency]}`} title={reason.detail || undefined}>{reason.says}</span>)}
          {reasons.some((reason) => reason.can_be_marked_seen) && <button type="button" className="chip" style={{ cursor: "pointer" }} title="You saw this. The Demiurge removes it from the list and sends no more alerts about it." onClick={() => void markSeen(cell.id)}>seen</button>}
        </div>
      )}
      <div className="card-events">
        {last.length === 0 && <span className="faint">There are no events.</span>}
        {last.map((event) => <EventRow key={event.seq} event={event} dense />)}
      </div>
      <CellSignals cell={cell} />
      {itStoodUp.length > 0 && <div className="team">{itStoodUp.map((other) => <TeamMember key={other.id} cell={other} team={team} depth={1} />)}</div>}
    </article>
  );
}

/** The workcells that need you, the most urgent first, in both layouts. */
function NeedsYou({ cells, attention }: { cells: Cell[]; attention: Snapshot["attention"] }) {
  const rows = cells.flatMap((cell) => (attention.by_workcell[cell.id] ?? []).map((reason) => ({ cell, reason })))
    .sort((a, b) => URGENCY_ORDER[a.reason.urgency] - URGENCY_ORDER[b.reason.urgency] || a.reason.since.localeCompare(b.reason.since));
  // Many workcells finishing at once must not push the grid off the screen: those lines fold into one.
  const [showsAll, setShowsAll] = useState(false);
  if (!rows.length) return null;
  const tally = (urgency: Urgency) => rows.filter((row) => row.reason.urgency === urgency).length;
  const pressing = rows.filter((row) => row.reason.urgency !== "when_you_can"), calm = rows.filter((row) => row.reason.urgency === "when_you_can");
  const folded = calm.length > 3 && !showsAll;
  const listed = showsAll ? rows : [...pressing.slice(0, 8), ...(folded ? [] : calm)];
  return (
    <section className="needs-you-strip">
      <header>
        <Icon name="bell" size={13} /><h3>Needs you</h3>
        {attention.urgencies.map((urgency) => tally(urgency) > 0 && <span key={urgency} className={`chip ${URGENCY_TONE[urgency]}`}>{tally(urgency)} {attention.urgency_in_words[urgency]}</span>)}
        <span className="grow" />
        {rows.some((row) => row.reason.can_be_marked_seen) && <Button small kind="ghost" onClick={() => void markSeen("all")} title="Mark all items here as seen. The decisions that wait stay.">Seen all</Button>}
        <Button small kind="ghost" icon="bell" onClick={() => go("broker", "alerts")} title="The ways that the Demiurge tells you: a sound, a notification, speech, a command, a web address">How I am told</Button>
      </header>
      <ul>
        {listed.map(({ cell, reason }) => (
          <li key={`${cell.id}:${reason.key}`} className={`urgency-${reason.urgency}`}>
            <i className="urgency-dot" title={attention.urgency_in_words[reason.urgency]} />
            <button type="button" className="linkish mono" title="Show this workcell in the dock. Click two times to open it." onClick={() => selectCell(cell.id)} onDoubleClick={() => go("workcell", cell.id)}>{cell.name}</button>
            <span className="says">{reason.says}</span>
            <span className="detail" title={reason.detail}>{reason.detail}</span>
            <time title={reason.since}>{ago(reason.since)}</time>
            {reason.kind === "waiting_for_your_decision" || reason.kind === "asks_for_you"
              ? <Button small kind="warn" onClick={() => go("approvals")}>{reason.kind === "asks_for_you" ? "Answer" : "Decide"}</Button>
              : <Button small onClick={() => (reason.kind === "refused_at_the_boundary" ? go("workcell", cell.id, "timeline") : go("workcell", cell.id))}>Open</Button>}
            {reason.can_be_marked_seen && <Button small kind="ghost" onClick={() => void markSeen(cell.id)} title="You saw this. The Demiurge removes it from the list and sends no more alerts about it.">Seen</Button>}
          </li>
        ))}
        {pressing.length > listed.length && <li className="more">and {pressing.length - 8} more that wait for you or that have a problem <button type="button" className="linkish" onClick={() => setShowsAll(true)}>show all</button></li>}
        {folded && <li className="more">{calm.length} have something for you: {calm.slice(0, 4).map((row) => row.cell.name).join(", ")}{calm.length > 4 ? ` and ${calm.length - 4} more` : ""} <button type="button" className="linkish" onClick={() => setShowsAll(true)}>show</button></li>}
        {showsAll && rows.length > 3 && <li className="more"><button type="button" className="linkish" onClick={() => setShowsAll(false)}>show fewer</button></li>}
      </ul>
    </section>
  );
}

/** How much of its tightest limit a workcell has used, from 0 to 1. Minutes are counted while it runs. */
function shareOfLimits(cell: Cell): number {
  const minutes = cell.started_at && !cell.ended_at ? (Date.now() - Date.parse(cell.started_at)) / 60000 : 0;
  // A limit of 0 is no limit.
  const share = (used: number, limit: number) => (limit > 0 ? used / limit : 0);
  return Math.min(1, Math.max(share(cell.usage.turns, cell.limits.max_turns), share(tokensUsed(cell), cell.limits.max_tokens), share(minutes, cell.limits.max_minutes)));
}

/** One workcell in raid layout: its state, its name, one line, and how much of its limits is used. */
function Frame({ cell, doing, reasons, picked, stoodUpBy, onPick }: { cell: Cell; doing?: string; reasons?: ReasonForAttention[]; picked: boolean; stoodUpBy?: Cell; onPick: () => void }) {
  const activity = activityOf(cell, doing), share = shareOfLimits(cell), first = reasons?.[0];
  const element = useBroughtIntoView<HTMLButtonElement>(picked);
  return (
    <button ref={element} type="button" className={`frame state-${cell.state} ${first ? `attention-${first.urgency}` : ""} ${picked ? "picked" : ""}`} onClick={onPick} onDoubleClick={() => go("workcell", cell.id)}
      title={`${cell.name}: ${cell.goal}${first ? `\n${cell.name} ${reasons!.map((reason) => reason.says).join(", ")}` : ""}${stoodUpBy ? `\nMade by ${stoodUpBy.name}` : ""}\nClick one time to show it in the dock. Click two times to open it.`}>
      <span className="frame-top">
        {cell.stood_up_by && <span className="frame-child">↳</span>}
        <i className="frame-dot" />
        <span className="frame-name">{cell.name}</span>
        {first && <span className="frame-mark">{first.urgency === "now" ? "!" : first.urgency === "soon" ? "?" : "✓"}{reasons!.length > 1 ? reasons!.length : ""}</span>}
      </span>
      <span className="frame-line">{first ? first.says : activity[1]}</span>
      <span className={`frame-bar ${share >= 0.85 ? "high" : ""}`}><i style={{ width: `${Math.round(share * 100)}%` }} /></span>
    </button>
  );
}

export function GridView() {
  useTick(15000);
  const snapshot = useStore((s) => s.snapshot);
  const events = useStore((s) => s.events);
  const diffs = useStore((s) => s.diffs);
  const doing = useStore((s) => s.doing);
  const repoPath = useStore((s) => s.repoPath);
  const gridMode = useStore((s) => s.gridMode);
  const [only, setOnly] = useState(false);
  const pickedId = useStore((s) => s.selectedCell);
  const byCell = useMemo(() => {
    const map = new Map<string, EventRecord[]>();
    for (const event of events) if (event.cell_id) { if (!map.has(event.cell_id)) map.set(event.cell_id, []); map.get(event.cell_id)!.push(event); }
    return map;
  }, [events]);
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  const all = snapshot.cells.filter((cell) => !cell.extension_id);
  const here = all.filter((cell) => cell.workspace?.repo_path === repoPath);
  const reasonsOf = (cell: Cell) => snapshot.attention.by_workcell[cell.id];
  const cells = [...(only && repoPath ? here : all)].sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || b.created_at.localeCompare(a.created_at));
  // An agent that a different agent started is not a card of its own when its captain is in the list. It is in the card of its captain.
  const listed = new Set(cells.map((cell) => cell.id));
  const byId = new Map(all.map((cell) => [cell.id, cell]));
  const hasCaptainInList = (cell: Cell): boolean => {
    for (let above = byId.get(cell.stood_up_by ?? ""), steps = 0; above && steps < 100; above = byId.get(above.stood_up_by ?? ""), steps++) if (listed.has(above.id)) return true;
    return false;
  };
  const tops = cells.filter((cell) => !hasCaptainInList(cell));
  const under = (id: string): Cell[] => all.filter((other) => other.stood_up_by === id).sort((a, b) => a.created_at.localeCompare(b.created_at));
  /** All agents below one, a captain before its own agents. */
  const teamOf = (id: string, depth = 0): Cell[] => (depth > 8 ? [] : under(id).flatMap((other) => [other, ...teamOf(other.id, depth + 1)]));
  const team: TeamOf = { under, reasonsOf, pickedId };
  const tally = (state: string) => all.filter((cell) => cell.state === state).length;
  const live = all.filter(isLive);
  // Full cards stop being readable at a glance somewhere past eight.
  const mode = gridMode || (tops.length > 8 ? "raid" : "party");
  const card = (cell: Cell) => (
    <Card key={cell.id} cell={cell} machine={snapshot.machines.find((m) => m.id === cell.machine_id)}
      sharedWith={all.filter((other) => other.machine_id === cell.machine_id && other.id !== cell.id).length}
      events={byCell.get(cell.id) ?? []} diff={diffs[cell.id]} doing={doing[cell.id]} reasons={reasonsOf(cell)} picked={cell.id === pickedId}
      pending={snapshot.approvals.pending.filter((a) => a.cell_id === cell.id).length}
      stoodUpBy={cell.stood_up_by ? all.find((other) => other.id === cell.stood_up_by) : undefined} itStoodUp={under(cell.id)} team={team} />
  );

  // Raid layout: one group for each repository, a captain and its team kept together in one box, the ones that need you first.
  const teams = tops.map((top) => { const members = [top, ...teamOf(top.id)]; return { top, members, rank: Math.min(...members.map((cell) => urgencyRank(reasonsOf(cell)))) }; });
  type Team = (typeof teams)[number];
  const groups = new Map<string, Team[]>();
  for (const one of teams) { const name = one.top.workspace?.repo_name ?? "no repository"; groups.set(name, [...(groups.get(name) ?? []), one]); }
  const ordered = [...groups].map(([name, inGroup]) => [name, [...inGroup].sort((a, b) => a.rank - b.rank || (ORDER[a.top.state] ?? 9) - (ORDER[b.top.state] ?? 9) || b.top.created_at.localeCompare(a.top.created_at))] as const)
    .sort((a, b) => a[1][0].rank - b[1][0].rank || a[0].localeCompare(b[0]));
  const shown = teams.flatMap((one) => one.members);
  const picked = shown.find((cell) => cell.id === pickedId) ?? ordered[0]?.[1][0]?.top;
  const frame = (cell: Cell) => <Frame key={cell.id} cell={cell} doing={doing[cell.id]} reasons={reasonsOf(cell)} picked={cell.id === pickedId}
    stoodUpBy={cell.stood_up_by ? all.find((other) => other.id === cell.stood_up_by) : undefined} onPick={() => selectCell(cell.id)} />;
  const several = (type: "pause" | "kill", members: Cell[], group: string) =>
    signalSeveral(members.slice(0, 20).map((cell) => ({ type, cell: cell.id })), `The Demiurge ${type === "pause" ? "paused" : "killed"} ${Math.min(members.length, 20)} workcells in ${group}`);

  return (
    <div className="view">
      <div className="view-head">
        <h1>Workcells</h1>
        <div className="summary-strip sub">
          <span><b>{tally("running")}</b>running</span>
          {tally("waiting") > 0 && <span className="wait-text"><b>{tally("waiting")}</b>waiting for you</span>}
          {tally("paused") > 0 && <span><b>{tally("paused")}</b>paused</span>}
          {tally("finished") > 0 && <span><b>{tally("finished")}</b>finished</span>}
          {tally("failed") + tally("killed") > 0 && <span><b>{tally("failed") + tally("killed")}</b>failed or killed</span>}
        </div>
        <span className="grow" />
        {cells.length > 0 && (
          <div className="segmented" title="Party shows a full card for each workcell. Raid shows a small frame for each workcell. Use Raid when there are many workcells.">
            <button type="button" className={mode === "party" ? "on" : ""} onClick={() => setGridMode("party")}>Party</button>
            <button type="button" className={mode === "raid" ? "on" : ""} onClick={() => setGridMode("raid")}>Raid</button>
          </div>
        )}
        {repoPath && here.length !== all.length && (
          <div className="segmented"><button type="button" className={only ? "" : "on"} onClick={() => setOnly(false)}>All</button><button type="button" className={only ? "on" : ""} onClick={() => setOnly(true)}>This repository</button></div>
        )}
        {live.length > 1 && <Button icon="pause" onClick={() => signal({ type: "pause", cell: "all" })}>Pause all</Button>}
        {live.length > 1 && <Sure icon="stop" sure={`Kill all ${live.length}`} onConfirm={() => signal({ type: "kill", cell: "all" })}>Kill all</Sure>}
        <Button kind="primary" icon="plus" onClick={() => go("spawn")}>Spawn</Button>
      </div>
      <NeedsYou cells={shown} attention={snapshot.attention} />
      {cells.length === 0 && (
        <div className="panel"><Empty title="No workcells yet">{repoPath ? "Spawn one or more workcells on the open repository. As an alternative, tell the signal console what you want." : "Open a repository. Then spawn workcells on it."}
          <div><Button kind="primary" onClick={() => go(repoPath ? "spawn" : "repository")}>{repoPath ? "Spawn workcells" : "Open a repository"}</Button></div></Empty></div>
      )}
      {mode === "party" && <div className="cards">{tops.map(card)}</div>}
      {mode === "raid" && cells.length > 0 && (
        <div className="raid">
          <div className="raid-groups">
            {ordered.map(([name, inGroup]) => {
              const members = inGroup.flatMap((one) => one.members), helpers = members.filter((cell) => cell.in_workcell_of).length, workcells = members.length - helpers;
              const liveHere = members.filter(isLive), needing = members.filter((cell) => urgencyRank(reasonsOf(cell)) < 2).length;
              return (
                <section key={name} className="raid-group">
                  <header>
                    <h3 className="mono">{name}</h3>
                    <span className="dim">{workcells} workcell{workcells === 1 ? "" : "s"}{helpers ? ` · ${helpers} helper${helpers === 1 ? "" : "s"}` : ""}{liveHere.length ? ` · ${liveHere.length} at work` : ""}</span>
                    {needing > 0 && <span className="chip wait">{needing} need{needing === 1 ? "s" : ""} you</span>}
                    <span className="grow" />
                    {liveHere.length > 1 && <Button small icon="pause" onClick={() => void several("pause", liveHere, name)}>Pause these</Button>}
                    {liveHere.length > 1 && <Sure small icon="stop" sure={`Kill these ${liveHere.length}`} onConfirm={() => void several("kill", liveHere, name)}>Kill these</Sure>}
                  </header>
                  <div className="frames">
                    {inGroup.map((one) => (one.members.length > 1 ? <div key={one.top.id} className="team-frames">{one.members.map(frame)}</div> : frame(one.top)))}
                  </div>
                </section>
              );
            })}
          </div>
          <aside className="raid-focus">{picked && card(picked)}</aside>
        </div>
      )}
    </div>
  );
}
