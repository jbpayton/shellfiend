// Machines and the workcells on them.
// A machine is one container on its own private network whose only neighbour is the boundary proxy.
// A workcell is a Unix user on a machine with its own clone of the repository.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { join, basename } from "node:path";
import { rmSync, existsSync } from "node:fs";
import { docker, dockerOk, execIn, shellIn, shellQuote } from "./docker.ts";
import { machines, cells, cellsOf, channels, credentials, setCellState, DEFAULT_MAX_WORKCELLS_STOOD_UP } from "./registry.ts";
import { DATA_DIR, emit, newId, now } from "./store.ts";
import { standing } from "./deciders.ts";
import { defaultMemory } from "./memory.ts";
import { withToolsOfItsStores } from "./memory_stores.ts";
import { ensureProxy, attachProxy, detachProxy, caCertificate, PROXY_URL_HOST } from "./proxy.ts";
import type { Machine, Cell, NetworkShape, GateLevel, Workspace } from "./types.ts";

const run = promisify(execFile);
export const MACHINE_IMAGE = process.env.SHELLFIEND_MACHINE_IMAGE || "shellfiend-machine:dev";
const NAME_PREFIX = process.env.SHELLFIEND_NAME_PREFIX || "sf";
const CA_PATH = "/usr/local/share/ca-certificates/shellfiend.crt";
const CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";

export function defaultNetwork(profile: NetworkShape["profile"] = "public_web_via_proxy"): NetworkShape {
  return {
    profile, approved_domains: [], private_allow: [],
    upload_budget_bytes: 2 * 1024 * 1024, large_send_bytes: 64 * 1024,
    gates: { web_read: "logged", web_send_small: "logged", web_send_large: "cleared" },
  };
}

function slug(text: string, max = 24): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max) || "x";
}

async function freeSubnet(): Promise<{ subnet: string; n: number }> {
  const taken = new Set(machines.all().map((m) => m.subnet));
  const existing = await docker(["network", "ls", "-q"]);
  const inUse = new Set<string>();
  if (existing.code === 0 && existing.stdout.trim()) {
    const inspected = await docker(["network", "inspect", ...existing.stdout.trim().split("\n"), "--format", "{{range .IPAM.Config}}{{.Subnet}} {{end}}"]);
    for (const subnet of inspected.stdout.split(/\s+/)) if (subnet) inUse.add(subnet);
  }
  for (let n = 1; n < 4000; n++) {
    const subnet = `10.66.${Math.floor(n / 16)}.${(n % 16) * 16}/28`;
    if (!taken.has(subnet) && !inUse.has(subnet)) return { subnet, n };
  }
  throw new Error("there is no free subnet for a new machine");
}

export interface MachineRequest {
  name?: string;
  network?: Partial<NetworkShape>;
  cells_have_root?: boolean;
  limits?: Partial<Machine["limits"]>;
  image?: string;
}

export async function createMachine(request: MachineRequest = {}): Promise<Machine> {
  await ensureProxy();
  const id = newId("m");
  const { subnet } = await freeSubnet();
  const base = defaultNetwork(request.network?.profile);
  const machine: Machine = {
    id, name: slug(request.name || `machine-${machines.all().length + 1}`), image: request.image || MACHINE_IMAGE,
    container: `${NAME_PREFIX}-machine-${id.slice(2)}`, network_name: `${NAME_PREFIX}-net-${id.slice(2)}`, subnet, address: "",
    network: { ...base, ...request.network, gates: { ...base.gates, ...request.network?.gates } },
    cells_have_root: request.cells_have_root ?? true,
    limits: { cpus: 4, memory_gb: 8, pids: 1024, ...request.limits },
    state: "starting", created_at: now(), next_uid: 2001,
  };
  machines.save(machine);
  try {
    // "isolated" gives the bridge no address on the host, so nothing on the host or the LAN is reachable from inside.
    await dockerOk(["network", "create", "--internal", "-o", "com.docker.network.bridge.gateway_mode_ipv4=isolated",
      "--subnet", subnet, "--label", "shellfiend=machine-network", machine.network_name]);
    await attachProxy(machine.network_name);
    await dockerOk([
      "run", "-d", "--name", machine.container, "--hostname", machine.name, "--network", machine.network_name, "--init",
      "--cap-drop", "NET_RAW", ...(machine.cells_have_root ? [] : ["--security-opt", "no-new-privileges"]), "--pids-limit", String(machine.limits.pids), "--memory", `${machine.limits.memory_gb}g`,
      "--cpus", String(machine.limits.cpus), "--label", "shellfiend=machine", "--label", `shellfiend.machine=${id}`, machine.image,
    ]);
    machine.address = (await dockerOk(["inspect", machine.container, "--format", `{{(index .NetworkSettings.Networks "${machine.network_name}").IPAddress}}`])).trim();
    await prepareMachine(machine);
    machine.state = "running";
    machines.save(machine);
    emit("machine.created", `The machine ${machine.name} started with the network profile ${machine.network.profile}`, { machine_id: id },
      { subnet, address: machine.address, profile: machine.network.profile, cells_have_root: machine.cells_have_root });
    return machine;
  } catch (error) {
    machine.state = "failed";
    machine.error = String((error as Error).message || error);
    machines.save(machine);
    emit("machine.failed", `The machine ${machine.name} could not start: ${machine.error}`, { machine_id: id });
    throw error;
  }
}

