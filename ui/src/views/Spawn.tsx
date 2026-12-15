// Spawning workcells. The left side is what is asked for; the right side is what would exist, computed by the control
// plane before anything is created. Nothing here is a second source of policy: the plan is the server's answer.
import { useEffect, useMemo, useRef, useState } from "react";
import { get, post, type Recipe, type KindOfStore, type MemoryStore, type Signal, type SpawnPlan, type StoreAttachment, type ToolsOfAStore } from "../api.ts";
import { go, say, set, toast, useStore } from "../store.ts";
import { Button, Empty, Field, Icon, PROFILE_LABEL, Panel, Tags, shortPath } from "../bits.tsx";
import { GateSelect } from "./Workcell.tsx";
import { PlanView } from "./Plan.tsx";
import { AddAnApplication } from "./AddAnApplication.tsx";

interface Draft {
  useRepo: boolean; /** The paths of the other repositories that each workcell gets. */ moreRepos: string[]; count: number; each: boolean; goal: string; goals: string[];
  network: string; domains: string[]; placement: string; root: "default" | "yes" | "no";
  /** The names of the applications with a window that the new machine gets. */
  applications: string[];
  credentials: string[]; gates: Record<string, string>; model: string;
  /** "" for the standing rules, or who approves every request of these workcells that needs approval. */
  asked: string;
  /** The group to put them in; "" for none. */
  group: string;
  /** The credential the workcells push to their repository's origin with, nobody asked; "" for not at all. */
  openOrigin: string; openRepositories: { repository: string; credential?: string }[];
  minutes: string; tokens: string; start: boolean;
  /** Whether they may stand up workcells of their own: "" for what new workcells usually get, or no, in_its_workcell, beside_it, on_their_own_machines, both, all. */
  standUp: string; standUpAtMost: string;
  /** Memory stores that exist, to attach to each of these workcells. `store` is the id or the name of a store. */
  stores: StoreAttachment[];
  /** A memory store to make for these workcells, or null for none. It then shows on the Memory page. */
  newStore: { kind: KindOfStore; name: string; folder: string } | null;
  /** The persona of these agents: its id, or its name as a compiled signal gave it. "" for none. */
  persona: string;
  /** The skills that these agents get more than the skills that each new agent gets. */
  skills: string[];
  /** These agents are persistent agents: each stays when its work is done and waits for signals. */
  stays: boolean;
  /** The names that the user gave the agents. An empty name: the Demiurge makes one. */
  names: string[];
}
const EMPTY: Draft = {
  useRepo: true, moreRepos: [], count: 1, each: false, goal: "", goals: [], network: "public_web_via_proxy", domains: [], placement: "shared_machine", root: "default", applications: [],
  credentials: [], gates: {}, model: "", asked: "", group: "", openOrigin: "", openRepositories: [], minutes: "", tokens: "", start: true, standUp: "", standUpAtMost: "",
  stores: [], newStore: null, persona: "", skills: [], stays: false, names: [],
};

/** The memory stores of a compiled signal: the names of stores that exist, and one new store. */
function fromMemory(memory: any): Partial<Draft> {
  if (!memory || typeof memory !== "object") return {};
  const stores: StoreAttachment[] = (Array.isArray(memory.stores) ? memory.stores : []).map((entry: any) => {
    const given = typeof entry === "string" ? { store: entry } : entry ?? {};
    return { store: String(given.store ?? ""), tools: (given.tools ?? "read_and_write") as ToolsOfAStore, captures: given.captures !== false, injects: given.injects !== false };
  }).filter((entry: StoreAttachment) => entry.store);
  const fresh = memory.new_store && typeof memory.new_store === "object" ? memory.new_store : null;
  return { stores, newStore: fresh ? { kind: (fresh.kind ?? "associative") as KindOfStore, name: String(fresh.name ?? ""), folder: String(fresh.folder ?? "") } : null };
}
const sameStore = (given: string, store: MemoryStore) => given === store.id || given.trim().toLowerCase() === store.name.toLowerCase();
const newStoreIsReady = (fresh: Draft["newStore"]) => !!fresh && !!fresh.name.trim() && (fresh.kind !== "folder_of_markdown_files" || !!fresh.folder.trim());

/** What the form can show of a compiled "who decides": one answer for everything. Anything finer is kept as it came. */
function fromWhoDecides(table: Record<string, string> | undefined): Partial<Draft> {
  const entries = Object.entries(table ?? {});
  return entries.length === 1 && ["everything", "all", "*"].includes(entries[0][0]) ? { asked: entries[0][1] } : {};
}
function fromOpen(list: (string | { repository: string; credential?: string })[] | undefined): Partial<Draft> {
  const all = (list ?? []).map((entry) => (typeof entry === "string" ? { repository: entry } : entry));
  const origin = all.find((entry) => entry.repository === "origin");
  return { openOrigin: origin ? origin.credential ?? "github" : "", openRepositories: all.filter((entry) => entry !== origin) };
}

