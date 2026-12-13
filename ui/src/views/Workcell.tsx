// One workcell, whole: what its agent is doing, a shell in it, its diff, tests and checkpoints, the boundary it runs
// behind, and everything that was recorded about it.
import { useEffect, useMemo, useState } from "react";
import { get, post, repositoriesOf, repositoryQuery, type Cell, type CellDetail, type Diff, type GateLevel, type Machine, type Snapshot, type StoreAttachment, type ToolsOfAStore, type TranscriptEntry } from "../api.ts";
import { attempt, changedFilesOf, diffOfRepository, go, refresh, refreshDiff, set, signal, tellAWorkcell, useStore, whatItWaitsOn } from "../store.ts";
import { useWhatWasSaid } from "../what_was_said.ts";
import { Talk } from "./Talk.tsx";
import { ButtonToAddPictures, PicturesShown, usePicturesToGive } from "./PicturesToGive.tsx";
import {
  Button, CapabilityColumns, Credentials, DiffStat, DiffView, Empty, Facts, Field, GATE_SAYS, GateChip, Icon, PROFILE_LABEL, Panel, PostureBlock, Seal, StateMark, Sure, WhoSelect,
  aboutChoices, ago, bytes, count, dayAndClock, inTime, legsOfCell, scopeName, shortPath, useStickToBottom, useTick, whoSays,
} from "../bits.tsx";
import { CellSignals, TestsMark, countOfMade, isLive, tokensUsed } from "./Grid.tsx";
import { EventBrowser } from "./Timeline.tsx";
import { Terminal } from "./Terminal.tsx";
import { FilesTab } from "./FilesOfAWorkcell.tsx";
import { ApprovalCard, QuestionCard } from "./Approvals.tsx";

const TABS: [string, string][] = [["activity", "Activity"], ["terminal", "Terminal"], ["diff", "Diff"], ["files", "Files"], ["tests", "Tests"], ["checkpoints", "Checkpoints"], ["boundary", "Boundary"], ["timeline", "Timeline"]];

// ---- activity -------------------------------------------------------------------------------------------------------------

function exitOf(content: string): { body: string; code: number | null } {
  const found = /\n*\[exit code (-?\d+)\]\s*$/.exec(content);
  return found ? { body: content.slice(0, found.index), code: Number(found[1]) } : { body: content, code: null };
}

function Output({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const { body, code } = exitOf(text);
  const lines = body.split("\n");
  const long = lines.length > 28;
  const shown = all || !long ? body : [...lines.slice(0, 10), `   … ${lines.length - 22} lines not shown …`, ...lines.slice(-12)].join("\n");
  return (
    <div className="say say-output">
      {body.trim() ? <pre>{shown}</pre> : <pre className="faint">(no output)</pre>}
      <div className="say-foot">
        {code !== null && <span className={`chip ${code === 0 ? "good" : "bad"}`}>exit {code}</span>}
        {long && <button type="button" className="linkish" onClick={() => setAll(!all)}>{all ? "Show less" : `Show all ${lines.length} lines`}</button>}
      </div>
    </div>
  );
}

function Said({ entry, first }: { entry: TranscriptEntry; first: boolean }) {
  if (entry.role === "system") {
    return <details className="say say-system"><summary>Instructions that the agent started with ({count((entry.content ?? "").length)} characters)</summary><pre>{entry.content}</pre></details>;
  }
  if (entry.role === "user") {
    return <div className="say say-user"><div className="say-who">{first ? "Goal" : "Told"}{entry.at && <time>{dayAndClock(entry.at)}</time>}</div><div className="say-text">{entry.content}</div></div>;
  }
  if (entry.role === "tool") return <Output text={entry.content ?? ""} />;
  return (
    <div className="say say-agent">
      {entry.content?.trim() && <><div className="say-who">Agent{entry.at && <time>{dayAndClock(entry.at)}</time>}</div><div className="say-text">{entry.content.trim()}</div></>}
      {entry.tool_calls?.map((call) => (typeof call.arguments?.command === "string"
        ? <div key={call.id} className="say-command"><span>$</span><pre>{call.arguments.command}</pre></div>
        : (
          <div key={call.id} className="say-call">
            <div className="say-who">{call.name === "finish" ? "The agent says that the work is complete" : call.name}</div>
            {Object.entries(call.arguments ?? {}).map(([key, value]) => <div key={key} className="say-call-row"><span>{key.replace(/_/g, " ")}</span><div className="say-text">{typeof value === "string" ? value : JSON.stringify(value)}</div></div>)}
          </div>
        )))}
    </div>
  );
}

/** An agent that began with no repository: the user keeps what it made as a new repository. */
function SaveAsARepository({ cell }: { cell: Cell }) {
  const [name, setName] = useState(cell.name);
  const [busy, setBusy] = useState(false);
  if (cell.in_workcell_of) return <Empty title="No repository">This helper works in the workcell of a different agent, and that workcell has no repository.</Empty>;
  const save = async () => { setBusy(true); await signal({ type: "save_work_as_repository", cell: cell.id, name: name.trim() }); setBusy(false); };
  return (
    <Empty title="No repository">This agent began in an empty folder, so there is no diff. You can keep what it made as a new repository. After that, its work folder is a clone of that repository, and more work shows here as a diff.
      <form className="row" style={{ justifyContent: "center" }} onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) void save(); }}>
        <input className="input mono" style={{ width: 260 }} value={name} spellCheck={false} aria-label="Name of the new repository" onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="button button-primary" disabled={!name.trim() || busy}>{busy ? "Saving" : "Save as a repository"}</button>
      </form>
    </Empty>
  );
}

function Activity({ cell }: { cell: Cell }) {
  const { live, ...log } = useWhatWasSaid(cell);
  const [text, setText] = useState("");
  const box = useStickToBottom<HTMLDivElement>([log.list.length, live?.output.length]);
  const firstUser = log.list.findIndex((entry) => entry.role === "user");
  const give = usePicturesToGive();
  const tell = async () => { const said = text.trim(); if (!said || give.sending) return; setText(""); const pictures = give.take(); await signal({ type: "tell", cell: cell.id, text: said, ...(pictures.length ? { pictures: pictures.map((one) => one.id) } : {}) }); };
  const heardGoesAtOnce = useStore((s) => s.whatIsHeardForAnAgent) === "goes at once";
  return (
    <div className="activity">
      <div className="activity-log" ref={box}>
        {!log.loaded && <span className="working">Loading what was said</span>}
        {log.loaded && log.list.length === 0 && <Empty title="Nothing was said">{cell.state === "created" ? "Start the agent. Then its messages and commands show here when they occur." : "This agent has no transcript."}</Empty>}
        {log.list.map((entry, index) => <Said key={index} entry={entry} first={index === firstUser} />)}
        {live && isLive(cell) && (
          <div className="say say-live">
            <div className="say-command"><span>$</span><pre>{live.command}</pre></div>
            <pre className="live-output">{live.output || " "}</pre>
            <div className="say-foot"><span className="working">running</span></div>
          </div>
        )}
        {cell.state === "running" && !live && log.loaded && <div className="say-foot"><span className="working">{cell.status_line || "the model thinks"}</span></div>}
        {cell.waiting_on && <div className="note warn">It waits for {whatItWaitsOn(cell.waiting_on)}</div>}
      </div>
      {cell.state !== "killed" && (
        <form className="activity-tell" onSubmit={(e) => { e.preventDefault(); void tell(); }}>
          <PicturesShown pictures={give.pictures} give={give} sending={give.sending} />
          <input className="input" onPaste={give.onPaste} onDrop={give.onDrop} onDragOver={give.onDragOver} placeholder={isLive(cell) ? "Tell the agent something. It reads the message before its next step." : "Tell the agent something. Then the agent continues."} value={text} onChange={(e) => setText(e.target.value)} />
          <ButtonToAddPictures give={give} />
          <Button kind="primary" icon="tell" disabled={!text.trim() || give.sending} onClick={() => void tell()}>Tell</Button>
          <Talk title={heardGoesAtOnce ? "Speak to this agent. The agent gets the text as the Demiurge heard it" : "Speak to this agent. The text goes into the box. Push Enter or Tell to send it"}
            onHeard={(heard) => { if (heardGoesAtOnce) void tellAWorkcell(cell.id, heard, "voice", log.list.length); else setText((had) => (had.trim() ? `${had.trimEnd()} ${heard}` : heard)); }} />
        </form>
      )}
    </div>
  );
}

// ---- diff, tests, checkpoints ------------------------------------------------------------------------------------------------

