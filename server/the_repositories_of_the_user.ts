// The repositories of the user.
//
// A repository is a Git repository on this computer that the user added to Shellfiend. Agents work on clones of it in
// their workcells, and their work comes back to it as branches. There is a list of them, and four ways to add one:
//
// - from a folder: a repository that is on this computer already
// - made new: an empty repository in the folder for repositories, with one first commit
// - from a web address: a clone in the folder for repositories. The Demiurge fetches it, not a machine
// - from the work of an agent: an agent that began with no repository made something, and the user keeps it
//
// The user adds a repository, directly or by a sentence to the Demiurge. An agent does not add one, with one
// exception: an agent can ask for a new, empty repository for its work (the capability `repository.make`), and the
// request waits for the user unless the user set its gate lower. An agent can clone what its network lets it reach
// into its own workcell with no word from anyone: that clone is its own working copy and is not on this list.
//
// The repository that new agents start on by default is a choice of the cockpit, not a record here.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { emit, get, list, put } from "./store.ts";
import { announceChange, cells, machines } from "./registry.ts";
import { registerCapability, requireString } from "./broker.ts";
import { addRepository, ownerOfTheWorkspace, saveTheWorkFolderAsARepository, workspacesOf } from "./machines.ts";
import { repositoryAt } from "./the_test_command_of_a_repository.ts";
import type { Cell } from "./types.ts";

const run = promisify(execFile);
const git = async (repo: string, args: string[]): Promise<string> => (await run("git", ["-C", repo, ...args], { maxBuffer: 16 * 1024 * 1024 })).stdout.trim();

export type HowARepositoryCame = "from_a_folder" | "made" | "from_an_address" | "from_the_work_of_an_agent";
export interface RepositoryOfTheUser {
  id: string; path: string; name: string; added_at: string; how: HowARepositoryCame;
  /** The web address that it was fetched from. */
  address?: string;
  /** The name of the agent that asked for it, or whose work it was made from. */
  agent?: string;
  /** The user took it off the list. Its files stay. An agent that works on it puts it back on the list. */
  off_the_list?: boolean;
}
const KIND = "repository_of_the_user";
export const MAKE_A_REPOSITORY = "repository.make";
const idOf = (path: string): string => `repo_${createHash("sha256").update(path).digest("hex").slice(0, 12)}`;

/** The folder where the Demiurge puts the repositories that it makes and fetches. The user can name a different one. */
export function folderForRepositories(): string {
  return process.env.SHELLFIEND_REPOSITORIES_DIR || get<{ path: string }>("setting", "folder_for_repositories")?.path || join(homedir(), "shellfiend-repositories");
}
export function setFolderForRepositories(given: unknown): string {
  const path = resolve(String(given ?? "").trim().replace(/^~(?=\/|$)/, homedir()));
  if (!String(given ?? "").trim()) throw new Error("Give the path of a folder on this computer.");
  mkdirSync(path, { recursive: true });
  put("setting", "folder_for_repositories", { path });
  announceChange("setting", "folder_for_repositories");
  emit("setting.changed", `New repositories go into the folder ${path}`, {}, { folder_for_repositories: path });
  return path;
}

const records = (): RepositoryOfTheUser[] => list<RepositoryOfTheUser>(KIND);
function remember(path: string, how: HowARepositoryCame, more: Partial<RepositoryOfTheUser> = {}): RepositoryOfTheUser {
  const before = get<RepositoryOfTheUser>(KIND, idOf(path));
  // A repository that is on the list keeps how it came. One that was taken off comes back as it was.
  const record: RepositoryOfTheUser = before ? { ...before, off_the_list: false } : { id: idOf(path), path, name: basename(path), added_at: new Date().toISOString(), how, ...more };
  put(KIND, record.id, record);
  announceChange("repository", record.id);
  return record;
}
/** A repository that an agent was started on is on the list from then on. */
export const anAgentWorksOn = (path: string): void => { const before = get<RepositoryOfTheUser>(KIND, idOf(path)); if (!before || before.off_the_list) remember(path, "from_a_folder"); };

