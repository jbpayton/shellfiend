// Choosing the repository to work on: type a path, walk the directories of this computer, or take a recent one.
import { useEffect, useState } from "react";
import { get } from "../api.ts";
import { go, openRepo, say, useStore } from "../store.ts";
import { Button, Empty, Facts, Icon, Panel, dayAndClock, shortPath } from "../bits.tsx";

interface Listing { path: string; parent: string | null; is_repo: boolean; directories: { name: string; path: string; is_repo: boolean }[] }

export function RepoFacts() {
  const repo = useStore((s) => s.repo);
  if (!repo) return null;
  const fromWorkcells = repo.branches.filter((b) => b.from_workcell).length;
  return (
    <Facts rows={[
      ["Path", <span className="mono">{repo.path}</span>],
      ["Branch", <span className="mono">{repo.branch}</span>],
      ["Head", repo.head ? <span><span className="mono">{repo.head.commit.slice(0, 8)}</span> {repo.head.subject} <span className="dim">· {dayAndClock(repo.head.date)}</span></span> : <span className="dim">no commit yet</span>],
      ["Uncommitted", repo.uncommitted
        ? <span>{repo.uncommitted} changed file{repo.uncommitted === 1 ? "" : "s"} <span className="dim">· the clones have only what is committed, not these changes</span></span>
        : <span className="dim">nothing: the working tree is clean</span>],
      ["Remotes", repo.remotes.length ? <span className="mono">{repo.remotes.join(" · ")}</span> : <span className="dim">none</span>],
      ["Branches", <span>{repo.branches.length}{fromWorkcells > 0 && <span className="dim"> · {fromWorkcells} made by agents</span>}</span>],
      ["Agents", repo.cells.length ? `${repo.cells.length} on this repository` : <span className="dim">none</span>],
    ]} />
  );
}

export function OpenRepositoryView() {
  const repo = useStore((s) => s.repo);
  const repoPath = useStore((s) => s.repoPath);
  const repoError = useStore((s) => s.repoError);
  const recent = useStore((s) => s.snapshot?.settings.recent_repos) ?? [];
  const [path, setPath] = useState(repoPath);
  const [listing, setListing] = useState<Listing | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  const browse = async (where: string) => {
    try { setListing(await get<Listing>(`/api/directories?path=${encodeURIComponent(where)}`)); setProblem(""); }
    catch (error) { setProblem(say(error)); }
  };
  useEffect(() => { void browse(repoPath ? repoPath.replace(/\/[^/]+\/?$/, "") : ""); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const open = async (where: string) => {
    setBusy(true); setPath(where);
    const ok = await openRepo(where);
    setBusy(false);
    if (ok) go("repository");
    else go("repository", "open");
  };

  return (
    <div className="view">
      <div className="view-head">
        <h1>Open a repository</h1>
        <span className="sub">Each agent gets a workcell with its own clone of the repository and its own branch. This page does not change the repository.</span>
      </div>
      <div className="stack">
        <Panel>
          <form className="open-path" onSubmit={(e) => { e.preventDefault(); void open(path); }}>
            <Icon name="folder" size={15} />
            <input className="input mono" value={path} placeholder="/path/to/a/git/repository" spellCheck={false} onChange={(e) => setPath(e.target.value)} />
            <Button kind="ghost" onClick={() => browse(path)} disabled={!path.trim()}>Look inside</Button>
            <button type="submit" className="button button-primary" disabled={!path.trim() || busy}>Open</button>
          </form>
          {repoError && <div className="pad"><div className="note bad">{repoError}</div></div>}
        </Panel>

        {repo && (
          <Panel title={<span>Open now · <span className="mono">{repo.name}</span></span>} aside={
            <span className="row tight">
              <Button small icon="plus" kind="primary" onClick={() => go("spawn")}>Spawn on it</Button>
              <Button small icon="branch" onClick={() => go("repository")}>Repository cockpit</Button>
              <Button small kind="ghost" onClick={() => { void openRepo(""); setPath(""); }}>Close it</Button>
            </span>}>
            <RepoFacts />
          </Panel>
        )}

        <div className="columns wide-left">
          <Panel title="This computer" aside={listing && <span className="mono small-text">{shortPath(listing.path)}</span>}>
            {problem && <div className="pad"><div className="note bad">{problem}</div></div>}
            {listing && (
              <div className="dirlist">
                {listing.parent && <button type="button" className="dir" onClick={() => browse(listing.parent!)}><Icon name="up" size={13} /><span className="mono">..</span><em>one level up</em></button>}
                {listing.is_repo && <button type="button" className="dir repo" onClick={() => open(listing.path)}><Icon name="branch" size={13} /><span className="mono">.</span><em>this directory is a git repository · open it</em></button>}
                {listing.directories.map((directory) => (
                  <div key={directory.path} className={`dir ${directory.is_repo ? "repo" : ""}`}>
                    <button type="button" className="dir-name" onClick={() => browse(directory.path)} title="Look inside">
                      <Icon name={directory.is_repo ? "branch" : "folder"} size={13} /><span className="mono">{directory.name}</span>
                    </button>
                    {directory.is_repo && <Button small onClick={() => open(directory.path)}>Open</Button>}
                  </div>
                ))}
                {listing.directories.length === 0 && !listing.is_repo && <div className="pad dim">There are no directories here.</div>}
              </div>
            )}
          </Panel>
          <Panel title="Recent">
            {recent.length === 0 && <Empty title="None yet">The Demiurge lists a repository here after you spawn agents on it.</Empty>}
            <div className="dirlist">
              {recent.map((where) => (
                <button key={where} type="button" className={`dir repo ${where === repoPath ? "on" : ""}`} onClick={() => open(where)}>
                  <Icon name="branch" size={13} /><span className="mono">{where.split("/").pop()}</span><em className="mono">{shortPath(where)}</em>
                </button>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
