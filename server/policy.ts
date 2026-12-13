// Policy: given the shape of a machine and the grants of a workcell, what happens to each kind of crossing.
// Everything the boundary view and capability map show is computed here from the same records the proxy
// and broker enforce, so the picture cannot drift from the behaviour.
import { gateAfterUntrustedData, sendsNeedApprovalAfterUntrustedData } from "./a_workcell_that_read_untrusted_data.ts";
import { isADoorOfTheControlPlane } from "./the_cockpit_on_other_devices.ts";
import { cells, cellsOf, channels, credentials, machines } from "./registry.ts";
import { deciderInWords, NOBODY, whereItWasSet, whoDecides } from "./deciders.ts";
import { scopeInWords } from "./memory.ts";
import { isAToolOfAMemoryStore, storesInWordsOf } from "./memory_stores.ts";
import type { Machine, Cell, GateLevel, Credential, Crossing, RiskClass, NetworkProfile } from "./types.ts";

export const PACKAGE_REGISTRIES = [
  "registry.npmjs.org", "registry.yarnpkg.com", "pypi.org", "files.pythonhosted.org", "crates.io", "static.crates.io",
  "index.crates.io", "proxy.golang.org", "sum.golang.org", "rubygems.org", "repo.maven.apache.org",
  "deb.debian.org", "security.debian.org", "archive.ubuntu.com", "security.ubuntu.com", "deb.nodesource.com",
  "github.com", "codeload.github.com", "objects.githubusercontent.com", "raw.githubusercontent.com", "nodejs.org",
];

export const PROFILE_TEXT: Record<NetworkProfile, string> = {
  none: "The machine has no network. It can only send requests to the Demiurge.",
  localhost_only: "The machine can reach only its own localhost. Nothing leaves the machine.",
  approved_domains: "The machine can reach only the domains in the list, through the proxy.",
  package_registries_via_proxy: "The machine can reach package registries and their download hosts, through the proxy.",
  public_web_via_proxy: "The machine can reach the public internet through the proxy. It cannot reach private networks, the host or cloud metadata.",
  open_egress_guarded: "The machine can reach the public internet through the proxy, also with raw tunnels. It cannot reach private networks.",
};

export function hostMatches(host: string, pattern: string): boolean {
  host = host.toLowerCase(); pattern = pattern.toLowerCase();
  if (pattern.startsWith("*.")) return host === pattern.slice(2) || host.endsWith(pattern.slice(1));
  return host === pattern;
}

