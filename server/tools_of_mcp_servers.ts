// Tools of MCP servers for agents. An MCP server is a program that gives tools through the Model Context Protocol.
// The user adds one to the Demiurge: a command that the Demiurge runs on this computer, or an http address. The server
// stays outside the machines, and so do its credentials. Each tool becomes a capability with a gate, like every other
// way out of a workcell: an agent calls `sf call mcp.<server>.<tool>`, the gate is passed, and the Demiurge makes the call.
//
// Two rules that are specific to MCP:
// - A new tool waits at the gate "approval" until the user gives it a different gate: nobody knows what a tool of
//   a program that is not ours does.
// - An agent sees only the description that the user accepted. If the server gives a different description or
//   different arguments later, the tool stops until the user looks at the change. A changed description is a known
//   way to turn an accepted tool against its user.
//
// The protocol is JSON-RPC 2.0: lines of JSON on the standard input and output of a program, or POST requests to an
// address (with an answer in JSON or as a stream of events). It is written here directly; there is no library.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { gateAsSetNow, registerCapability, unregisterCapability, requireString } from "./broker.ts";
import { announceChange, credentials } from "./registry.ts";
import { effective } from "./policy.ts";
import { emit, get, list, now, put, remove } from "./store.ts";
import { addressOfTheLoginPage, findTheLoginService, protectionOfOneLogin, registerAtTheLoginService, tokensAgain, tokensForTheCode, type LoginService, type Tokens } from "./the_login_of_an_mcp_server_in_a_browser.ts";
import { GATE_LEVELS } from "./types.ts";
import type { Cell, GateLevel } from "./types.ts";

const PROTOCOL_VERSION = "2025-06-18";
/** The time that a server gets to say hello and to give its list of tools. A call of a tool has no limit of time here. */
const SECONDS_FOR_THE_START = 60;
const LIST_OF_TOOLS = "mcp.tools";

export interface ToolOfAnMcpServer {
  name: string;
  /** The description and the arguments that the user accepted. Agents see these and no others. */
  description: string;
  input_schema: Record<string, unknown>;
  fingerprint: string;
  gate: GateLevel;
  /**
   * The tool only reads: it changes nothing at the server and sends nothing on. The server says this about the tool,
   * and the user can change it. A tool that only reads needs no approval after the workcell read untrusted data.
   */
  only_reads?: boolean;
  /** What the server gives now, when that is not what the user accepted. The tool does not work while this is here. */
  changed_to?: { description: string; input_schema: Record<string, unknown>; fingerprint: string };
  /** The server no longer gives this tool. */
  gone?: boolean;
}

/** The login of a server at an address, in a browser. No secret is here: each token is a stored credential, named here. */
export interface LoginOfAnMcpServer {
  /** The server wants a login, and there is none that works. The user starts one in the cockpit. */
  wanted: boolean;
  service: LoginService;
  /** The id that the login service gave to the Demiurge, or that the user got from the service and gave here. */
  client_id?: string;
  client_id_is_from_the_user?: boolean;
  /** The return address that the id was registered with. A different address needs a new registration. */
  registered_for?: string;
  client_secret_credential?: string;
  /** The stored credential with the token that gets a new token. */
  again_credential?: string;
  runs_out_at?: string;
  logged_in_at?: string;
}

export interface McpServer {
  id: string;
  way: "command" | "http";
  /** For "command": the command line that starts the server. The Demiurge runs it, with all that the Demiurge can reach. */
  command?: string;
  /** For "command": variables of the environment, each with the name of a stored credential. The server gets the secret. */
  environment?: Record<string, string>;
  /** For "http": the address of the server, and the stored credential that goes in the Authorization header. */
  url?: string;
  key_credential?: string;
  /** For "http": there when the server wants a login in a browser and not a key that the user stores. */
  login?: LoginOfAnMcpServer;
  on: boolean;
  tools: ToolOfAnMcpServer[];
  /** What the server said about itself. Shown to the user only. */
  says_it_is?: string;
  /** Why the last try to speak with it failed. Empty when it answered. */
  fault?: string;
  /** The user said that what the tools of this server give back is trusted. Absent: it is untrusted data. */
  trusted?: boolean;
}

interface Told { name: string; description: string; input_schema: Record<string, unknown>; only_reads?: boolean }

export const mcpServers = (): McpServer[] => list<McpServer>("mcp_server").sort((a, b) => a.id.localeCompare(b.id));
const save = (server: McpServer): McpServer => { put("mcp_server", server.id, server); announceChange("mcp_server", server.id); return server; };
const nameOfCapability = (server: string, tool: string): string => `mcp.${server}.${tool.replace(/[^\w.-]/g, "_")}`;
const whereItIs = (server: McpServer): string => server.way === "http" ? `at ${server.url}` : `the program \`${server.command}\` on the computer of the Demiurge`;

