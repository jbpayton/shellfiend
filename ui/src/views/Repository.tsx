// The page of one repository: its branches, and the agents that work on it next to each other. Select two agents and
// their diffs are shown side by side. Which repository the page shows does not change the one that new agents start on.
import { useEffect, useMemo, useState } from "react";
import type { Approval, Cell, Diff, DiffSummary, EventRecord, RepoInfo } from "../api.ts";
import { get, repositoriesOf, repositoryQuery, workspaceFor } from "../api.ts";
import { diffOfRepository, go, openRepo, say, signal, useStore } from "../store.ts";
import { Button, DiffStat, DiffView, Empty, Icon, Level, Panel, Seal, StateMark, Sure, ago, dayAndClock, legsOfCell, useTick } from "../bits.tsx";
import { TestsMark, tokensOfLimit } from "./Grid.tsx";
import { OpenRepositoryView, RepoFacts } from "./OpenRepository.tsx";
import { RepositoriesView, howItCame, useRepositories } from "./Repositories.tsx";

const DRAFT = "github.pr.create_draft";

/** What is known about a workcell's draft pull request, from the approvals and the events the cockpit already holds. */
function draftOf(cell: Cell, approvals: Approval[], events: EventRecord[]): { tone: string; text: string; url?: string } | null {
  const mine = events.filter((event) => event.cell_id === cell.id && event.details?.capability === DRAFT);
  const done = [...mine].reverse().find((event) => event.type === "capability.done");
  if (done) {
    const result = done.details.result ?? {};
    return { tone: "good", text: result.number ? `draft pull request #${result.number} opened` : "draft pull request opened", url: typeof result.url === "string" ? result.url : undefined };
  }
  const asked = approvals.find((approval) => approval.cell_id === cell.id && approval.crossing.key === `capability:${DRAFT}`);
  if (asked?.status === "pending") return { tone: "wait", text: "draft pull request waiting for you" };
  const last = mine[mine.length - 1];
  if (last?.type === "capability.failed") return { tone: "bad", text: "draft pull request failed" };
  if (last?.type === "capability.denied" || asked?.status === "denied") return { tone: "bad", text: "draft pull request refused" };
  if (last?.type === "capability.request") return { tone: "wait", text: "draft pull request asked for" };
  return null;
}

function Attempt({ cell, repoPath, diff, picked, canPick, onPick, landed, draft }: {
  /** The repository of the page. The workcell can hold it as its first repository or as one of the others. */
  repoPath: string;
  cell: Cell; diff?: DiffSummary; picked: number; canPick: boolean; onPick: () => void; landed: boolean; draft: ReturnType<typeof draftOf>;
}) {
  const added = diff?.files.reduce((sum, file) => sum + file.added, 0) ?? 0;
  const workspace = workspaceFor(cell, repoPath), others = repositoriesOf(cell).filter((one) => one !== workspace);
  return (
    <article className={`attempt state-${cell.state} ${picked ? "picked" : ""}`}>
      <div className="attempt-head" onClick={() => go("workcell", cell.id)} title="Open this agent">
        <Seal legs={legsOfCell(cell)} level={cell.posture_level} size={24} />
        <span className="card-name">{cell.name}</span>
        <StateMark state={cell.state} stays={cell.stays} />
      </div>
      <p className="attempt-goal" title={cell.goal}>{cell.goal}</p>
      <dl className="attempt-facts">
        <div><dt>Tests</dt><dd title={cell.tests?.command}><TestsMark tests={cell.tests} />{cell.tests && <span className="dim mono"> · {cell.tests.command}</span>}</dd></div>
        <div><dt>Diff</dt><dd>{diff ? <DiffStat files={diff.files} /> : <span className="dim">…</span>}{diff && diff.commits.length > 0 && <span className="dim"> · {diff.commits.length} commit{diff.commits.length === 1 ? "" : "s"}</span>}</dd></div>
        <div><dt>Branch</dt><dd className="mono" title={workspace?.branch}>{workspace?.branch}</dd></div>
        {others.length > 0 && <div><dt>Also holds</dt><dd className="mono" title={others.map((one) => one.repo_path).join("\n")}>{others.map((one) => one.repo_name).join(", ")}</dd></div>}
        <div><dt>Posture</dt><dd><Level level={cell.posture_level} /></dd></div>
        <div><dt>Cost</dt><dd className="mono">{tokensOfLimit(cell)} · {cell.usage.turns} turns</dd></div>
      </dl>
      {diff && diff.files.length > 0 && (
        <ul className="attempt-files">
          {diff.files.slice(0, 5).map((file) => <li key={file.path}><span className="mono" title={file.path}>{file.path}</span><span className="plus">+{file.added}</span><span className="minus">−{file.removed}</span></li>)}
          {diff.files.length > 5 && <li className="dim">and {diff.files.length - 5} more</li>}
        </ul>
      )}
      <div className="attempt-result" title={cell.result ?? ""}>
        <p>{cell.result ? <><b>Result</b>{cell.result}</> : <span className="dim">{cell.status_line || (cell.state === "created" ? "The agent is not started." : "The agent reported no result.")}</span>}</p>
      </div>
      {(landed || draft) && (
        <div className="attempt-marks">
          {landed && <span className="chip good">branch landed in your repository</span>}
          {draft && (draft.url ? <a className={`chip ${draft.tone}`} href={draft.url} target="_blank" rel="noreferrer">{draft.text}</a> : <span className={`chip ${draft.tone}`}>{draft.text}</span>)}
        </div>
      )}
      <div className="attempt-actions">
        <Button small icon="compare" kind={picked ? "primary" : "plain"} disabled={!picked && !canPick} onClick={onPick}
          title={picked ? "Remove it from the comparison" : canPick ? "Put the diff of this workcell in the comparison" : "Two workcells are selected. Remove one first."}>
          {picked ? `Compared · ${picked === 1 ? "left" : "right"}` : "Compare"}
        </Button>
        <span className="spacer" />
        {added + (diff?.commits.length ?? 0) > 0 && (
          <Sure small kind="plain" icon="land" sure="Land the branch" onConfirm={() => signal({ type: "land", cell: cell.id, ...(others.length ? { repository: repoPath } : {}) })}
            title="Put the branch of this workcell into your repository as a branch. The Demiurge does not merge it and does not check it out.">{landed ? "Land again" : "Land"}</Sure>
        )}
      </div>
    </article>
  );
}