function proxyUrl(user: string, token: string): string {
  return `http://${user}:${token}@${PROXY_URL_HOST}`;
}

function proxyEnv(user: string, token: string): string {
  const url = proxyUrl(user, token);
  return ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"].map((name) => `${name}=${url}`).join("\n") + "\n";
}

async function prepareMachine(machine: Machine): Promise<void> {
  const machineEnv = [
    `SSL_CERT_FILE=${CA_BUNDLE}`, `REQUESTS_CA_BUNDLE=${CA_BUNDLE}`, `CURL_CA_BUNDLE=${CA_BUNDLE}`, `PIP_CERT=${CA_BUNDLE}`,
    `GIT_SSL_CAINFO=${CA_BUNDLE}`, `CARGO_HTTP_CAINFO=${CA_BUNDLE}`, `AWS_CA_BUNDLE=${CA_BUNDLE}`, `DENO_CERT=${CA_PATH}`,
    `NODE_EXTRA_CA_CERTS=${CA_PATH}`, "NODE_USE_ENV_PROXY=1",
    "NO_PROXY=localhost,127.0.0.1,::1", "no_proxy=localhost,127.0.0.1,::1",
    `SHELLFIEND_MACHINE=${machine.name}`,
  ].join("\n") + "\n" + proxyEnv("machine", "unattributed");
  const kept = "http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY no_proxy SSL_CERT_FILE REQUESTS_CA_BUNDLE CURL_CA_BUNDLE PIP_CERT GIT_SSL_CAINFO NODE_EXTRA_CA_CERTS NODE_USE_ENV_PROXY CARGO_HTTP_CAINFO";
  const sudoers = `Defaults env_keep += "${kept}"\n` + (machine.cells_have_root ? "%cells ALL=(ALL) NOPASSWD:ALL\n" : "");
  const apt = `Acquire::http::Proxy "${proxyUrl("machine", "apt")}";\nAcquire::https::Proxy "${proxyUrl("machine", "apt")}";\n`;
  const script = `
set -e
cat > ${CA_PATH} <<'SF_EOF'
${caCertificate().trim()}
SF_EOF
update-ca-certificates >/dev/null 2>&1
cat > /etc/shellfiend/machine.env <<'SF_EOF'
${machineEnv}SF_EOF
cat > /etc/sudoers.d/shellfiend <<'SF_EOF'
${sudoers}SF_EOF
chmod 440 /etc/sudoers.d/shellfiend
cat > /etc/apt/apt.conf.d/90shellfiend <<'SF_EOF'
${apt}SF_EOF
getent group cells >/dev/null || groupadd cells
`;
  const ran = await execIn(machine.container, ["bash", "-c", script], { user: "root", timeout_ms: 60_000 });
  if (ran.code !== 0) throw new Error(`the Demiurge could not prepare the machine: ${ran.output.slice(-500)}`);
}

export async function destroyMachine(machine: Machine): Promise<void> {
  for (const cell of cellsOf(machine.id)) {
    if (!["finished", "failed", "killed"].includes(cell.state)) setCellState(cell, "killed", `The workcell ${cell.name} was killed because its machine was destroyed`);
  }
  await docker(["rm", "-f", machine.container]);
  await detachProxy(machine.network_name);
  await docker(["network", "rm", machine.network_name]);
  machine.state = "stopped";
  machines.save(machine);
  emit("machine.destroyed", `The machine ${machine.name} was destroyed`, { machine_id: machine.id });
}

// ---- workcells ------------------------------------------------------------------------------------------------------

export interface CellRequest {
  machine_id: string;
  name?: string;
  goal: string;
  repo_path?: string;
  model?: string;
  capabilities?: Record<string, GateLevel>;
  /** Take `capabilities` as the whole list instead of as changes to the defaults. */
  exactly_these_capabilities?: boolean;
  credentials?: string[];
  who_decides?: Cell["who_decides"];
  /** The group the workcell is in from the start. */
  group?: string | null;
  open_repositories?: Cell["open_repositories"];
  /** Left out, the workcell reads and writes the notes of its repository and reads the user's. */
  memory?: Cell["memory"];
  limits?: Partial<Cell["limits"]>;
  parent_cell?: string | null;
  /** The workcell that asked for this one, when a workcell did. */
  stood_up_by?: string | null;
  extension_id?: string;
  /** Make a helper: it works on the files of this workcell and gets no workspace of its own. */
  in_workcell_of?: Cell;
  /** Start from a commit in a bare repository on the host instead of the user's checkout (used to fork a workcell). */
  from?: { bare_repo: string; ref: string; workspace: Workspace };
}