/** A spawn signal compiled by the console, laid out in the form so it can be changed before it is applied. */
function fromSignal(signal: Signal): Draft {
  const goals: string[] = Array.isArray(signal.goals) ? signal.goals.map(String) : [];
  const same = goals.length > 0 && goals.every((goal) => goal === goals[0]);
  const network = typeof signal.network === "string" ? signal.network : signal.network?.profile;
  return {
    ...EMPTY,
    moreRepos: Array.isArray(signal.more_repo_paths) ? signal.more_repo_paths.map(String) : [],
    count: Math.min(8, Math.max(1, goals.length || Number(signal.count) || 1)), each: goals.length > 1 && !same,
    goal: same ? goals[0] : String(signal.goal ?? goals[0] ?? ""), goals,
    network: network || EMPTY.network, domains: [...(signal.approved_domains ?? []), ...(signal.network?.approved_domains ?? [])],
    applications: Array.isArray(signal.applications) ? signal.applications.map(String) : [],
    placement: signal.placement || "shared_machine", root: signal.cells_have_root === true ? "yes" : signal.cells_have_root === false ? "no" : "default",
    credentials: signal.credentials ?? [], gates: { ...(signal.capabilities ?? {}) }, model: signal.model ?? "",
    ...fromWhoDecides(signal.who_decides), ...fromOpen(signal.open_repositories), group: typeof signal.group === "string" ? signal.group : "",
    minutes: signal.limits?.max_minutes ? String(signal.limits.max_minutes) : "",
    tokens: signal.limits?.max_tokens !== undefined ? String(signal.limits.max_tokens) : "", start: signal.start !== false,
    standUp: typeof signal.may_stand_up_workcells === "string" ? signal.may_stand_up_workcells : "",
    standUpAtMost: signal.limits?.max_workcells_stood_up ? String(signal.limits.max_workcells_stood_up) : "",
    ...fromMemory(signal.memory),
    persona: typeof signal.persona === "string" && signal.persona !== "none" ? signal.persona : "",
    skills: Array.isArray(signal.skills) ? signal.skills.map(String) : [],
    stays: signal.stays === true || String(signal.stays).toLowerCase() === "true", names: Array.isArray(signal.names) ? signal.names.map(String) : [],
  };
}

function requestOf(draft: Draft, repoPath: string, existing: boolean, forPlan: boolean) {
  const fill = (goal: string) => goal.trim() || (forPlan ? "(no goal yet)" : "");
  const limits: Record<string, number> = {};
  if (Number(draft.minutes) > 0) limits.max_minutes = Math.round(Number(draft.minutes));
  if (draft.tokens.trim() !== "" && Number(draft.tokens) >= 0) limits.max_tokens = Math.round(Number(draft.tokens));
  if (Number(draft.standUpAtMost) > 0 && draft.standUp !== "no") limits.max_workcells_stood_up = Math.round(Number(draft.standUpAtMost));
  // While the name of a new store is not written, the plan is made without the store.
  const fresh = draft.newStore && (!forPlan || newStoreIsReady(draft.newStore)) ? draft.newStore : null;
  const memory = {
    ...(draft.stores.length ? { stores: draft.stores } : {}),
    ...(fresh ? { new_store: { kind: fresh.kind, name: fresh.name.trim(), ...(fresh.kind === "folder_of_markdown_files" ? { folder: fresh.folder.trim() } : {}) } } : {}),
  };
  const moreRepos = [...new Set(draft.moreRepos.map((path) => path.trim()).filter(Boolean))];
  return {
    repo_path: draft.useRepo && repoPath ? repoPath : undefined,
    more_repo_paths: moreRepos.length ? moreRepos : undefined,
    ...(draft.count > 1 && draft.each
      ? { goals: Array.from({ length: draft.count }, (_, n) => fill(draft.goals[n] ?? "")) }
      : { goal: fill(draft.goal), count: draft.count }),
    placement: draft.placement,
    ...(!existing && draft.applications.length ? { applications: draft.applications } : {}),
    ...(existing ? {} : { network: draft.network, approved_domains: draft.network === "approved_domains" ? draft.domains : undefined }),
    cells_have_root: existing || draft.root === "default" ? undefined : draft.root === "yes",
    credentials: draft.credentials,
    capabilities: Object.keys(draft.gates).length ? draft.gates : undefined,
    who_decides: draft.asked ? { everything: draft.asked } : undefined,
    group: draft.group.trim() || undefined,
    open_repositories: draft.openOrigin || draft.openRepositories.length
      ? [...(draft.openOrigin && draft.useRepo && repoPath ? [{ repository: "origin", credential: draft.openOrigin }] : []), ...draft.openRepositories] : undefined,
    model: draft.model || undefined,
    may_stand_up_workcells: draft.standUp || undefined,
    memory: Object.keys(memory).length ? memory : undefined,
    persona: draft.persona || undefined,
    skills: draft.skills.length ? draft.skills : undefined,
    limits: Object.keys(limits).length ? limits : undefined,
    stays: draft.stays || undefined,
    names: draft.stays && draft.names.slice(0, draft.count).some((name) => name.trim()) ? Array.from({ length: draft.count }, (_, n) => (draft.names[n] ?? "").trim()) : undefined,
    start: draft.start,
  };
}