function DiffTab({ cell }: { cell: Cell }) {
  const repositories = repositoriesOf(cell);
  const [selected, setSelected] = useState("");
  const workspace = repositories.find((one) => one.repo_path === selected) ?? repositories[0];
  const path = workspace?.repo_path ?? "", query = repositoryQuery(cell, workspace);
  // What was read is kept with the repository that it is of. Thus the diff of one repository does not show for a different one.
  const [read, setRead] = useState<{ path: string; diff?: Diff; error?: string } | null>(null);
  const [round, setRound] = useState(0);
  const diffs = useStore((s) => s.diffs), diffsOfMore = useStore((s) => s.diffsOfMore);
  const events = useStore((s) => s.events);
  useEffect(() => {
    if (!path) return;
    let current = true;
    get<Diff>(`/api/cells/${cell.id}/diff${query ? `?${query}` : ""}`).then((found) => { if (current) setRead({ path, diff: found }); }, (problem) => { if (current) setRead({ path, error: String(problem.message ?? problem) }); });
    return () => { current = false; };
  }, [cell.id, path, query, round, cell.usage.turns, cell.state]);
  if (!workspace) return <SaveAsARepository cell={cell} />;
  const several = repositories.length > 1;
  const mine = read?.path === path ? read : null, diff = mine?.diff;
  // An event from before a workcell could hold several repositories has no `repo`: it is about the first repository.
  const landed = events.some((event) => event.type === "workspace.landed" && event.cell_id === cell.id && (event.details?.repo ?? cell.workspace?.repo_path) === path);
  return (
    <div className="difftab">
      {several && (
        <div className="difftab-head">
          <span className="dim">Repository</span>
          <div className="segmented wrap">
            {repositories.map((one) => {
              const summary = diffOfRepository({ diffs, diffsOfMore }, cell, one);
              return (
                <button key={one.repo_path} type="button" className={one === workspace ? "on" : ""} title={`${shortPath(one.repo_path)}, branch ${one.branch}`} onClick={() => setSelected(one.repo_path)}>
                  <span className="mono">{one.repo_name}</span> · {summary ? `${summary.files.length} file${summary.files.length === 1 ? "" : "s"}` : "…"}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {mine?.error && <Empty title="The Demiurge cannot read the diff">{mine.error}</Empty>}
      {!mine && <div className="pad"><span className="working">Reading the diff</span></div>}
      {diff && (
        <>
          <div className="difftab-head">
            <DiffStat files={diff.files} />
            <span className="dim">against <span className="mono">{workspace.base_branch}</span> at <span className="mono">{workspace.base_commit.slice(0, 10)}</span></span>
            <span className="dim">{diff.commits.length} commit{diff.commits.length === 1 ? "" : "s"} on <span className="mono">{workspace.branch}</span></span>
            {several && landed && <span className="chip good">branch landed in your repository</span>}
            <span className="grow" />
            {several && <Sure small kind="plain" icon="land" sure={`Land the branch of ${workspace.repo_name}`} onConfirm={() => signal({ type: "land", cell: cell.id, repository: path })}
              disabled={!diff.files.length && !diff.commits.length}
              title={!diff.files.length && !diff.commits.length ? "The agent changed nothing in this repository, so there is nothing to land." : "Put the branch of this repository into your repository as a branch. The Demiurge does not merge it and does not check it out."}>{landed ? "Land again" : "Land"}</Sure>}
            <Button small icon="refresh" onClick={() => setRound(round + 1)}>Read again</Button>
          </div>
          <div className="difftab-body"><DiffView diff={diff.diff} truncated={diff.truncated} /></div>
        </>
      )}
    </div>
  );
}

/** The control that gives a workcell one more repository. A helper has the workcell of a different agent, thus it has no such control. */
function GiveOneMoreRepository({ cell, snapshot }: { cell: Cell; snapshot: Snapshot }) {
  const [path, setPath] = useState("");
  const has = repositoriesOf(cell).map((one) => one.repo_path);
  const recent = (snapshot.settings.recent_repos ?? []).filter((one) => !has.includes(one));
  const give = async () => { const given = path.trim(); if (!given) return; if (await signal({ type: "add_repository", cell: cell.id, repo_path: given })) setPath(""); };
  if (cell.in_workcell_of || cell.extension_id) return null;
  return (
    <div>
      <div className="eyebrow">Give one more repository</div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void give(); }}>
        <input className="input small mono grow" list={`repositories-for-${cell.id}`} value={path} placeholder="/path/to/a/git/repository" spellCheck={false} aria-label="Path of the repository on this computer" onChange={(e) => setPath(e.target.value)} />
        <datalist id={`repositories-for-${cell.id}`}>{recent.map((one) => <option key={one} value={one} />)}</datalist>
        <button type="submit" className="button small" disabled={!path.trim()}>Give the repository</button>
      </form>
      <div className="dim small-text">The workcell gets a clone of the repository in a folder of its own, on a branch of its own. You can do this while the agent runs.</div>
    </div>
  );
}

function TestsTab({ cell }: { cell: Cell }) {
  const events = useStore((s) => s.events);
  const [command, setCommand] = useState(cell.tests?.command ?? "");
  const [running, setRunning] = useState(false);
  useEffect(() => { if (!command && cell.tests?.command) setCommand(cell.tests.command); }, [cell.tests?.command]);
  const runs = useMemo(() => events.filter((event) => event.cell_id === cell.id && event.type === "test.result").reverse(), [events, cell.id]);
  const [open, setOpen] = useState<number | null>(null);
  const run = async () => { if (!command.trim()) return; setRunning(true); await signal({ type: "run_tests", cell: cell.id, command: command.trim() }); setRunning(false); };
  return (
    <div className="pad stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <input className="input mono grow" placeholder="A test command, for example npm test, pytest -q or make check. It runs in the workspace as the user of the workcell." value={command} onChange={(e) => setCommand(e.target.value)} />
        <Button kind="primary" icon="test" disabled={running || !command.trim()} onClick={() => void run()}>{running ? "Running" : "Run tests"}</Button>
      </form>
      {running && <span className="working">The command runs in the workcell. The Demiurge records the result when the command stops.</span>}
      {cell.tests
        ? (
          <Panel title={<>Last result <TestsMark tests={cell.tests} /></>} aside={<span title={new Date(cell.tests.at).toLocaleString()}>{ago(cell.tests.at)}</span>}>
            <div className="pad stack">
              {cell.tests.runs?.length
                ? <div className="note">You set this test command for the repository. The Demiurge ran it when the agent finished, in each repository that the agent changed.</div>
                : cell.tests.chosen_by === "the agent" && <div className="note">The agent chose this command, and the Demiurge ran it again. The command can be narrower than all the tests of the repository. To use a command of your own, set the test command on the Repository page.</div>}
              {cell.tests.passed === false && cell.tests.failed_at_the_start === true && <div className="note">The Demiurge ran the command also on the files as they were before the agent started, and it failed there too. Thus some or all of this failure was there before the work of the agent. The agent was told to leave such a failure and to report it.</div>}
              {cell.tests.passed === false && cell.tests.failed_at_the_start === false && <div className="note">The Demiurge ran the command also on the files as they were before the agent started, and it passed there. Thus the changes of the agent caused this failure.</div>}
              {(cell.tests.runs?.length ?? 0) > 1
                ? cell.tests.runs!.map((run) => <div key={run.repository}><div className="say-command"><span className="mono">{run.repository}</span><span>$</span><pre>{run.command}</pre><TestsMark tests={{ ...run, at: cell.tests!.at }} /></div><pre className="output-block">{run.summary || "(no output)"}</pre></div>)
                : <div><div className="say-command"><span>$</span><pre>{cell.tests.command}</pre></div><pre className="output-block">{cell.tests.summary || "(no output)"}</pre></div>}
              {cell.tests.passed === false && cell.tests.failed_at_the_start === true && cell.tests.summary_at_the_start && <div><div className="dim">The output on the files as they were before the agent started:</div><pre className="output-block">{cell.tests.summary_at_the_start}</pre></div>}
            </div>
          </Panel>
        )
        : <Panel><Empty title="No test was run">Run a command above, or let the agent run its tests. The Demiurge records each result here and on the card.</Empty></Panel>}
      {runs.length > 0 && (
        <Panel title="Earlier runs" aside={`${runs.length}`}>
          {runs.map((event) => (
            <div key={event.seq} className={`run ${event.details.code === 0 ? "good" : "bad"}`}>
              <button type="button" className="run-line" onClick={() => setOpen(open === event.seq ? null : event.seq)}>
                <time>{dayAndClock(event.time)}</time>
                <span className={event.details.code === 0 ? "tests-passed" : "tests-failed"}>{event.details.code === 0 ? "passed" : event.details.code === null || event.details.code === undefined ? "did not complete" : `failed (exit ${event.details.code})`}</span>
                <span className="mono">{event.details.command}</span>
                <span className="dim mono">{event.details.seconds !== undefined ? `${event.details.seconds}s` : ""}</span>
              </button>
              {open === event.seq && <pre className="output-block">{event.details.output_tail || "(no output)"}</pre>}
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}

function CheckpointsTab({ cell, detail }: { cell: Cell; detail: CellDetail }) {
  const [label, setLabel] = useState("");
  const repositories = repositoriesOf(cell).length;
  if (!repositories) return <Empty title="No repository">A checkpoint saves a workspace. This workcell has no workspace.</Empty>;
  const save = async () => { await signal({ type: "checkpoint", cell: cell.id, label: label.trim() || "saved from the cockpit" }); setLabel(""); };
  return (
    <div className="pad stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <input className="input grow" placeholder="A few words for this state" value={label} onChange={(e) => setLabel(e.target.value)} />
        <Button kind="primary" icon="flag" onClick={() => void save()}>Save a checkpoint</Button>
      </form>
      <div className="note">A checkpoint is a commit of the workspace that the Demiurge keeps outside the machine. It stays after the workcell is gone, and you can roll back to it. {repositories > 1 ? `A checkpoint saves all ${repositories} repositories of this workcell. A rollback puts all of them back. ` : ""}{cell.state === "running" ? "Pause the agent before you roll back." : ""}</div>
      <Panel title="Checkpoints" aside={`${detail.checkpoints.length}`}>
        {detail.checkpoints.length === 0 && <Empty title="None yet">The Demiurge saves a checkpoint when the agent completes its work, and when you save one.</Empty>}
        {detail.checkpoints.length > 0 && (
          <table className="table">
            <thead><tr><th>When</th><th>Label</th><th>{repositories > 1 ? "Commit in each repository" : "Commit"}</th><th /></tr></thead>
            <tbody>
              {detail.checkpoints.map((point) => (
                <tr key={point.commit}>
                  <td className="mono dim" title={new Date(point.time).toLocaleString()}>{dayAndClock(point.time)}</td>
                  <td>{point.label}</td>
                  <td className="mono">{point.more?.length
                    ? [{ name: cell.workspace?.repo_name ?? "work", commit: point.commit }, ...point.more.map((one) => ({ name: one.folder, commit: one.commit }))].map((one) => <div key={one.name}>{one.commit.slice(0, 10)} <span className="dim">{one.name}</span></div>)
                    : point.commit.slice(0, 10)}</td>
                  <td className="right"><Sure small icon="rewind" sure="Roll the workspace back" disabled={cell.state === "running"} title={cell.state === "running" ? "Pause the agent first" : "Put the workspace back to this state. Work from after this state stays only in the other checkpoints."} onConfirm={() => signal({ type: "rollback", cell: cell.id, commit: point.commit })}>Roll back</Sure></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

// ---- boundary ----------------------------------------------------------------------------------------------------------------

const NETWORK_GATES: [keyof Machine["network"]["gates"], string, string][] = [
  ["web_read", "Web read", "GET and HEAD requests"],
  ["web_send_small", "Small send", "requests with a small body"],
  ["web_send_large", "Large send", "requests with a body larger than the large-send size, or sends that go past the upload budget"],
];

export function GateSelect({ value, onChange, levels, withDenied }: { value: string; onChange: (gate: string) => void; levels: GateLevel[]; withDenied?: boolean }) {
  return (
    <select className={`input small gate-select gate-${value}`} value={value} onChange={(e) => onChange(e.target.value)} title={GATE_SAYS[value]}>
      {levels.map((level) => <option key={level} value={level}>{level}</option>)}
      {withDenied && <option value="denied">denied</option>}
    </select>
  );
}

/** The network side of a machine's boundary, with its controls. Every control sends a signal; widening ones stop at the console. */
export function NetworkPanel({ machine, snapshot, used }: { machine: Machine; snapshot: Snapshot; used?: number }) {
  const [domain, setDomain] = useState("");
  const [budget, setBudget] = useState("");
  const net = machine.network;
  const alive = machine.state === "running";
  const add = async () => { const name = domain.trim().toLowerCase(); if (!name) return; setDomain(""); await signal({ type: "allow_domain", machine: machine.id, domain: name }); };
  const share = used !== undefined && net.upload_budget_bytes > 0 ? Math.min(1, used / net.upload_budget_bytes) : 0;
  return (
    <Panel title="Network" aside={<span className="mono">{machine.name}</span>}>
      <div className="pad stack">
        <div className="row">
          <select className="input small" value={net.profile} disabled={!alive} onChange={(e) => signal({ type: "set_network_profile", machine: machine.id, profile: e.target.value })} aria-label="network profile">
            {Object.keys(snapshot.vocabulary.network_profiles).map((profile) => <option key={profile} value={profile}>{PROFILE_LABEL[profile] ?? profile}</option>)}
          </select>
          <span className="dim grow">{snapshot.vocabulary.network_profiles[net.profile]}</span>
        </div>
        <div>
          <div className="eyebrow">Approved domains</div>
          <div className="tags">
            {net.approved_domains.length === 0 && <span className="dim">There are no approved domains. {net.profile === "approved_domains" ? "With this profile, the machine can reach nothing outside until you allow a domain." : "The profile sets what the machine can reach."}</span>}
            {net.approved_domains.map((name) => <span key={name} className="tag">{name}<button type="button" title={`Remove ${name} from the approved domains`} onClick={() => signal({ type: "remove_domain", machine: machine.id, domain: name })}><Icon name="x" size={10} /></button></span>)}
          </div>
          <form className="row" style={{ marginTop: 6 }} onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <input className="input small mono grow" placeholder="docs.example.org" value={domain} onChange={(e) => setDomain(e.target.value)} disabled={!alive} />
            <Button small icon="plus" disabled={!alive || !domain.trim()} onClick={() => void add()}>Allow a domain</Button>
          </form>
        </div>
        <div>
          <div className="eyebrow">Private destinations</div>
          {net.private_allow.length
            ? <div className="tags">{net.private_allow.map((d) => <span key={`${d.host}:${d.port}`} className="tag wait">{d.host}:{d.port}</span>)}</div>
            : <span className="dim">None. The machine cannot reach this computer or the local network, with any profile.</span>}
        </div>
        <table className="table compact">
          <thead><tr><th>Crossing</th><th>What counts</th><th>Gate</th></tr></thead>
          <tbody>
            {NETWORK_GATES.map(([which, name, what]) => (
              <tr key={which}><td>{name}</td><td className="dim">{what}</td>
                <td><GateSelect value={net.gates[which]} levels={snapshot.vocabulary.gate_levels} onChange={(gate) => signal({ type: "set_network_gate", machine: machine.id, which, gate })} /></td></tr>
            ))}
          </tbody>
        </table>
        <div>
          <div className="eyebrow">Upload budget</div>
          {used !== undefined && <div className="meter" title={`${bytes(used)} of ${bytes(net.upload_budget_bytes)}`}><i style={{ width: `${share * 100}%` }} className={share > 0.8 ? "high" : ""} /></div>}
          <div className="row">
            <span className="mono">{used !== undefined ? `${bytes(used)} sent of ` : ""}{bytes(net.upload_budget_bytes)}</span>
            <span className="dim">for each workcell · one send of more than <span className="mono">{bytes(net.large_send_bytes)}</span> is a large send</span>
            <span className="grow" />
            <form className="row tight" onSubmit={(e) => { e.preventDefault(); const megabytes = Number(budget); if (megabytes > 0) { setBudget(""); void signal({ type: "set_upload_budget", machine: machine.id, bytes: Math.round(megabytes * 1024 * 1024) }); } }}>
              <input className="input small mono" style={{ width: 84 }} placeholder="MB" value={budget} onChange={(e) => setBudget(e.target.value)} disabled={!alive} />
              <Button small disabled={!alive || !(Number(budget) > 0)} onClick={() => { const megabytes = Number(budget); setBudget(""); void signal({ type: "set_upload_budget", machine: machine.id, bytes: Math.round(megabytes * 1024 * 1024) }); }}>Set budget</Button>
            </form>
          </div>
        </div>
      </div>
    </Panel>
  );
}

/** Who approves this workcell's requests: its own rules, the rules for its line, and what reaches it from above and from its group. */
function WhoDecidesPanel({ cell, detail, snapshot }: { cell: Cell; detail: CellDetail; snapshot: Snapshot }) {
  const agents = snapshot.deciding_agents;
  const own = Object.entries(cell.who_decides ?? {});
  const line = Object.entries(cell.who_decides_for_its_line ?? {});
  const above = detail.who_decides_from_above ?? [];
  const standing = Object.entries(snapshot.standing.who_decides);
  const [about, setAbout] = useState("everything");
  const [who, setWho] = useState("nobody");
  const [scope, setScope] = useState<"workcell" | "line" | "group">("workcell");
  const [group, setGroup] = useState(cell.group ?? "");
  const [withLine, setWithLine] = useState(false);
  useEffect(() => { setGroup(cell.group ?? ""); if (!cell.group) setScope((now) => (now === "group" ? "workcell" : now)); }, [cell.group]);
  const aimedAt = scope === "group" && cell.group ? { group: cell.group } : scope === "line" ? { cell: cell.id, with_those_it_stood_up: true } : { cell: cell.id };
  const hasStoodUp = snapshot.cells.some((other) => other.stood_up_by === cell.id);
  const named = group.trim();
  return (
    <Panel title="Who approves requests" aside={<button type="button" className="linkish" onClick={() => go("broker", "deciding")}>For every agent, and for groups</button>}>
      <div className="pad stack">
        <form className="row" onSubmit={(e) => { e.preventDefault(); void signal({ type: "set_group", cell: cell.id, name: named || "none", ...(withLine ? { with_those_it_stood_up: true } : {}) }); }}>
          <span className="dim">Group</span>
          <input className="input small mono" style={{ width: 200 }} list="groups-there-are" value={group} placeholder="none" onChange={(e) => setGroup(e.target.value)} aria-label="The group that this agent is in" />
          <datalist id="groups-there-are">{(snapshot.groups ?? []).map((one) => <option key={one.name} value={one.name} />)}</datalist>
          {hasStoodUp && <label className="check" title="Also the agents that it started"><input type="checkbox" checked={withLine} onChange={(e) => setWithLine(e.target.checked)} />with the agents that it started</label>}
          <span className="grow" />
          <button type="submit" className="button small" disabled={named === (cell.group ?? "") && !withLine}>{named ? (named === cell.group ? "Set" : "Put it in the group") : "Take it out"}</button>
        </form>
        <div className="dim small-text">{cell.group ? "A rule for the group applies to this agent. The agents that it starts go into the group too." : "A group is a name for many agents. Use it to give a rule or a signal to all of them."}</div>
        {own.length + line.length + above.length === 0 && <div className="dim">{standing.length === 0
          ? "The usual rules apply. The reviewer decides the requests with the gate “cleared”. You decide the requests with the gate “approval”."
          : `The rules for all agents apply (${standing.length} standing ${standing.length === 1 ? "rule" : "rules"}). A rule here has priority over them.`}</div>}
        {own.map(([key, to]) => (
          <div key={key} className="who-rule">
            <span>{snapshot.who_decides_in_words[key] ?? key}<span className="mono faint small-text"> {key}</span></span>
            <WhoSelect value={to} agents={agents} usual="Remove this rule" onChange={(next) => signal({ type: "set_who_decides", cell: cell.id, about: key, who: next })} />
            <span className="who-rule-where dim small-text">set for this agent</span>
          </div>
        ))}
        {line.map(([key, to]) => (
          <div key={`line:${key}`} className="who-rule">
            <span>{snapshot.who_decides_in_words[key] ?? key}<span className="mono faint small-text"> {key}</span></span>
            <WhoSelect value={to} agents={agents} usual="Remove this rule" onChange={(next) => signal({ type: "set_who_decides", cell: cell.id, with_those_it_stood_up: true, about: key, who: next })} />
            <span className="who-rule-where dim small-text">set for this agent and the agents that it starts</span>
          </div>
        ))}
        {above.map((rule) => (
          <div key={`${rule.set_by}:${rule.set_on}:${rule.key}`} className="who-rule">
            <span>{rule.in_words}<span className="mono faint small-text"> {rule.key}</span></span>
            <span className="dim">{whoSays(rule.who, agents)}</span>
            <button type="button" className="linkish who-rule-where small-text" title="A rule from farther away applies only when no nearer rule is about the request." onClick={() => (rule.set_by === "line" && rule.set_on_id ? go("workcell", rule.set_on_id, "boundary") : go("broker", "deciding"))}>
              {rule.set_by === "line" ? `set for ${rule.set_on} and the agents that it starts` : `set for the group ${rule.set_on}`}</button>
          </div>
        ))}
        <form className="row" onSubmit={(e) => { e.preventDefault(); void signal({ type: "set_who_decides", ...aimedAt, about, who }); }}>
          <select className="input small" style={{ width: "auto", maxWidth: 250 }} value={about} onChange={(e) => setAbout(e.target.value)}>{aboutChoices(snapshot).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <WhoSelect value={who} agents={agents} onChange={setWho} />
          <select className="input small" style={{ width: "auto" }} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} aria-label="Whom the rule is for">
            <option value="workcell">for this agent</option>
            <option value="line">for it and the agents that it starts</option>
            {cell.group && <option value="group">for the group {cell.group}</option>}
          </select>
          <span className="grow" />
          <button type="submit" className="button small">Set the rule</button>
        </form>
      </div>
    </Panel>
  );
}

/** Repositories this workcell may push to and change with nobody asked. */
function OpenRepositoriesPanel({ cell, snapshot }: { cell: Cell; snapshot: Snapshot }) {
  const [repository, setRepository] = useState(cell.workspace ? "origin" : "");
  const [credential, setCredential] = useState(snapshot.credentials.find((c) => c.name === "github")?.name ?? snapshot.credentials[0]?.name ?? "");
  const open = cell.open_repositories ?? [];
  return (
    <Panel title="Repositories that it can change freely" aside={open.length ? `${open.length} open` : undefined}>
      <div className="pad stack">
        {open.length === 0 && <div className="dim">None. The write gate of a credential applies to pushes and other writes with that credential.</div>}
        {open.map((entry) => (
          <div key={entry.credential + entry.repository} className="row">
            <Icon name="branch" size={13} /><span className="mono">{entry.repository}</span>
            <span className="dim grow">as {entry.credential}. The Demiurge logs the pushes, pull requests and other changes in it and asks nobody.</span>
            <Button small onClick={() => signal({ type: "revoke_repository", cell: cell.id, repository: entry.repository })}>Close</Button>
          </div>
        ))}
        {snapshot.credentials.length === 0
          ? <div className="dim small-text">To open a repository, you must have a stored credential to push with. <button type="button" className="linkish" onClick={() => go("broker")}>Demiurge settings</button></div>
          : (
            <form className="row" onSubmit={(e) => { e.preventDefault(); if (repository.trim()) void signal({ type: "allow_repository", cell: cell.id, repository: repository.trim(), credential }); }}>
              <input className="input small mono grow" value={repository} placeholder="owner/name, or origin" onChange={(e) => setRepository(e.target.value)} />
              <select className="input small" style={{ width: "auto" }} value={credential} onChange={(e) => setCredential(e.target.value)}>{snapshot.credentials.map((c) => <option key={c.name} value={c.name}>as {c.name}</option>)}</select>
              <button type="submit" className="button button-warn small" disabled={!repository.trim()}>Open it</button>
            </form>
          )}
        <div className="dim small-text">The token sets the outer limit of what a request can do. The Demiurge only puts the token in a request to the hosts of the credential. A request that is not for one repository (the GraphQL of GitHub) still gets the write gate of the credential.</div>
      </div>
    </Panel>
  );
}

const START_A_HELPER = "workcell.start_helper", STAND_UP_BESIDE_ME = "workcell.stand_up_beside_me", STAND_UP_ON_ITS_OWN_MACHINE = "workcell.stand_up_on_its_own_machine";
const WHERE_IT_MAY_STAND_UP: [string, string][] = [["no", "No"], ["in_its_workcell", "Helpers in its workcell"], ["beside_it", "Agents with a workcell of their own, on this machine"], ["on_their_own_machines", "Agents with a workcell of their own, on machines of their own"], ["both", "Agents with a workcell of their own, on this machine or on machines of their own"],
  ["all", "Helpers, and agents with a workcell of their own on this machine or on machines of their own"]];
/** A set of capabilities that the signal has no word for. The gates of the capabilities can make it. */
const HELPERS_AND_ONE_PLACE: Record<string, string> = { helpers_and_beside_it: "Helpers, and agents with a workcell of their own on this machine", helpers_and_on_their_own_machines: "Helpers, and agents with a workcell of their own on machines of their own" };

/** Whether this workcell may stand up workcells of its own, where, how many, and the ones it has. */
function WorkcellsOfItsOwnPanel({ cell, snapshot }: { cell: Cell; snapshot: Snapshot }) {
  const byId = new Map(snapshot.cells.map((other) => [other.id, other]));
  let top = cell;
  for (let steps = 0; top.stood_up_by && byId.has(top.stood_up_by) && steps < 100; steps++) top = byId.get(top.stood_up_by)!;
  const under = (id: string): Cell[] => snapshot.cells.filter((other) => other.stood_up_by === id).flatMap((other) => [other, ...under(other.id)]);
  const mine = under(cell.id), inLine = under(top.id).length;
  const inside = cell.capabilities[START_A_HELPER], beside = cell.capabilities[STAND_UP_BESIDE_ME], apart = cell.capabilities[STAND_UP_ON_ITS_OWN_MACHINE];
  const where = inside ? (beside && apart ? "all" : beside ? "helpers_and_beside_it" : apart ? "helpers_and_on_their_own_machines" : "in_its_workcell")
    : beside && apart ? "both" : beside ? "beside_it" : apart ? "on_their_own_machines" : "no";
  const gate = inside ?? beside ?? apart ?? "logged";
  // With a set that the signal has no word for, the gate of each capability changes by itself.
  const setGate = (next: string) => {
    if (!HELPERS_AND_ONE_PLACE[where]) return void signal({ type: "set_standing_up_workcells", cell: cell.id, where, gate: next });
    for (const capability of [START_A_HELPER, beside ? STAND_UP_BESIDE_ME : STAND_UP_ON_ITS_OWN_MACHINE]) void signal({ type: "set_capability_gate", cell: cell.id, capability, gate: next });
  };
  const [atMost, setAtMost] = useState("");
  const by = cell.stood_up_by ? byId.get(cell.stood_up_by) : null;
  return (
    <Panel title="Agents that it starts" aside={where === "no" && mine.length === 0 ? "it can start none" : `${inLine} started of at most ${top.limits.max_workcells_stood_up}`}>
      <div className="pad stack">
        {cell.stood_up_by && (
          <div className="note"><b>{by ? <button type="button" className="linkish mono" onClick={() => go("workcell", by.id, "boundary")}>{by.name}</button> : "An agent that is gone"} started this agent, not you.</b> That agent wrote its goal and reads its result. This agent got no more than that agent had.</div>
        )}
        <div className="row">
          <span className="grow">It can start agents</span>
          <select className="input small" style={{ width: "auto" }} value={where} aria-label="which agents it can start, and where" onChange={(e) => void signal({ type: "set_standing_up_workcells", cell: cell.id, where: e.target.value })}>
            {WHERE_IT_MAY_STAND_UP.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            {HELPERS_AND_ONE_PLACE[where] && <option value={where}>{HELPERS_AND_ONE_PLACE[where]}</option>}
          </select>
        </div>
        {where !== "no" && (
          <>
            <div className="row">
              <span className="grow">Each time it makes one<span className="dim small-text"> · {gate === "logged" ? "the Demiurge logs it and asks nobody" : gate === "cleared" ? "the one who decides looks at it before it starts" : gate === "approval" ? "it waits for a decision" : "the Demiurge records nothing"}</span></span>
              <GateSelect value={gate} levels={snapshot.vocabulary.gate_levels.filter((level) => level !== "never")} onChange={setGate} />
            </div>
            <form className="row" onSubmit={(e) => { e.preventDefault(); const next = Math.round(Number(atMost)); if (!(next > 0)) return; setAtMost(""); void signal({ type: "set_limits", cell: cell.id, max_workcells_stood_up: next }); }}>
              <span className="grow">At most <b className="mono">{top.limits.max_workcells_stood_up}</b> in total{top.id !== cell.id && <span className="dim"> · one count for the full line, kept on <button type="button" className="linkish mono" onClick={() => go("workcell", top.id, "boundary")}>{top.name}</button></span>}</span>
              <input className="input small mono" style={{ width: 70 }} inputMode="numeric" value={atMost} placeholder={String(top.limits.max_workcells_stood_up)} aria-label="at most this many agents" onChange={(e) => setAtMost(e.target.value)} />
              <button type="submit" className="button small" disabled={!(Number(atMost) > 0)}>Set</button>
            </form>
          </>
        )}
        {mine.length > 0 && (
          <table className="table compact">
            <thead><tr><th>Agent</th><th>State</th><th>Where</th><th>Goal it was given</th></tr></thead>
            <tbody>
              {mine.map((other) => {
                const through = other.stood_up_by !== cell.id ? byId.get(other.stood_up_by ?? "") : null;
                const itsMachine = snapshot.machines.find((machine) => machine.id === other.machine_id);
                return (
                  <tr key={other.id}>
                    <td className="nowrap"><button type="button" className="linkish mono" onClick={() => go("workcell", other.id)}>{other.name}</button>{through && <div className="faint small-text">by {through.name}</div>}</td>
                    <td><StateMark state={other.state} stays={other.stays} /></td>
                    <td className="nowrap">{other.in_workcell_of ? <span className="dim">{other.in_workcell_of === cell.id ? "in its workcell" : `in the workcell of ${byId.get(other.in_workcell_of)?.name ?? "an agent that is gone"}`}</span> : other.machine_id === cell.machine_id ? <span className="dim" title="It has a workcell of its own on the machine of this agent">its own workcell, this machine</span> : <span className="mono" title="It has a workcell of its own on a machine of its own">{itsMachine?.name ?? "machine gone"}</span>}</td>
                    <td className="dim" title={other.goal}>{other.goal.length > 90 ? `${other.goal.slice(0, 90)}…` : other.goal}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="dim small-text">{where === "no"
          ? mine.length > 0 ? "It can make no more agents. It still gets messages from the agents in the table above, and can message, pause, resume and stop them." : "If you let it start agents, it writes the goal of each one and reads only the summary of each one. Thus its own context stays short."
          : "It writes the goal of each one and reads only its summary. Each gets the same model and no more capabilities, credentials or limits than this agent has, thus together they can use many times its limits. If you stop this agent, the Demiurge stops them too, but a pause does not pause them."}</div>
      </div>
    </Panel>
  );
}

/** Which durable notes this workcell reads and which it may write. */
function MemoryScopesPanel({ cell, snapshot }: { cell: Cell; snapshot: Snapshot }) {
  const memory = cell.memory ?? { reads: [], writes: [] };
  const [fresh, setFresh] = useState("");
  const scopes = [...new Set([...repositoriesOf(cell).map((one) => `repo:${one.repo_path}`), "user", ...memory.reads, ...memory.writes, ...snapshot.memory.scopes.map((s) => s.scope)])];
  const toggle = (which: "reads" | "writes", scope: string, on: boolean) => {
    const next = { reads: [...memory.reads], writes: [...memory.writes], [which]: on ? [...memory[which], scope] : memory[which].filter((s) => s !== scope) };
    void signal({ type: "set_memory_scopes", cell: cell.id, reads: next.reads, writes: next.writes });
  };
  return (
    <Panel title="Memory" aside={<button type="button" className="linkish" onClick={() => go("memory")}>All memory stores</button>}>
      <div className="pad stack">
        <table className="table compact">
          <thead><tr><th>Scope</th><th>Reads</th><th>Writes</th></tr></thead>
          <tbody>
            {scopes.map((scope) => (
              <tr key={scope}>
                <td>{scopeName(scope)}<div className="mono faint small-text">{scope}</div></td>
                <td><input type="checkbox" checked={memory.reads.includes(scope)} onChange={(e) => toggle("reads", scope, e.target.checked)} aria-label={`reads ${scope}`} /></td>
                <td><input type="checkbox" checked={memory.writes.includes(scope)} onChange={(e) => toggle("writes", scope, e.target.checked)} aria-label={`writes ${scope}`} /></td>
              </tr>
            ))}
            <tr>
              <td>Every memory store<div className="faint small-text">All the notes and all the other stores, also the ones that are made later. The agent lists and reads them a page at a time.</div></td>
              <td><input type="checkbox" checked={memory.reads_all_stores === true} onChange={(e) => void signal({ type: "set_memory_scopes", cell: cell.id, all_stores: e.target.checked ? "read" : "none" })} aria-label="reads every memory store" /></td>
              <td className="faint">no</td>
            </tr>
          </tbody>
        </table>
        <form className="row" onSubmit={(e) => { e.preventDefault(); const name = fresh.trim().toLowerCase(); if (!name) return; setFresh(""); void signal({ type: "set_memory_scopes", cell: cell.id, reads: [...new Set([...memory.reads, name])], writes: [...new Set([...memory.writes, name])] }); }}>
          <input className="input small mono" style={{ width: 200 }} value={fresh} placeholder="a new scope, for example research" onChange={(e) => setFresh(e.target.value)} />
          <button type="submit" className="button small" disabled={!fresh.trim()}>Read and write it</button>
          <span className="dim grow small-text">It writes and does not ask. Each change is a commit that you can undo.</span>
        </form>
        <StoresOfTheWorkcell cell={cell} snapshot={snapshot} />
      </div>
    </Panel>
  );
}

/** Ask for a skill from the work of this agent. A copy of the agent writes it, and it waits with the offered skills. */
function MakeASkillFromIt({ cell }: { cell: Cell }) {
  const [about, setAbout] = useState("");
  const [busy, setBusy] = useState(false);
  if (cell.makes_a_skill_from || cell.tries_skill) return null;
  const make = async () => {
    setBusy(true);
    const made = await attempt(() => post<{ workcell: string }>(`/api/cells/${encodeURIComponent(cell.id)}/make-a-skill`, { about }), "A copy of the agent writes the skill. It comes to the skills that wait for you.");
    setBusy(false);
    if (made) { setAbout(""); void refresh(); }
  };
  return (
    <Field label="Make a skill from the work of this agent" hint="A copy of the agent, with its whole conversation, writes the skill. This agent is not interrupted. You read the skill before an agent gets it.">
      <div className="row tight">
        <input className="grow" value={about} placeholder="What the skill is for (not necessary)" onChange={(e) => setAbout(e.target.value)} />
        <button type="button" className="button small" disabled={busy} onClick={() => void make()}>Make a skill</button>
      </div>
    </Field>
  );
}

/** Who the agent is and what it knows how to do: its persona, and the skills from the library that it has. */
function PersonaAndSkillsPanel({ cell, snapshot }: { cell: Cell; snapshot: Snapshot }) {
  const personas = snapshot.library?.personas ?? [], skills = snapshot.library?.skills ?? [];
  const attached = cell.skills ?? [];
  const others = skills.filter((skill) => !attached.includes(skill.id));
  return (
    <Panel title="Persona and skills" aside={<span className="row tight"><button type="button" className="linkish" onClick={() => go("personas")}>All personas</button><span className="faint">·</span><button type="button" className="linkish" onClick={() => go("extensions", "skills")}>All skills</button></span>}>
      <div className="pad stack">
        <Field label="Persona" hint={personas.find((one) => one.id === cell.persona)?.description || undefined}>
          <select value={cell.persona ?? "none"} onChange={(e) => void signal({ type: "set_persona", cell: cell.id, persona: e.target.value })}>
            <option value="none">None</option>
            {personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name}</option>)}
            {cell.persona && !personas.some((one) => one.id === cell.persona) && <option value={cell.persona}>{cell.persona} (not in the library)</option>}
          </select>
        </Field>
        <div>
          <div className="field-label">Skills</div>
          {attached.length === 0 && <div className="dim" style={{ marginTop: 6 }}>This agent has no skills.</div>}
          {attached.map((id) => {
            const skill = skills.find((one) => one.id === id);
            return (
              <div key={id} style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "flex-start" }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <button type="button" className="linkish mono" onClick={() => go("extensions", "skills", id)}>{id}</button>
                  <span className="faint small-text" style={{ display: "block" }}>{skill ? skill.description : "This skill is not in the library."}</span>
                </span>
                <button type="button" className="button small" onClick={() => void signal({ type: "detach_skill", cell: cell.id, skill: id })}>Take away</button>
              </div>
            );
          })}
          {others.length > 0 && (
            <select className="input small" style={{ marginTop: 10 }} value="" aria-label="Give it a skill" onChange={(e) => { if (e.target.value) void signal({ type: "attach_skill", cell: cell.id, skill: e.target.value }); }}>
              <option value="">Give it a skill</option>
              {others.map((skill) => <option key={skill.id} value={skill.id}>{skill.id}: {skill.description}</option>)}
            </select>
          )}
        </div>
        <MakeASkillFromIt cell={cell} />
        <div className="dim small-text">An agent that runs is told about a change with its next step.</div>
      </div>
    </Panel>
  );
}

/** The memory stores that are not notes: which of them this workcell has, and what it gets from each one. */
function StoresOfTheWorkcell({ cell, snapshot }: { cell: Cell; snapshot: Snapshot }) {
  const stores = snapshot.memory_stores.stores.filter((store) => store.kind !== "notes");
  const attached = cell.memory?.stores ?? [];
  const others = stores.filter((store) => !attached.some((a) => a.store === store.id));
  const [fresh, setFresh] = useState("");
  const attach = (store: string, part: Partial<StoreAttachment> = {}) => void signal({ type: "attach_memory_store", cell: cell.id, store, ...part });
  if (stores.length === 0) return <div className="dim small-text">There are no memory stores other than notes. <button type="button" className="linkish" onClick={() => go("memory")}>Make one on the Memory page.</button></div>;
  return (
    <>
      <div className="field-label" style={{ marginTop: 12 }}>Memory stores</div>
      {attached.map((a) => {
        const store = stores.find((one) => one.id === a.store);
        return (
          <div key={a.store} style={{ marginTop: 8 }}>
            <div className="row tight">
              <button type="button" className="linkish" onClick={() => go("memory", a.store)}>{store?.name ?? a.store}</button>
              <span className="faint small-text grow">{store?.kind_name}{store?.holds ? ` · ${store.holds}` : ""}</span>
              <button type="button" className="button small" onClick={() => void signal({ type: "detach_memory_store", cell: cell.id, store: a.store })}>Detach</button>
            </div>
            <div className="row tight" style={{ flexWrap: "wrap", marginTop: 6 }}>
              <select className="input small" value={a.tools} aria-label={`tools of ${store?.name ?? a.store}`} onChange={(e) => attach(a.store, { tools: e.target.value as ToolsOfAStore })}>
                <option value="none">No tools</option><option value="read">Tools that read</option><option value="read_and_write">Tools that read and write</option>
              </select>
              {store?.can_capture && <label className="check"><input type="checkbox" checked={a.captures} onChange={(e) => attach(a.store, { captures: e.target.checked })} />Its work is kept</label>}
              {store?.can_inject && <label className="check"><input type="checkbox" checked={a.injects} onChange={(e) => attach(a.store, { injects: e.target.checked })} />It gets related lines</label>}
            </div>
          </div>
        );
      })}
      {others.length > 0 && (
        <div className="row tight" style={{ marginTop: 10 }}>
          <select className="input small grow" value={fresh} aria-label="a memory store to attach" onChange={(e) => setFresh(e.target.value)}>
            <option value="">Select a memory store</option>
            {others.map((store) => <option key={store.id} value={store.id}>{store.name} ({store.kind_name})</option>)}
          </select>
          <button type="button" className="button small" disabled={!fresh} onClick={() => { const store = fresh; setFresh(""); attach(store); }}>Attach it</button>
        </div>
      )}
      <div className="dim small-text" style={{ marginTop: 6 }}>The agent gets the tools of an attached store. An associative store can also keep the work of the agent and give the agent related lines, with no tool call.</div>
    </>
  );
}

/** What the agent does when its work is done: it stops (a task agent) or it stays (a persistent agent). For a persistent agent, also its tokens of one day. */
function WhenItsWorkIsDonePanel({ cell }: { cell: Cell }) {
  const [most, setMost] = useState("");
  const stays = !!cell.stays;
  const limit = cell.limits.max_tokens_per_day ?? 0;
  const today = cell.tokens_of_the_day?.day === new Date().toDateString() ? cell.tokens_of_the_day.tokens : 0;
  const share = limit > 0 ? Math.min(1, today / limit) : 0;
  const setTo = (next: boolean) => { if (next !== stays) void signal({ type: "set_stays", cell: cell.id, stays: next }); };
  const sendMost = () => { const next = Math.round(Number(most)); if (!(next > 0)) return; setMost(""); void signal({ type: "set_limits", cell: cell.id, max_tokens_per_day: next }); };
  return (
    <Panel title="When its work is done" aside={stays ? "a persistent agent" : "a task agent"}>
      <div className="pad stack">
        <label className="check"><input type="radio" name={`stays-${cell.id}`} checked={!stays} onChange={() => setTo(false)} />It stops (a task agent)</label>
        <label className="check"><input type="radio" name={`stays-${cell.id}`} checked={stays} onChange={() => setTo(true)} />It stays and waits for the next signal (a persistent agent)</label>
        {stays && (
          <div>
            <div className="eyebrow">Tokens today</div>
            {limit > 0 && <div className="meter" title={`${count(today)} of ${count(limit)} tokens`}><i style={{ width: `${share * 100}%` }} className={share > 0.8 ? "high" : ""} /></div>}
            <form className="row" onSubmit={(e) => { e.preventDefault(); sendMost(); }}>
              <span className="mono grow">{count(today)} used of {limit > 0 ? count(limit) : "no limit"}</span>
              <input className="input small mono" style={{ width: 110 }} inputMode="numeric" value={most} placeholder={limit > 0 ? String(limit) : "tokens"} aria-label="new limit of tokens for one day" onChange={(e) => setMost(e.target.value)} />
              <button type="submit" className="button small" disabled={!(Number(most) > 0)}>Set the limit for one day</button>
            </form>
          </div>
        )}
        <div className="dim small-text">{stays
          ? "It rests when its work is done, and a message, a post on a channel or a time signal starts it again. Its limits of minutes and tokens are for one piece of work. It can set time signals for itself and ask you questions."
          : "A persistent agent rests when its work is done, and the next signal starts it again. Its limits of minutes and tokens are then for one piece of work, and it gets a limit of tokens for one day. It can set time signals for itself and ask you questions."}</div>
      </div>
    </Panel>
  );
}

type KindOfSchedule = "every" | "daily" | "once";
/** The time signals of this agent, and the form that makes one. */
function TimeSignalsPanel({ cell, snapshot }: { cell: Cell; snapshot: Snapshot }) {
  const signals = (snapshot.time_signals ?? []).filter((one) => one.cell === cell.id);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<KindOfSchedule>("every");
  const [minutes, setMinutes] = useState("");
  const [at, setAt] = useState("09:00");
  const ready = !!text.trim() && (kind === "daily" ? /^\d{1,2}:\d{2}$/.test(at) : Number(minutes) > 0);
  const make = async () => {
    if (!ready) return;
    const schedule = kind === "every" ? { every_minutes: Math.round(Number(minutes)) } : kind === "daily" ? { daily_at: at } : { in_minutes: Number(minutes) };
    if (await signal({ type: "set_time_signal", cell: cell.id, text: text.trim(), ...(name.trim() ? { name: name.trim() } : {}), ...schedule })) { setText(""); setName(""); setMinutes(""); }
  };
  return (
    <Panel title="Time signals" aside={signals.length ? `${signals.filter((one) => one.on).length} on of ${signals.length}` : undefined}>
      <div className="pad stack">
        {signals.length === 0 && <div className="dim">This agent has no time signal.</div>}
        {signals.map((one) => (
          <div key={one.id} className={`time-signal ${one.on ? "" : "off"}`}>
            <div className="row">
              <Icon name="clock" size={13} /><b className="time-signal-name">{one.name}</b>
              <label className="check" title={one.on ? "Switch this time signal off. It stays in the list." : "Switch this time signal on"}><input type="checkbox" checked={one.on} onChange={(e) => void signal({ type: "set_time_signal", cell: cell.id, signal: one.id, on: e.target.checked })} />on</label>
              <Sure small icon="trash" sure="Remove it" title="Remove this time signal" onConfirm={() => void signal({ type: "remove_time_signal", cell: cell.id, signal: one.id })} />
            </div>
            <div className="small-text"><span className="mono">{one.when}</span><span className="dim"> · {one.made_by === "the user" ? "set by you" : one.made_by === cell.id ? "set by the agent itself" : `set by ${one.set_by}`}</span></div>
            <div className="time-signal-text" title={one.text}>{one.text}</div>
            <div className="dim small-text mono">
              {one.on && one.next_at ? <span title={new Date(one.next_at).toLocaleString()}>next: {inTime(one.next_at)} ({dayAndClock(one.next_at)})</span> : one.on ? "no next time" : "off"}
              {one.last_at && <span title={new Date(one.last_at).toLocaleString()}> · last: {one.last_result || "no result"}, {ago(one.last_at)}</span>}
            </div>
          </div>
        ))}
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void make(); }}>
          <textarea className="input" rows={2} value={text} aria-label="Text of the new time signal" placeholder="What the agent is told each time. Write it as an instruction to the agent." onChange={(e) => setText(e.target.value)} />
          <div className="row">
            <input className="input small" style={{ width: 150 }} value={name} placeholder="Name (optional)" aria-label="Name of the new time signal" onChange={(e) => setName(e.target.value)} />
            <select className="input small" style={{ width: "auto" }} value={kind} aria-label="Schedule of the new time signal" onChange={(e) => setKind(e.target.value as KindOfSchedule)}>
              <option value="every">Each N minutes</option><option value="daily">Each day at a time</option><option value="once">One time, in N minutes</option>
            </select>
            {kind === "daily"
              ? <input className="input small mono" style={{ width: 110 }} type="time" value={at} aria-label="The time of day" onChange={(e) => setAt(e.target.value)} />
              : <input className="input small mono" style={{ width: 80 }} inputMode="numeric" value={minutes} placeholder={kind === "every" ? "30" : "10"} aria-label="Minutes" onChange={(e) => setMinutes(e.target.value)} />}
            {kind !== "daily" && <span className="dim">minutes</span>}
            <span className="grow" />
            <button type="submit" className="button small" disabled={!ready}>Set the time signal</button>
          </div>
        </form>
        <div className="dim small-text">When a time signal is due, its text goes to the agent as a message. A time signal also starts a task agent again. If the Demiurge was off at that time, the signal comes late.</div>
      </div>
    </Panel>
  );
}

/** A new limit is a number more than 0. For the tokens with its helpers, 0 is also correct: it removes the limit. */
const isNewLimit = (key: string, value: string): boolean => Number(value) > 0 || (value.trim() !== "" && Number(value) === 0);

function BoundaryTab({ cell, detail, snapshot }: { cell: Cell; detail: CellDetail; snapshot: Snapshot }) {
  const machine = detail.machine;
  const [limits, setLimits] = useState({ max_minutes: "", max_tokens: "", max_tokens_with_helpers: "" });
  const others = snapshot.credentials.filter((credential) => !cell.credentials.includes(credential.name));
  const [grant, setGrant] = useState("");
  const sendLimits = async () => {
    const sent: Record<string, number> = {};
    for (const [key, value] of Object.entries(limits)) if (isNewLimit(key, value)) sent[key] = Number(value);
    if (!Object.keys(sent).length) return;
    setLimits({ max_minutes: "", max_tokens: "", max_tokens_with_helpers: "" });
    await signal({ type: "set_limits", cell: cell.id, ...sent });
  };
  const below = (id: string, depth = 0): Cell[] => (depth > 8 ? [] : snapshot.cells.filter((other) => other.stood_up_by === id).flatMap((other) => [other, ...below(other.id, depth + 1)]));
  const withHelpers = [cell, ...below(cell.id)].reduce((sum, one) => sum + tokensUsed(one), 0);
  const repositories = repositoriesOf(cell);
  const minutes = cell.minutes_worked !== undefined ? Math.round(cell.minutes_worked) : cell.started_at ? Math.round(((cell.ended_at ? Date.parse(cell.ended_at) : Date.now()) - Date.parse(cell.started_at)) / 60000) : 0;
  return (
    <div className="pad stack boundary">
      <PostureBlock posture={detail.posture} />
      {detail.approvals.filter((approval) => approval.status === "pending").map((approval) => <ApprovalCard key={approval.id} approval={approval} cell={cell} />)}
      <div>
        <div className="eyebrow seal-title">The seal: what this workcell can do, and what stops first</div>
        <CapabilityColumns map={detail.capability_map} levels={snapshot.vocabulary.gate_levels} onSet={(entry, gate) => {
          const change = entry.change;
          if (change?.signal === "set_capability_gate") void signal({ type: "set_capability_gate", cell: cell.id, capability: change.capability, gate });
          else if (change) void signal({ type: "set_network_gate", machine: machine.id, which: change.which, gate });
        }} />
        <div className="dim small-text capmap-how">To change an entry that has a mark at its left, drag it to a different column. Select it to see its gate and the other steps of the gate. An entry with no mark is a fact of the machine, of a credential or of the memory.</div>
      </div>
      <div className="columns">
        <div className="stack">
          <Panel title="Machine" aside={<button type="button" className="linkish" onClick={() => go("machines")}>All machines</button>}>
            <div className="pad stack">
              <Facts rows={[
                ["Machine", <span className="mono">{machine.name} <span className="dim">{machine.state}</span></span>],
                ["Isolation", <>A container of its own (<span className="mono">{machine.container}</span>). All traffic from it goes through the proxy or does not leave.</>],
                ["Unix user", <span className="mono">{cell.unix_user}{machine.cells_have_root ? " (can become root in the machine)" : " (no root)"}</span>],
                ["Address", <span className="mono">{machine.address} in {machine.subnet}</span>],
                ["Image", <span className="mono">{machine.image}</span>],
                ["Size", <span className="mono">{machine.limits.cpus} CPUs · {machine.limits.memory_gb} GB · {machine.limits.pids} processes</span>],
                repositories.length > 1
                  ? ["Repositories", <>{repositories.map((one) => <div key={one.repo_path} className="mono" title={shortPath(one.repo_path)}>{one.repo_name}: {one.path} · branch {one.branch}</div>)}</>]
                  : ["Workspace", repositories.length ? <span className="mono">{repositories[0].path} · branch {repositories[0].branch}</span> : <span className="dim">none</span>],
              ]} />
              <GiveOneMoreRepository cell={cell} snapshot={snapshot} />
              {detail.siblings.length > 0
                ? <div className="note warn"><b>Shared machine.</b> {detail.siblings.map((sibling, index) => <span key={sibling.id}>{index ? ", " : ""}<button type="button" className="linkish mono" onClick={() => go("workcell", sibling.id, "boundary")}>{sibling.name}</button></span>)} {detail.siblings.length === 1 ? "runs" : "run"} here too. Each workcell has a different Unix user, which shows who did what. The Unix users do not isolate the workcells, thus assume that they can reach each other.</div>
                : <div className="note">This workcell is the only one in its machine.</div>}
            </div>
          </Panel>
          <NetworkPanel machine={machine} snapshot={snapshot} used={cell.usage.upload_bytes} />
          <MemoryScopesPanel cell={cell} snapshot={snapshot} />
          <PersonaAndSkillsPanel cell={cell} snapshot={snapshot} />
        </div>
        <div className="stack">
          <WhenItsWorkIsDonePanel cell={cell} />
          <TimeSignalsPanel cell={cell} snapshot={snapshot} />
          <Panel title="Credentials" aside={<Credentials names={cell.credentials} />}>
            <div className="pad stack">
              {cell.credentials.length === 0 && <div className="dim">This workcell has no credentials. Nothing that it sends can contain one of your secrets.</div>}
              {cell.credentials.map((name) => {
                const credential = snapshot.credentials.find((c) => c.name === name);
                return (
                  <div key={name} className="row">
                    <Icon name="key" size={13} /><span className="mono">{name}</span>
                    <span className="dim grow">{credential ? `only for ${credential.hosts.join(", ")}. The workcell sees a placeholder. The Demiurge puts the secret in when the request goes out.` : "not stored now"}</span>
                    <Button small onClick={() => signal({ type: "revoke_credential", cell: cell.id, credential: name })}>Revoke</Button>
                  </div>
                );
              })}
              {others.length > 0 && (
                <div className="row">
                  <select className="input small" value={grant} onChange={(e) => setGrant(e.target.value)}><option value="">Grant a stored credential…</option>{others.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.hosts.join(", ")})</option>)}</select>
                  <Button small kind="warn" disabled={!grant} onClick={() => { void signal({ type: "grant_credential", cell: cell.id, credential: grant }); setGrant(""); }}>Grant</Button>
                </div>
              )}
            </div>
          </Panel>
          <OpenRepositoriesPanel cell={cell} snapshot={snapshot} />
          <WhoDecidesPanel cell={cell} detail={detail} snapshot={snapshot} />
          <WorkcellsOfItsOwnPanel cell={cell} snapshot={snapshot} />
          <Panel title="Capability gates" aside="through the Demiurge">
            <table className="table compact">
              <thead><tr><th>Capability</th><th>Risk</th><th>Gate</th></tr></thead>
              <tbody>
                {snapshot.capabilities.map((capability) => (
                  <tr key={capability.name}>
                    <td><span className="mono" style={{ overflowWrap: "anywhere" }}>{capability.name}</span><div className="dim small-text">{capability.description}</div></td>
                    <td className="dim nowrap">{capability.risk.replace(/_/g, " ")}</td>
                    <td><GateSelect value={cell.capabilities[capability.name] ?? "denied"} levels={snapshot.vocabulary.gate_levels} withDenied onChange={(gate) => signal({ type: "set_capability_gate", cell: cell.id, capability: capability.name, gate })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
          <Panel title="Limits and use">
            <div className="pad stack">
              <table className="table compact">
                <thead><tr><th /><th>Used</th><th>Limit</th><th>New limit</th></tr></thead>
                <tbody>
                  {([["max_minutes", "Minutes", String(minutes), cell.limits.max_minutes > 0 ? String(cell.limits.max_minutes) : "none"], ["max_tokens", withHelpers > tokensUsed(cell) ? "Tokens, with the agents that it started" : "Tokens", count(withHelpers), cell.limits.max_tokens > 0 ? count(cell.limits.max_tokens) : "none"],
                    ...(cell.limits.max_tokens_with_helpers ? [["max_tokens_with_helpers", "A second limit of tokens for the same sum", count(withHelpers), count(cell.limits.max_tokens_with_helpers)] as const] : [])] as const).map(([key, name, used, limit]) => (
                    <tr key={key}><td>{name}</td><td className="mono">{used}</td><td className="mono">{limit}</td>
                      <td><input className="input small mono" style={{ width: 110 }} inputMode="numeric" aria-label={`new limit: ${name}`} title={key === "max_tokens_with_helpers" ? "The limit for this agent and all agents below it together. Write 0 to remove the limit." : undefined} value={limits[key]} onChange={(e) => setLimits({ ...limits, [key]: e.target.value })} /></td></tr>
                  ))}
                </tbody>
              </table>
              <div className="row"><span className="dim grow mono">{cell.usage.requests} requests out · {bytes(cell.usage.upload_bytes)} sent · {bytes(cell.usage.download_bytes)} read</span>
                <Button small kind="warn" disabled={!Object.entries(limits).some(([key, value]) => isNewLimit(key, value))} onClick={() => void sendLimits()}>Change limits</Button></div>
            </div>
          </Panel>
          {cell.task_grants.length > 0 && (
            <Panel title="Allowed for this task" aside="crossings that you allowed until the task ends">
              <div className="pad stack">{cell.task_grants.map((key) => <div key={key} className="row"><span className="mono grow">{key}</span><Button small onClick={() => signal({ type: "revoke_task_grant", cell: cell.id, key })}>Withdraw</Button></div>)}</div>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- the view ---------------------------------------------------------------------------------------------------------------

export function WorkcellView({ id, tab }: { id: string; tab?: string }) {
  useTick(20000);
  const snapshot = useStore((s) => s.snapshot);
  const diffs = useStore((s) => s.diffs), diffsOfMore = useStore((s) => s.diffsOfMore);
  const cell = snapshot?.cells.find((c) => c.id === id);
  const [detail, setDetail] = useState<CellDetail | null>(null);
  // A checkpoint does not change the records of the snapshot, so the last checkpoint event also reads the detail again.
  const lastCheckpoint = useStore((s) => s.events.reduce((last, event) => (event.cell_id === id && event.type === "snapshot.created" ? event.seq : last), 0));
  useEffect(() => {
    let current = true;
    if (cell) get<CellDetail>(`/api/cells/${id}`).then((found) => { if (current) setDetail(found); }, () => {});
    return () => { current = false; };
  }, [id, snapshot, lastCheckpoint]);
  useEffect(() => { refreshDiff(id, 100); }, [id]);
  // The dock follows: what is typed or said there goes to the workcell on screen. It is not opened if it was folded away.
  const there = !!cell;
  useEffect(() => { if (there) set({ selectedCell: id }); }, [id, there]);
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  if (!cell) return <div className="view"><div className="panel"><Empty title="No such agent">It is possible that it was removed. <button type="button" className="linkish" onClick={() => go("workcells")}>Back to the grid</button></Empty></div></div>;
  const machine = snapshot.machines.find((m) => m.id === cell.machine_id);
  const here = TABS.some(([key]) => key === tab) ? tab! : "activity";
  const pending = snapshot.approvals.pending.filter((approval) => approval.cell_id === cell.id).length;
  const question = (snapshot.questions ?? []).find((asked) => asked.cell_id === cell.id);
  const stoodUpBy = cell.stood_up_by ? snapshot.cells.find((other) => other.id === cell.stood_up_by) : undefined;
  const itStoodUp = snapshot.cells.filter((other) => other.stood_up_by === cell.id);
  const owner = cell.in_workcell_of ? snapshot.cells.find((other) => other.id === cell.in_workcell_of) : undefined;
  const changed = changedFilesOf({ diffs, diffsOfMore }, cell)?.length ?? 0;
  return (
    <div className="view fill workcell">
      <div className="workcell-head">
        <button type="button" className="back" onClick={() => go("workcells")} title="Back to the grid"><Icon name="left" size={16} /></button>
        <button type="button" className="seal-button" onClick={() => go("workcell", cell.id, "boundary")} title="Open the boundary view"><Seal legs={legsOfCell(cell)} level={cell.posture_level} size={40} /></button>
        <div className="workcell-title">
          <div className="row tight nowrap"><h1>{cell.name}</h1><StateMark state={cell.state} stays={cell.stays} />{pending > 0 && <span className="chip wait">{pending} waiting for you</span>}{question && <span className="chip wait">asks for you</span>}{cell.group && <button type="button" className="chip" style={{ cursor: "pointer" }} title="The group that you put it in. The rules for the group are under Who decides." onClick={() => go("broker", "deciding")}>group {cell.group}</button>}</div>
          <div className="workcell-goal" title={cell.goal}>{cell.goal}</div>
        </div>
        <dl className="workcell-facts">
          <div><dt>Machine</dt><dd className="mono">{machine?.name ?? "gone"}</dd></div>
          <div><dt>Network</dt><dd>{machine ? PROFILE_LABEL[machine.network.profile] ?? machine.network.profile : "none"}</dd></div>
          <div><dt>Model</dt><dd className="mono">{cell.model}</dd></div>
          {stoodUpBy && <div><dt>Made by</dt><dd><button type="button" className="linkish mono" onClick={() => go("workcell", stoodUpBy.id)}>{stoodUpBy.name}</button></dd></div>}
          {owner && <div><dt>Helper</dt><dd>in the workcell of <button type="button" className="linkish mono" onClick={() => go("workcell", owner.id)}>{owner.name}</button></dd></div>}
          {itStoodUp.length > 0 && <div><dt>Made</dt><dd title={itStoodUp.map((other) => `${other.name}: ${other.state}`).join("\n")}><button type="button" className="linkish" onClick={() => go("workcell", cell.id, "boundary")}>{countOfMade(itStoodUp)}</button></dd></div>}
          <div><dt>Tokens</dt><dd className="mono" title={`${cell.usage.turns} turns${cell.usage.cached_prompt_tokens ? `. The model endpoint took ${count(cell.usage.cached_prompt_tokens)} of the tokens that it read from its cache` : ""}`}>{count(tokensUsed(cell))}{cell.limits.max_tokens > 0 ? ` of ${count(cell.limits.max_tokens)}` : ""}</dd></div>
        </dl>
      </div>
      <div className="workcell-signals"><CellSignals cell={cell} small={false} landEach withoutPlaces /></div>
      {question && <div className="workcell-question"><QuestionCard question={question} cell={cell} compact /></div>}
      <div className="tabs">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" className={here === key ? "on" : ""} onClick={() => go("workcell", cell.id, key)}>
            {label}
            {key === "diff" && changed > 0 && <span className="count"> {changed}</span>}
            {key === "tests" && cell.tests && <span className="count"> <TestsMark tests={cell.tests} short /></span>}
            {key === "checkpoints" && detail && detail.checkpoints.length > 0 && <span className="count"> {detail.checkpoints.length}</span>}
            {key === "boundary" && <span className={`count level level-${cell.posture_level}`}> {cell.posture_level}</span>}
          </button>
        ))}
      </div>
      <div className={`tab-body tab-${here}`}>
        {here === "activity" && <Activity cell={cell} />}
        {here === "terminal" && <Terminal cellId={cell.id} user={cell.unix_user} available={machine?.state === "running"} />}
        {here === "diff" && <DiffTab cell={cell} />}
        {here === "files" && <FilesTab cell={cell} available={machine?.state === "running"} />}
        {here === "tests" && <TestsTab cell={cell} />}
        {here === "checkpoints" && (detail ? <CheckpointsTab cell={cell} detail={detail} /> : <div className="pad"><span className="working">Loading</span></div>)}
        {here === "boundary" && (detail ? <BoundaryTab cell={cell} detail={detail} snapshot={snapshot} /> : <div className="pad"><span className="working">Loading</span></div>)}
        {here === "timeline" && <EventBrowser cellId={cell.id} />}
      </div>
    </div>
  );
}
