// The repositories of the user: each repository that the user added, how it came, what is in it now and which agents
// work on it. One of them is the repository that new agents start on. That is a choice of this browser, and a look at
// a different repository does not change it. The page also has the ways to add a repository.
import { useEffect, useState } from "react";
import type { RepositoryInTheList } from "../api.ts";
import { get, post } from "../api.ts";
import { attempt, go, openRepo, say, useStore } from "../store.ts";
import { Button, Empty, Icon, Panel, StateMark, Sure, ago, dayAndClock, shortPath } from "../bits.tsx";

/** How a repository came, in words. */
export function howItCame(one: RepositoryInTheList): string {
  return one.how === "made" ? (one.agent ? `made new, asked for by ${one.agent}` : "made new")
    : one.how === "from_an_address" ? `fetched from ${(one.address ?? "the web").replace(/^https:\/\//, "")}`
      : one.how === "from_the_work_of_an_agent" ? `from the work of ${one.agent ?? "an agent"}` : "from a folder on this computer";
}

/** The list, read when the page opens, when the records change and when the caller says so. */
export function useRepositories(): { folder: string; list: RepositoryInTheList[] | null; problem: string; again: () => void } {
  const head = useStore((s) => s.snapshot?.cells.length ?? 0);
  const [found, setFound] = useState<{ folder: string; repositories: RepositoryInTheList[] } | null>(null);
  const [problem, setProblem] = useState("");
  const [turn, setTurn] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => setTick((n) => n + 1), 30000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    let current = true;
    get<{ folder: string; repositories: RepositoryInTheList[] }>("/api/repositories").then((answer) => { if (current) { setFound(answer); setProblem(""); } }, (error) => { if (current) setProblem(say(error)); });
    return () => { current = false; };
  }, [turn, head, tick]);
  return { folder: found?.folder ?? "", list: found?.repositories ?? null, problem, again: () => setTurn((n) => n + 1) };
}

function AddARepository({ folder, again }: { folder: string; again: () => void }) {
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState("");
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const add = async (what: "make" | "fetch") => {
    setBusy(what);
    const added = await attempt(() => post<RepositoryInTheList>("/api/repositories", what === "make" ? { name: name.trim() } : { address: address.trim() }),
      (made) => what === "make" ? `The repository ${made.name} is made` : `The repository ${made.name} is fetched`);
    setBusy("");
    if (added) { setName(""); setAddress(""); again(); go("repository", added.id); }
  };
  const saveFolder = async () => {
    if (await attempt(() => post("/api/settings", { folder_for_repositories: newFolder }), "The folder for new repositories is changed")) { setNewFolder(null); again(); }
  };
  return (
    <Panel title="Add a repository">
      <div className="pad stack">
        <div className="add-repository">
          <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void add("make"); }}>
            <b>Make a new one</b>
            <span className="dim small-text">An empty Git repository with one first commit. Use it when agents build something new.</span>
            <div className="row tight"><input className="input mono grow" value={name} spellCheck={false} placeholder="tide-engine" aria-label="Name of the new repository" onChange={(e) => setName(e.target.value)} />
              <button type="submit" className="button button-primary" disabled={!name.trim() || !!busy}>{busy === "make" ? "Making" : "Make"}</button></div>
          </form>
          <form onSubmit={(e) => { e.preventDefault(); if (address.trim()) void add("fetch"); }}>
            <b>From a web address</b>
            <span className="dim small-text">The Demiurge fetches a public repository from an https address. It runs nothing from the repository.</span>
            <div className="row tight"><input className="input mono grow" value={address} spellCheck={false} placeholder="https://github.com/owner/name" aria-label="Web address of the repository" onChange={(e) => setAddress(e.target.value)} />
              <button type="submit" className="button button-primary" disabled={!address.trim() || !!busy}>{busy === "fetch" ? "Fetching" : "Fetch"}</button></div>
          </form>
          <div>
            <b>From a folder on this computer</b>
            <span className="dim small-text">A repository that you have already. It stays where it is.</span>
            <div><Button icon="folder" onClick={() => go("repository", "open")}>Find the folder</Button></div>
          </div>
        </div>
        <div className="dim small-text">
          {newFolder === null
            ? <>A repository that the Demiurge makes or fetches goes into <span className="mono">{shortPath(folder)}</span>. <button type="button" className="linkish" onClick={() => setNewFolder(folder)}>Change the folder</button></>
            : <form className="row tight" onSubmit={(e) => { e.preventDefault(); void saveFolder(); }}>
              <input className="input mono grow" value={newFolder} spellCheck={false} aria-label="Folder for new repositories" onChange={(e) => setNewFolder(e.target.value)} />
              <button type="submit" className="button" disabled={!newFolder.trim() || newFolder.trim() === folder}>Save</button><Button kind="ghost" onClick={() => setNewFolder(null)}>Cancel</Button></form>}
          {" "}To keep what an agent with no repository made, open that agent and select “Save as a repository” on its Diff tab. You can also say each of these to the Demiurge.
        </div>
      </div>
    </Panel>
  );
}