/** The same value gives the same text, in whatever order the server wrote the names. */
function inOneOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inOneOrder);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, inOneOrder((value as Record<string, unknown>)[key])]));
  return value;
}
// What the server says about "only reads" is not in the fingerprint: it is not text that an agent reads.
const fingerprintOf = (tool: Told): string => createHash("sha256").update(JSON.stringify(inOneOrder([tool.name, tool.description, tool.input_schema]))).digest("hex");

// ---- speaking with a server ----------------------------------------------------------------------------------------------

interface Connection { request(method: string, params?: unknown, seconds?: number): Promise<any>; notify(method: string, params?: unknown): Promise<void>; close(): void }
const connections = new Map<string, Promise<Connection>>();

function overStandardInputAndOutput(server: McpServer, onListChanged: () => void): Connection {
  const environment: Record<string, string | undefined> = { ...process.env };
  for (const [name, credential] of Object.entries(server.environment ?? {})) {
    const stored = credentials.get(credential);
    if (!stored) throw new Error(`there is no stored credential "${credential}" for the variable ${name}`);
    environment[name] = stored.secret;
  }
  const child: ChildProcessWithoutNullStreams = spawn(server.command!, { shell: true, env: environment, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  let next = 1, kept = "", lastWords = "", ended: Error | null = null, closedOnPurpose = false;
  const end = (why: string) => {
    ended = new Error(why);
    for (const one of waiting.values()) one.reject(ended);
    waiting.clear();
    // After a close on purpose, the place in the list can hold a newer connection already.
    if (!closedOnPurpose) connections.delete(server.id);
  };
  child.on("error", (error) => end(`the command did not start: ${error.message}`));
  child.on("exit", (code) => end(`the program of the MCP server stopped${code === null ? "" : ` with code ${code}`}${lastWords ? `. Its last words: ${lastWords.trim().slice(-300)}` : ""}`));
  child.stdin.on("error", () => {});
  child.stderr.on("data", (data) => { lastWords = (lastWords + String(data)).slice(-2000); });
  child.stdout.on("data", (data) => {
    kept += String(data);
    for (let at = kept.indexOf("\n"); at >= 0; at = kept.indexOf("\n")) {
      const line = kept.slice(0, at).trim();
      kept = kept.slice(at + 1);
      if (!line) continue;
      let message: any;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
        const one = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) one?.reject(new Error(String(message.error.message ?? "the server gave an error"))); else one?.resolve(message.result);
      } else if (message.id !== undefined && message.method) {
        // The server asks us for something. We answer a ping. We give no model, no files and no questions to the user.
        child.stdin.write(`${JSON.stringify(message.method === "ping" ? { jsonrpc: "2.0", id: message.id, result: {} } : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "this client does not do that" } })}\n`);
      } else if (message.method === "notifications/tools/list_changed") onListChanged();
    }
  });
  return {
    request: (method, params, seconds) => new Promise((resolve, reject) => {
      if (ended) return reject(ended);
      const id = next++;
      const timer = seconds ? setTimeout(() => { waiting.delete(id); reject(new Error(`the MCP server did not answer "${method}" in ${seconds} seconds`)); }, seconds * 1000) : null;
      waiting.set(id, { resolve: (value) => { if (timer) clearTimeout(timer); resolve(value); }, reject: (error) => { if (timer) clearTimeout(timer); reject(error); } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })}\n`);
    }),
    notify: async (method, params) => { if (!ended) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) })}\n`); },
    close: () => { closedOnPurpose = true; ended ??= new Error("the connection is closed"); child.kill(); },
  };
}

