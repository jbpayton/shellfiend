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
import { createHash } from "node:crypto";
import { registerCapability, unregisterCapability, requireString } from "./broker.ts";
import { announceChange, credentials } from "./registry.ts";
import { effective } from "./policy.ts";
import { emit, get, list, put, remove } from "./store.ts";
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
  /** What the server gives now, when that is not what the user accepted. The tool does not work while this is here. */
  changed_to?: { description: string; input_schema: Record<string, unknown>; fingerprint: string };
  /** The server no longer gives this tool. */
  gone?: boolean;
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
  on: boolean;
  tools: ToolOfAnMcpServer[];
  /** What the server said about itself. Shown to the user only. */
  says_it_is?: string;
  /** Why the last try to speak with it failed. Empty when it answered. */
  fault?: string;
}

interface Told { name: string; description: string; input_schema: Record<string, unknown> }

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
  const send = async (body: Record<string, unknown>, seconds?: number): Promise<any> => {
    const key = server.key_credential ? credentials.get(server.key_credential) : null;
    if (server.key_credential && !key) throw new Error(`there is no stored credential "${server.key_credential}"`);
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
      tools.push({ name: tool.name, description: String(tool.description ?? tool.title ?? "").trim(), input_schema: tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object" } });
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
  catch (error) { save({ ...(get<McpServer>("mcp_server", id) ?? server), fault: String((error as Error).message || error).slice(0, 400) }); throw error; }
  const before = get<McpServer>("mcp_server", id) ?? server, known = new Map(before.tools.map((tool) => [tool.name, tool]));
  const tools: ToolOfAnMcpServer[] = told.map((tool) => {
    const fingerprint = fingerprintOf(tool), was = known.get(tool.name);
    known.delete(tool.name);
    if (!was) return { ...tool, fingerprint, gate: "approval" as GateLevel };
    const { changed_to: _changed, gone: _gone, ...accepted } = was;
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
  // A different command or address is a different program: what the user accepted before does not hold for it.
  const sameProgram = !!before && before.way === way && (way === "http" ? before.url === url : before.command === command);
  const server: McpServer = { id, way, ...(way === "command" ? { command, environment } : { url, ...(key ? { key_credential: key } : {}) }), on, tools: sameProgram ? before!.tools : [], says_it_is: sameProgram ? before!.says_it_is : "", fault: "" };
  closeConnection(id);
  if (!on) { save(server); registerToolsOfMcpServers(); return server; }
  // The record must be there for the connection to write to. If the server does not answer, the record goes back to what it was.
  save(server);
  try { return await readTheToolsAgain(id); }
  catch (error) {
    closeConnection(id);
    if (before) save(before); else { remove("mcp_server", id); announceChange("mcp_server", id); }
    registerToolsOfMcpServers();
    throw error;
  }
}

export function removeMcpServer(id: string): void {
  closeConnection(id);
  remove("mcp_server", id);
  announceChange("mcp_server", id);
  registerToolsOfMcpServers();
}

/** Give a tool a different gate, accept what the server gives now in place of what was accepted, or take a tool away that the server no longer gives. */
export function setToolOfAnMcpServer(id: string, name: string, change: { gate?: unknown; accept_the_change?: unknown; remove?: unknown }): McpServer {
  const server = get<McpServer>("mcp_server", id), tool = server?.tools.find((one) => one.name === name);
  if (!server || !tool) throw new Error(`the MCP server "${id}" has no tool "${name}"`);
  if (change.remove) { if (!tool.gone) throw new Error("the server gives this tool. To stop it, give it the gate never"); server.tools = server.tools.filter((one) => one !== tool); }
  if (change.gate !== undefined) {
    if (!GATE_LEVELS.includes(change.gate as GateLevel)) throw new Error(`the gates are: ${GATE_LEVELS.join(", ")}`);
    tool.gate = change.gate as GateLevel;
  }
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
        const capabilityName = nameOfCapability(server.id, tool.name), gate = effective(cell, `capability:${capabilityName}`, cell.capabilities[capabilityName] ?? tool.gate);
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