export const DEFAULT_CAPABILITIES: Record<string, GateLevel> = {
  "status.report": "free",
  "memory.read": "free",
  "memory.write": "logged",
  "memory.remove": "logged",
  "workspace.checkpoint": "free",
  "github.pr.create_draft": "logged",
  "extension.submit": "logged",
  "browser.report": "free",
};

/** Capabilities of installed extensions are part of what a new workcell gets. */
export function setDefaultCapability(name: string, gate: GateLevel | null): void {
  if (gate) DEFAULT_CAPABILITIES[name] = gate; else delete DEFAULT_CAPABILITIES[name];
}

/**
 * The capabilities by which an agent starts another agent, and what it then needs to work with the ones it started.
 * A helper works in the workcell of the agent that started it, on the same files. The other two make a workcell.
 */
export const START_A_HELPER = "workcell.start_helper";
export const STAND_UP_BESIDE_ME = "workcell.stand_up_beside_me";
export const STAND_UP_ON_ITS_OWN_MACHINE = "workcell.stand_up_on_its_own_machine";
export const FOR_WORKING_WITH_STOOD_UP_WORKCELLS: Record<string, GateLevel> = { "workcell.results": "free", "workcell.tell": "logged", "workcell.signal": "logged", "workcell.fetch_work": "logged" };

/** The capability by which a workcell's agent asks the user a question. */
export const ASK_THE_USER = "user.ask";

/** Capabilities that ship but that a new workcell does not get unless the user says so, for one workcell, for a group or as a standing setting. */
export const CAPABILITIES_OFF_UNLESS_GIVEN = new Set<string>([START_A_HELPER, STAND_UP_BESIDE_ME, STAND_UP_ON_ITS_OWN_MACHINE, ...Object.keys(FOR_WORKING_WITH_STOOD_UP_WORKCELLS), ASK_THE_USER]);

export function mayStandUpWorkcells(capabilities: Record<string, GateLevel>): boolean {
  return START_A_HELPER in capabilities || STAND_UP_BESIDE_ME in capabilities || STAND_UP_ON_ITS_OWN_MACHINE in capabilities;
}

/**
 * A workcell that may stand up workcells can also hear from them, tell them things, signal them and take their work.
 * One that no longer may keeps those, so it can still collect what the ones it already stood up produce.
 */
export function withWhatStandingUpNeeds(capabilities: Record<string, GateLevel>): Record<string, GateLevel> {
  if (mayStandUpWorkcells(capabilities)) for (const [name, gate] of Object.entries(FOR_WORKING_WITH_STOOD_UP_WORKCELLS)) capabilities[name] ??= gate;
  return capabilities;
}

/** What a new workcell starts with: the capabilities that ship and those of installed extensions, as the user's standing settings gate them. */
export function defaultCapabilities(): Record<string, GateLevel> {
  const capabilities = { ...DEFAULT_CAPABILITIES };
  for (const [name, gate] of Object.entries(standing().capability_gates)) {
    if (!(name in capabilities) && !CAPABILITIES_OFF_UNLESS_GIVEN.has(name)) continue;
    if (gate === "denied") delete capabilities[name]; else capabilities[name] = gate;
  }
  return withWhatStandingUpNeeds(capabilities);
}

