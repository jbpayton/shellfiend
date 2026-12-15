// Spawning: from "this repository, these goals, this much reach" to running workcells. The same request can be
// planned first: the plan is the capability map and the posture the workcells would have, computed by the same
// code that computes them for running workcells, so what the user approves is what they get.
import { recipesFor, type Recipe } from "./applications_installed_on_a_machine.ts";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { basename, resolve } from "node:path";
import { emit, get, put } from "./store.ts";
import { anAgentWorksOn } from "./the_repositories_of_the_user.ts";
import { aboutPicturesFromTheUser, picturesFromTheUser, putPicturesInTheWorkcell } from "./pictures_from_the_user.ts";
import { cells, credentials, machines, models, tokenLimitWhenNoneIsGiven, DEFAULT_MAX_WORKCELLS_STOOD_UP } from "./registry.ts";
import { allCapabilities, capability, setGateIn, withThoseOfEachAgent } from "./broker.ts";
import { capabilityMap, posture, PROFILE_TEXT } from "./policy.ts";
import { FOR_A_PERSISTENT_AGENT, createCell, createMachine, defaultCapabilities, defaultNetwork, httpsRemote, withWhatStandingUpNeeds, START_A_HELPER, STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE, FOR_WORKING_WITH_STOOD_UP_WORKCELLS } from "./machines.ts";
import { checkWho, groupName, keyInWords, keysFor, rulesOfGroup } from "./deciders.ts";
import { findPersona, findSkill, skillsForNewAgents } from "./the_library_of_personas_and_skills.ts";
import { checkScope, defaultMemory } from "./memory.ts";
import { attachmentOfNewStore, checkAttachments, checkNewStore, createMemoryStore, findStore, withToolsOfStores, KINDS_OF_STORE } from "./memory_stores.ts";
import { canANewAgentHaveAStoreOfItsOwn } from "./the_models_of_a_memory_store.ts";
import { memoryStores } from "./registry.ts";
import { isRunning, startAgent } from "./agent/loop.ts";
import { GATE_LEVELS, type Cell, type GateLevel, type Machine, type MemoryStoreAttachment, type NetworkProfile, type NetworkShape } from "./types.ts";

const run = promisify(execFile);

export function publicCell(cell: Cell) {
  const { proxy_token: _token, ...rest } = cell;
  const machine = machines.get(cell.machine_id);
  const stands = machine ? posture(machine, cell) : null;
  return {
    ...rest, agent_running: isRunning(cell.id), posture_level: stands ? stands.level : "contained",
    // Which of the three legs are present, so a card can draw the same mark as the boundary view.
    posture_legs: { private_data: !!stands?.private_data.present, untrusted_input: !!stands?.untrusted_input.present, ways_out: !!stands?.ways_out.present },
  };
}

// ---- repositories on this computer -------------------------------------------------------------------------------------

async function git(path: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", path, ...args], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

export async function repoInfo(path: string) {
  const root = path ? await git(resolve(path), ["rev-parse", "--show-toplevel"]).catch(() => "") : "";
  if (!root) throw new Error(`${path || "(no path)"} is not inside a git repository`);
  const [branch, head, status, remotes, branches] = await Promise.all([
    git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => ""), git(root, ["log", "-1", "--format=%H%x09%s%x09%cI"]).catch(() => ""),
    git(root, ["status", "--porcelain"]).catch(() => ""), git(root, ["remote", "-v"]).catch(() => ""),
    git(root, ["for-each-ref", "--sort=-committerdate", "--count=60", "--format=%(refname:short)%09%(objectname)%09%(subject)%09%(committerdate:iso-strict)", "refs/heads"]).catch(() => ""),
  ]);
  const [commit = "", subject = "", date = ""] = head.split("\t");
  return {
    path: root, name: basename(root), branch, head: { commit, subject, date },
    uncommitted: status ? status.split("\n").length : 0,
    remotes: [...new Set(remotes.split("\n").filter(Boolean).map((line) => line.split(/\s+/).slice(0, 2).join(" ").replace(/\/\/[^@/]+@/, "//")))],
    branches: branches.split("\n").filter(Boolean).map((line) => { const [name, id, about, when] = line.split("\t"); return { name, commit: id, subject: about, date: when, from_workcell: name.startsWith("shellfiend/") }; }),
    cells: cells.all().filter((c) => c.workspace?.repo_path === root || c.more_workspaces?.some((more) => more.repo_path === root)).map((c) => c.id),
  };
}