/** The repositories on the list with their paths, with no look into them: for the Demiurge and for a text that cannot wait. */
export function repositoriesInBrief(): { name: string; path: string; how: HowARepositoryCame }[] {
  theRepositoriesFromBefore();
  return records().filter((one) => !one.off_the_list && existsSync(one.path)).map((one) => ({ name: one.name, path: one.path, how: one.how }));
}
/** One time: the repositories that the user worked on before there was a list. */
function theRepositoriesFromBefore(): void {
  if (get<{ done: boolean }>("setting", "repositories_from_before_are_listed")?.done) return;
  const paths = new Set([...(get<{ value: string[] }>("setting", "recent_repos")?.value ?? []), ...cells.all().flatMap((cell) => workspacesOf(cell).map((one) => one.repo_path))]);
  for (const path of paths) if (existsSync(path) && !get(KIND, idOf(path))) put(KIND, idOf(path), { id: idOf(path), path, name: basename(path), added_at: new Date().toISOString(), how: "from_a_folder" } satisfies RepositoryOfTheUser);
  put("setting", "repositories_from_before_are_listed", { done: true });
}

export interface RepositoryInTheList extends RepositoryOfTheUser {
  /** The folder is gone, or is no Git repository now. */
  missing?: boolean;
  branch: string; head: { commit: string; subject: string; date: string } | null; uncommitted: number;
  branches: number; branches_from_agents: number;
  agents: { id: string; name: string; state: string }[];
  in_the_folder_for_repositories: boolean;
}
/** The list for the cockpit: each repository with a look into it, and the agents that work on it. */
export async function listRepositories(): Promise<{ folder: string; repositories: RepositoryInTheList[] }> {
  theRepositoriesFromBefore();
  const folder = folderForRepositories();
  const running = new Set(machines.all().filter((machine) => machine.state === "running").map((machine) => machine.id));
  const agentsOn = (path: string) => cells.all().filter((cell) => !cell.extension_id && !cell.in_workcell_of && running.has(cell.machine_id) && workspacesOf(cell).some((one) => one.repo_path === path))
    .map((cell) => ({ id: cell.id, name: cell.name, state: cell.state }));
  const repositories = await Promise.all(records().filter((one) => !one.off_the_list).map(async (one): Promise<RepositoryInTheList> => {
    const agents = agentsOn(one.path), inFolder = resolve(one.path).startsWith(resolve(folder) + "/");
    const none = { ...one, branch: "", head: null, uncommitted: 0, branches: 0, branches_from_agents: 0, agents, in_the_folder_for_repositories: inFolder };
    if (!existsSync(join(one.path, ".git")) && !existsSync(join(one.path, "HEAD"))) return { ...none, missing: true };
    try {
      const [branch, head, status, branches] = await Promise.all([
        git(one.path, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => ""), git(one.path, ["log", "-1", "--format=%H%x09%s%x09%cI"]).catch(() => ""),
        git(one.path, ["status", "--porcelain"]).catch(() => ""), git(one.path, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).catch(() => ""),
      ]);
      const [commit, subject, date] = head.split("\t"), names = branches.split("\n").filter(Boolean);
      return { ...none, branch, head: commit ? { commit, subject: subject ?? "", date: date ?? "" } : null, uncommitted: status.split("\n").filter(Boolean).length,
        branches: names.length, branches_from_agents: names.filter((name) => name.startsWith("shellfiend/")).length };
    } catch { return { ...none, missing: true }; }
  }));
  return { folder, repositories: repositories.sort((a, b) => b.agents.length - a.agents.length || a.name.localeCompare(b.name)) };
}

/** Add a repository that is on this computer already. */
export async function addRepositoryFromAFolder(path: unknown): Promise<RepositoryOfTheUser> {
  const top = await repositoryAt(path);
  const record = remember(top, "from_a_folder");
  emit("repository.added", `The repository ${record.name} at ${top} is on the list of repositories`, {}, { repository: record.id, path: top });
  return record;
}

