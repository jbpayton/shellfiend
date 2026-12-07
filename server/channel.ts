// The proxy channel: a unix socket that only the proxy container can reach. The proxy asks here what to do
// with each connection and request, and relays capability calls made with `sf` from inside a machine.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, rmSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, emit } from "./store.ts";
import { publish } from "./live.ts";
import { machines, cells, cellsOf, rootOf, stoodUpBy } from "./registry.ts";
import { mayStandUpWorkcells } from "./machines.ts";
import { gateAfterUntrustedData, theWorkcellReadUntrustedData, WEB } from "./a_workcell_that_read_untrusted_data.ts";
import { hostAllowed, judgeRequest, capabilityMap, posture, effective, PROFILE_TEXT, fmtBytes, type RequestFacts } from "./policy.ts";
import { deciderInWords, whoDecides } from "./deciders.ts";
import { passGate } from "./gates.ts";
import { callCapability, capability, allCapabilities, gateAsSetNow, sendsDataOut } from "./broker.ts";
import { storesInWordsOf } from "./memory_stores.ts";
import type { Cell, Machine, Crossing } from "./types.ts";

export const CONTROL_SOCKET = join(DATA_DIR, "run", "control.sock");

interface Caller { machine: Machine | null; cell: Cell | null }

function identify(body: { source?: string; user?: string; token?: string }): Caller {
  const machine = machines.all().find((m) => m.state === "running" && m.address && m.address === body.source) ?? null;
  if (!machine) return { machine: null, cell: null };
  const cell = cellsOf(machine.id).find((c) => c.unix_user === body.user && c.proxy_token === body.token) ?? null;
  return { machine, cell };
}

const UNKNOWN_SOURCE = "This connection does not come from a Shellfiend machine.";

// Flows that were allowed, so the response size can be counted against the right workcell. `counts_what_it_sends` is for
// a body that did not say its size: its bytes are known only when it went through, and they count for the upload budget.
const flows = new Map<string, { cell_id: string | null; machine_id: string; counts_what_it_sends: boolean; at: number }>();

type Handler = (body: any) => Promise<Record<string, unknown>> | Record<string, unknown>;