export async function createCell(request: CellRequest): Promise<Cell> {
  const machine = machines.get(request.machine_id);
  if (!machine || machine.state !== "running") throw new Error(`the machine ${request.machine_id} is not running`);
  const id = newId("wc");
  const name = slug(request.name || request.goal, 32);
  const uid = machine.next_uid++;
  machines.save(machine);
  const unixUser = `cell-${slug(name, 16)}-${id.slice(3, 7)}`;
  const cell: Cell = {
    id, machine_id: machine.id, name, goal: request.goal, unix_user: unixUser, uid,
    proxy_token: randomBytes(12).toString("hex"), workspace: null, model: request.model || "local",
    capabilities: request.exactly_these_capabilities ? { ...request.capabilities } : withWhatStandingUpNeeds({ ...defaultCapabilities(), ...request.capabilities }),
    credentials: (request.credentials ?? []).filter((n) => credentials.get(n)),
    task_grants: [], who_decides: { ...request.who_decides }, who_decides_for_its_line: {}, group: request.group ?? null, open_repositories: [...(request.open_repositories ?? [])], memory: defaultMemory(),
    limits: { max_turns: 0, max_minutes: 60, max_tokens: 4_000_000, max_workcells_stood_up: DEFAULT_MAX_WORKCELLS_STOOD_UP, ...request.limits },
    state: "created", status_line: "", waiting_on: null,
    usage: { turns: 0, prompt_tokens: 0, completion_tokens: 0, upload_bytes: 0, download_bytes: 0, requests: 0 },
    tests: null, result: null, created_at: now(), started_at: null, ended_at: null, parent_cell: request.parent_cell ?? null,
    stood_up_by: request.stood_up_by ?? null,
  };
  const script = `
set -e
useradd -m -s /bin/bash -u ${uid} -G cells ${unixUser}
chmod 700 /home/${unixUser}
install -d -o ${unixUser} -g ${unixUser} -m 700 /home/${unixUser}/.shellfiend
`;
  const ran = await execIn(machine.container, ["bash", "-c", script], { user: "root", timeout_ms: 60_000 });
  if (ran.code !== 0) throw new Error(`the Demiurge could not make the Unix user of the workcell: ${ran.output.slice(-500)}`);
  if (request.extension_id) cell.extension_id = request.extension_id;
  if (request.in_workcell_of) {
    cell.in_workcell_of = request.in_workcell_of.id;
    await shareTheWorkspace(machine, request.in_workcell_of, cell);
  }
  await writeCellEnvironment(cell);
  if (request.in_workcell_of) { /* its ~/work is the workspace of the other agent */ }
  else if (request.from) cell.workspace = await importWorkspace(machine, cell, request.from.bare_repo, request.from);
  else if (request.repo_path) cell.workspace = await importWorkspace(machine, cell, request.repo_path);
  else await shellIn(machine.container, "mkdir -p ~/work && cd ~/work && git init -q && git commit -q --allow-empty -m 'empty workspace' && git update-ref refs/shellfiend/base HEAD", { user: unixUser });
  cell.memory = request.memory ? { reads: [...request.memory.reads], writes: [...request.memory.writes] } : defaultMemory(cell.workspace?.repo_path);
  if (request.memory?.stores?.length) {
    cell.memory.stores = request.memory.stores.map((attachment) => ({ ...attachment }));
    // A request that gives the capabilities one by one has decided on the tools of the stores also.
    if (!request.exactly_these_capabilities) withToolsOfItsStores(cell);
  }
  cells.save(cell);
  emit("cell.created", `The Demiurge made the workcell ${name} on ${machine.name}: ${request.goal.slice(0, 140)}`, { machine_id: machine.id, cell_id: id },
    { unix_user: unixUser, repo: cell.workspace?.repo_path ?? null, base_commit: cell.workspace?.base_commit ?? null, model: cell.model });
  return cell;
}

/** The agent whose files a helper works on. For an agent that is not a helper, itself. */
export function ownerOfTheWorkspace(cell: Cell): Cell {
  return (cell.in_workcell_of && cells.get(cell.in_workcell_of)) || cell;
}

/** The helpers that work on the files of this agent. */
export function helpersIn(cell: Cell): Cell[] {
  return cells.all().filter((other) => other.in_workcell_of === cell.id);
}

const teamGroup = (owner: Cell) => `team-${owner.id.slice(3)}`;

/**
 * Let a helper work on the files of the agent that owns them. The two Unix users are in one group. That group owns
 * the workspace, new files and directories get it (setgid), and both users make files that the group can write
 * (the umask in cell.env). Nothing stops two agents that write the same file at the same time, as with two
 * processes of one user.
 */
async function shareTheWorkspace(machine: Machine, owner: Cell, helper: Cell): Promise<void> {
  const group = teamGroup(owner), home = `/home/${owner.unix_user}`;
  const script = `
set -e
groupadd -f ${group}
usermod -aG ${group} ${owner.unix_user}
usermod -aG ${group} ${helper.unix_user}
chgrp ${group} ${home}
chmod 710 ${home}
chgrp -R ${group} ${home}/work
chmod -R g+rwX ${home}/work
find ${home}/work -type d -exec chmod g+s {} +
su - ${owner.unix_user} -c 'cd ~/work && git config core.sharedRepository group'
ln -sfn ${home}/work /home/${helper.unix_user}/work
chown -h ${helper.unix_user}:${helper.unix_user} /home/${helper.unix_user}/work
`;
  const ran = await execIn(machine.container, ["bash", "-c", script], { user: "root", timeout_ms: 120_000 });
  if (ran.code !== 0) throw new Error(`the Demiurge could not give the helper the workspace of ${owner.name}: ${ran.output.slice(-500)}`);
  // The owner makes files that the group can write from its next command.
  if (helpersIn(owner).length === 0) { cells.save(helper); await writeCellEnvironment(owner); }
}