/** The name of a new repository: one folder name, with letters, digits, ".", "_" and "-". */
export function nameOfANewRepository(given: unknown): string {
  const name = String(given ?? "").trim().replace(/\.git$/, "").replace(/\s+/g, "-");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(name) || name.includes("..")) throw new Error(`"${String(given ?? "").slice(0, 80)}" cannot be the name of a repository. Use letters, digits, "-", "_" and ".", with a letter or a digit first, and 60 characters at most`);
  return name;
}
/** Where a new repository with this name goes. Throws when something is there already. */
export function placeForANewRepository(given: unknown): { name: string; path: string } {
  const name = nameOfANewRepository(given), path = join(folderForRepositories(), name);
  if (existsSync(path)) throw new Error(`there is a folder ${path} already. Give the new repository a different name`);
  return { name, path };
}

/** Make a new, empty repository in the folder for repositories, with one first commit so that an agent can start on it. */
export async function makeRepository(given: unknown, by: { agent?: string } = {}): Promise<RepositoryOfTheUser> {
  const { name, path } = placeForANewRepository(given);
  mkdirSync(folderForRepositories(), { recursive: true });
  try {
    await run("git", ["init", "-q", "-b", "main", path]);
    await run("git", ["-C", path, "-c", "user.name=Shellfiend", "-c", "user.email=shellfiend@localhost", "commit", "-q", "--allow-empty", "-m", "Start of the repository"]);
  } catch (error) { rmSync(path, { recursive: true, force: true }); throw new Error(`the Demiurge could not make the repository ${name}: ${String((error as Error).message).slice(0, 300)}`); }
  const record = remember(path, "made", by.agent ? { agent: by.agent } : {});
  emit("repository.made", `${by.agent ? `The agent ${by.agent} asked for a new repository, and it` : "A new repository"} is made: ${name} at ${path}`, {}, { repository: record.id, path, ...(by.agent ? { agent: by.agent } : {}) });
  return record;
}