// ---- the request ---------------------------------------------------------------------------------------------------------

export interface SpawnRequest {
  repo_path?: string;
  /** More repositories for the same workcell. */
  more_repo_paths?: string[];
  /** One goal for `count` workcells (several attempts at the same thing), or one goal per workcell. */
  goal?: string; count?: number; goals?: string[];
  names?: string[]; model?: string;
  /** The ids of pictures that the user gave for this work. They go into each workcell. */
  pictures?: string[];
  /** "shared_machine": one new machine for all of them. "machine_each": a machine per workcell. Or the id of a running machine. */
  placement?: string;
  /** Applications with a window for the new machines: the names of recipes. With a machine that runs, it must have them. */
  applications?: string[];
  network?: NetworkProfile | Partial<NetworkShape>;
  approved_domains?: string[];
  cells_have_root?: boolean;
  credentials?: string[];
  /** Changes to the default gates; "denied" takes a capability away. */
  capabilities?: Record<string, GateLevel | "denied">;
  /** Who approves these workcells' requests, where that differs from the standing settings: a plain word or a key, to "me", "nobody" or a deciding agent. */
  who_decides?: Record<string, string>;
  /** A group to put these workcells in. They start with the gates the group says and follow its rules on who decides. */
  group?: string;
  /** The persona of the agents: its id or name in the library. */
  persona?: string;
  /** Persistent agents: they rest when their work is done, and the next signal starts them again. */
  stays?: boolean;
  /** For one persistent agent: false when it must not get a memory store of its own. Left out, it gets one when the engine for such stores is installed. */
  own_memory?: boolean;
  /** Skills in the library to attach to the agents, with the skills that each new agent starts with. */
  skills?: string[];
  /** Repositories the workcells may push to and change with nobody asked: "owner/name", or "origin" for the remote of `repo_path`. The credential is "github" unless said. */
  open_repositories?: (string | { repository: string; credential?: string })[];
  /** Memory scopes, where they differ from the default (the repository's notes, and the user's to read). */
  memory?: {
    reads?: string[]; writes?: string[];
    /** "read": these workcells read every memory store, also the stores that are made later. */
    all_stores?: string | boolean;
    /** Memory stores to attach to each of these workcells: the name or the id of a store, or that with what the workcells get from it. */
    stores?: (string | { store: string; tools?: string; captures?: boolean; injects?: boolean })[];
    /** A new memory store to make for these workcells. It is made one time and attached to each of them. `kind` is associative unless said. */
    new_store?: { kind?: string; name: string; folder?: string; tools?: string; captures?: boolean; injects?: boolean };
  };
  limits?: Partial<Cell["limits"]>; machine_limits?: Partial<Machine["limits"]>;
  /** Whether these workcells may stand up workcells of their own, and where: "beside_it", "on_their_own_machines" or "both". Left out, the standing settings say (which say no unless the user changed them). */
  may_stand_up_workcells?: string;
  start?: boolean;
}

interface Settled {
  goals: string[]; names: (string | undefined)[]; repo: string | undefined; more_repos: string[]; model: string; placement: string; existing: Machine | undefined; applications: Recipe[];
  network: NetworkShape; cells_have_root: boolean; credentials: string[]; capabilities: Record<string, GateLevel>;
  persona: string | null; skills: string[]; stays: boolean; no_own_memory: string;
  who_decides: Cell["who_decides"]; group: string | null; open_repositories: Cell["open_repositories"]; memory: Cell["memory"];
  /** A memory store to make for these workcells, checked but not made yet. */
  new_store: (ReturnType<typeof checkNewStore> & { attachment: MemoryStoreAttachment | null }) | null;
  limits: Partial<Cell["limits"]>; machine_limits: Partial<Machine["limits"]>; start: boolean;
}