export function SpawnView() {
  const snapshot = useStore((s) => s.snapshot);
  const repo = useStore((s) => s.repo);
  const repoPath = useStore((s) => s.repoPath);
  const handed = useStore((s) => s.spawnDraft);
  const [draft, setDraft] = useState<Draft>(() => (handed ? fromSignal(handed) : EMPTY));
  const [plan, setPlan] = useState<SpawnPlan | null>(null);
  const [baseline, setBaseline] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const asked = useRef(0);
  const change = (part: Partial<Draft>) => setDraft((now) => ({ ...now, ...part }));
  // What the standing settings give a new workcell, for the first choice in "Workcells of its own".
  const usual = snapshot?.new_workcell_capabilities ?? {};
  const usuallySeparate = usual["workcell.stand_up_beside_me"] && usual["workcell.stand_up_on_its_own_machine"] ? "on the same machine or on machines of their own" : usual["workcell.stand_up_beside_me"] ? "on the same machine" : usual["workcell.stand_up_on_its_own_machine"] ? "on machines of their own" : "";
  const usuallyStandsUp = usual["workcell.start_helper"] ? `allowed, helpers in its workcell${usuallySeparate ? `, and agents with workcells of their own ${usuallySeparate}` : ""}`
    : usual["workcell.stand_up_beside_me"] && usual["workcell.stand_up_on_its_own_machine"] ? "allowed, agents with workcells of their own on the same machine or on machines of their own" : usuallySeparate ? `allowed, agents with workcells of their own ${usuallySeparate}` : "";
  const standsUp = draft.standUp ? draft.standUp !== "no" : !!usuallyStandsUp;

  // A draft handed over by the console is taken once.
  useEffect(() => { if (handed) { const taken = fromSignal(handed); setDraft(taken); if (taken.stores.length || taken.newStore) setMemoryOpen(true); set({ spawnDraft: null }); } }, [handed]);

  const machines = snapshot?.machines.filter((m) => m.state === "running" && !m.extension_id) ?? [];
  const existing = machines.find((m) => m.id === draft.placement);
  // The applications that a new machine can get, and the box for one that has no recipe.
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [another, setAnother] = useState("");
  useEffect(() => { void get<{ applications: Recipe[] }>("/api/applications").then((answer) => setRecipes(answer.applications)).catch(() => {}); }, [snapshot?.cells.length]);
  const installAnother = async () => {
    const name = another.trim();
    if (!name) return;
    try {
      const made = await post<{ machine: string; agent: string }>("/api/applications/install", { name });
      setAnother("");
      toast("ok", `The setup agent ${made.agent} installs ${name}. It asks you before the recipe is kept.`);
    } catch (error) { toast("bad", error instanceof Error ? error.message : String(error)); }
  };
  const planRequest = useMemo(() => requestOf(draft, repoPath, !!existing, true), [draft, repoPath, existing]);
  const key = JSON.stringify(planRequest);
  useEffect(() => {
    const mine = ++asked.current;
    const timer = window.setTimeout(async () => {
      try {
        const answer = await post<SpawnPlan>("/api/spawn/plan", planRequest);
        if (mine === asked.current) { setPlan(answer); setProblem(""); }
      } catch (error) { if (mine === asked.current) setProblem(say(error)); }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // The gates a new workcell gets when nothing is changed, read from a plan with no changes.
  useEffect(() => {
    void post<SpawnPlan>("/api/spawn/plan", { goal: "(no goal yet)" }).then((answer) => {
      const gates: Record<string, string> = {};
      const map = answer.capability_map;
      for (const entry of [...map.allowed, ...map.gated, ...map.denied]) if (entry.source === "capability") gates[entry.label] = entry.detail.startsWith("Not granted") ? "denied" : entry.gate;
      setBaseline(gates);
    }).catch(() => {});
  }, [snapshot?.capabilities.length]);

  if (!snapshot) return <div className="view" />;
  const goalsReady = draft.count > 1 && draft.each ? Array.from({ length: draft.count }, (_, n) => draft.goals[n] ?? "").every((goal) => goal.trim()) : !!draft.goal.trim();
  const otherStores = snapshot.memory_stores.stores.filter((store) => store.kind !== "notes");
  const kindsForNew = snapshot.memory_stores.kinds.filter((kind) => kind.kind !== "notes");
  const personas = snapshot.library?.personas ?? [], skills = snapshot.library?.skills ?? [], skillsForNew = snapshot.library?.skills_for_new_agents ?? [];
  // A compiled signal can name a persona or a skill by its name. The form shows it by its id.
  const same = (given: string, one: { id: string; name: string }) => given === one.id || given.trim().toLowerCase() === one.name.toLowerCase();
  const persona = personas.find((one) => same(draft.persona, one));
  const chosen = draft.stores.length + (draft.newStore ? 1 : 0);
  const storeReady = !draft.newStore || newStoreIsReady(draft.newStore);
  const setStore = (store: MemoryStore, part: Partial<StoreAttachment> | null) => {
    const others = draft.stores.filter((a) => !sameStore(a.store, store));
    const now = draft.stores.find((a) => sameStore(a.store, store)) ?? { store: store.id, tools: "read_and_write" as ToolsOfAStore, captures: store.can_capture, injects: store.can_inject };
    change({ stores: part ? [...others, { ...now, store: store.id, ...part }] : others });
  };
  const setGate = (name: string, gate: string) => {
    const gates = { ...draft.gates };
    if (gate === (baseline[name] ?? "denied")) delete gates[name]; else gates[name] = gate;
    change({ gates });
  };
  const spawn = async () => {
    setBusy(true);
    try {
      const made = await post<{ cells: { id: string; name: string }[] }>("/api/spawn", requestOf(draft, repoPath, !!existing, false));
      toast("ok", `The Demiurge made ${made.cells.map((c) => c.name).join(", ")}`);
      go("workcells");
    } catch (error) { setProblem(say(error)); }
    setBusy(false);
  };

  return (
    <div className="view">
      <div className="view-head">
        <h1>Spawn</h1>
        <span className="sub">The left side shows what you ask for. The right side shows what the Demiurge will make. The Demiurge makes nothing until you push the button.</span>
      </div>
      <div className="spawn">
        <div className="spawn-form stack">
          <Panel title="Work">
            <div className="pad stack">
              <div className="spawn-repo">
                <Icon name="branch" size={14} />
                {repo ? <span><b className="mono">{repo.name}</b> <span className="mono dim">{shortPath(repo.path)}</span> <span className="dim">on {repo.branch}</span></span>
                  : <span className="dim">No repository is selected. The workcells start with an empty home directory.</span>}
                <span className="grow" />
                <button type="button" className="linkish" onClick={() => go("repository")}>{repo ? "a different one" : "select one"}</button>
              </div>
              {repo && <label className="check"><input type="checkbox" checked={draft.useRepo} onChange={(e) => change({ useRepo: e.target.checked })} />Give each workcell its own clone of it, on its own branch</label>}
              {repo && repo.uncommitted > 0 && draft.useRepo && <div className="note warn">{repo.uncommitted} uncommitted change{repo.uncommitted === 1 ? "" : "s"} in your copy will not be in the clones. If the agents need them, commit them first.</div>}
              <div className="field">
                {draft.moreRepos.length > 0 && <span className="field-label">More repositories</span>}
                {draft.moreRepos.map((path, n) => (
                  <div key={n} className="row tight">
                    <input className="input mono grow" list="repositories-to-add" value={path} placeholder="/path/to/a/git/repository" spellCheck={false} aria-label={`Path of repository ${n + 2}`}
                      onChange={(e) => change({ moreRepos: draft.moreRepos.map((had, i) => (i === n ? e.target.value : had)) })} />
                    <Button small icon="x" title="Take this repository away" onClick={() => change({ moreRepos: draft.moreRepos.filter((_, i) => i !== n) })} />
                  </div>
                ))}
                <datalist id="repositories-to-add">{(snapshot.settings.recent_repos ?? []).filter((path) => path !== repoPath && !draft.moreRepos.includes(path)).map((path) => <option key={path} value={path} />)}</datalist>
                <div><Button small icon="plus" onClick={() => change({ moreRepos: [...draft.moreRepos, ""] })}>Add a repository</Button></div>
                {draft.moreRepos.length > 0 && <span className="field-hint">Each workcell gets a clone of each repository, in a folder of its own and on a branch of its own. Write the path of the repository on this computer.{!(draft.useRepo && repoPath) ? " The first path is the repository that the workcell starts in." : ""}</span>}
              </div>
              <div className="field">
                <span className="field-label">Kind of agent</span>
                <label className="check"><input type="radio" name="kind-of-agent" checked={!draft.stays} onChange={() => change({ stays: false })} />A task: the agent stops when the work is done</label>
                <label className="check"><input type="radio" name="kind-of-agent" checked={draft.stays} onChange={() => change({ stays: true })} />A persistent agent: it stays and waits for signals</label>
                {draft.stays && <span className="field-hint">A persistent agent rests when its work is done. A message, a post on a channel or a time signal starts it again. The limits of minutes and tokens are for one piece of work.</span>}
              </div>
              <Field label="How many agents" hint="Each agent gets a workcell of its own: a clone and a boundary.">
                <div className="segmented">{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <button key={n} type="button" className={draft.count === n ? "on" : ""} onClick={() => change({ count: n })}>{n}</button>)}</div>
              </Field>
              {draft.count > 1 && (
                <div className="segmented">
                  <button type="button" className={draft.each ? "" : "on"} onClick={() => change({ each: false })}>One goal, {draft.count} attempts</button>
                  <button type="button" className={draft.each ? "on" : ""} onClick={() => change({ each: true, goals: Array.from({ length: draft.count }, (_, n) => draft.goals[n] ?? (n === 0 ? draft.goal : "")) })}>A goal each</button>
                </div>
              )}
              {draft.count > 1 && draft.each
                ? Array.from({ length: draft.count }, (_, n) => (
                  <Field key={n} label={draft.stays ? `What agent ${n + 1} is there for` : `Goal of agent ${n + 1}`}>
                    <textarea value={draft.goals[n] ?? ""} rows={2} onChange={(e) => { const goals = Array.from({ length: draft.count }, (_, i) => draft.goals[i] ?? ""); goals[n] = e.target.value; change({ goals }); }} />
                  </Field>
                ))
                : draft.stays
                  ? <Field label="What it is there for" hint="The agent gets this text as it is. Write what the agent looks after, what it does when a signal comes, and when it must tell you."><textarea value={draft.goal} rows={4} placeholder="Look after the tests of this repository. When a test fails, find the cause and tell me." onChange={(e) => change({ goal: e.target.value })} /></Field>
                  : <Field label="Goal" hint="The agent gets this text as it is. Write what the completed work is and how to make sure that it is complete."><textarea value={draft.goal} rows={4} placeholder="Fix the test that fails in tests/. Then tell me what was wrong." onChange={(e) => change({ goal: e.target.value })} /></Field>}
              {draft.stays && (
                <Field label={draft.count === 1 ? "Name" : "Names"} hint="A name of one or two words that says who the agent is. If you write no name, the Demiurge makes one.">
                  {Array.from({ length: draft.count }, (_, n) => (
                    <input key={n} className="mono" value={draft.names[n] ?? ""} placeholder={n === 0 ? "watchman" : `agent ${n + 1}`} aria-label={`Name of agent ${n + 1}`}
                      onChange={(e) => { const names = Array.from({ length: draft.count }, (_, i) => draft.names[i] ?? ""); names[n] = e.target.value; change({ names }); }} />
                  ))}
                </Field>
              )}
            </div>
          </Panel>

          <Panel title="Persona and skills">
            <div className="pad stack">
              {personas.length === 0 && skills.length === 0 && !draft.persona && draft.skills.length === 0
                ? <div className="dim">The library has no persona and no skill. Make them on the <button type="button" className="linkish" onClick={() => go("personas")}>Personas page</button> and on the <button type="button" className="linkish" onClick={() => go("extensions", "skills")}>Skills tab of Extensions</button>.</div>
                : <>
                    <Field label="Persona" hint={persona?.description || (draft.persona ? undefined : "A persona is who an agent is. Its text goes into the system prompt.")}>
                      <select value={persona?.id ?? draft.persona} onChange={(e) => change({ persona: e.target.value })}>
                        <option value="">None</option>
                        {personas.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
                        {draft.persona && !persona && <option value={draft.persona}>{draft.persona} (not in the library)</option>}
                      </select>
                    </Field>
                    {skills.length > 0 && (
                      <div className="field">
                        <span className="field-label">Skills</span>
                        {skills.map((skill) => {
                          const always = skillsForNew.includes(skill.id);
                          return (
                            <label key={skill.id} className="check" style={{ alignItems: "baseline", height: "auto", padding: "3px 0" }}>
                              <input type="checkbox" disabled={always} checked={always || draft.skills.some((given) => same(given, skill))}
                                onChange={(e) => change({ skills: [...draft.skills.filter((given) => !same(given, skill)), ...(e.target.checked ? [skill.id] : [])] })} />
                              <span style={{ minWidth: 0 }}><span className="mono">{skill.id}</span>{always && <span className="faint small-text"> · each new agent gets it</span>}<span className="dim small-text" style={{ display: "block" }}>{skill.description}</span></span>
                            </label>
                          );
                        })}
                        <span className="field-hint">A skill is instructions and files that the agent reads in its workcell. It gives no new way out.</span>
                      </div>
                    )}
                  </>}
            </div>
          </Panel>

          <Panel title="Boundary">
            <div className="pad stack">
              <Field label="Machine" hint={existing ? "The workcells join that machine and get its network as it is." : draft.placement === "machine_each" ? "Each workcell is alone in its own machine, apart from the others." : draft.count > 1 ? "They share one container as separate Unix users. That shows which agent did what, but it does not keep the workcells apart." : undefined}>
                <select value={draft.placement} onChange={(e) => change({ placement: e.target.value })}>
                  <option value="shared_machine">{draft.count > 1 ? "One new machine, shared" : "A new machine"}</option>
                  {draft.count > 1 && <option value="machine_each">A new machine each</option>}
                  {machines.map((machine) => <option key={machine.id} value={machine.id}>Running machine {machine.name} ({PROFILE_LABEL[machine.network.profile] ?? machine.network.profile})</option>)}
                </select>
              </Field>
              {existing
                ? <Field label="Applications"><span className="dim">{!existing.applications ? "This machine has no desktop." : existing.applications.length ? `This machine has ${existing.applications.join(", ")}.` : "This machine has a desktop, with no application installed."}</span><AddAnApplication machine={existing} cells={snapshot?.cells ?? []} /></Field>
                : <div className="field">
                    <span className="field-label">Applications</span>
                    {recipes.map((recipe) => (
                      <label key={recipe.name} className="check" style={{ alignItems: "baseline", height: "auto", padding: "3px 0" }}>
                        <input type="checkbox" checked={draft.applications.includes(recipe.name)}
                          onChange={(e) => change({ applications: e.target.checked ? [...draft.applications, recipe.name] : draft.applications.filter((name) => name !== recipe.name) })} />
                        <span style={{ minWidth: 0 }}><span>{recipe.title}</span><span className="field-hint" style={{ display: "block" }}>{recipe.about}</span></span>
                      </label>
                    ))}
                    <form className="row tight" style={{ marginTop: 6 }} onSubmit={(e) => { e.preventDefault(); void installAnother(); }}>
                      <input className="input small grow" placeholder="Another application: its name" value={another} onChange={(e) => setAnother(e.target.value)} />
                      <button type="submit" className="button small" disabled={!another.trim()} title="A setup agent gets a machine of its own, installs the application and writes a recipe. You read its install script before the recipe is kept.">Install it</button>
                    </form>
                    <span className="field-hint">Applications with a window, for the new machine. The Demiurge installs them, and the first time takes some minutes. For an application that is not in the list, a setup agent finds out how to install it.</span>
                  </div>}
              {!existing && (
                <Field label="Network profile" hint={snapshot.vocabulary.network_profiles[draft.network]}>
                  <select value={draft.network} onChange={(e) => change({ network: e.target.value })}>
                    {Object.keys(snapshot.vocabulary.network_profiles).map((profile) => <option key={profile} value={profile}>{PROFILE_LABEL[profile] ?? profile}</option>)}
                  </select>
                </Field>
              )}
              {!existing && draft.network === "approved_domains" && (
                <Field label="Approved domains" hint="A domain includes its subdomains."><Tags values={draft.domains} onChange={(domains) => change({ domains })} placeholder="docs.python.org" /></Field>
              )}
              {!existing && (
                <Field label="Root inside the machine">
                  <select value={draft.root} onChange={(e) => change({ root: e.target.value as Draft["root"] })}>
                    <option value="default">Only when a workcell is alone on its machine</option>
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </select>
                </Field>
              )}
              <Field label="When a request needs approval" hint={draft.asked === "nobody" ? "Each request that usually needs approval goes through, and the timeline records it. The Demiurge refuses what is set to “never”, as before. The network profile above applies as before." : draft.asked ? "It answers by your instructions. It sends to you what it cannot decide." : "The rules for all agents in Demiurge settings apply."}>
                <select value={draft.asked} onChange={(e) => change({ asked: e.target.value })}>
                  <option value="">The standing rules</option>
                  <option value="me">Ask me about all of it</option>
                  {snapshot.deciding_agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} decides all of it</option>)}
                  <option value="nobody">Nobody is asked</option>
                </select>
              </Field>
              <Field label="Group" hint={draft.group.trim() ? "They obey the rules of this group for who decides. They start with the gates of the group. The agents that they start join the group too." : "A group is a name for many agents. You can give a rule or a signal to all of them at one time."}>
                <input className="mono" list="groups-to-spawn-into" value={draft.group} placeholder="none" onChange={(e) => change({ group: e.target.value })} />
                <datalist id="groups-to-spawn-into">{(snapshot.groups ?? []).map((one) => <option key={one.name} value={one.name} />)}</datalist>
              </Field>
              {repo && draft.useRepo && repo.remotes.length > 0 && snapshot.credentials.length > 0 && (
                <Field label="Its repository" hint={draft.openOrigin ? "Pushes, pull requests and other changes in the origin of the repository go through, and nobody is asked. The timeline records them. The token sets the limit of what they can change." : "A push with a credential obeys the write gate of that credential."}>
                  <select value={draft.openOrigin} onChange={(e) => change({ openOrigin: e.target.value })}>
                    <option value="">Writes to it go through the usual gates</option>
                    {snapshot.credentials.map((credential) => <option key={credential.name} value={credential.name}>They write to it as {credential.name}, and nobody is asked</option>)}
                  </select>
                </Field>
              )}
              {draft.openRepositories.length > 0 && <div className="dim small-text">Also open: <span className="mono">{draft.openRepositories.map((entry) => entry.repository).join(", ")}</span> <button type="button" className="linkish" onClick={() => change({ openRepositories: [] })}>remove them</button></div>}
              <div className="field">
                <span className="field-label">Credentials</span>
                {snapshot.credentials.length === 0
                  ? <span className="dim">No credential is stored. Store credentials in <button type="button" className="linkish" onClick={() => go("broker")}>Demiurge settings</button>. A workcell does not see the secret.</span>
                  : snapshot.credentials.map((credential) => (
                    <label key={credential.name} className="check">
                      <input type="checkbox" checked={draft.credentials.includes(credential.name)}
                        onChange={(e) => change({ credentials: e.target.checked ? [...draft.credentials, credential.name] : draft.credentials.filter((name) => name !== credential.name) })} />
                      <span className="mono">{credential.name}</span><span className="dim">{credential.hosts.join(", ")}</span>
                    </label>
                  ))}
              </div>
            </div>
          </Panel>

          <Panel title="Memory stores" aside={<button type="button" className="linkish" onClick={() => setMemoryOpen(!memoryOpen)}>{memoryOpen ? "fold" : chosen ? `${chosen} selected` : "select or make one"}</button>}>
            {!memoryOpen && <div className="pad dim">{chosen
              ? <>{[...draft.stores.map((a) => otherStores.find((store) => sameStore(a.store, store))?.name ?? a.store), ...(draft.newStore ? [`${draft.newStore.name.trim() || "a new store"} (new)`] : [])].join(", ")}</>
              : "The agents get the notes of the repository and your notes. A memory store is optional."}</div>}
            {memoryOpen && (
              <div className="pad stack">
                {otherStores.map((store) => {
                  const now = draft.stores.find((a) => sameStore(a.store, store));
                  return (
                    <div key={store.id}>
                      <label className="check">
                        <input type="checkbox" checked={!!now} onChange={(e) => setStore(store, e.target.checked ? {} : null)} />
                        <span>{store.name} <span className="dim small-text">{store.kind_name}{store.holds ? ` · ${store.holds}` : ""}</span></span>
                      </label>
                      {now && (
                        <div className="row tight" style={{ flexWrap: "wrap", margin: "6px 0 2px 24px" }}>
                          <select className="input small" value={now.tools} aria-label={`tools of ${store.name}`} onChange={(e) => setStore(store, { tools: e.target.value as ToolsOfAStore })}>
                            <option value="none">No tools</option><option value="read">Tools that read</option><option value="read_and_write">Tools that read and write</option>
                          </select>
                          {store.can_capture && <label className="check"><input type="checkbox" checked={now.captures} onChange={(e) => setStore(store, { captures: e.target.checked })} />Keep their work in it</label>}
                          {store.can_inject && <label className="check"><input type="checkbox" checked={now.injects} onChange={(e) => setStore(store, { injects: e.target.checked })} />Give them related lines</label>}
                        </div>
                      )}
                    </div>
                  );
                })}
                <label className="check">
                  <input type="checkbox" checked={!!draft.newStore} onChange={(e) => change({ newStore: e.target.checked ? { kind: kindsForNew.find((kind) => kind.available)?.kind ?? "associative", name: "", folder: "" } : null })} />
                  <span>Make a new memory store for {draft.count === 1 ? "this agent" : `these ${draft.count} agents`}</span>
                </label>
                {draft.newStore && (
                  <div className="form-grid">
                    <Field label="Name of the new store">
                      <input value={draft.newStore.name} placeholder="Tide research" onChange={(e) => change({ newStore: { ...draft.newStore!, name: e.target.value } })} />
                    </Field>
                    <Field label="Kind" hint={kindsForNew.find((kind) => kind.kind === draft.newStore!.kind)?.in_words}>
                      <select value={draft.newStore.kind} onChange={(e) => change({ newStore: { ...draft.newStore!, kind: e.target.value as KindOfStore } })}>
                        {kindsForNew.map((kind) => <option key={kind.kind} value={kind.kind} disabled={!kind.available}>{kind.name}{kind.available ? "" : " (not available on this computer)"}</option>)}
                      </select>
                    </Field>
                    {draft.newStore.kind === "folder_of_markdown_files" && (
                      <Field label="Folder on this computer" wide>
                        <input className="mono" value={draft.newStore.folder} placeholder="/home/you/Notes" onChange={(e) => change({ newStore: { ...draft.newStore!, folder: e.target.value } })} />
                      </Field>
                    )}
                  </div>
                )}
                <div className="dim small-text">Each store here is also on the <button type="button" className="linkish" onClick={() => go("memory")}>Memory page</button>. There you look at what it holds, search it, and attach it to other agents.</div>
              </div>
            )}
          </Panel>

          <Panel title="Capability gates" aside={<button type="button" className="linkish" onClick={() => setMore(!more)}>{more ? "fold" : Object.keys(draft.gates).length ? `${Object.keys(draft.gates).length} changed · show` : "change"}</button>}>
            {!more && <div className="pad dim">New workcells get the usual gates. {Object.keys(draft.gates).length > 0 && <span className="mono">{Object.entries(draft.gates).map(([name, gate]) => `${name}: ${gate}`).join(" · ")}</span>}</div>}
            {more && (
              <table className="table compact"><tbody>
                {snapshot.capabilities.map((capability) => {
                  const usual = baseline[capability.name] ?? "denied";
                  const value = draft.gates[capability.name] ?? usual;
                  return (
                    <tr key={capability.name}>
                      <td><span className="mono">{capability.name}</span><div className="dim small-text">{capability.description}</div></td>
                      <td className="right nowrap">{value !== usual && <span className="faint small-text">usually {usual} </span>}<GateSelect value={value} onChange={(gate) => setGate(capability.name, gate)} levels={snapshot.vocabulary.gate_levels} withDenied /></td>
                    </tr>
                  );
                })}
              </tbody></table>
            )}
          </Panel>

          <Panel title="Model and limits">
            <div className="pad form-grid">
              <Field label="Model" wide>
                <select value={draft.model} onChange={(e) => change({ model: e.target.value })}>
                  <option value="">local (the default)</option>
                  {snapshot.models.filter((model) => model.id !== "local").map((model) => <option key={model.id} value={model.id}>{model.id} · {model.model}</option>)}
                </select>
              </Field>
              <Field label="Minutes"><input className="mono" inputMode="numeric" value={draft.minutes} placeholder="no limit" onChange={(e) => change({ minutes: e.target.value })} /></Field>
              <Field label="Tokens" wide><input className="mono" inputMode="numeric" value={draft.tokens} placeholder={((limit) => (limit ? String(limit) : "no limit"))(snapshot.models.find((model) => model.id === (draft.model || "local"))?.tokens_when_no_limit_is_given)} onChange={(e) => change({ tokens: e.target.value })} /></Field>
              <Field label="Agents that it starts" wide={!standsUp} hint={standsUp
                ? "Each agent writes the goals of the agents that it starts, and reads only their summaries. Those agents get the same model and no more than their parent has. Thus all of them together can use many times these limits."
                : "An agent that can start agents can give parts of its work to them. That keeps its own context short."}>
                <select value={draft.standUp} onChange={(e) => change({ standUp: e.target.value })}>
                  <option value="">{usuallyStandsUp ? `As usual for new agents (${usuallyStandsUp})` : "Not allowed"}</option>
                  {usuallyStandsUp && <option value="no">Not allowed</option>}
                  <option value="in_its_workcell">Helpers in its workcell</option>
                  <option value="beside_it">Agents with workcells of their own on the same machine</option>
                  <option value="on_their_own_machines">Agents with workcells of their own on machines of their own</option>
                  <option value="both">Agents with workcells of their own on the same machine or on machines of their own</option>
                  <option value="all">Helpers, and agents with workcells of their own on the same machine or on machines of their own</option>
                </select>
              </Field>
              {standsUp && <Field label="At most, at one time"><input className="mono" inputMode="numeric" value={draft.standUpAtMost} placeholder="4" onChange={(e) => change({ standUpAtMost: e.target.value })} /></Field>}
              <label className="check field wide" style={{ flexDirection: "row" }}><input type="checkbox" checked={draft.start} onChange={(e) => change({ start: e.target.checked })} />Start them immediately</label>
            </div>
          </Panel>
        </div>

        <div className="spawn-plan stack">
          <div className="spawn-go">
            <div>
              <div className="eyebrow">What the Demiurge will make</div>
              <div className="dim">{plan ? `${plan.workcells.length} agent${plan.workcells.length === 1 ? "" : "s"}, ${plan.machines}` : "Waiting for the plan"}</div>
            </div>
            <span className="grow" />
            <Button kind="primary" icon="play" disabled={!plan || !!problem || !goalsReady || !storeReady || busy} onClick={spawn} title={!goalsReady ? "Each agent must have a goal" : !storeReady ? "The new memory store must have a name" : ""}>
              {busy ? "Making the agents" : `${draft.start ? "Make and start" : "Make"} ${draft.count} agent${draft.count === 1 ? "" : "s"}`}
            </Button>
          </div>
          {problem && <div className="note bad">{problem}</div>}
          {!goalsReady && <div className="note">The plan below does not depend on the goal. To spawn, write the goal first.</div>}
          {plan ? <PlanView plan={plan} /> : !problem && <div className="panel"><Empty title="The Demiurge makes the plan" /></div>}
        </div>
      </div>
    </div>
  );
}
