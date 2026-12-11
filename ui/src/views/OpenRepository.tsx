// Adding a repository that is on this computer: type a path, or walk the directories. The repository stays where it
// is, and goes on the list of repositories.
import { useEffect, useState } from "react";
import type { RepoInfo, RepositoryInTheList } from "../api.ts";
import { get, post } from "../api.ts";
import { go, say, useStore } from "../store.ts";
import { Button, Facts, Icon, Panel, dayAndClock, shortPath } from "../bits.tsx";

interface Listing { path: string; parent: string | null; is_repo: boolean; directories: { name: string; path: string; is_repo: boolean }[] }

export function RepoFacts({ repo }: { repo: RepoInfo }) {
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
  const repoPath = useStore((s) => s.repoPath);
  const [path, setPath] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [problem, setProblem] = useState("");
  const [addProblem, setAddProblem] = useState("");
  const [busy, setBusy] = useState(false);

  const browse = async (where: string) => {
    try { setListing(await get<Listing>(`/api/directories?path=${encodeURIComponent(where)}`)); setProblem(""); }
    catch (error) { setProblem(say(error)); }
  };
  useEffect(() => { void browse(repoPath ? repoPath.replace(/\/[^/]+\/?$/, "") : ""); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const add = async (where: string) => {
    setBusy(true); setPath(where);
    try { const added = await post<RepositoryInTheList>("/api/repositories", { path: where }); setAddProblem(""); go("repository", added.id); }
    catch (error) { setAddProblem(say(error)); }
    setBusy(false);
  };

  return (
    <div className="view">
      <div className="view-head">
        <button type="button" className="button button-ghost icon-only" aria-label="All repositories" title="All repositories" onClick={() => go("repository")}><Icon name="left" size={15} /></button>
        <h1>Add a repository from a folder</h1>
        <span className="sub">The repository stays where it is. Each agent gets a workcell with its own clone of it and its own branch. This page does not change the repository.</span>
      </div>
      <div className="stack">
        <Panel>
          <form className="open-path" onSubmit={(e) => { e.preventDefault(); void add(path); }}>
            <Icon name="folder" size={15} />
            <input className="input mono" value={path} placeholder="/path/to/a/git/repository" spellCheck={false} onChange={(e) => setPath(e.target.value)} />
            <Button kind="ghost" onClick={() => browse(path)} disabled={!path.trim()}>Look inside</Button>
            <button type="submit" className="button button-primary" disabled={!path.trim() || busy}>Add</button>
          </form>
          {addProblem && <div className="pad"><div className="note bad">{addProblem}</div></div>}
        </Panel>
        <Panel title="This computer" aside={listing && <span className="mono small-text">{shortPath(listing.path)}</span>}>
          {problem && <div className="pad"><div className="note bad">{problem}</div></div>}
          {listing && (
            <div className="dirlist">
              {listing.parent && <button type="button" className="dir" onClick={() => browse(listing.parent!)}><Icon name="up" size={13} /><span className="mono">..</span><em>one level up</em></button>}
              {listing.is_repo && <button type="button" className="dir repo" onClick={() => add(listing.path)}><Icon name="branch" size={13} /><span className="mono">.</span><em>this directory is a git repository · add it</em></button>}
              {listing.directories.map((directory) => (
                <div key={directory.path} className={`dir ${directory.is_repo ? "repo" : ""}`}>
                  <button type="button" className="dir-name" onClick={() => browse(directory.path)} title="Look inside">
                    <Icon name={directory.is_repo ? "branch" : "folder"} size={13} /><span className="mono">{directory.name}</span>
                  </button>
                  {directory.is_repo && <Button small onClick={() => add(directory.path)}>Add</Button>}
                </div>
              ))}
              {listing.directories.length === 0 && !listing.is_repo && <div className="pad dim">There are no directories here.</div>}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
