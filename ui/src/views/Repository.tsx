// The repository cockpit: the open repository, its branches, and the workcells working on it next to each other.
// Pick two and their diffs are shown side by side.
import { useEffect, useMemo, useState } from "react";
import type { Approval, Cell, Diff, DiffSummary, EventRecord } from "../api.ts";
import { get } from "../api.ts";
import { go, openRepo, say, signal, useStore } from "../store.ts";
import { Button, DiffStat, DiffView, Empty, Icon, Level, Panel, Seal, StateMark, Sure, ago, dayAndClock, legsOfCell, useTick } from "../bits.tsx";
import { TestsMark, tokensOfLimit } from "./Grid.tsx";
import { OpenRepositoryView, RepoFacts } from "./OpenRepository.tsx";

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

function Attempt({ cell, diff, picked, canPick, onPick, landed, draft }: {
  cell: Cell; diff?: DiffSummary; picked: number; canPick: boolean; onPick: () => void; landed: boolean; draft: ReturnType<typeof draftOf>;
}) {
  const added = diff?.files.reduce((sum, file) => sum + file.added, 0) ?? 0;
  return (
    <article className={`attempt state-${cell.state} ${picked ? "picked" : ""}`}>
      <div className="attempt-head" onClick={() => go("workcell", cell.id)} title="Open this workcell">
        <Seal legs={legsOfCell(cell)} level={cell.posture_level} size={24} />
        <span className="card-name">{cell.name}</span>
        <StateMark state={cell.state} />
      </div>
      <p className="attempt-goal" title={cell.goal}>{cell.goal}</p>
      <dl className="attempt-facts">
        <div><dt>Tests</dt><dd title={cell.tests?.command}><TestsMark tests={cell.tests} />{cell.tests && <span className="dim mono"> · {cell.tests.command}</span>}</dd></div>
        <div><dt>Diff</dt><dd>{diff ? <DiffStat files={diff.files} /> : <span className="dim">…</span>}{diff && diff.commits.length > 0 && <span className="dim"> · {diff.commits.length} commit{diff.commits.length === 1 ? "" : "s"}</span>}</dd></div>
        <div><dt>Branch</dt><dd className="mono" title={cell.workspace?.branch}>{cell.workspace?.branch}</dd></div>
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
        <p>{cell.result ? <><b>Result</b>{cell.result}</> : <span className="dim">{cell.status_line || (cell.state === "created" ? "The workcell is not started." : "The workcell reported no result.")}</span>}</p>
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
          <Sure small kind="plain" icon="land" sure="Land the branch" onConfirm={() => signal({ type: "land", cell: cell.id })}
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
        <span className="card-name">{cell.name}</span><StateMark state={cell.state} />
        <span className="grow" />
        <span title={cell.tests?.command}>tests <TestsMark tests={cell.tests} /></span>
        {diff && <DiffStat files={diff.files} />}
      </div>
      {problem && <div className="pad"><div className="note bad">{problem}</div></div>}
      {!diff && !problem && <div className="pad"><span className="working">Reading the diff</span></div>}
      {diff && (diff.diff.trim() ? <DiffView diff={diff.diff} truncated={diff.truncated} /> : <Empty title="No changes">This workcell did not change its clone.</Empty>)}
    </div>
  );
}