function Side({ cell, diff, problem }: { cell: Cell; diff?: Diff; problem?: string }) {
  return (
    <div className="compare-side">
      <div className="compare-side-head">
        <span className="card-name">{cell.name}</span><StateMark state={cell.state} stays={cell.stays} />
        <span className="grow" />
        <span title={cell.tests?.command}>tests <TestsMark tests={cell.tests} /></span>
        {diff && <DiffStat files={diff.files} />}
      </div>
      {problem && <div className="pad"><div className="note bad">{problem}</div></div>}
      {!diff && !problem && <div className="pad"><span className="working">Reading the diff</span></div>}
      {diff && (diff.diff.trim() ? <DiffView diff={diff.diff} truncated={diff.truncated} /> : <Empty title="No changes">The agent did not change the clone of this workcell.</Empty>)}
    </div>
  );
}

function Compare({ left, right, repoPath }: { left: Cell; right: Cell; repoPath: string }) {
  const firsts = useStore((s) => s.diffs), ofMore = useStore((s) => s.diffsOfMore);
  const summaryOf = (cell: Cell) => { const workspace = workspaceFor(cell, repoPath); return workspace ? diffOfRepository({ diffs: firsts, diffsOfMore: ofMore }, cell, workspace) : undefined; };
  const [diffs, setDiffs] = useState<Record<string, Diff>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  // Read again when the summary of either side changes, so a workcell still at work is not compared from an old diff.
  const stamp = `${repoPath}|${left.id}:${summaryOf(left)?.stat ?? ""}|${right.id}:${summaryOf(right)?.stat ?? ""}`;
  useEffect(() => {
    let current = true;
    for (const cell of [left, right]) {
      const query = repositoryQuery(cell, workspaceFor(cell, repoPath));
      get<Diff>(`/api/cells/${cell.id}/diff${query ? `?${query}` : ""}`).then(
        (diff) => { if (current) { setDiffs((had) => ({ ...had, [cell.id]: diff })); setProblems((had) => ({ ...had, [cell.id]: "" })); } },
        (error) => { if (current) setProblems((had) => ({ ...had, [cell.id]: say(error) })); },
      );
    }
    return () => { current = false; };
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps

  const a = diffs[left.id], b = diffs[right.id];
  const files = useMemo(() => {
    const rows = new Map<string, { left?: { added: number; removed: number }; right?: { added: number; removed: number } }>();
    for (const file of a?.files ?? []) rows.set(file.path, { left: file });
    for (const file of b?.files ?? []) rows.set(file.path, { ...rows.get(file.path), right: file });
    return [...rows.entries()].sort(([x], [y]) => x.localeCompare(y));
  }, [a, b]);
  const change = (file?: { added: number; removed: number }) => file ? <><span className="plus">+{file.added}</span> <span className="minus">−{file.removed}</span></> : <span className="faint">no change</span>;
  return (
    <Panel title={<span>Compare · <span className="mono">{left.name}</span> and <span className="mono">{right.name}</span></span>}
      aside={<span className="dim small-text">each against the commit that its clone started from</span>}>
      {files.length > 0 && (
        <table className="table compact compare-files">
          <thead><tr><th>File</th><th>{left.name}</th><th>{right.name}</th><th /></tr></thead>
          <tbody>
            {files.map(([path, row]) => (
              <tr key={path}>
                <td className="mono">{path}</td><td className="mono nowrap">{change(row.left)}</td><td className="mono nowrap">{change(row.right)}</td>
                <td className="dim nowrap">{row.left && row.right ? "both changed it" : row.left ? `only ${left.name}` : `only ${right.name}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="compare">
        <Side cell={left} diff={a} problem={problems[left.id]} />
        <Side cell={right} diff={b} problem={problems[right.id]} />
      </div>
    </Panel>
  );
}

/** The test command that the user sets for the repository. The Demiurge runs it when an agent that changed the repository finishes. */
function TestCommand({ repoPath, now }: { repoPath: string; now: string }) {
  const [command, setCommand] = useState(now);
  useEffect(() => setCommand(now), [now, repoPath]);
  const save = () => signal({ type: "set_test_command", repo_path: repoPath, command: command.trim() });
  return (
    <Panel title="Test command of this repository" aside={<span className="dim small-text">{now ? "The Demiurge runs it when an agent that changed this repository finishes." : "None is set. Each agent chooses the test command itself, and it can choose a narrow one."}</span>}>
      <form className="pad row" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <input className="input mono grow" aria-label="Test command of this repository" placeholder="For example npm test, pytest -q or make check" value={command} onChange={(e) => setCommand(e.target.value)} />
        <Button kind="primary" icon="test" disabled={command.trim() === now} onClick={() => void save()}>{command.trim() || !now ? "Set" : "Take away"}</Button>
      </form>
    </Panel>
  );
}

export function RepositoryView({ sub }: { sub?: string }) {
  if (sub === "open") return <OpenRepositoryView />;
  if (!sub) return <RepositoriesView />;
  return <OneRepository id={sub} />;
}

function OneRepository({ id }: { id: string }) {
  useTick(20000);
  const { list, problem: listProblem } = useRepositories();
  const listed = list?.find((one) => one.id === id);
  const repoPath = listed?.path ?? "";
  const forNewAgents = useStore((s) => s.repoPath);
  const head = useStore((s) => s.snapshot?.cells.length ?? 0);
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [problem, setProblem] = useState("");
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!repoPath) return;
    let current = true;
    get<RepoInfo>(`/api/repo?path=${encodeURIComponent(repoPath)}`).then((found) => { if (current) { setRepo(found); setProblem(""); } }, (error) => { if (current) setProblem(say(error)); });
    return () => { current = false; };
  }, [repoPath, turn, head, listed?.head?.commit, listed?.branches]);
  const snapshot = useStore((s) => s.snapshot);
  const events = useStore((s) => s.events);
  const diffs = useStore((s) => s.diffs);
  const diffsOfMore = useStore((s) => s.diffsOfMore);
  const [picks, setPicks] = useState<string[]>([]);
  const [facts, setFacts] = useState(false);
  const back = <button type="button" className="button button-ghost icon-only" aria-label="All repositories" title="All repositories" onClick={() => go("repository")}><Icon name="left" size={15} /></button>;
  if (list && !listed) return <div className="view"><div className="view-head">{back}<h1>Repository</h1></div><div className="panel"><Empty title="Not on the list">This repository is not on your list of repositories.</Empty></div></div>;
  if (problem || listProblem) return <div className="view"><div className="view-head">{back}<h1>{listed?.name ?? "Repository"}</h1></div><div className="note bad">{problem || listProblem}</div></div>;
  if (!snapshot || !repo || !listed || repo.path !== repoPath) return <div className="view"><span className="working">Reading the repository</span></div>;
  const forNew = forNewAgents === repoPath;

  const cells = snapshot.cells.filter((cell) => !cell.extension_id && !!workspaceFor(cell, repoPath)).sort((x, y) => x.created_at.localeCompare(y.created_at));
  const approvals = [...snapshot.approvals.pending, ...snapshot.approvals.recent];
  // An event from before a workcell could hold several repositories has no `repo`: it is about the first repository.
  const firstRepoOf = new Map(cells.map((cell) => [cell.id, cell.workspace?.repo_path]));
  const landed = new Set(events.filter((event) => event.type === "workspace.landed" && (event.details?.repo ?? firstRepoOf.get(event.cell_id ?? "")) === repoPath).map((event) => event.cell_id));
  const byBranch = new Map(cells.map((cell) => [workspaceFor(cell, repoPath)!.branch, cell]));
  const chosen = picks.map((id) => cells.find((cell) => cell.id === id)).filter((cell): cell is Cell => !!cell);
  const pick = (id: string) => setPicks(picks.includes(id) ? picks.filter((other) => other !== id) : [...picks, id].slice(-2));
  return (
    <div className="view">
      <div className="view-head">
        {back}
        <h1>{repo.name}</h1>
        <span className="sub">on <span className="mono">{repo.branch}</span>{repo.uncommitted > 0 && <span className="wait-text"> · {repo.uncommitted} uncommitted</span>} · {howItCame(listed)}</span>
        <span className="grow" />
        {forNew ? <span className="chip run" title="A new agent starts on this repository unless you name a different one.">new agents start here</span>
          : <Button onClick={() => void openRepo(repoPath)} title="A new agent starts on this repository unless you name a different one.">Use for new agents</Button>}
        <Button icon="refresh" kind="ghost" onClick={() => setTurn((n) => n + 1)} title="Read the repository again">Reread</Button>
        <Button kind="primary" icon="plus" onClick={() => { void openRepo(repoPath).then(() => go("spawn")); }}>Spawn on it</Button>
      </div>
      <div className="stack">
        <div className="columns narrow-left repo-top">
          <Panel title="This repository" aside={<button type="button" className="linkish" onClick={() => setFacts(!facts)}>{facts ? "less" : "all facts"}</button>}>
            {facts ? <RepoFacts repo={repo} /> : (
              <div className="repo-brief">
                <div className="mono" title={repo.path}>{repo.path}</div>
                <div>{repo.head ? <><span className="mono">{repo.head.commit.slice(0, 8)}</span> {repo.head.subject}</> : <span className="dim">no commit yet</span>}</div>
                <div className="dim">{repo.remotes.length ? repo.remotes.join(" · ") : "no remotes"} · {cells.length} agent{cells.length === 1 ? "" : "s"}</div>
              </div>
            )}
          </Panel>
          <Panel title={`Branches · ${repo.branches.length}`} aside={<span className="dim small-text">A branch that you land shows here. The Demiurge merges nothing.</span>}>
            <div className="branches">
              <table className="table compact">
                <tbody>
                  {repo.branches.map((branch) => {
                    const cell = byBranch.get(branch.name);
                    return (
                      <tr key={branch.name} className={branch.name === repo.branch ? "on" : ""}>
                        <td className="mono nowrap"><Icon name="branch" size={12} /> {branch.name}</td>
                        <td className="nowrap">{branch.name === repo.branch ? <span className="chip">checked out</span> : branch.from_workcell
                          ? cell ? <button type="button" className="chip run" style={{ cursor: "pointer" }} onClick={() => go("workcell", cell.id)}>from {cell.name}</button> : <span className="chip">from a workcell</span>
                          : null}</td>
                        <td className="mono nowrap dim">{branch.commit.slice(0, 8)}</td>
                        <td className="branch-subject">{branch.subject}</td>
                        <td className="nowrap dim" title={dayAndClock(branch.date)}>{ago(branch.date)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
        <TestCommand repoPath={repoPath} now={snapshot.test_commands_of_repositories?.[repoPath] ?? ""} />

        <div>
          <div className="eyebrow section-title">Agents on it · {cells.length}{cells.length > 1 && <span className="plain"> · select two to see their diffs side by side</span>}</div>
          {cells.length === 0 && (
            <div className="panel"><Empty title="No agent works on this repository">Spawn one or more agents. Each gets a workcell with its own clone and branch. This page shows them together so that you can compare them.
              <div><Button kind="primary" onClick={() => { void openRepo(repoPath).then(() => go("spawn")); }}>Spawn agents</Button></div></Empty></div>
          )}
          <div className="attempts">
            {cells.map((cell) => (
              <Attempt key={cell.id} cell={cell} repoPath={repoPath} diff={diffOfRepository({ diffs, diffsOfMore }, cell, workspaceFor(cell, repoPath)!)} picked={picks.indexOf(cell.id) + 1} canPick={picks.length < 2} onPick={() => pick(cell.id)}
                landed={landed.has(cell.id) || repo.branches.some((branch) => branch.from_workcell && branch.name === workspaceFor(cell, repoPath)!.branch)}
                draft={draftOf(cell, approvals, events)} />
            ))}
          </div>
        </div>

        {chosen.length === 2 && <Compare left={chosen[0]} right={chosen[1]} repoPath={repoPath} />}
        {chosen.length === 1 && cells.length > 1 && <div className="note">Select one more workcell to compare with <span className="mono">{chosen[0].name}</span>.</div>}
      </div>
    </div>
  );
}