function overHttp(server: McpServer): Connection {
  let next = 1, session = "", version = "";
  const send = async (body: Record<string, unknown>, seconds?: number, withANewToken = false): Promise<any> => {
    // The record can be newer than this connection: a login puts a key there.
    let record = get<McpServer>("mcp_server", server.id) ?? server;
    if (!withANewToken && record.login?.again_credential && record.login.runs_out_at && Date.parse(record.login.runs_out_at) - Date.now() < 30_000) { await aNewTokenFor(server.id); record = get<McpServer>("mcp_server", server.id) ?? record; }
    const key = record.key_credential ? credentials.get(record.key_credential) : null;
    if (record.key_credential && !key) throw new Error(`there is no stored credential "${record.key_credential}"`);
    let response: Response;
    try {
      response = await fetch(server.url!, {
        method: "POST", body: JSON.stringify(body), ...(seconds ? { signal: AbortSignal.timeout(seconds * 1000) } : {}),
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(key ? { Authorization: `Bearer ${key.secret}` } : {}), ...(session ? { "Mcp-Session-Id": session } : {}), ...(version ? { "MCP-Protocol-Version": version } : {}) },
      });
    } catch (error) { throw new Error(`the MCP server at ${server.url} did not answer (${String((error as Error).message || error).slice(0, 120)})`); }
    if (response.headers.get("mcp-session-id")) session = response.headers.get("mcp-session-id")!;
    if (!response.ok) {
      // The server forgot the session: the next request makes a new one.
      if (response.status === 404 && session) connections.delete(server.id);
      if (response.status === 401) {
        const said = response.headers.get("www-authenticate") ?? "";
        await response.body?.cancel().catch(() => {});
        // The token ran out before its time: get a new one and ask one more time.
        if (!withANewToken && record.login?.again_credential && await aNewTokenFor(server.id)) return send(body, seconds, true);
        // The server can name a login service. Then it wants a login in a browser, which only the user can do.
        const service = await findTheLoginService(server.url!, said);
        if (service) {
          const latest = get<McpServer>("mcp_server", server.id);
          if (latest) save({ ...latest, login: { ...latest.login, service, wanted: true }, fault: WANTS_A_LOGIN });
          connections.delete(server.id);
          throw new TheServerWantsALogin(server.id);
        }
      }
      throw new Error(`the MCP server at ${server.url} answered ${response.status}${response.status === 401 || response.status === 403 ? ". It wants a key: store one as a credential and give its name here" : ""}`);
    }
    if (body.id === undefined) { await response.body?.cancel().catch(() => {}); return undefined; }
    const answerIn = (message: any): { found: boolean; value?: any } => {
      if (message?.id !== body.id) return { found: false };
      if (message.error) throw new Error(String(message.error.message ?? "the server gave an error"));
      return { found: true, value: message.result };
    };
    if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return answerIn(await response.json()).value;
    // A stream of events: the answer is the event that has the id of the request. Other events are not for us.
    const decoder = new TextDecoder();
    let text = "";
    for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(part, { stream: true }).replace(/\r\n/g, "\n");
      for (let at = text.indexOf("\n\n"); at >= 0; at = text.indexOf("\n\n")) {
        const data = text.slice(0, at).split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        text = text.slice(at + 2);
        if (!data) continue;
        let message: any;
        try { message = JSON.parse(data); } catch { continue; }
        const answer = answerIn(message);
        if (answer.found) { await response.body?.cancel().catch(() => {}); return answer.value; }
      }
    }
    throw new Error(`the MCP server at ${server.url} closed the stream with no answer`);
  };
  return {
    request: async (method, params, seconds) => {
      const result = await send({ jsonrpc: "2.0", id: next++, method, ...(params === undefined ? {} : { params }) }, seconds);
      if (method === "initialize") version = String(result?.protocolVersion ?? PROTOCOL_VERSION);
      return result;
    },
    notify: async (method, params) => { await send({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }, SECONDS_FOR_THE_START); },
    close: () => {},
  };
}

// ---- the login of a server in a browser -------------------------------------------------------------------------------

const WANTS_A_LOGIN = "This server wants a login. Push \"Log in\" and say yes on the page of its login service.";
class TheServerWantsALogin extends Error { constructor(id: string) { super(`the MCP server "${id}" wants a login in a browser. The user starts it in the cockpit, in "MCP servers"`); } }
const nameOfTheLoginCredential = (id: string, what: "login" | "login_again" | "login_client"): string => `mcp_${id.replace(/-/g, "_")}_${what}`;

function storeASecretOfALogin(name: string, secret: string, host: string, description: string): string {
  const before = credentials.get(name);
  credentials.save({ name, description, hosts: [host.toLowerCase()], secret, placeholder: before?.placeholder ?? `sf-placeholder-${name}-${randomBytes(6).toString("hex")}`, gates: before?.gates ?? { read: "logged", write: "approval" }, rules: before?.rules ?? [], created_at: before?.created_at ?? now() });
  return name;
}
function dropTheSecretsOfALogin(id: string): void {
  for (const what of ["login", "login_again", "login_client"] as const) if (credentials.get(nameOfTheLoginCredential(id, what))) credentials.drop(nameOfTheLoginCredential(id, what));
}
const clientOf = (login: LoginOfAnMcpServer): { client_id: string; client_secret?: string } => ({ client_id: login.client_id!, ...(login.client_secret_credential && credentials.get(login.client_secret_credential) ? { client_secret: credentials.get(login.client_secret_credential)!.secret } : {}) });

/** Put the tokens of a login in stored credentials and their names in the record. */
function keepTheTokens(server: McpServer, login: LoginOfAnMcpServer, tokens: Tokens): McpServer {
  const key = storeASecretOfALogin(nameOfTheLoginCredential(server.id, "login"), tokens.access_token, new URL(server.url!).hostname, `The login of the MCP server ${server.id}. The Demiurge got it and renews it. Do not give it to an agent.`);
  // A service that gives no second token with a new token wants the old one to be used again.
  const again = tokens.refresh_token ? storeASecretOfALogin(nameOfTheLoginCredential(server.id, "login_again"), tokens.refresh_token, new URL(login.service.token_endpoint).hostname, `The token that renews the login of the MCP server ${server.id}. Do not give it to an agent.`) : login.again_credential;
  const { runs_out_at: _before, ...rest } = login;
  return save({ ...server, key_credential: key, fault: "", login: { ...rest, wanted: false, ...(again ? { again_credential: again } : {}), ...(tokens.seconds ? { runs_out_at: new Date(Date.now() + tokens.seconds * 1000).toISOString() } : {}), logged_in_at: login.logged_in_at ?? now() } });
}