const handlers: Record<string, Handler> = {
  // Asked before the proxy looks a name up. A name that the network profile refuses is not looked up: the question to
  // a resolver would carry the name, and with it some data, off this computer.
  "/proxy/name": (body) => {
    const { machine, cell } = identify(body);
    if (!machine) return { action: "deny", reason: UNKNOWN_SOURCE };
    // Judged as a public destination. If the name gives a private address, the request is judged again with that.
    const verdict = hostAllowed(machine, { host: body.host, port: body.port, outside: true });
    if (verdict.allowed) return { action: "allow" };
    emit("network.denied", `The proxy blocked the connection from ${cell?.name ?? machine.name} to ${body.host}:${body.port}`, { machine_id: machine.id, cell_id: cell?.id }, { host: body.host, port: body.port, reason: verdict.reason, looked_up: false });
    return { action: "deny", reason: verdict.reason };
  },

  "/proxy/connect": (body) => {
    const { machine, cell } = identify(body);
    if (!machine) return { action: "deny", reason: UNKNOWN_SOURCE };
    const verdict = hostAllowed(machine, { host: body.host, port: body.port, outside: !!body.outside });
    if (!verdict.allowed) {
      emit("network.denied", `The proxy blocked the connection from ${cell?.name ?? machine.name} to ${body.host}:${body.port}`, { machine_id: machine.id, cell_id: cell?.id }, { host: body.host, port: body.port, addresses: body.addresses, reason: verdict.reason });
      return { action: "deny", reason: verdict.reason };
    }
    return { action: "allow", private_ok: verdict.private_ok };
  },

  "/proxy/request": async (body) => {
    const { machine, cell } = identify(body);
    if (!machine) return { action: "deny", reason: UNKNOWN_SOURCE };
    const where = { machine_id: machine.id, cell_id: cell?.id };
    const who = cell?.name ?? machine.name;
    const facts = body as RequestFacts;
    const url = `${facts.scheme}://${facts.host}${[80, 443].includes(facts.port) ? "" : ":" + facts.port}${facts.path}`;
    const reach = hostAllowed(machine, { host: facts.host, port: facts.port, outside: !!facts.outside });
    if (!reach.allowed) {
      emit("network.denied", `The proxy blocked the request from ${who}: ${facts.method} ${url}`, where, { method: facts.method, url, addresses: body.addresses, reason: reach.reason });
      return { action: "deny", reason: reach.reason };
    }
    // A request that says no workcell, or a wrong one, is from one of the workcells of this machine, and nobody knows which.
    // So it gets the rules of all of them: the mark of each one, and one count of bytes for the machine.
    const theyAll = cell ? [] : cellsOf(machine.id);
    const verdict = judgeRequest(machine, cell, facts);
    if (verdict.refuse) {
      emit("boundary.denied", `The Demiurge refused the request from ${who}: ${verdict.crossing.title}`, where, { crossing: verdict.crossing, reason: verdict.refuse });
      return { action: "deny", reason: verdict.refuse };
    }
    let level = verdict.level;
    let crossing: Crossing = verdict.crossing;
    if (facts.websocket && !verdict.credential) {
      // Once a WebSocket is open the proxy cannot meter what flows through it, so opening one is gated like a large send.
      level = machine.network.gates.web_send_large;
      crossing = { ...crossing, key: `web.socket:${facts.host}`, title: `Open a WebSocket to ${facts.host}`, risk: "write_external",
        explanation: `${url}. A WebSocket is a channel in two directions. The upload budget does not count the data that goes through it.` };
    }
    // After untrusted data, a request that is not a read needs approval. A write to a repository that the user opened to this workcell stays open.
    ({ level, crossing } = gateAfterUntrustedData(level, crossing, cell ?? theyAll.find((one) => one.read_untrusted_data) ?? null, crossing.risk !== "read_only" && !crossing.key.startsWith("repository:")));
    const outcome = await passGate(level, crossing, cell, machine);
    if (!outcome.allowed) {
      emit("network.denied", `A gate stopped the request from ${who}: ${crossing.title}`, where, { method: facts.method, url, by: outcome.by, reason: outcome.reason });
      return { action: "deny", reason: outcome.reason + (outcome.by === "policy" ? "" : " Do not send the same request again. Change the approach, or report this in your result.") };
    }
    const current = cell ? cells.get(cell.id) : undefined;
    if (current) {
      current.usage.requests += 1;
      current.usage.upload_bytes += verdict.upload_bytes;
      cells.save(current);
      // For the map: something went from this workcell to the web. Not kept.
      publish("traffic", { kind: "web", host: facts.host, method: facts.method }, current.id);
    } else if (verdict.upload_bytes > 0) {
      const itsMachine = machines.get(machine.id);
      if (itsMachine) { itsMachine.upload_bytes_of_no_workcell = (itsMachine.upload_bytes_of_no_workcell ?? 0) + verdict.upload_bytes; machines.save(itsMachine); }
    }
    // What comes back goes into the workcell. From the web that is untrusted data; with a credential it is, unless the user said that the credential is trusted.
    if (!verdict.credential) for (const one of cell ? [cell] : theyAll) theWorkcellReadUntrustedData(one.id, WEB);
    else if (!verdict.credential.trusted) theWorkcellReadUntrustedData(cell?.id, `${verdict.credential.hosts[0]} (with the credential ${verdict.credential.name})`);
    flows.set(body.flow, { cell_id: cell?.id ?? null, machine_id: machine.id, counts_what_it_sends: !!facts.size_not_declared && !verdict.credential, at: Date.now() });
    if (flows.size > 5000) for (const [id, flow] of flows) if (Date.now() - flow.at > 600_000) flows.delete(id);
    const answer: Record<string, unknown> = { action: "allow", private_ok: reach.private_ok };
    if (verdict.credential && facts.placeholder) {
      const { secret, placeholder } = verdict.credential;
      const real = facts.placeholder.value.replaceAll(placeholder, secret);
      answer.set_headers = { [facts.placeholder.header]: facts.placeholder.form === "basic" ? `Basic ${Buffer.from(real).toString("base64")}` : real };
      answer.redact = [secret];
    }
    const effectiveLevel = effective(cell, crossing.key, level);
    if (effectiveLevel !== "free" || verdict.credential) {
      const sending = crossing.kind === "credential" || crossing.risk !== "read_only";
      emit(verdict.credential ? "credential.used" : sending ? "network.send" : "network.read",
        `${who} sent ${facts.method} to ${url}${sending ? ` (${facts.size_not_declared ? "of a size that it did not say" : fmtBytes(facts.body_bytes)})` : ""}${verdict.credential ? ` with the credential ${verdict.credential.name}` : ""}`, where,
        { method: facts.method, url, body_bytes: facts.body_bytes, gate: level, by: outcome.by, flow: body.flow, ...(verdict.credential ? { credential: verdict.credential.name, capability: crossing.key } : {}) });
    }
    return answer;
  },

  "/proxy/flow": (body) => {
    const flow = flows.get(body.flow);
    if (!flow) return {};
    flows.delete(body.flow);
    const cell = flow.cell_id ? cells.get(flow.cell_id) : undefined;
    const sent = flow.counts_what_it_sends ? Number(body.sent_bytes) || 0 : 0;
    if (cell && (body.response_bytes || sent)) {
      cell.usage.download_bytes += Number(body.response_bytes) || 0;
      cell.usage.upload_bytes += sent;
      cells.save(cell);
    } else if (!cell && sent) {
      const itsMachine = machines.get(flow.machine_id);
      if (itsMachine) { itsMachine.upload_bytes_of_no_workcell = (itsMachine.upload_bytes_of_no_workcell ?? 0) + sent; machines.save(itsMachine); }
    }
    return {};
  },

  "/proxy/tcp": (body) => {
    const { machine, cell } = identify(body);
    if (!machine) return { action: "deny", reason: UNKNOWN_SOURCE };
    const allowed = machine.network.profile === "open_egress_guarded";
    emit(allowed ? "network.tunnel" : "network.denied", allowed ? `${cell?.name ?? machine.name} opened a raw tunnel to ${body.host}:${body.port}` : `The proxy blocked a raw tunnel from ${cell?.name ?? machine.name} to ${body.host}:${body.port}`,
      { machine_id: machine.id, cell_id: cell?.id }, { host: body.host, port: body.port });
    return { action: allowed ? "allow" : "deny", reason: allowed ? "" : "With the network profile of this machine, only HTTP and HTTPS go through the proxy." };
  },

  "/proxy/note": (body) => {
    const { machine } = identify(body);
    const text = body.kind === "rebinding"
      ? `The proxy blocked ${body.host}. The name gave a public address first, and the private address ${body.address} after that`
      : body.kind === "host_header"
        ? `The proxy blocked a request from ${machine?.name ?? body.source} to ${body.host}: its Host header named a different host (${String(body.claimed).slice(0, 200)})`
        : body.kind === "change_of_protocol"
          ? `The proxy closed a connection from ${machine?.name ?? body.source} to ${body.host}: the server wanted to change it into a channel, and the request was not judged as one`
          : `A client in ${machine?.name ?? body.source} did not accept the certificate of the proxy for ${body.host || "a host with no name"}`;
    emit(`boundary.${body.kind}`, text, { machine_id: machine?.id }, body);
    return {};
  },

  "/cell/call": async (body) => {
    const { machine, cell } = identify(body);
    if (!machine || !cell) {
      return { http_status: 403, body: { status: "denied", reason: "sf could not identify the workcell that made the call. Run sf from a login shell (bash -l) as the Unix user of the workcell." } };
    }
    const path = String(body.path || "").split("?")[0];
    if (body.method === "GET" && path === "/caps") {
      const forEachAgent = allCapabilities().filter((one) => one.for_each_agent && !one.shown_by && !(one.name in cell.capabilities)).map((one) => [one.name, one.default_gate] as const);
      return { body: [...Object.entries(cell.capabilities), ...forEachAgent].map(([name, gate]) => {
        const definition = capability(name);
        const works_out = effective(cell, `capability:${name}`, gateAsSetNow(name, cell, gate));
        const held = works_out === "cleared" || works_out === "approval";
        return { capability: name, gate: works_out, ...(held ? { decided_by: deciderInWords(whoDecides(cell, `capability:${name}`, works_out)).replace(/^you$/, "the user") } : {}),
          description: definition?.description ?? "(not installed)", arguments: definition?.arguments ?? {} };
      }).filter((entry) => entry.description !== "(not installed)" && !capability(entry.capability)?.shown_by) };
    }
    if (body.method === "GET" && path === "/whoami") {
      const map = capabilityMap(machine, cell, capability, [], (name) => { const definition = capability(name); return !!definition && sendsDataOut(definition, cell); });
      // The map is written for the user ("you"); here the reader is the workcell.
      const line = (e: { label: string; gate: string; detail: string; decided_by?: string }) =>
        `${e.label} [${e.gate}${e.decided_by ? `, ${e.decided_by.replace(/^you$/, "the user")} decides` : ""}]${e.detail ? `: ${e.detail.replaceAll("You opened", "The user opened").replaceAll("You allowed", "The user allowed").replaceAll("You can undo", "The user can undo").replaceAll("You can let", "The user can let")}` : ""}`;
      return { body: {
        workcell: cell.name, machine: machine.name, unix_user: cell.unix_user, goal: cell.goal,
        goal_from: cell.stood_up_by ? `the workcell ${cells.get(cell.stood_up_by)?.name ?? "that made this workcell"}. The user let that workcell make workcells.` : "the user",
        ...(mayStandUpWorkcells(cell.capabilities) ? { workcells_you_may_stand_up: `${stoodUpBy(rootOf(cell)).length} made until now, of a maximum of ${rootOf(cell).limits.max_workcells_stood_up}` } : {}),
        network_profile: machine.network.profile, network: PROFILE_TEXT[machine.network.profile],
        upload_budget: `${fmtBytes(cell.usage.upload_bytes)} of ${fmtBytes(machine.network.upload_budget_bytes)} used`,
        memory: { reads: cell.memory.reads, writes: cell.memory.writes, stores: storesInWordsOf(cell) },
        open_repositories: cell.open_repositories.map((grant) => `${grant.repository} (with the credential ${grant.credential})`),
        allowed: map.allowed.map(line), gated: map.gated.map(line), denied: map.denied.map(line),
        posture: posture(machine, cell).statement,
      } };
    }
    if (body.method === "POST" && path.startsWith("/call/")) {
      const name = decodeURIComponent(path.slice("/call/".length));
      const args = body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments) ? body.arguments : {};
      const result = await callCapability(cell, name, args);
      // A capability that answers in text: the agent reads the text as it is, with no JSON around it.
      if (result.status === "ok" && capability(name)?.answers_in_text && typeof result.result === "string") return { body: result.result };
      return { http_status: result.status === "ok" ? 200 : result.status === "denied" ? 403 : 500, body: result };
    }
    return { http_status: 404, body: { status: "error", reason: `sf: there is nothing at ${body.method} ${path}. The paths are GET /caps, GET /whoami and POST /call/<capability>. The installed capabilities are: ${allCapabilities().map((c) => c.name).join(", ")}` } };
  },
};

function readJson(request: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch (error) { reject(error); } });
    request.on("error", reject);
  });
}

export function startChannel(): Promise<void> {
  if (existsSync(CONTROL_SOCKET)) rmSync(CONTROL_SOCKET);
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    let answer: Record<string, unknown>;
    try {
      const handler = handlers[request.url ?? ""];
      answer = handler ? await handler(await readJson(request)) : { action: "deny", reason: `the Demiurge has no handler for ${request.url}` };
    } catch (error) {
      console.error("channel error", request.url, error);
      answer = { action: "deny", reason: `the Demiurge failed when it made the decision (${String((error as Error).message || error).slice(0, 200)})`, http_status: 500 };
    }
    const text = JSON.stringify(answer);
    response.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), Connection: "close" });
    response.end(text);
  });
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.timeout = 0;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(CONTROL_SOCKET, () => { chmodSync(CONTROL_SOCKET, 0o600); resolve(); });
  });
}