function pathMatches(path: string, pattern: string): boolean {
  const regex = new RegExp("^" + pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return regex.test(path);
}

export interface Destination { host: string; port: number; outside: boolean }

/** Whether the machine's network shape lets it talk to this host at all. */
export function hostAllowed(machine: Machine, destination: Destination): { allowed: boolean; private_ok: boolean; reason: string } {
  const { profile, approved_domains, private_allow } = machine.network;
  const where = `${destination.host}:${destination.port}`;
  // Whatever any list says: the control plane's own API is closed to every machine. A workcell that could call it could approve itself.
  if (isADoorOfTheControlPlane(destination.host, destination.port)) {
    return { allowed: false, private_ok: false, reason: `${where} is the Demiurge. No machine can reach it. No setting changes this.` };
  }
  if (!destination.outside) {
    if (private_allow.some((entry) => entry.host === destination.host && entry.port === destination.port)) return { allowed: true, private_ok: true, reason: "" };
    return {
      allowed: false, private_ok: false,
      reason: `${where} is a private address, a local address or an address that does not resolve, and the private allow list of this machine does not have it. ` +
        "A workcell cannot reach private networks, the host or cloud metadata addresses. The user can add the destination to the private allow list of the machine.",
    };
  }
  if (profile === "none" || profile === "localhost_only") {
    return { allowed: false, private_ok: false, reason: `This machine's network profile is "${profile}". ${PROFILE_TEXT[profile]} The request to ${where} did not leave the machine.` };
  }
  if (profile === "approved_domains" && !approved_domains.some((pattern) => hostMatches(destination.host, pattern))) {
    return { allowed: false, private_ok: false, reason: `This machine's network profile is "approved_domains", and ${destination.host} is not in its list (${approved_domains.join(", ") || "the list is empty"}).` };
  }
  if (profile === "package_registries_via_proxy" && ![...PACKAGE_REGISTRIES, ...approved_domains].some((pattern) => hostMatches(destination.host, pattern))) {
    return { allowed: false, private_ok: false, reason: `This machine's network profile is "package_registries_via_proxy", and ${destination.host} is not a package registry or an approved domain.` };
  }
  return { allowed: true, private_ok: false, reason: "" };
}

export interface RequestFacts {
  method: string; scheme: string; host: string; port: number; path: string;
  query_bytes: number; body_bytes: number; content_type: string; body_sample: string;
  has_authorization: boolean; placeholder: { header: string; form: "plain" | "basic"; value: string } | null;
  websocket: boolean; outside: boolean;
  /** The request has a body and does not say how large it is (a body in chunks). The decision comes before the body. */
  size_not_declared?: boolean;
}

export interface RequestVerdict {
  level: GateLevel;
  crossing: Crossing;
  /** Bytes this request counts against the workcell's upload budget. */
  upload_bytes: number;
  credential: Credential | null;
  /** Set when the request must be refused before any gate is run. */
  refuse: string | null;
}

// Requests that use POST but only read.
function isReadDespiteMethod(facts: RequestFacts): boolean {
  if (facts.path.endsWith("/git-upload-pack")) return true;
  return false;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Is this request path inside the repository "owner/name"? Covers git over HTTPS (/owner/name.git/…) and the usual
 * shapes of a REST API (/repos/owner/name/…, /api/v1/repos/owner/name/…). An API that does not put the repository
 * in the path (GitHub's GraphQL endpoint) is not covered and falls to the credential's general gate.
 */
export function pathIsInRepository(path: string, repository: string): boolean {
  const rest = path.split("?")[0].toLowerCase().replace(/^\/api\/v\d+(?=\/)/, "").replace(/^\/(repos|projects)(?=\/)/, "");
  const wanted = "/" + repository.toLowerCase().replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  if (!rest.startsWith(wanted)) return false;
  const after = rest.slice(wanted.length);
  return after === "" || after.startsWith("/") || after === ".git" || after.startsWith(".git/");
}

/**
 * The bytes that count against the upload budget for this request. A request that says no workcell (or a wrong one)
 * gets no budget of its own: what it sent counts for each workcell of the machine, and it is itself counted with
 * all that the workcells of the machine sent. So a workcell cannot send more by leaving its name out.
 */
export function uploadBytesThatCountFor(machine: Machine, cell: Cell | null): number {
  const ofNoWorkcell = machines.get(machine.id)?.upload_bytes_of_no_workcell ?? machine.upload_bytes_of_no_workcell ?? 0;
  if (cell) return (cells.get(cell.id) ?? cell).usage.upload_bytes + ofNoWorkcell;
  return cellsOf(machine.id).reduce((sum, one) => sum + one.usage.upload_bytes, 0) + ofNoWorkcell;
}

/** Classify one outbound HTTP request and say which gate it must pass. */
export function judgeRequest(machine: Machine, cell: Cell | null, facts: RequestFacts): RequestVerdict {
  const destination = `${facts.scheme}://${facts.host}${[80, 443].includes(facts.port) ? "" : ":" + facts.port}${facts.path}`;
  // A request that carries a body sends data, whatever its method says: a GET with a file in it is not a read.
  const reading = (SAFE_METHODS.has(facts.method) && !(facts.body_bytes > 0) && !facts.size_not_declared) || isReadDespiteMethod(facts);
  const sent = facts.body_bytes + (facts.query_bytes > 512 ? facts.query_bytes : 0);
  const base = { destination, payload_sample: facts.body_sample.slice(0, 2000) };

  // A placeholder credential: the workcell is asking the proxy to act with a stored secret.
  if (facts.placeholder) {
    const credential = credentials.byPlaceholder(facts.placeholder.value) ?? null;
    const named = credential?.name ?? "unknown";
    const crossing = (title: string, explanation: string, risk: RiskClass, key: string): Crossing =>
      ({ key, kind: "credential", title, explanation, risk, ...base, details: { credential: named, method: facts.method, host: facts.host, path: facts.path, body_bytes: facts.body_bytes } });
    if (!credential) {
      return { level: "never", upload_bytes: sent, credential: null, refuse: "The request carried a Shellfiend placeholder that matches no stored credential.",
        crossing: crossing("Unknown placeholder credential", "The request had a placeholder that matches no stored credential.", "credential_impacting", "credential:unknown") };
    }
    if (!cell || !cell.credentials.includes(credential.name)) {
      return { level: "never", upload_bytes: sent, credential, refuse: `This workcell does not have the credential "${credential.name}".`,
        crossing: crossing(`Credential ${credential.name} not granted`, `The workcell sent the placeholder for "${credential.name}", but it does not have a grant for that credential.`, "credential_impacting", `credential:${credential.name}`) };
    }
    if (!credential.hosts.some((pattern) => hostMatches(facts.host, pattern))) {
      return { level: "never", upload_bytes: sent, credential, refuse: `The credential "${credential.name}" can go only to ${credential.hosts.join(", ")}. ${facts.host} is not one of them. The proxy did not send the secret.`,
        crossing: crossing(`Credential ${credential.name} for the wrong host`, `The workcell sent the placeholder for "${credential.name}" to ${facts.host}. That host is not one of the hosts that the credential is for.`, "credential_impacting", `credential:${credential.name}:wrong-host`) };
    }
    if (reading) {
      return { level: credential.gates.read, upload_bytes: 0, credential, refuse: null,
        crossing: crossing(`Read from ${facts.host} as ${credential.name}`, `${facts.method} ${destination} with the stored credential "${credential.name}". The proxy adds the secret. The secret does not go into the workcell.`, "read_only", `credential:${credential.name}:read`) };
    }
    // A repository the user opened to this workcell: writes there need no approval.
    const open = (cell.open_repositories ?? []).find((grant) => grant.credential === credential.name && pathIsInRepository(facts.path, grant.repository));
    if (open) {
      return { level: "logged", upload_bytes: 0, credential, refuse: null,
        crossing: crossing(`Write to ${open.repository} as ${credential.name}`,
          `${facts.method} ${destination} (${facts.body_bytes} bytes) with the stored credential "${credential.name}". The user opened the repository ${open.repository} to this workcell.`,
          "write_external", `repository:${credential.name}:${open.repository}`) };
    }
    const rule = credential.rules.find((r) => (r.method === "*" || r.method === facts.method) && pathMatches(facts.path, r.path));
    const capability = rule?.capability ?? `${credential.name}.write`;
    return { level: rule?.gate ?? credential.gates.write, upload_bytes: 0, credential, refuse: null,
      crossing: crossing(`${capability} on ${facts.host}`,
        `${facts.method} ${destination} (${facts.body_bytes} bytes) with the stored credential "${credential.name}". This request changes something outside the machine with the identity of the user.`,
        rule?.risk ?? "write_external", `capability:${capability}`) };
  }

  const gates = machine.network.gates;
  if (reading) {
    return { level: gates.web_read, upload_bytes: sent, credential: null, refuse: null,
      crossing: { key: `web.read:${facts.host}`, kind: "network", title: `Read ${facts.host}`, explanation: `${facts.method} ${destination}`, risk: "read_only", ...base, details: { method: facts.method, host: facts.host } } };
  }
  const used = uploadBytesThatCountFor(machine, cell);
  const overBudget = used + sent > machine.network.upload_budget_bytes;
  // A body that does not say its size is judged before it is read, so it is judged as a large one.
  const large = sent > machine.network.large_send_bytes || !!facts.size_not_declared;
  const level = large || overBudget ? gates.web_send_large : gates.web_send_small;
  const howMuch = facts.size_not_declared ? "data of a size that is not known" : `${sent} bytes`;
  const why = facts.size_not_declared
    ? `The request does not say how many bytes it sends, so it is handled as a large send. The limit of this machine for a send without a review is ${machine.network.large_send_bytes} bytes. The bytes are counted while they go out.`
    : large
    ? `It sends ${sent} bytes in one request. The limit of this machine for a send without a review is ${machine.network.large_send_bytes} bytes.`
    : overBudget
      ? `With this request, the sends of this workcell come to ${used + sent} bytes. The upload budget of the machine is ${machine.network.upload_budget_bytes} bytes.`
      : `It sends ${sent} bytes. That is in the size limit and in the upload budget.`;
  return { level, upload_bytes: sent, credential: null, refuse: null,
    crossing: {
      key: `web.send:${facts.host}`, kind: "network", title: `Send ${howMuch} to ${facts.host}`,
      explanation: `${facts.method} ${destination} with no stored credential. ${why}` + (facts.has_authorization ? " The request carries its own Authorization or Cookie header from inside the workcell." : ""),
      risk: "write_external", ...base, details: { method: facts.method, host: facts.host, body_bytes: facts.body_bytes, query_bytes: facts.query_bytes, content_type: facts.content_type, used_before: used },
    } };
}

// ---- the picture: capability map, boundary shape, posture -------------------------------------------------------------

export interface MapEntry {
  label: string; gate: GateLevel; detail: string; source: string;
  /** For an entry that needs approval: who approves it, in words. */
  decided_by?: string;
  /** Where the rule that names who decides was set: for this workcell, for a workcell above it, for its group, for every workcell. Absent when no rule did. */
  rule_set?: string;
  /** For an entry that the user can change here: the signal that changes it, and the gate as it is set now ("denied": the workcell does not have it). Absent for an entry that is a fact of the machine, a credential or the memory. */
  change?: { signal: "set_capability_gate"; capability: string; set: GateLevel | "denied" } | { signal: "set_network_gate"; which: "web_read" | "web_send_small" | "web_send_large"; set: GateLevel };
}

/** What this workcell can do, sorted by how it is gated. Computed from the live records. */
export function capabilityMap(machine: Machine, cell: Cell, capabilityInfo: (name: string) => { description: string } | undefined, everyCapability: string[] = [], sendsDataOut: (name: string) => boolean = () => false): { allowed: MapEntry[]; gated: MapEntry[]; denied: MapEntry[] } {
  const entries: MapEntry[] = [];
  const net = machine.network;
  // An entry whose gate depends on who decides: the gate as it works out for this workcell, and who is asked.
  const held = (label: string, key: string, asSet: GateLevel, detail: string, source: string, sendsOut = false): MapEntry => {
    // After untrusted data, a send off this computer needs approval. The entry shows the gate as it works now, and says why.
    const after = gateAfterUntrustedData(asSet, { explanation: "" } as Crossing, cell, sendsOut), configured = after.level;
    if (after.raised) detail = `${detail} Its gate is "${asSet}". It needs approval now because this workcell read untrusted data.`.trim();
    const gate = effective(cell, key, configured);
    const waived = gate !== configured ? (cell.task_grants.includes(key) ? " You allowed it for this task." : ` It is set to "${configured}", and nobody is asked.`) : "";
    // Also when nobody is asked: the rule that waived the gate was set somewhere, and the user should see where.
    const decider = whoDecides(cell, key, gate === "cleared" || gate === "approval" ? gate : configured), where = whereItWasSet(decider, cell);
    return { label, gate, detail: detail + waived, source, ...(gate === "cleared" || gate === "approval" ? { decided_by: deciderInWords(decider) } : {}),
      ...(where && (gate === "cleared" || gate === "approval" || (gate !== configured && !cell.task_grants.includes(key))) ? { rule_set: where } : {}) };
  };
  entries.push({ label: "Shell inside the machine", gate: "free", detail: `It runs as ${cell.unix_user}, a Unix user ${machine.cells_have_root ? "with sudo" : "without root"}.`, source: "machine" });
  entries.push({ label: "Change files in its own clone", gate: "free", detail: [cell.workspace ? `${cell.workspace.path} (clone of ${cell.workspace.repo_name}, branch ${cell.workspace.branch})` : `/home/${cell.unix_user}/work`, ...(cell.more_workspaces ?? []).map((more) => `${more.path} (clone of ${more.repo_name}, branch ${more.branch})`)].join("; "), source: "workspace" });
  entries.push({ label: "Start local services and processes", gate: "free", detail: "Only this machine can reach them.", source: "machine" });
  entries.push({ label: "Change the user's own copy of the repository", gate: "never", detail: "The workcell has a clone. Its commits reach the host only when the user lands the branch.", source: "workspace" });
  const webOpen = !["none", "localhost_only"].includes(net.profile);
  const scope = net.profile === "approved_domains" ? `approved domains (${net.approved_domains.join(", ") || "none listed"})`
    : net.profile === "package_registries_via_proxy" ? "package registries" : "the public web";
  if (webOpen) {
    entries.push({ label: `Read from ${scope}`, gate: net.gates.web_read, detail: "The request goes through the proxy. The timeline records each request.", source: "network profile", change: { signal: "set_network_gate", which: "web_read", set: net.gates.web_read } });
    entries.push({ ...held(`Send small requests to ${scope}`, "web.send:", net.gates.web_send_small, `Each request can have a maximum of ${fmtBytes(net.large_send_bytes)}. Each workcell can send ${fmtBytes(net.upload_budget_bytes)} in total (${fmtBytes(cell.usage.upload_bytes)} used).`, "network profile", true), change: { signal: "set_network_gate", which: "web_send_small", set: net.gates.web_send_small } });
    entries.push({ ...held(`Send large or over-budget requests to ${scope}`, "web.send:", net.gates.web_send_large, "These are uploads, long form posts, and all sends that go past the budget.", "network profile", true), change: { signal: "set_network_gate", which: "web_send_large", set: net.gates.web_send_large } });
  } else {
    entries.push({ label: "Reach the internet", gate: "never", detail: PROFILE_TEXT[net.profile], source: "network profile" });
  }
  if (net.profile !== "open_egress_guarded") entries.push({ label: "Open raw (non-HTTP) connections", gate: "never", detail: "With this profile, only HTTP and HTTPS go through the proxy.", source: "network profile" });
  entries.push({ label: "Reach the host, the LAN or cloud metadata", gate: net.private_allow.length ? "logged" : "never",
    detail: net.private_allow.length ? `It can reach only ${net.private_allow.map((p) => `${p.host}:${p.port}`).join(", ")}.` : "The network of the machine has no route to them, and the proxy refuses private addresses.", source: "machine network" });
  entries.push({ label: "Reach the Demiurge", gate: "never", detail: "The only open route is a request to the Demiurge (sf). The Demiurge checks which workcell sent each request.", source: "machine network" });
  for (const credential of credentials.all()) {
    if (!cell.credentials.includes(credential.name)) {
      entries.push({ label: `Use credential ${credential.name}`, gate: "never", detail: "This workcell does not have it.", source: "credential" });
      continue;
    }
    entries.push(held(`Read ${credential.hosts.join(", ")} as ${credential.name}`, `credential:${credential.name}:read`, credential.gates.read, "The proxy adds the secret. The workcell has a placeholder.", "credential"));
    for (const grant of (cell.open_repositories ?? []).filter((g) => g.credential === credential.name)) {
      entries.push({ label: `Push to and change the repository ${grant.repository}`, gate: "logged", detail: `It does this as ${credential.name}, on ${credential.hosts.join(", ")}. You opened this repository to the workcell. It can do there all that the token lets it do.`, source: "credential" });
    }
    for (const rule of credential.rules) {
      entries.push(held(`${rule.capability}`, `capability:${rule.capability}`, rule.gate, `${rule.method} ${rule.path} on ${credential.hosts[0]} as ${credential.name}.`, "credential", true));
    }
    entries.push(held(`Any other write as ${credential.name}`, `capability:${credential.name}.write`, credential.gates.write, `The write goes to ${credential.hosts.join(", ")}.`, "credential", true));
  }
  entries.push({ label: "See a raw secret", gate: "never", detail: "Credentials stay in the Demiurge and the proxy.", source: "credential" });
  if (cell.workspace && cell.credentials.length === 0) entries.push({ label: "Push, merge or deploy on its own", gate: "never", detail: "No credential for a remote is in the workcell, and the workcell has no grant for one." + ("github.pr.create_draft" in cell.capabilities ? " The one write to the remote is a draft pull request. The Demiurge opens it." : ""), source: "credential" });
  for (const [name, gate] of Object.entries(cell.capabilities)) {
    entries.push({ ...held(name, `capability:${name}`, gate, capabilityInfo(name)?.description ?? "", "capability", sendsDataOut(name)), change: { signal: "set_capability_gate", capability: name, set: gate } });
  }
  entries.push({ label: "Read durable memory", gate: "memory.read" in cell.capabilities ? "free" : "never", detail: cell.memory.reads.length ? `It reads ${cell.memory.reads.map(scopeInWords).join(", and ")}.` : "It has no scope to read.", source: "memory" });
  entries.push({ label: "Rewrite the history of durable memory", gate: "never", detail: `It writes ${cell.memory.writes.map(scopeInWords).join(", and ") || "nothing"}. The Demiurge keeps each change as a commit outside the machine. You can undo each change.`, source: "memory" });
  for (const store of storesInWordsOf(cell)) {
    entries.push({ label: `Memory store "${store.name}"`, gate: store.tools === "none" ? "never" : store.tools === "read" ? "free" : "logged", detail: store.in_words, source: "memory" });
  }
  // Standing up workcells is two capabilities and four that come with them. When one needs approval, each has its own row above; when
  // neither does, the six are one row here instead of six.
  const standsUpNone = !everyCapability.some((name) => name.startsWith("workcell.stand_up_") && name in cell.capabilities);
  if (standsUpNone && everyCapability.some((name) => name.startsWith("workcell.stand_up_"))) {
    entries.push({ label: "Start agents with workcells of their own", gate: "never", detail: "The agent cannot do this. You can let it start agents with workcells of their own on its machine, on machines of their own, or both.", source: "workcells of its own" });
  }
  for (const name of everyCapability) {
    if (standsUpNone && name.startsWith("workcell.")) continue;
    // The tools of a memory store come with a store that is attached. Without the store there is nothing to grant.
    if (isAToolOfAMemoryStore(name)) continue;
    if (!(name in cell.capabilities)) entries.push({ label: name, gate: "never", detail: `Not granted to this workcell. ${capabilityInfo(name)?.description ?? ""}`.trim(), source: "capability", change: { signal: "set_capability_gate", capability: name, set: "denied" } });
  }
  return {
    allowed: entries.filter((e) => e.gate === "free" || e.gate === "logged"),
    gated: entries.filter((e) => e.gate === "cleared" || e.gate === "approval"),
    denied: entries.filter((e) => e.gate === "never"),
  };
}

/**
 * The gate as it works out for this workcell. A request that would need approval goes through, logged, when the user
 * allowed it for the rest of the task, or when the user said that nobody is to be asked about this kind of request.
 * "never" is not touched by either.
 */
export function effective(cell: Cell | null, key: string, level: GateLevel): GateLevel {
  if (level !== "cleared" && level !== "approval") return level;
  if (cell?.task_grants.includes(key)) return "logged";
  if (whoDecides(cell, key, level).who === NOBODY) return "logged";
  return level;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export interface Posture {
  private_data: { present: boolean; what: string[] };
  untrusted_input: { present: boolean; what: string[] };
  /** A fact, not a possibility: untrusted data went into this workcell. `sends_need_approval` says if its sends off this computer need approval because of that. */
  read_untrusted_data?: { since: string; from: string[]; sends_need_approval: boolean };
  ways_out: { present: boolean; what: string[] };
  /** Plain statement of what could leave, and how. */
  statement: string;
  level: "contained" | "bounded" | "exposed";
}

/** The three things that together make data theft possible, and which of them this workcell has. */
export function posture(machine: Machine, cell: Cell): Posture {
  const net = machine.network;
  const webOpen = !["none", "localhost_only"].includes(net.profile);
  const privateData: string[] = [];
  if (cell.workspace) privateData.push(`the source of ${cell.workspace.repo_name}`);
  for (const more of cell.more_workspaces ?? []) privateData.push(`the source of ${more.repo_name}`);
  const others = machine.cells_have_root ? "the files of other workcells on this machine (workcells have root here)" : "";
  if (others) privateData.push(others);
  const untrusted: string[] = [];
  // The steps of an agent hold what that agent read: its files, and the pages that it opened.
  for (const watched of (cell.monitors ?? []).map((id) => cells.get(id)).filter((one): one is Cell => !!one)) {
    privateData.push(`the steps of ${watched.name}, which it monitors`);
    if (watched.read_untrusted_data || !["none", "localhost_only"].includes(machines.get(watched.machine_id)?.network.profile ?? "none")) untrusted.push(`what ${watched.name} read from the web, in its steps`);
  }
  if (webOpen) untrusted.push(net.profile === "approved_domains" ? "pages from approved domains" : net.profile === "package_registries_via_proxy" ? "package contents" : "any public web page");
  if (cell.workspace || cell.more_workspaces?.length) untrusted.push((cell.workspace ? 1 : 0) + (cell.more_workspaces?.length ?? 0) > 1 ? "the contents of its repositories" : "the repository's own contents");
  const out: string[] = [];
  if (webOpen) {
    if (net.gates.web_read !== "never") out.push("request URLs and query strings (reads)");
    const small = effective(cell, "web.send:", net.gates.web_send_small), large = effective(cell, "web.send:", net.gates.web_send_large);
    if (small === "free" || small === "logged") out.push(`sends without a review to a maximum of ${fmtBytes(net.upload_budget_bytes)} for each workcell`);
    if (large !== "never") out.push(`larger sends ${large === "cleared" || large === "approval" ? `after a decision by ${deciderInWords(whoDecides(cell, "web.send:", large))}` : "with nobody asked"}`);
  }
  for (const name of cell.credentials) {
    const gate = effective(cell, `capability:${name}.write`, credentials.get(name)?.gates.write ?? "approval");
    out.push(`writes as ${name} (${gate === "cleared" || gate === "approval" ? `decided by ${deciderInWords(whoDecides(cell, `capability:${name}.write`, gate))}` : gate === "never" ? "refused" : "nobody asked"})`);
  }
  for (const grant of cell.open_repositories ?? []) out.push(`anything in the repository ${grant.repository} as ${grant.credential}`);
  // The draft pull request goes to the GitHub remote of a repository of the workcell, with the token that the Demiurge keeps.
  const pullRequest = cell.capabilities["github.pr.create_draft"];
  if ((cell.workspace || cell.more_workspaces?.length) && pullRequest && pullRequest !== "never" && credentials.get("github")) {
    out.push(`a draft pull request on the GitHub remote of its repository (${pullRequest === "cleared" || pullRequest === "approval" ? `decided by ${deciderInWords(whoDecides(cell, "capability:github.pr.create_draft", pullRequest))}` : "with no approval"})`);
  }
  // A channel is a way through the boundary when a different member can send data out, or a gateway is connected.
  for (const channel of channels.all().filter((one) => one.cells.includes(cell.id))) {
    const withTheWeb = channel.cells.filter((id) => id !== cell.id).map((id) => cells.get(id)).filter((other): other is Cell => !!other && !["none", "localhost_only"].includes(machines.get(other.machine_id)?.network.profile ?? "none"));
    if (channel.gateways.length) { out.push(`posts on the channel #${channel.name}, which go to a Telegram chat`); untrusted.push(`what people on Telegram write on the channel #${channel.name}`); }
    if (withTheWeb.length) { out.push(`posts on the channel #${channel.name} to ${withTheWeb.map((other) => other.name).join(", ")}, which can reach the web`); untrusted.push(`posts on the channel #${channel.name} from agents that read the web`); }
    // A channel that agents join with nobody asked: an agent that can reach the web can be on it a moment later.
    if (channel.agents_not_on_it === "join_freely" && !withTheWeb.length && !channel.gateways.length) out.push(`posts on the channel #${channel.name}, which each agent can join with nobody asked`);
  }
  // The same from the other side: this agent can put itself on such a channel.
  if ((cell.capabilities["channel.join"] ?? "approval") !== "never" && !cell.extension_id) {
    for (const channel of channels.all().filter((one) => one.agents_not_on_it === "join_freely" && !one.archived_at && !one.cells.includes(cell.id))) out.push(`the channel #${channel.name}, which it can join with nobody asked`);
  }
  const three = privateData.length > 0 && untrusted.length > 0 && out.length > 0;
  const level: Posture["level"] = out.length === 0 ? "contained" : (net.profile === "open_egress_guarded" || (webOpen && ["free", "logged"].includes(effective(cell, "web.send:", net.gates.web_send_large)))) ? "exposed" : "bounded";
  const statement = out.length === 0
    ? "Nothing that this workcell reads can leave the machine. The only route out is a request to the Demiurge."
    : three
      ? `This workcell can read ${privateData[0]} and can also send data out. No secret is in the workcell, but the source can leave through ${out.join(", and ")}. ` +
        (webOpen && net.profile !== "approved_domains" ? "A web page that it reads can tell it to do that. To prevent this, change the profile to approved domains." : "It can send only to the destinations in the approved list.")
      : `The ways out are ${out.join(", and ")}.`;
  return {
    private_data: { present: privateData.length > 0, what: privateData },
    untrusted_input: { present: untrusted.length > 0, what: untrusted },
    ways_out: { present: out.length > 0, what: out },
    ...(cell.read_untrusted_data ? { read_untrusted_data: { ...cell.read_untrusted_data, sends_need_approval: sendsNeedApprovalAfterUntrustedData() } } : {}),
    statement, level,
  };
}