// One request for a new token at a time for each server: a second token works one time at many services.
const gettingANewToken = new Map<string, Promise<boolean>>();
function aNewTokenFor(id: string): Promise<boolean> {
  const there = gettingANewToken.get(id);
  if (there) return there;
  const made = (async () => {
    const server = get<McpServer>("mcp_server", id), login = server?.login, again = login?.again_credential ? credentials.get(login.again_credential) : null;
    if (!server || !login?.client_id || !again) return false;
    try { keepTheTokens(server, login, await tokensAgain(login.service, clientOf(login), again.secret)); return true; }
    catch (error) {
      emit("mcp.login_ended", `The login of the MCP server ${id} could not be renewed (${String((error as Error).message || error).slice(0, 200)}). The user must log in again`, {}, { server: id });
      credentials.drop(again.name);
      const { again_credential: _gone, ...rest } = login;
      const latest = get<McpServer>("mcp_server", id);
      if (latest) save({ ...latest, login: rest });
      return false;
    }
  })();
  gettingANewToken.set(id, made);
  void made.finally(() => gettingANewToken.delete(id));
  return made;
}

/** A login that the user started and that the browser has not come back from. The state is the key, and it works one time. */
const loginsThatWait = new Map<string, { id: string; verifier: string; return_address: string; until: number }>();
const MINUTES_FOR_ONE_LOGIN = 10;

/**
 * Start a login: the answer is the address of the login page, for the browser of the user. The login service sends
 * that browser back to `returnAddress`, which is an address of the Demiurge on this computer.
 */
export async function startTheLoginOfAnMcpServer(id: string, returnAddress: string, clientIdFromTheUser = ""): Promise<{ address: string; host: string }> {
  let server = get<McpServer>("mcp_server", id);
  if (!server) throw new Error(`there is no MCP server "${id}"`);
  if (server.way !== "http") throw new Error("only a server at an address can want a login");
  if (!server.login) {
    // Nobody asked the server yet. Ask it: if it wants a login, the record says so after this.
    await readTheToolsAgain(id).catch(() => {});
    server = get<McpServer>("mcp_server", id)!;
    if (!server.login) throw new Error(server.fault ? `the MCP server names no login service. ${server.fault}` : "this MCP server answers and wants no login");
  }
  let login = server.login!;
  if (clientIdFromTheUser.trim()) login = { ...login, client_id: clientIdFromTheUser.trim(), client_id_is_from_the_user: true };
  else if (!login.client_id || (!login.client_id_is_from_the_user && login.registered_for !== returnAddress)) {
    const registered = await registerAtTheLoginService(login.service, returnAddress);
    const { client_secret_credential: _before, ...rest } = login;
    login = { ...rest, client_id: registered.client_id, client_id_is_from_the_user: false, registered_for: returnAddress,
      ...(registered.client_secret ? { client_secret_credential: storeASecretOfALogin(nameOfTheLoginCredential(id, "login_client"), registered.client_secret, new URL(login.service.token_endpoint).hostname, `The secret that the login service of the MCP server ${id} gave to Shellfiend. Do not give it to an agent.`) } : {}) };
  }
  save({ ...server, login });
  const { state, verifier, challenge } = protectionOfOneLogin();
  for (const [key, one] of loginsThatWait) if (one.id === id || one.until < Date.now()) loginsThatWait.delete(key);
  loginsThatWait.set(state, { id, verifier, return_address: returnAddress, until: Date.now() + MINUTES_FOR_ONE_LOGIN * 60_000 });
  emit("mcp.login_started", `The user started a login of the MCP server ${id} at ${new URL(login.service.authorization_endpoint).host}`, {}, { server: id });
  return { address: addressOfTheLoginPage(login.service, login.client_id!, returnAddress, state, challenge), host: new URL(login.service.authorization_endpoint).host };
}

/**
 * The browser came back from the login service. This request has no session token: the login service made the
 * address. So the state is the only key. It is long, random, known to the browser of the user only, and good one time.
 */
export async function theLoginOfAnMcpServerCameBack(query: URLSearchParams): Promise<{ done: boolean; says: string }> {
  const state = query.get("state") ?? "", waits = loginsThatWait.get(state);
  loginsThatWait.delete(state);
  if (!waits || waits.until < Date.now()) return { done: false, says: "This login is not known, was used before, or is too old. Start it again in the cockpit." };
  const server = get<McpServer>("mcp_server", waits.id);
  if (!server?.login?.client_id) return { done: false, says: "The MCP server of this login is gone." };
  if (query.get("error")) return { done: false, says: `The login service did not permit it: ${String(query.get("error_description") || query.get("error")).slice(0, 200)}` };
  const code = query.get("code") ?? "";
  if (!code) return { done: false, says: "The login service sent no code." };
  try {
    keepTheTokens(server, server.login, await tokensForTheCode(server.login.service, clientOf(server.login), code, waits.verifier, waits.return_address));
  } catch (error) { return { done: false, says: `The login did not work: ${String((error as Error).message || error).slice(0, 300)}` }; }
  emit("mcp.logged_in", `The user logged in to the MCP server ${waits.id}. The Demiurge stored the token as a credential`, {}, { server: waits.id });
  closeConnection(waits.id);
  try { await readTheToolsAgain(waits.id); }
  catch (error) { return { done: false, says: `The login worked, but the server does not answer with it: ${String((error as Error).message || error).slice(0, 300)}` }; }
  return { done: true, says: `The login of the MCP server ${waits.id} is done. You can close this page and go back to the cockpit.` };
}