/** Write the workcell's proxy identity, credential placeholders and git settings. Run again whenever its credentials change. */
export async function writeCellEnvironment(cell: Cell): Promise<void> {
  const machine = machineOf(cell);
  const user = cell.unix_user;
  const held = cell.credentials.map((n) => credentials.get(n)).filter((c) => !!c).map((c) => c!);
  const owner = ownerOfTheWorkspace(cell);
  const shared = owner.id !== cell.id || helpersIn(cell).length > 0;
  const cellEnv = proxyEnv(user, cell.proxy_token) + `SHELLFIEND_CELL=${cell.name}\n` + (shared ? "umask 002\n" : "")
    + held.map((c) => `${envNameFor(c.name)}=${c.placeholder}\n`).join("")
    + (held.some((c) => c.name === "github") ? `GH_TOKEN=${credentials.get("github")!.placeholder}\n` : "");
  const gitLines = [
    `git config --global user.name ${shellQuote(`Shellfiend workcell ${cell.name}`)}`,
    `git config --global user.email ${user}@shellfiend.invalid`,
    "git config --global init.defaultBranch main",
    "git config --global advice.detachedHead false",
    // Git refuses a repository that a different user owns unless it is named here.
    ...(owner.id !== cell.id ? [`git config --global safe.directory /home/${owner.unix_user}/work`] : []),
    "git config --global --remove-section credential >/dev/null 2>&1 || true",
    "for section in $(git config --global --name-only --get-regexp '^credential\\..*\\.helper$' | sed 's/\\.helper$//'); do git config --global --remove-section \"$section\"; done",
    ...held.flatMap((c) => c.hosts.filter((h) => !h.startsWith("*.")).map((host) =>
      `git config --global credential.https://${host}.helper '!f() { echo username=x-access-token; echo password=${c.placeholder}; }; f'`)),
  ];
  const script = `
set -e
cat > /home/${user}/.shellfiend/cell.env <<'SF_EOF'
${cellEnv}SF_EOF
chown ${user}:${user} /home/${user}/.shellfiend/cell.env
chmod 600 /home/${user}/.shellfiend/cell.env
su - ${user} -c ${shellQuote(gitLines.join("; "))}
`;
  const ran = await execIn(machine.container, ["bash", "-c", script], { user: "root", timeout_ms: 60_000 });
  if (ran.code !== 0) throw new Error(`the Demiurge could not write the environment of the workcell: ${ran.output.slice(-500)}`);
}

export function envNameFor(credentialName: string): string {
  return credentialName.toUpperCase().replace(/[^A-Z0-9]+/g, "_") + "_TOKEN";
}

async function git(repo: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", repo, ...args], { maxBuffer: 256 * 1024 * 1024 });
  return stdout.trim();
}