async function settle(request: SpawnRequest): Promise<Settled> {
  const count = Math.max(1, Math.round(Number(request.count) || 1));
  const goals = (request.goals?.length ? request.goals : Array.from({ length: count }, () => request.goal ?? "")).map((goal) => String(goal).trim());
  if (goals.length > 8) throw new Error("you can spawn at most eight agents at one time");
  if (!goals.every(Boolean)) throw new Error("each agent must have a goal");
  const model = request.model || "local";
  if (!models.get(model)) throw new Error(`the model "${model}" is not configured`);
  for (const name of request.credentials ?? []) if (!credentials.get(name)) throw new Error(`there is no stored credential "${name}"`);
  const reposAsked: string[] = [];
  for (const path of [request.repo_path, ...(Array.isArray(request.more_repo_paths) ? request.more_repo_paths : [])]) {
    if (!path) continue;
    const top = (await repoInfo(String(path))).path;
    if (!reposAsked.includes(top)) reposAsked.push(top);
  }
  const repo = reposAsked[0], more_repos = reposAsked.slice(1);
  const placement = request.placement || "shared_machine";
  let existing: Machine | undefined;
  if (placement !== "machine_each" && placement !== "shared_machine") {
    existing = machines.get(placement) ?? machines.all().find((m) => m.name === placement && m.state === "running");
    if (!existing || existing.state !== "running" || existing.extension_id) throw new Error(`the machine "${placement}" is not running`);
  }
  const applications = recipesFor(request.applications);
  const missing = existing ? applications.filter((recipe) => !existing!.applications?.includes(recipe.name)) : [];
  if (missing.length) throw new Error(`the machine ${existing!.name} does not have ${missing.map((recipe) => recipe.title).join(" and ")}. Use a new machine, or add the application to that machine first`);
  const asked = typeof request.network === "string" ? { profile: request.network } : request.network ?? {};
  if (asked.profile && !(asked.profile in PROFILE_TEXT)) throw new Error(`"${asked.profile}" is not a network profile`);
  const base = defaultNetwork(asked.profile);
  const network: NetworkShape = existing ? existing.network : {
    ...base, ...asked, gates: { ...base.gates, ...asked.gates },
    approved_domains: [...new Set([...(asked.approved_domains ?? []), ...(request.approved_domains ?? [])].map((d) => String(d).toLowerCase()))],
  };
  const capabilities: Record<string, GateLevel> = defaultCapabilities();
  const stays = request.stays === true || String(request.stays).toLowerCase() === "true";
  if (stays) for (const [name, gate] of Object.entries(FOR_A_PERSISTENT_AGENT)) capabilities[name] ??= gate;
  // The memory stores come first, so that the group and this request can change the gates of their tools.
  const stores = checkAttachments(request.memory?.stores);
  // One persistent agent gets a memory store of its own, which it curates, unless the request says something about stores.
  const saysNothingOfStores = !request.memory?.new_store && !(request.memory?.stores ?? []).length && request.own_memory !== false && String(request.own_memory).toLowerCase() !== "false";
  const ownMemory = stays && goals.length === 1 && saysNothingOfStores ? await canANewAgentHaveAStoreOfItsOwn() : null;
  const nameOfOwn = (): string => { const base = `Memory of ${String(request.names?.[0] || "the persistent agent").slice(0, 40)}`; let name = base; for (let n = 2; memoryStoreNames().includes(name.toLowerCase()); n++) name = `${base} ${n}`; return name; };
  const asksForNew = request.memory?.new_store ?? (ownMemory?.available ? { name: nameOfOwn() } : undefined);
  const newStore = asksForNew ? checkNewStore(asksForNew) : null;
  const attachmentOfNew = newStore && newStore.kind !== "notes" ? attachmentOfNewStore(newStore.kind, asksForNew as Record<string, unknown>) : null;
  withToolsOfStores(capabilities, [...stores.map((a) => ({ kind: findStore(a.store).kind, tools: a.tools })), ...(attachmentOfNew && newStore && newStore.kind !== "notes" ? [{ kind: newStore.kind, tools: attachmentOfNew.tools }] : [])]);
  const group = request.group && String(request.group).trim().toLowerCase() !== "none" ? groupName(request.group) : null;
  // What the group says comes after what holds for every new workcell and before what this request says.
  for (const [name, gate] of Object.entries(rulesOfGroup(group).capability_gates)) {
    if (!capability(name)) continue;
    setGateIn(capabilities, name, gate);
  }
  for (const [name, gate] of Object.entries(request.capabilities ?? {})) {
    if (!capability(name)) throw new Error(`there is no capability "${name}"`);
    if (gate === "denied" || GATE_LEVELS.includes(gate)) setGateIn(capabilities, name, gate);
    else throw new Error(`"${String(gate)}" is not a gate level`);
  }
  const standUp = String(request.may_stand_up_workcells ?? "").toLowerCase();
  if (standUp && !["no", "in_its_workcell", "beside_it", "on_their_own_machines", "both", "all"].includes(standUp)) throw new Error('"may_stand_up_workcells" must be in_its_workcell, beside_it, on_their_own_machines, both or all');
  if (standUp) {
    for (const [name, wanted] of [[START_A_HELPER, standUp === "in_its_workcell" || standUp === "all"], [STAND_UP_BESIDE_ME, standUp === "beside_it" || standUp === "both" || standUp === "all"], [STAND_UP_ON_ITS_OWN_MACHINE, standUp === "on_their_own_machines" || standUp === "both" || standUp === "all"]] as const) {
      if (wanted) capabilities[name] ??= "logged"; else delete capabilities[name];
    }
    if (standUp === "no") for (const name of Object.keys(FOR_WORKING_WITH_STOOD_UP_WORKCELLS)) delete capabilities[name];
  }
  withWhatStandingUpNeeds(capabilities);
  const who_decides: Cell["who_decides"] = {};
  for (const [about, who] of Object.entries(request.who_decides ?? {})) for (const key of keysFor(about, KNOWN)) who_decides[key] = checkWho(who);
  const open_repositories: Cell["open_repositories"] = [];
  for (const entry of request.open_repositories ?? []) open_repositories.push(repositoryGrant(entry, repo));
  const usual = defaultMemory(repo);
  const allStores = String(request.memory?.all_stores ?? "").toLowerCase();
  if (allStores && !["read", "true", "false", "no", "none"].includes(allStores)) throw new Error('"all_stores" in memory is "read": the agents read every memory store. They cannot be given all stores to write');
  const readsAllStores = allStores === "read" || allStores === "true";
  const memory: Cell["memory"] = { reads: (request.memory?.reads ?? usual.reads).map(checkScope), writes: (request.memory?.writes ?? usual.writes).map(checkScope), stores, ...(readsAllStores ? { reads_all_stores: true } : {}) };
  // New notes are a scope: the workcells read it and write it.
  if (newStore?.kind === "notes") { memory.reads = [...new Set([...memory.reads, newStore.name])]; memory.writes = [...new Set([...memory.writes, newStore.name])]; }
  return {
    persona: request.persona && String(request.persona).trim().toLowerCase() !== "none" ? findPersona(request.persona).id : null, stays,
    no_own_memory: ownMemory && !ownMemory.available ? ownMemory.why_not : "",
    skills: [...new Set([...skillsForNewAgents(), ...(Array.isArray(request.skills) ? request.skills : []).map((skill) => findSkill(skill).id)])],
    who_decides, group, open_repositories, memory, new_store: newStore ? { ...newStore, attachment: attachmentOfNew } : null,
    goals, names: goals.map((goal, n) => request.names?.[n] || (goals.filter((g) => g === goal).length > 1 ? `attempt-${n + 1}` : undefined)),
    repo, more_repos, model, placement, existing, network, applications,
    // A workcell alone on its machine may have root: the machine is the wall. Workcells that share a machine do not,
    // because root there could read the others' files and speak with their identity.
    cells_have_root: existing ? existing.cells_have_root : request.cells_have_root ?? (placement === "machine_each"),
    // Opening a repository to a workcell means little unless it also holds the credential it would push with.
    credentials: [...new Set([...(request.credentials ?? []), ...open_repositories.map((grant) => grant.credential)])], capabilities, limits: request.limits ?? {}, machine_limits: request.machine_limits ?? {}, start: request.start !== false,
  };
}