/** The connection to a server, made at the first need: the hello, and then the list of tools is compared with what the user accepted. */
function connectionTo(server: McpServer): Promise<Connection> {
  const there = connections.get(server.id);
  if (there) return there;
  const made = (async () => {
    const connection = server.way === "http" ? overHttp(server) : overStandardInputAndOutput(server, () => { void readTheToolsAgain(server.id).catch(() => {}); });
    try {
      const hello = await connection.request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "shellfiend", version: "1" } }, SECONDS_FOR_THE_START);
      await connection.notify("notifications/initialized");
      const now = get<McpServer>("mcp_server", server.id);
      if (now) save({ ...now, says_it_is: [hello?.serverInfo?.name, hello?.serverInfo?.version].filter(Boolean).join(" ").slice(0, 120), fault: "" });
      return connection;
    } catch (error) { connection.close(); throw error; }
  })();
  connections.set(server.id, made);
  made.catch(() => { if (connections.get(server.id) === made) connections.delete(server.id); });
  return made;
}

function closeConnection(id: string): void {
  const there = connections.get(id);
  connections.delete(id);
  void there?.then((connection) => connection.close(), () => {});
}

async function toolsThatTheServerGives(server: McpServer): Promise<Told[]> {
  const connection = await connectionTo(server), tools: Told[] = [];
  for (let cursor: string | undefined, pages = 0; pages < 200; pages++) {
    const page = await connection.request("tools/list", cursor ? { cursor } : {}, SECONDS_FOR_THE_START);
    for (const tool of Array.isArray(page?.tools) ? page.tools : []) {
      if (typeof tool?.name !== "string" || !tool.name) continue;
      tools.push({ name: tool.name, description: String(tool.description ?? tool.title ?? "").trim(), input_schema: tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object" }, ...(tool.annotations?.readOnlyHint === true ? { only_reads: true } : {}) });
    }
    cursor = typeof page?.nextCursor === "string" && page.nextCursor ? page.nextCursor : undefined;
    if (!cursor) break;
  }
  return tools;
}

/**
 * Get the list of tools from the server and compare it with the record. A tool that is new gets the gate "approval".
 * A tool that is not as the user accepted it keeps its accepted text, and what the server gives now is put beside it.
 */
export async function readTheToolsAgain(id: string): Promise<McpServer> {
  const server = get<McpServer>("mcp_server", id);
  if (!server) throw new Error(`there is no MCP server "${id}"`);
  let told: Told[];
  try { told = await toolsThatTheServerGives(server); }
  catch (error) {
    // For a server that wants a login, the record says so already, in words for the user.
    if (!(error instanceof TheServerWantsALogin)) save({ ...(get<McpServer>("mcp_server", id) ?? server), fault: String((error as Error).message || error).slice(0, 400) });
    throw error;
  }
  const before = get<McpServer>("mcp_server", id) ?? server, known = new Map(before.tools.map((tool) => [tool.name, tool]));
  const tools: ToolOfAnMcpServer[] = told.map((tool) => {
    const fingerprint = fingerprintOf(tool), was = known.get(tool.name);
    known.delete(tool.name);
    if (!was) return { ...tool, only_reads: !!tool.only_reads, fingerprint, gate: "approval" as GateLevel };
    const { changed_to: _changed, gone: _gone, ...accepted } = was;
    // A record from before "only reads" was kept takes what the server says. After that, the server can only take it back.
    if (accepted.only_reads === undefined) accepted.only_reads = !!tool.only_reads;
    else if (!tool.only_reads) accepted.only_reads = false;
    if (was.fingerprint === fingerprint) return accepted;
    if (was.changed_to?.fingerprint !== fingerprint) emit("mcp.tool_changed", `The MCP server ${id} now gives a different description or different arguments for its tool ${tool.name}. The tool does not work until the user looks at the change`, {}, { server: id, tool: tool.name });
    return { ...accepted, changed_to: { description: tool.description, input_schema: tool.input_schema, fingerprint } };
  });
  for (const left of known.values()) tools.push({ ...left, gone: true });
  const after = save({ ...before, tools: tools.sort((a, b) => a.name.localeCompare(b.name)), fault: "" });
  registerToolsOfMcpServers();
  return after;
}

// ---- the user's side: add, change, remove ------------------------------------------------------------------------------------

/** Add a server or change one. A server that is on must say hello and give its tools first: a tool that does not work is worse than no tool. */
export async function setMcpServer(given: Record<string, unknown>): Promise<McpServer> {
  const id = String(given.id ?? "").trim(), before = get<McpServer>("mcp_server", id);
  if (!/^[a-z0-9][a-z0-9_-]{0,30}$/.test(id)) throw new Error("an MCP server needs a short name of small letters, digits, - and _");
  const way = String(given.way ?? before?.way ?? (given.url ? "http" : "command"));
  if (way !== "command" && way !== "http") throw new Error('the way to an MCP server is "command" or "http"');
  const command = String(given.command ?? before?.command ?? "").trim(), url = String(given.url ?? before?.url ?? "").trim();
  if (way === "command" && !command) throw new Error("give the command that starts the MCP server");
  if (way === "http" && !/^https?:\/\/[^\s/]+/.test(url)) throw new Error("the address of an MCP server must be an http address");
  const environment: Record<string, string> = Object.fromEntries(Object.entries((given.environment && typeof given.environment === "object" ? given.environment : before?.environment ?? {}) as Record<string, unknown>).map(([name, credential]) => [name.trim(), String(credential).trim()]).filter(([name]) => name));
  for (const [name, credential] of Object.entries(environment)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`"${name}" is not a name of a variable of the environment`);
    if (!credentials.get(credential)) throw new Error(`there is no stored credential "${credential}" for the variable ${name}`);
  }
  const key = String(given.key_credential ?? before?.key_credential ?? "").trim();
  if (key && !credentials.get(key)) throw new Error(`there is no stored credential "${key}"`);
  const on = given.on === undefined ? true : given.on !== false && given.on !== "false";
  const trusted = given.trusted === undefined ? !!before?.trusted : given.trusted === true || given.trusted === "true";
  // A different command or address is a different program: what the user accepted before does not hold for it.
  const sameProgram = !!before && before.way === way && (way === "http" ? before.url === url : before.command === command);
  if (before && !sameProgram) dropTheSecretsOfALogin(id);
  const server: McpServer = { id, way, ...(way === "command" ? { command, environment } : { url, ...(key ? { key_credential: key } : {}), ...(sameProgram && before!.login ? { login: before!.login } : {}) }), on, tools: sameProgram ? before!.tools : [], says_it_is: sameProgram ? before!.says_it_is : "", fault: "", ...(trusted && (sameProgram || given.trusted !== undefined) ? { trusted: true } : {}) };
  closeConnection(id);
  if (!on) { save(server); registerToolsOfMcpServers(); return server; }
  // The record must be there for the connection to write to. If the server does not answer, the record goes back to what it was.
  save(server);
  try { return await readTheToolsAgain(id); }
  catch (error) {
    closeConnection(id);
    // A server that wants a login stays in the list, so that the user can log in. It has no tools until then.
    if (error instanceof TheServerWantsALogin) { registerToolsOfMcpServers(); return get<McpServer>("mcp_server", id)!; }
    if (before) save(before); else { remove("mcp_server", id); announceChange("mcp_server", id); }
    registerToolsOfMcpServers();
    throw error;
  }
}

export function removeMcpServer(id: string): void {
  closeConnection(id);
  dropTheSecretsOfALogin(id);
  remove("mcp_server", id);
  announceChange("mcp_server", id);
  registerToolsOfMcpServers();
}

/** The user says if what the tools of this server give back is trusted. Nothing else of the server is changed, and it is not started again. */
export function setIfAnMcpServerIsTrusted(id: string, trusted: boolean): McpServer {
  const server = get<McpServer>("mcp_server", id);
  if (!server) throw new Error(`there is no MCP server "${id}"`);
  if (trusted) server.trusted = true; else delete server.trusted;
  emit("mcp.label_changed", trusted ? `The user said that the data from the MCP server ${id} is trusted` : `The user said that the data from the MCP server ${id} is not trusted`, {}, { server: id, trusted });
  return save(server);
}

/** Give a tool a different gate, accept what the server gives now in place of what was accepted, or take a tool away that the server no longer gives. */
export function setToolOfAnMcpServer(id: string, name: string, change: { gate?: unknown; only_reads?: unknown; accept_the_change?: unknown; remove?: unknown }): McpServer {
  const server = get<McpServer>("mcp_server", id), tool = server?.tools.find((one) => one.name === name);
  if (!server || !tool) throw new Error(`the MCP server "${id}" has no tool "${name}"`);
  if (change.remove) { if (!tool.gone) throw new Error("the server gives this tool. To stop it, give it the gate never"); server.tools = server.tools.filter((one) => one !== tool); }
  if (change.gate !== undefined) {
    if (!GATE_LEVELS.includes(change.gate as GateLevel)) throw new Error(`the gates are: ${GATE_LEVELS.join(", ")}`);
    tool.gate = change.gate as GateLevel;
  }
  if (change.only_reads !== undefined) tool.only_reads = change.only_reads === true || change.only_reads === "true";
  if (change.accept_the_change && tool.changed_to) {
    emit("mcp.change_accepted", `The user accepted the new description of the tool ${name} of the MCP server ${id}`, {}, { server: id, tool: name });
    Object.assign(tool, tool.changed_to);
    delete tool.changed_to;
  }
  save(server);
  registerToolsOfMcpServers();
  return server;
}

// ---- the agent's side ------------------------------------------------------------------------------------------------------

const propertiesOf = (schema: Record<string, unknown>): Record<string, Record<string, unknown>> => schema.properties && typeof schema.properties === "object" ? schema.properties as Record<string, Record<string, unknown>> : {};
const necessaryIn = (schema: Record<string, unknown>): string[] => Array.isArray(schema.required) ? schema.required.map(String) : [];
const typeOf = (property: Record<string, unknown>): string => Array.isArray(property?.type) ? String(property.type.find((type) => type !== "null") ?? "") : String(property?.type ?? "");

/** The arguments of a tool in the words of `sf`: a name and what it is. */
function argumentsInWords(schema: Record<string, unknown>): Record<string, string> {
  const necessary = necessaryIn(schema);
  return Object.fromEntries(Object.entries(propertiesOf(schema)).map(([name, property]) => {
    const type = typeOf(property), said = String(property?.description ?? "").replace(/\s+/g, " ").trim();
    const choices = Array.isArray(property?.enum) ? `${said ? " One" : "one"} of: ${property.enum.map(String).join(", ")}${said ? "." : ""}` : "";
    const kind = type === "object" || type === "array" ? ` (JSON ${type}: ${name}='${type === "array" ? "[…]" : "{…}"}')` : type && type !== "string" ? ` (${type})` : "";
    return [name, `${necessary.includes(name) ? "" : "optional: "}${said || (choices ? "" : type || "a value")}${choices && !said ? choices : ""}${kind}${choices && said ? choices : ""}`];
  }));
}

/** `sf` reads a value as JSON when it can, so the text "123" comes as a number. The tool says what it wants; give it that. */
function asTheToolWants(schema: Record<string, unknown>, args: Record<string, unknown>): Record<string, unknown> {
  const properties = propertiesOf(schema);
  return Object.fromEntries(Object.entries(args).map(([name, value]) => {
    const type = typeOf(properties[name] ?? {});
    if (type === "string" && typeof value !== "string") return [name, value !== null && typeof value === "object" ? JSON.stringify(value) : String(value)];
    if ((type === "number" || type === "integer") && typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return [name, Number(value)];
    if (type === "boolean" && typeof value === "string" && /^(true|false)$/i.test(value)) return [name, value.toLowerCase() === "true"];
    return [name, value];
  }));
}

/** What a tool gave, as text for the agent. A picture or sound is named, not shown: an agent reads text. */
function resultInText(result: any): string {
  const parts = (Array.isArray(result?.content) ? result.content : []).map((part: any) =>
    part?.type === "text" ? String(part.text ?? "")
      : part?.type === "resource" && typeof part.resource?.text === "string" ? part.resource.text
        : part?.type === "resource_link" ? `[a link to ${String(part.uri ?? "a resource")}]`
          : `[${String(part?.type ?? "something")} that is not text: not shown]`);
  const text = parts.join("\n").trim();
  if (text) return text;
  return result?.structuredContent !== undefined ? JSON.stringify(result.structuredContent, null, 2) : "(the tool gave nothing back)";
}

async function callTheTool(id: string, name: string, args: Record<string, unknown>): Promise<string> {
  const server = get<McpServer>("mcp_server", id), tool = server?.tools.find((one) => one.name === name);
  if (!server?.on || !tool) throw new Error(`the MCP server "${id}" is off or no longer has the tool "${name}"`);
  const params = { name, arguments: asTheToolWants(tool.input_schema, args) };
  let result: any;
  try { result = await (await connectionTo(server)).request("tools/call", params); }
  catch (first) {
    // A program that stopped, or a session that the server forgot: start again one time. A second failure is the answer.
    if (connections.has(id)) throw first;
    result = await (await connectionTo(server)).request("tools/call", params);
  }
  const text = resultInText(result);
  if (result?.isError) throw new Error(`the tool said that it failed: ${text}`);
  return text;
}

let registered: string[] = [];

/** Make the capabilities from the records: one for each tool of each server that is on, and one that lists the tools. */
export function registerToolsOfMcpServers(): void {
  for (const name of registered) unregisterCapability(name);
  registered = [];
  const servers = mcpServers().filter((server) => server.on && server.tools.some((tool) => !tool.gone));
  for (const server of servers) for (const tool of server.tools.filter((one) => !one.gone)) {
    const name = nameOfCapability(server.id, tool.name);
    registered.push(name);
    registerCapability({
      name, description: tool.description || `The tool ${tool.name} of the MCP server ${server.id}. The server gives no description of it.`,
      arguments: argumentsInWords(tool.input_schema), takes_arguments_that_it_does_not_name: Object.keys(propertiesOf(tool.input_schema)).length === 0,
      risk: "write_external", default_gate: tool.gate, for_each_agent: true, answers_in_text: true, shown_by: LIST_OF_TOOLS,
      // The record is read at the call: the user can change the label of the server and what a tool does with no new registration.
      sends_data_out: () => !mcpServers().find((one) => one.id === server.id)?.tools.find((one) => one.name === tool.name)?.only_reads,
      untrusted_data_from: () => mcpServers().find((one) => one.id === server.id)?.trusted ? null : `the MCP server ${server.id}`,
      describe: (cell, args) => {
        if (tool.changed_to) throw new Error(`the MCP server ${server.id} changed the description or the arguments of ${tool.name} after the user accepted the tool. It does not work until the user looks at the change. Do your work in a different way, or say in your summary that you wait for this.`);
        const missing = necessaryIn(tool.input_schema).filter((key) => args[key] === undefined);
        if (missing.length) throw new Error(`${name} needs "${missing[0]}", so nothing was done. It takes: ${Object.entries(argumentsInWords(tool.input_schema)).map(([key, what]) => `${key} (${what})`).join("; ")}.`);
        return {
          title: `${cell.name} uses the tool ${tool.name} of the MCP server ${server.id}`,
          explanation: `The Demiurge sends these arguments to the MCP server ${server.id} (${whereItIs(server)}) and gives the agent what the tool gives back. The server says about the tool: ${tool.description.replace(/\s+/g, " ").slice(0, 400) || "(nothing)"}`,
          ...(server.way === "http" ? { destination: new URL(server.url!).host } : {}), payload_sample: JSON.stringify(args).slice(0, 2000),
        };
      },
      handle: async (_cell, args) => callTheTool(server.id, tool.name, args),
    });
  }
  if (!servers.length) return;
  registered.push(LIST_OF_TOOLS);
  registerCapability({
    name: LIST_OF_TOOLS,
    description: "List the tools of an MCP server: what each tool does, its arguments and how it is gated for you. MCP servers are programs outside your machine that the user added.",
    arguments: { server: "the name of the MCP server", tool: "optional: only this tool" },
    risk: "read_only", default_gate: "free", for_each_agent: true, answers_in_text: true,
    describe: (cell) => ({ title: `${cell.name} reads the list of tools of an MCP server`, explanation: "The agent reads the descriptions that the user accepted." }),
    handle: async (cell, args) => {
      const asked = requireString(args, "server", 60).trim(), server = mcpServers().find((one) => one.on && one.id === asked);
      if (!server) throw new Error(`there is no MCP server "${asked}". The servers are: ${mcpServers().filter((one) => one.on).map((one) => one.id).join(", ")}`);
      const only = typeof args.tool === "string" ? args.tool.trim() : "";
      const tools = server.tools.filter((tool) => !tool.gone && (!only || tool.name === only || nameOfCapability(server.id, tool.name) === only));
      if (!tools.length) throw new Error(`the MCP server ${server.id} has no tool "${only}". Its tools are: ${server.tools.filter((tool) => !tool.gone).map((tool) => tool.name).join(", ")}`);
      return tools.map((tool) => {
        const capabilityName = nameOfCapability(server.id, tool.name), gate = effective(cell, `capability:${capabilityName}`, gateAsSetNow(capabilityName, cell, cell.capabilities[capabilityName] ?? tool.gate));
        const takes = Object.entries(argumentsInWords(tool.input_schema));
        return `${capabilityName} [${tool.changed_to ? "stopped: the server changed it, and the user must look at the change" : gate === "never" ? "never: you cannot use it" : gate === "approval" || gate === "cleared" ? `${gate}: a call waits for a decision` : gate}]\n  ${tool.description.trim().replace(/\n/g, "\n  ") || "(no description)"}`
          + (takes.length ? `\n  Arguments:\n${takes.map(([key, what]) => `    ${key}: ${what}`).join("\n")}` : "\n  It takes no arguments.");
      }).join("\n") + `\nUse one: sf call ${nameOfCapability(server.id, "<tool>")} key=value`;
    },
  });
}

/** One line for the first message of an agent: which servers there are and the names of their tools. The descriptions come when it asks. */
export function aboutToolsOfMcpServers(): string {
  const servers = mcpServers().filter((server) => server.on).map((server) => ({ id: server.id, tools: server.tools.filter((tool) => !tool.gone && !tool.changed_to && tool.gate !== "never") })).filter((server) => server.tools.length);
  if (!servers.length) return "";
  return `Tools of MCP servers (programs outside your machine that the user added): ${servers.map((server) => `${server.id} (${server.tools.map((tool) => tool.name).join(", ")})`).join("; ")}. \`sf call ${LIST_OF_TOOLS} server=<name>\` shows what each tool does and its arguments; \`sf call mcp.<server>.<tool> key=value\` uses one. A call can wait for the user to decide.`;
}

/** At the start of the Demiurge: the accepted tools are there at once, and each server is asked in the background if its tools are still as accepted. */
export function startToolsOfMcpServers(): void {
  registerToolsOfMcpServers();
  for (const server of mcpServers().filter((one) => one.on)) void readTheToolsAgain(server.id).catch(() => {});
}

/** For the cockpit. No secret is in a record: a credential is there by its name. */
export const mcpServersForTheCockpit = (): (McpServer & { connected: boolean })[] => mcpServers().map((server) => ({ ...server, connected: connections.has(server.id) }));