/** A web address that a repository can be fetched from: https only, with a host and a path, and no name and password in it. */
export function addressOfARepository(given: unknown): { address: string; name: string } {
  const text = String(given ?? "").trim();
  let url: URL;
  try { url = new URL(/^[\w.-]+\.[a-z]{2,}\//i.test(text) ? `https://${text}` : text); } catch { throw new Error(`"${text.slice(0, 120)}" is not a web address`); }
  if (url.protocol !== "https:") throw new Error("the Demiurge fetches a repository from an https address only");
  if (url.username || url.password) throw new Error("the address has a name or a password in it. The Demiurge fetches public repositories only");
  const last = url.pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  if (!last) throw new Error("the address has no repository in it");
  url.search = ""; url.hash = "";
  return { address: url.toString(), name: nameOfANewRepository(decodeURIComponent(last)) };
}
/**
 * Fetch a repository from a web address into the folder for repositories. The Demiurge runs `git clone` itself. A
 * clone brings no hooks and no configuration of the other side, submodules are not fetched, and Git asks for no
 * password: a repository that needs one is refused.
 */
export async function addRepositoryFromAnAddress(given: unknown, name?: unknown): Promise<RepositoryOfTheUser> {
  const found = addressOfARepository(given);
  const { path } = placeForANewRepository(String(name ?? "").trim() || found.name);
  mkdirSync(folderForRepositories(), { recursive: true });
  try {
    await run("git", ["-c", "protocol.file.allow=never", "-c", "protocol.ext.allow=never", "clone", "-q", "--no-recurse-submodules", "--", found.address, path],
      { timeout: 15 * 60_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "true", GIT_LFS_SKIP_SMUDGE: "1" } });
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw new Error(`the Demiurge could not fetch ${found.address}: ${String((error as { stderr?: string }).stderr || (error as Error).message).trim().slice(-300)}`);
  }
  const record = remember(path, "from_an_address", { address: found.address });
  emit("repository.fetched", `The repository ${record.name} is fetched from ${found.address} to ${path}`, {}, { repository: record.id, path, address: found.address });
  return record;
}

/** Keep what an agent with no repository made as a new repository. Its work folder is a clone of it after that. */
export async function saveTheWorkOfAnAgentAsARepository(cell: Cell, given: unknown): Promise<RepositoryOfTheUser> {
  const { name, path } = placeForANewRepository(String(given ?? "").trim() || cell.name);
  mkdirSync(folderForRepositories(), { recursive: true });
  try { await saveTheWorkFolderAsARepository(cell, path); }
  catch (error) { if (!cells.get(cell.id)?.workspace) rmSync(path, { recursive: true, force: true }); throw error; }
  const record = remember(path, "from_the_work_of_an_agent", { agent: cell.name });
  emit("repository.made_from_work", `The work of ${cell.name} is kept as the new repository ${name} at ${path}`, { machine_id: cell.machine_id, cell_id: cell.id }, { repository: record.id, path });
  return record;
}

/** Take a repository off the list. Its files stay where they are. */
export function takeOffTheList(id: unknown): RepositoryOfTheUser {
  const record = get<RepositoryOfTheUser>(KIND, String(id ?? ""));
  if (!record) throw new Error("there is no such repository on the list");
  const users = cells.all().filter((cell) => !cell.extension_id && machines.get(cell.machine_id)?.state === "running" && workspacesOf(cell).some((one) => one.repo_path === record.path));
  if (users.length) throw new Error(`${users.map((cell) => cell.name).slice(0, 4).join(", ")} ${users.length === 1 ? "works" : "work"} on ${record.name}. Remove ${users.length === 1 ? "that agent" : "those agents"} first`);
  put(KIND, record.id, { ...record, off_the_list: true });
  announceChange("repository", record.id);
  emit("repository.taken_off_the_list", `The repository ${record.name} is off the list. Its files stay at ${record.path}`, {}, { repository: record.id });
  return record;
}
/** The repository on the list with this id, name or path. */
export function findRepository(reference: unknown): RepositoryOfTheUser {
  const text = String(reference ?? "").trim(), all = records().filter((one) => !one.off_the_list);
  const found = all.find((one) => one.id === text || one.path === text) ?? all.filter((one) => one.name.toLowerCase() === text.toLowerCase());
  if (Array.isArray(found)) { if (found.length === 1) return found[0]; throw new Error(found.length ? `more than one repository has the name "${text}". Give its path` : `there is no repository "${text}" on the list`); }
  return found;
}

/** An agent asks for a new, empty repository for its work. The request waits for the user unless its gate is lower. */
export function registerRepositoriesForAgents(): void {
  registerCapability({
    name: MAKE_A_REPOSITORY,
    description: "Ask for a new, empty Git repository for work that needs a place of its own: something that you and your helpers build for your goal, that other agents will work on later, or that the user will keep. The user sees the request. After a yes, the repository is one of the repositories of the user, and you get a clone of it in your workcell, in a folder with its name. You do not need this to clone a repository from the web into your work folder for your own use: do that with git.",
    arguments: { name: 'a short name for the repository: letters, digits and "-"', why: "one or two sentences for the user: what the repository is for, and who will work on it" },
    risk: "user_visible", default_gate: "approval", for_each_agent: true, answers_in_text: true,
    describe: (cell, args) => {
      const { name, path } = placeForANewRepository(args.name);
      return { title: `${cell.name} asks for a new repository: ${name}`, explanation: `The Demiurge makes an empty repository at ${path} and puts it on your list of repositories. ${ownerOfTheWorkspace(cell).name} gets a clone of it in its workcell, and its work there comes back as a branch when you land it.`, destination: path, payload_sample: String(args.why ?? "").slice(0, 600) };
    },
    handle: async (cell: Cell, args) => {
      requireString(args, "why", 1000);
      const owner = ownerOfTheWorkspace(cell);
      const record = await makeRepository(requireString(args, "name", 80), { agent: cell.name });
      const workspace = await addRepository(owner, record.path, `The agent ${cell.name}`);
      return `The repository ${record.name} is made. Your clone of it is in ${workspace.path}, on the branch ${workspace.branch}. Commit your work there. It comes back to the repository of the user as that branch when the user lands it. An agent in a different workcell gets a clone of its own when the user gives it this repository: ask the user for that if your work needs it.`;
    },
  });
}