export function RepositoriesView() {
  const { folder, list, problem, again } = useRepositories();
  const forNewAgents = useStore((s) => s.repoPath);
  const use = async (path: string) => { await openRepo(path); };
  return (
    <div className="view">
      <div className="view-head">
        <h1>Repositories</h1>
        <span className="sub">Each agent works on a clone in its workcell, and its work comes back as a branch. One repository is the one that new agents start on. You can name a different one when you spawn.</span>
      </div>
      <div className="stack">
        {problem && <div className="note bad">{problem}</div>}
        {!list && !problem && <span className="working">Reading the repositories</span>}
        {list && list.length === 0 && <div className="panel"><Empty title="No repository">Add one below. An agent can also work with no repository: it starts in an empty folder.</Empty></div>}
        {list && list.length > 0 && (
          <div className="repositories">
            {list.map((one) => {
              const chosen = one.path === forNewAgents;
              return (
                <article key={one.id} className={`repository ${chosen ? "chosen" : ""} ${one.missing ? "missing" : ""}`}>
                  <div className="repository-head">
                    <Icon name="branch" size={14} />
                    <button type="button" className="linkish mono repository-name" disabled={one.missing} onClick={() => go("repository", one.id)} title="Open this repository: its branches and the agents on it">{one.name}</button>
                    {chosen && <span className="chip run" title="A new agent starts on this repository unless you name a different one.">new agents start here</span>}
                    <span className="grow" />
                    {!one.missing && !chosen && <Button small onClick={() => void use(one.path)} title="A new agent starts on this repository unless you name a different one.">Use for new agents</Button>}
                    {!one.missing && <Button small icon="plus" onClick={() => { void use(one.path).then(() => go("spawn")); }}>Spawn on it</Button>}
                    {one.agents.length === 0 && <Sure small icon="x" sure="Take it off the list" onConfirm={async () => { await attempt(() => post(`/api/repositories/${one.id}/take-off-the-list`), `${one.name} is off the list. Its files stay`); if (chosen) await openRepo(""); again(); }} title="Take this repository off the list. Its files stay where they are." />}
                  </div>
                  <div className="mono dim small-text" title={one.path}>{shortPath(one.path)} · {howItCame(one)}</div>
                  {one.missing ? <div className="note bad">This folder is gone, or it is no Git repository now.</div> : (
                    <div className="repository-facts">
                      <span>on <span className="mono">{one.branch || "no branch"}</span></span>
                      <span className="repository-subject">{one.head ? <><span className="mono dim">{one.head.commit.slice(0, 8)}</span> {one.head.subject} <span className="dim" title={dayAndClock(one.head.date)}>· {ago(one.head.date)}</span></> : <span className="dim">no commit yet</span>}</span>
                      {one.uncommitted > 0 && <span className="wait-text" title="The clones have only what is committed.">{one.uncommitted} uncommitted</span>}
                      {one.branches_from_agents > 0 && <span title="Branches that you landed from agents. The Demiurge merges nothing.">{one.branches_from_agents} {one.branches_from_agents === 1 ? "branch" : "branches"} from agents</span>}
                    </div>
                  )}
                  <div className="repository-agents">
                    {one.agents.length === 0 ? <span className="dim small-text">No agent works on it.</span>
                      : one.agents.map((agent) => <button key={agent.id} type="button" className="chip" style={{ cursor: "pointer" }} onClick={() => go("workcell", agent.id)}><span className="mono">{agent.name}</span> <StateMark state={agent.state} /></button>)}
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {list && <AddARepository folder={folder} again={again} />}
      </div>
    </div>
  );
}