function Compare({ left, right }: { left: Cell; right: Cell }) {
  const summaries = useStore((s) => s.diffs);
  const [diffs, setDiffs] = useState<Record<string, Diff>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  // Read again when the summary of either side changes, so a workcell still at work is not compared from an old diff.
  const stamp = `${left.id}:${summaries[left.id]?.stat ?? ""}|${right.id}:${summaries[right.id]?.stat ?? ""}`;
  useEffect(() => {
    let current = true;
    for (const cell of [left, right]) {
      get<Diff>(`/api/cells/${cell.id}/diff`).then(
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

export function RepositoryView({ sub }: { sub?: string }) {
  useTick(20000);
  const repo = useStore((s) => s.repo);
  const repoPath = useStore((s) => s.repoPath);
  const snapshot = useStore((s) => s.snapshot);
  const events = useStore((s) => s.events);
  const diffs = useStore((s) => s.diffs);
  const [picks, setPicks] = useState<string[]>([]);
  const [facts, setFacts] = useState(false);
  if (sub === "open" || !repoPath || !repo) return <OpenRepositoryView />;
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;

  const cells = snapshot.cells.filter((cell) => !cell.extension_id && cell.workspace?.repo_path === repoPath).sort((x, y) => x.created_at.localeCompare(y.created_at));
  const approvals = [...snapshot.approvals.pending, ...snapshot.approvals.recent];
  const landed = new Set(events.filter((event) => event.type === "workspace.landed").map((event) => event.cell_id));
  const byBranch = new Map(cells.map((cell) => [cell.workspace!.branch, cell]));
  const chosen = picks.map((id) => cells.find((cell) => cell.id === id)).filter((cell): cell is Cell => !!cell);
  const pick = (id: string) => setPicks(picks.includes(id) ? picks.filter((other) => other !== id) : [...picks, id].slice(-2));
  return (
    <div className="view">
      <div className="view-head">
        <h1>Repository</h1>
        <span className="sub"><span className="mono">{repo.name}</span> · on <span className="mono">{repo.branch}</span>{repo.uncommitted > 0 && <span className="wait-text"> · {repo.uncommitted} uncommitted</span>}</span>
        <span className="grow" />
        <Button icon="refresh" kind="ghost" onClick={() => void openRepo(repoPath)} title="Read the repository again">Reread</Button>
        <Button icon="folder" onClick={() => go("repository", "open")}>Open another</Button>
        <Button kind="primary" icon="plus" onClick={() => go("spawn")}>Spawn on it</Button>
      </div>
      <div className="stack">
        <div className="columns narrow-left repo-top">
          <Panel title="This repository" aside={<button type="button" className="linkish" onClick={() => setFacts(!facts)}>{facts ? "less" : "all facts"}</button>}>
            {facts ? <RepoFacts /> : (
              <div className="repo-brief">
                <div className="mono" title={repo.path}>{repo.path}</div>
                <div>{repo.head ? <><span className="mono">{repo.head.commit.slice(0, 8)}</span> {repo.head.subject}</> : <span className="dim">no commit yet</span>}</div>
                <div className="dim">{repo.remotes.length ? repo.remotes.join(" · ") : "no remotes"} · {cells.length} workcell{cells.length === 1 ? "" : "s"}</div>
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

        <div>
          <div className="eyebrow section-title">Workcells on it · {cells.length}{cells.length > 1 && <span className="plain"> · select two to see their diffs side by side</span>}</div>
          {cells.length === 0 && (
            <div className="panel"><Empty title="No workcell works on this repository">Spawn one or more workcells. Each gets its own clone and branch. This page shows them together so that you can compare them.
              <div><Button kind="primary" onClick={() => go("spawn")}>Spawn workcells</Button></div></Empty></div>
          )}
          <div className="attempts">
            {cells.map((cell) => (
              <Attempt key={cell.id} cell={cell} diff={diffs[cell.id]} picked={picks.indexOf(cell.id) + 1} canPick={picks.length < 2} onPick={() => pick(cell.id)}
                landed={landed.has(cell.id) || repo.branches.some((branch) => branch.from_workcell && branch.name === cell.workspace!.branch)}
                draft={draftOf(cell, approvals, events)} />
            ))}
          </div>
        </div>

        {chosen.length === 2 && <Compare left={chosen[0]} right={chosen[1]} />}
        {chosen.length === 1 && cells.length > 1 && <div className="note">Select one more workcell to compare with <span className="mono">{chosen[0].name}</span>.</div>}
      </div>
    </div>
  );
}