const KNOWN = { capability: (name: string) => Boolean(capability(name)), credential: (name: string) => Boolean(credentials.get(name)) };

/** "owner/name" of the repository a path on this computer pushes to, or null if it has no remote that can be read that way. */
export function originRepository(repoPath: string): string | null {
  let remote = "";
  try { remote = execFileSync("git", ["-C", repoPath, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* no origin */ }
  const match = /^https:\/\/[^/]+\/(.+?)(?:\.git)?\/?$/.exec(httpsRemote(remote) ?? "");
  return match ? match[1] : null;
}

/** Check one "open this repository" entry and name the credential it goes with. "origin" means the remote of the repository being worked on. */
export function repositoryGrant(entry: string | { repository: string; credential?: string }, repoPath: string | undefined): Cell["open_repositories"][number] {
  const asked = typeof entry === "string" ? { repository: entry } : entry;
  const credential = asked.credential || "github";
  if (!credentials.get(credential)) throw new Error(`there is no stored credential "${credential}" to push with. Store one first`);
  let repository = String(asked.repository ?? "").trim();
  if (["origin", "this", "this repository", "this repo"].includes(repository.toLowerCase())) {
    const origin = repoPath ? originRepository(repoPath) : null;
    if (!origin) throw new Error("this repository has no remote named origin that shows where its pushes go. Give the repository as owner/name");
    repository = origin;
  }
  repository = repository.replace(/^https?:\/\/[^/]+\//, "").replace(/\.git$/, "").replace(/^\/+|\/+$/g, "");
  if (!/^[\w.-]+(\/[\w.-]+)+$/.test(repository)) throw new Error(`"${asked.repository}" is not a repository. Write it as owner/name`);
  return { credential, repository };
}

/** What the request would create, without creating it. */
const kindName = (kind: string): string => KINDS_OF_STORE.find((entry) => entry.kind === kind)?.name ?? kind;

export async function planSpawn(request: SpawnRequest) {
  const settled = await settle(request);
  const repoName = settled.repo ? basename(settled.repo) : "";
  const machine: Machine = settled.existing ?? {
    id: "m_planned", name: repoName || "work", image: "", container: "", network_name: "", subnet: "", address: "", network: settled.network,
    cells_have_root: settled.cells_have_root, limits: { cpus: 4, memory_gb: 8, pids: 1024, ...settled.machine_limits }, state: "starting", created_at: "", next_uid: 2001,
  };
  const planned: Cell = {
    id: "wc_planned", machine_id: machine.id, name: "planned", goal: settled.goals[0], unix_user: "its own Unix user", uid: 0, proxy_token: "",
    workspace: settled.repo ? { repo_path: settled.repo, repo_name: repoName, path: "its own clone", branch: "a new shellfiend/… branch", base_commit: "", base_branch: "" } as Cell["workspace"] : null,
    more_workspaces: settled.more_repos.map((path) => ({ repo_path: path, repo_name: basename(path), path: "its own clone", branch: "a new shellfiend/… branch", base_commit: "", base_branch: "" })),
    model: settled.model, capabilities: settled.capabilities, credentials: settled.credentials, task_grants: [],
    who_decides: settled.who_decides, who_decides_for_its_line: {}, group: settled.group, open_repositories: settled.open_repositories, memory: settled.memory,
    limits: { max_turns: 0, max_minutes: 0, max_tokens: tokenLimitWhenNoneIsGiven(settled.model), max_workcells_stood_up: DEFAULT_MAX_WORKCELLS_STOOD_UP, ...settled.limits }, state: "created", status_line: "", waiting_on: null,
    usage: { turns: 0, prompt_tokens: 0, completion_tokens: 0, upload_bytes: 0, download_bytes: 0, requests: 0 },
    tests: null, result: null, created_at: "", started_at: null, ended_at: null, parent_cell: null, stood_up_by: null,
  };
  const machineCount = settled.existing ? 0 : settled.placement === "machine_each" ? settled.goals.length : 1;
  return {
    request,
    workcells: settled.goals.map((goal, n) => ({ goal, name: settled.names[n] ?? null })),
    repo: settled.repo ?? null, more_repos: settled.more_repos, model: settled.model,
    machines: settled.existing ? `on the running machine ${settled.existing.name}` : machineCount === 1 ? (settled.goals.length > 1 ? "one new machine for all of them" : "one new machine") : `${machineCount} new machines, one for each agent`,
    shared: (settled.existing ? 1 : 0) + settled.goals.length > 1 && settled.placement !== "machine_each",
    /** The applications that the new machines get, and whether a build comes first. */
    applications: settled.existing ? [] : settled.applications.map((recipe) => ({ name: recipe.name, title: recipe.title, uses_a_gpu: recipe.uses_a_gpu })),
    cells_have_root: settled.cells_have_root,
    network: machine.network, network_says: PROFILE_TEXT[machine.network.profile],
    credentials: settled.credentials, limits: planned.limits,
    may_stand_up_workcells: { in_its_workcell: settled.capabilities[START_A_HELPER] ?? null, beside_it: settled.capabilities[STAND_UP_BESIDE_ME] ?? null, on_their_own_machines: settled.capabilities[STAND_UP_ON_ITS_OWN_MACHINE] ?? null },
    who_decides: settled.who_decides, open_repositories: settled.open_repositories, memory: settled.memory,
    persona: settled.persona ? findPersona(settled.persona).name : null, skills: settled.skills, stays: settled.stays,
    /** Why a persistent agent gets no memory store of its own, when the engine for it is not there. Empty otherwise. */
    no_own_memory: settled.no_own_memory,
    memory_stores: [
      ...(settled.memory.stores ?? []).map((a) => { const store = findStore(a.store); return { name: store.name, kind: store.kind as string, kind_name: kindName(store.kind), is_new: false, tools: a.tools as string, captures: a.captures, injects: a.injects }; }),
      ...(settled.new_store ? [{ name: settled.new_store.name, kind: settled.new_store.kind as string, kind_name: kindName(settled.new_store.kind), is_new: true, tools: (settled.new_store.attachment?.tools ?? "read_and_write") as string, captures: settled.new_store.attachment?.captures ?? false, injects: settled.new_store.attachment?.injects ?? false }] : []),
    ],
    group: settled.group, group_says: settled.group ? Object.entries(rulesOfGroup(settled.group).who_decides).map(([key, who]) => ({ key, in_words: keyInWords(key), who })) : [],
    who_decides_in_words: Object.fromEntries(Object.keys(settled.who_decides).map((key) => [key, keyInWords(key)])),
    capability_map: capabilityMap(machine, { ...planned, capabilities: withThoseOfEachAgent(planned.capabilities) }, capability, allCapabilities().map((c) => c.name)),
    posture: posture(machine, planned),
  };
}

export async function spawn(request: SpawnRequest): Promise<{ cells: ReturnType<typeof publicCell>[] }> {
  const settled = await settle(request);
  if (settled.repo) {
    const recent = get<{ value: string[] }>("setting", "recent_repos")?.value ?? [];
    put("setting", "recent_repos", { value: [settled.repo, ...recent.filter((path) => path !== settled.repo)].slice(0, 12) });
  }
  for (const path of [settled.repo, ...(settled.more_repos ?? [])]) if (path) anAgentWorksOn(path);
  const newMachine = () => createMachine({ applications: settled.applications.map((recipe) => recipe.name), network: settled.network, cells_have_root: settled.cells_have_root, limits: settled.machine_limits });
  const shared = settled.existing ?? (settled.placement === "machine_each" ? undefined : await newMachine());
  // A new memory store is made one time, before the workcells, and attached to each of them.
  if (settled.new_store) {
    const made = await createMemoryStore(settled.new_store, "user");
    if (settled.new_store.attachment) settled.memory.stores = [...(settled.memory.stores ?? []), { ...settled.new_store.attachment, store: made.id }];
  }
  const created: Cell[] = [];
  const pictures = picturesFromTheUser(request.pictures);
  for (const [n, goalAsGiven] of settled.goals.entries()) {
    const machine = shared ?? await newMachine();
    const goal = pictures.length ? `${goalAsGiven}\n\n${aboutPicturesFromTheUser(pictures, "for this work")}` : goalAsGiven;
    const cell = await createCell({ machine_id: machine.id, goal, name: settled.names[n], repo_path: settled.repo, more_repo_paths: settled.more_repos, model: settled.model, credentials: settled.credentials, limits: settled.limits, capabilities: settled.capabilities, exactly_these_capabilities: true,
      who_decides: settled.who_decides, group: settled.group, persona: settled.persona, skills: settled.skills, stays: settled.stays, open_repositories: settled.open_repositories, memory: settled.memory });
    created.push(cell);
    // A picture that did not get there does not stop the work: the agent finds no file and says so.
    try { await putPicturesInTheWorkcell(cell, pictures); } catch (error) { emit("picture.not_given", String((error as Error).message).slice(0, 300), { machine_id: cell.machine_id, cell_id: cell.id }, {}); }
    if (settled.start) startAgent(cell.id);
  }
  return { cells: created.map(publicCell) };
}

const memoryStoreNames = (): string[] => memoryStores.all().map((store) => store.name.toLowerCase());