/** Turn git@github.com:owner/name.git or https://github.com/owner/name(.git) into an https URL, or null. */
export function httpsRemote(url: string): string | null {
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?$/.exec(url);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}.git`;
  if (/^https:\/\//.test(url)) return url.replace(/\/\/[^@/]+@/, "//");
  return null;
}

async function importWorkspace(machine: Machine, cell: Cell, repoPath: string, from?: NonNullable<CellRequest["from"]>): Promise<Workspace> {
  const top = from ? from.workspace.repo_path : await git(repoPath, ["rev-parse", "--show-toplevel"]);
  const baseCommit = from ? from.workspace.base_commit : await git(top, ["rev-parse", "HEAD"]);
  const baseBranch = from ? from.workspace.base_branch : (await git(top, ["rev-parse", "--abbrev-ref", "HEAD"])) || "HEAD";
  const dirty = !from && (await git(top, ["status", "--porcelain"])).length > 0;
  const remote = await git(top, ["remote", "get-url", "origin"]).catch(() => "");
  const bundle = join(DATA_DIR, "exports", `${cell.id}.bundle`);
  // HEAD of the user's checkout, or, for a fork, the commit another workcell had reached.
  if (from) {
    await git(from.bare_repo, ["update-ref", "refs/heads/shellfiend-fork-source", from.ref]);
    await git(from.bare_repo, ["bundle", "create", bundle, "refs/heads/shellfiend-fork-source"]);
  } else await git(top, ["bundle", "create", bundle, "HEAD"]);
  const fetchRef = from ? "refs/heads/shellfiend-fork-source" : "HEAD";
  const branch = `shellfiend/${cell.name}-${cell.id.slice(3, 7)}`;
  try {
    await dockerOk(["cp", bundle, `${machine.container}:/import/${cell.id}.bundle`]);
    await dockerOk(["exec", "-u", "root", machine.container, "chmod", "644", `/import/${cell.id}.bundle`]);
    const origin = httpsRemote(remote);
    const ran = await shellIn(machine.container, [
      `git init -q -b ${shellQuote(branch)} ~/work`, "cd ~/work",
      `git fetch -q /import/${cell.id}.bundle ${fetchRef}`, "git reset -q --hard FETCH_HEAD",
      `git update-ref refs/shellfiend/base ${baseCommit}`,
      origin ? `git remote add origin ${shellQuote(origin)}` : "true",
    ].join(" && "), { user: cell.unix_user, timeout_ms: 300_000 });
    if (ran.code !== 0) throw new Error(`the Demiurge could not make the clone of the repository in the workcell: ${ran.output.slice(-500)}`);
  } finally {
    rmSync(bundle, { force: true });
    await docker(["exec", "-u", "root", machine.container, "rm", "-f", `/import/${cell.id}.bundle`]);
  }
  if (dirty) emit("workspace.note", "The repository had changes that were not committed. The workcell starts from the last commit, without those changes", { machine_id: machine.id, cell_id: cell.id });
  return { repo_path: top, repo_name: basename(top), base_commit: baseCommit, base_branch: baseBranch, branch, path: `/home/${cell.unix_user}/work` };
}

export function machineOf(cell: Cell): Machine {
  const machine = machines.get(cell.machine_id);
  if (!machine) throw new Error(`the workcell ${cell.id} has no machine`);
  return machine;
}

/** Run a script as the workcell's user in its workspace. */
export function cellShell(cell: Cell, script: string, options: Parameters<typeof shellIn>[2] = {}) {
  return shellIn(machineOf(cell).container, script, { user: cell.unix_user, cwd: `/home/${cell.unix_user}/work`, ...options });
}

/** Signal every process the workcell's user owns. */
export async function signalCellProcesses(cell: Cell, signal: "STOP" | "CONT" | "KILL"): Promise<void> {
  await execIn(machineOf(cell).container, ["pkill", `-${signal}`, "-u", String(cell.uid)], { user: "root", timeout_ms: 15_000 });
}

// The diff is taken against the commit the workcell started from, with a scratch index so that new files show up
// and the workcell's own index is left alone.
const DIFF_PREFIX = 'cd ~/work && export GIT_INDEX_FILE=$(mktemp -u) && git read-tree HEAD && git add -A . >/dev/null 2>&1; ';
const DIFF_SUFFIX = '; status=$?; rm -f "$GIT_INDEX_FILE"; exit $status';

export async function cellDiff(cell: Cell): Promise<{ diff: string; stat: string; files: { path: string; added: number; removed: number }[]; commits: string[]; truncated: boolean }> {
  if (machineOf(cell).state !== "running") return { diff: "", stat: "", files: [], commits: [], truncated: false };
  const diff = await cellShell(cell, `${DIFF_PREFIX}git diff --cached --no-color refs/shellfiend/base${DIFF_SUFFIX}`, { timeout_ms: 30_000, max_output_bytes: 1_500_000 });
  const numstat = await cellShell(cell, `${DIFF_PREFIX}git diff --cached --numstat refs/shellfiend/base${DIFF_SUFFIX}`, { timeout_ms: 30_000 });
  const log = await cellShell(cell, "git log --oneline refs/shellfiend/base..HEAD 2>/dev/null | head -50", { timeout_ms: 15_000 });
  const files = numstat.output.trim().split("\n").filter(Boolean).map((line) => {
    const [added, removed, ...path] = line.split("\t");
    return { path: path.join("\t"), added: Number(added) || 0, removed: Number(removed) || 0 };
  });
  const stat = `${files.length} file${files.length === 1 ? "" : "s"} changed, +${files.reduce((a, f) => a + f.added, 0)} −${files.reduce((a, f) => a + f.removed, 0)}`;
  return { diff: diff.output, stat, files, commits: log.output.trim().split("\n").filter(Boolean), truncated: diff.truncated };
}

/** Commit everything in the workspace to a ref outside the branch and copy it to the host, where the workcell cannot touch it. */
export async function checkpoint(cell: Cell, label: string): Promise<{ commit: string; label: string }> {
  const ran = await cellShell(cell, [
    // A workspace that began empty has no commit yet; its first checkpoint has no parent.
    "export GIT_INDEX_FILE=$(mktemp -u)", "(git rev-parse -q --verify HEAD >/dev/null && git read-tree HEAD; true)", "git add -A . >/dev/null 2>&1",
    `commit=$(git commit-tree $(git write-tree) $(git rev-parse -q --verify HEAD >/dev/null && echo -p HEAD) -m ${shellQuote(`checkpoint: ${label}`)})`, 'rm -f "$GIT_INDEX_FILE"',
    "git update-ref refs/shellfiend/checkpoints/$(date +%s) $commit", "echo $commit",
  ].join(" && "), { timeout_ms: 60_000 });
  const commit = ran.output.trim().split("\n").pop() || "";
  if (ran.code !== 0 || !/^[0-9a-f]{40}$/.test(commit)) throw new Error(`the checkpoint failed: ${ran.output.slice(-300)}`);
  await exportCommit(cell, commit, `refs/checkpoints/${Date.now()}`);
  emit("snapshot.created", `Checkpoint of ${cell.name}: ${label}`, { machine_id: cell.machine_id, cell_id: cell.id }, { commit, label });
  return { commit, label };
}

/** The bare repository on the host that receives a workcell's commits. Only fetched into, never run from. */
export function landingRepo(cell: Cell): string {
  return join(DATA_DIR, "landing", `${cell.id}.git`);
}

export async function exportCommit(cell: Cell, commit: string, ref: string): Promise<void> {
  const machine = machineOf(cell);
  const inside = `/export/${cell.id}-${Date.now()}.bundle`;
  const outside = join(DATA_DIR, "exports", `${cell.id}-out.bundle`);
  const made = await cellShell(cell, `git update-ref refs/shellfiend/export ${commit} && git bundle create ${inside} refs/shellfiend/export >/dev/null 2>&1`, { timeout_ms: 300_000 });
  if (made.code !== 0) throw new Error(`the Demiurge could not put the commits of the workcell in a bundle: ${made.output.slice(-300)}`);
  try {
    await dockerOk(["cp", `${machine.container}:${inside}`, outside]);
    const landing = landingRepo(cell);
    if (!existsSync(landing)) await run("git", ["init", "-q", "--bare", landing]);
    // A bundle carries objects and refs only: no hooks, no config. Fetching it runs nothing from the workcell.
    await run("git", ["-C", landing, "fetch", "-q", "--no-tags", outside, `+refs/shellfiend/export:${ref}`]);
  } finally {
    rmSync(outside, { force: true });
    await docker(["exec", "-u", "root", machine.container, "rm", "-f", inside]);
  }
}

/** Commit whatever the workcell left uncommitted and bring its branch to the host's landing repository. */
export async function exportBranch(cell: Cell): Promise<{ commit: string; landing: string; branch: string }> {
  if (!cell.workspace) throw new Error("this workcell has no repository");
  await cellShell(cell, "git add -A . && (git diff --cached --quiet || git commit -q -m 'Uncommitted work at export')", { timeout_ms: 60_000 });
  const head = (await cellShell(cell, "git rev-parse HEAD", { timeout_ms: 15_000 })).output.trim();
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error("the Demiurge could not read the HEAD of the workcell");
  await exportCommit(cell, head, `refs/heads/${cell.workspace.branch}`);
  return { commit: head, landing: landingRepo(cell), branch: cell.workspace.branch };
}

/**
 * Put a commit that is in a bare repository on the host into a workcell's workspace as a branch. This is how work
 * moves from one workcell to another: through the host, as objects and refs, never by one reading the other's files.
 */
export async function bringCommitInto(cell: Cell, bareRepo: string, commit: string, branch: string): Promise<void> {
  const machine = machineOf(cell);
  const name = `${cell.id}-in-${Date.now()}.bundle`;
  const bundle = join(DATA_DIR, "exports", name);
  await git(bareRepo, ["update-ref", "refs/heads/shellfiend-handed-over", commit]);
  await git(bareRepo, ["bundle", "create", bundle, "refs/heads/shellfiend-handed-over"]);
  try {
    await dockerOk(["cp", bundle, `${machine.container}:/import/${name}`]);
    await dockerOk(["exec", "-u", "root", machine.container, "chmod", "644", `/import/${name}`]);
    const ran = await cellShell(cell, `git fetch -q --no-tags /import/${name} ${shellQuote(`+refs/heads/shellfiend-handed-over:refs/heads/${branch}`)}`, { timeout_ms: 300_000 });
    if (ran.code !== 0) throw new Error(`the Demiurge could not put the commits into ${cell.name}: ${ran.output.slice(-300)}`);
  } finally {
    rmSync(bundle, { force: true });
    await docker(["exec", "-u", "root", machine.container, "rm", "-f", `/import/${name}`]);
  }
}

/** Bring the workcell's branch into the user's own repository as a new branch. Nothing is checked out or merged. */
export async function landBranch(cell: Cell): Promise<{ branch: string; commit: string }> {
  const { commit, landing, branch } = await exportBranch(cell);
  await run("git", ["-C", cell.workspace!.repo_path, "fetch", "-q", "--no-tags", landing, `+refs/heads/${branch}:refs/heads/${branch}`]);
  emit("workspace.landed", `The branch ${branch} from ${cell.name} is now in ${cell.workspace!.repo_path}`, { machine_id: cell.machine_id, cell_id: cell.id }, { commit, branch });
  return { branch, commit };
}

export async function rollback(cell: Cell, commit: string): Promise<void> {
  if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new Error("that is not the id of a commit");
  const ran = await cellShell(cell, `git read-tree -u --reset ${commit} && git clean -fdq && git reset -q`, { timeout_ms: 60_000 });
  if (ran.code !== 0) throw new Error(`the rollback failed: ${ran.output.slice(-300)}`);
  emit("snapshot.rollback", `The workspace of ${cell.name} was rolled back to the checkpoint ${commit.slice(0, 10)}`, { machine_id: cell.machine_id, cell_id: cell.id }, { commit });
}

export async function machineStats(machine: Machine): Promise<{ cpu_percent: number; memory_mb: number; pids: number; by_user: Record<string, { cpu: number; memory_mb: number; processes: number }> }> {
  const stats = await docker(["stats", "--no-stream", "--format", "{{.CPUPerc}}|{{.MemUsage}}|{{.PIDs}}", machine.container], { timeout_ms: 15_000 });
  const [cpu = "0", memory = "0", pids = "0"] = stats.stdout.trim().split("|");
  const memoryMatch = /^([\d.]+)\s*([KMG]i?B)/.exec(memory);
  const scale: Record<string, number> = { KiB: 1 / 1024, MiB: 1, GiB: 1024, KB: 1 / 1000, MB: 1, GB: 1000 };
  const ps = await execIn(machine.container, ["ps", "-eo", "user:32,pcpu,rss", "--no-headers"], { user: "root", timeout_ms: 15_000 });
  const byUser: Record<string, { cpu: number; memory_mb: number; processes: number }> = {};
  for (const line of ps.output.trim().split("\n")) {
    const [user, pcpu, rss] = line.trim().split(/\s+/);
    if (!user) continue;
    const entry = (byUser[user] ??= { cpu: 0, memory_mb: 0, processes: 0 });
    entry.cpu += Number(pcpu) || 0;
    entry.memory_mb += (Number(rss) || 0) / 1024;
    entry.processes += 1;
  }
  return { cpu_percent: parseFloat(cpu) || 0, memory_mb: memoryMatch ? parseFloat(memoryMatch[1]) * (scale[memoryMatch[2]] ?? 1) : 0, pids: Number(pids) || 0, by_user: byUser };
}

/** A new workcell on the same machine that starts from where this one is now, with its own goal. */
export async function forkCell(cell: Cell, goal: string, name?: string): Promise<Cell> {
  if (!cell.workspace) throw new Error("only a workcell with a repository can be forked");
  const saved = await checkpoint(cell, `fork point for: ${goal.slice(0, 60)}`);
  return createCell({
    machine_id: cell.machine_id, name: name || `${cell.name}-fork`, goal, model: cell.model, capabilities: { ...cell.capabilities }, exactly_these_capabilities: true, credentials: [...cell.credentials],
    who_decides: { ...cell.who_decides }, group: cell.group, open_repositories: [...cell.open_repositories], memory: cell.memory,
    limits: { ...cell.limits }, parent_cell: cell.id, from: { bare_repo: landingRepo(cell), ref: saved.commit, workspace: cell.workspace },
  });
}

/** Remove an ended workcell's Unix user and files from its machine, and its record. Its landed branches and events stay. */
export async function removeCell(cell: Cell): Promise<void> {
  if (["running", "waiting", "paused"].includes(cell.state)) throw new Error("kill the workcell before you remove it");
  // The helpers of a workcell work on its files, so they go with it.
  for (const helper of helpersIn(cell)) {
    if (["running", "waiting", "paused"].includes(helper.state)) throw new Error(`kill the helper ${helper.name} before you remove ${cell.name}`);
    await removeCell(helper);
  }
  const machine = machines.get(cell.machine_id);
  if (machine?.state === "running") {
    await execIn(machine.container, ["bash", "-c", `pkill -KILL -u ${cell.uid}; userdel -r ${cell.unix_user} 2>/dev/null; true`], { user: "root", timeout_ms: 30_000 });
  }
  // A workcell that is gone is on no channel. A team channel goes with the agent that it was made for.
  for (const channel of channels.all()) {
    if (channel.team_of === cell.id) channels.drop(channel.id);
    else if (channel.cells.includes(cell.id)) channels.save({ ...channel, cells: channel.cells.filter((id) => id !== cell.id) });
  }
  cells.drop(cell.id);
  emit("cell.removed", `The workcell ${cell.name} was removed`, { machine_id: cell.machine_id, cell_id: cell.id });
  // A machine that a workcell stood up for this one has no other use once it is empty.
  if (machine?.stood_up_by_cell && machine.state === "running" && cellsOf(machine.id).length === 0) await destroyMachine(machine);
}

/** At start, mark machines whose containers are gone, and end workcells that were mid-run when the control plane stopped. */
export async function reconcile(): Promise<void> {
  for (const machine of machines.all()) {
    if (machine.state === "stopped" || machine.state === "failed") continue;
    const seen = await docker(["inspect", machine.container, "--format", "{{.State.Running}}"]);
    if (seen.code !== 0 || seen.stdout.trim() !== "true") {
      machine.state = "stopped";
      machines.save(machine);
      emit("machine.lost", `The machine ${machine.name} is no longer running`, { machine_id: machine.id });
    } else {
      await attachProxy(machine.network_name).catch(() => {});
    }
  }
  for (const cell of cells.all()) {
    if (["running", "waiting", "paused"].includes(cell.state)) {
      setCellState(cell, "failed", `The workcell ${cell.name} stopped its work because the Demiurge started again`, { waiting_on: null });
    }
  }
}
