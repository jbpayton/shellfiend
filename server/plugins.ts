// Plugins: code that adds to the Demiurge, to the cockpit, or to both.
//
// A plugin is a folder with a `plugin.json`, and it is found while the Demiurge runs: in `plugins/` beside the code of
// Shellfiend (the ones that ship) and in `<data dir>/plugins` (the ones that the user puts there). No build and no
// restart is necessary for a new one. Only the user turns a plugin on, because its server part runs with the reach of
// the Demiurge. While a plugin is off, nothing of it exists for an agent: no capability and no line in its context.
//
// The server part is one module. Its default export gets a host and uses it to add things; all that it adds goes away
// when the plugin is turned off:
//   host.capability(...)        a command for agents (`sf call <name>`), for each agent, with no change to the agents
//   host.route(method, path, f) a path of its own in the API: /api/plugins/<id>/x/<path>
//   host.onEvent(f)             each event of the Demiurge
//   host.forAgents({...})       one line in the system prompt of an agent, and one line after its conversation is made shorter
//   host.store, host.settings() records of its own, and its settings
// The cockpit part is one plain JavaScript module (no build) that the cockpit loads into a page of its own.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DATA_DIR, emit, get, list, onEvent, put, remove, now } from "./store.ts";
import { makeSaveState, saveStateNamed } from "./save_states_of_agents.ts";
import { capability as capabilityNamed, registerCapability, unregisterCapability, requireString, type Capability } from "./broker.ts";
import { cells, machines } from "./registry.ts";
import { helpersIn, mayStandUpWorkcells, ownerOfTheWorkspace, LOAD_A_SAVE_STATE } from "./machines.ts";
import type { Cell, EventRecord } from "./types.ts";

/** Where plugins are looked for: the ones that ship, then the ones of the user. A later folder with the same id is used. */
export const PLUGIN_FOLDERS = (): string[] => [join(dirname(fileURLToPath(import.meta.url)), "..", "plugins"), join(DATA_DIR, "plugins")];

export interface PluginManifest {
  id: string; name: string; description: string; version?: string;
  /** The module of the server part, in the folder of the plugin. */
  server?: string;
  /** The module of the cockpit part: plain JavaScript with `export function mount(element, host)`. */
  cockpit?: string;
  /** The entry in the rail of the cockpit, when the plugin has a page. */
  rail?: { label: string; icon?: string };
  /** True: the cockpit part has `export function mountInDock(element, host)`, and draws at the top of the conversation with the Demiurge in the dock. */
  dock?: boolean;
}
export interface FoundPlugin extends PluginManifest { folder: string; shipped: boolean; on: boolean; problem?: string; capabilities: string[] }

type RouteHandler = (request: { query: URLSearchParams; body: any; path: string }) => unknown | Promise<unknown>;
interface ForAgents { line?: (cell: Cell) => string; lineAfterShortening?: (cell: Cell) => string }
interface Running {
  capabilities: string[]; routes: { method: string; pattern: RegExp; handler: RouteHandler }[]; stopListening: (() => void)[]; forAgents: ForAgents[];
  /** Files from outside the folder of the plugin that its cockpit part can get, by a name that the plugin gave. */
  files: Map<string, () => string>;
  stop?: () => void | Promise<void>;
}
const running = new Map<string, Running>();
// The part that runs the agents gives this function at its start: this file does not load that part.
let tellAnAgent: (cellId: string, text: string) => void = () => {};
export function pluginsTellAgentsWith(how: (cellId: string, text: string) => void): void { tellAnAgent = how; }
let loadASaveState: (by: Cell | null, name: string, why: string) => Promise<Cell> = async () => { throw new Error("save states cannot be loaded yet"); };
export function pluginsLoadSaveStatesWith(how: typeof loadASaveState): void { loadASaveState = how; }
let roomOfAMessage: (cell: Cell) => number = () => 6000;
export function pluginsSizeMessagesWith(how: (cell: Cell) => number): void { roomOfAMessage = how; }
const problems = new Map<string, string>();

/** What a plugin gets. It is all that a plugin needs to know of the Demiurge. */
export interface PluginHost {
  id: string;
  /** A command for agents. Each agent has it while the plugin is on. `answers_in_text`: `sf call` prints the text that the handler returns, not JSON. */
  capability(definition: Omit<Capability, "risk" | "default_gate" | "describe"> & Partial<Pick<Capability, "risk" | "default_gate" | "describe">>): void;
  route(method: "GET" | "POST", path: string | RegExp, handler: RouteHandler): void;
  /** A file on this computer that the cockpit part can get as bytes with `host.file("+<name>")`. `where` gives its path at each request. */
  file(name: string, where: () => string): void;
  onEvent(listener: (event: EventRecord) => void): void;
  forAgents(lines: ForAgents): void;
  /** Records of the plugin, kept between runs. */
  store: { get<T>(key: string): T | null; put<T extends object>(key: string, value: T): T; all<T>(): T[]; remove(key: string): void };
  settings<T extends object>(defaults: T): T;
  saveSettings(settings: object): void;
  /** An event in the timeline. The type gets the id of the plugin in front. */
  emit(type: string, summary: string, cell?: Cell | null, details?: Record<string, unknown>): void;
  /** Read-only views of the records of the Demiurge. */
  agents: { get(id: string): Cell | undefined; all(): Cell[]; named(name: string): Cell | undefined; ownerOfTheFiles(cell: Cell): Cell; helpersOf(cell: Cell): Cell[]; canStartAgents(cell: Cell): boolean };
  /** Put a short message into the conversation of an agent. A running agent reads it before its next step. It starts no agent. */
  tell(cell: Cell, text: string): void;
  /**
   * Save states of agents. `make` gives a name to this moment of an agent, and costs nothing. `load` brings the agent
   * back as a helper in its workcell, with what it knew at that moment and the reason; `by` is the agent that asks (it
   * needs the capability for it), or null for the user. `load` throws an error with `no_place: true` when the limit of
   * agents at work is reached.
   */
  saves: {
    /** With `at`, the save state is of that moment in the past. */
    make(cell: Cell, label: string, by: Cell | null, at?: string): { name: string; at: string };
    named(name: string): { name: string; agent: string; agent_id: string; at: string; label: string; loaded: number } | null;
    load(by: Cell | null, name: string, why: string): Promise<Cell>;
    canLoad(cell: Cell): boolean;
  };
  /** How many characters one message of this agent can have: it follows the context of its model. */
  roomForOneMessage(cell: Cell): number;
  requireString(args: Record<string, unknown>, key: string, most?: number): string;
  now(): string;
}

function manifestIn(folder: string): PluginManifest | string {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, "plugin.json"), "utf8")) as PluginManifest;
    if (typeof manifest.id !== "string" || !/^[a-z][a-z0-9-]{1,40}$/.test(manifest.id)) return "plugin.json needs an id of small letters, digits and hyphens";
    if (typeof manifest.name !== "string" || !manifest.name.trim()) return "plugin.json needs a name";
    for (const key of ["server", "cockpit"] as const) {
      const file = manifest[key];
      if (file === undefined) continue;
      if (typeof file !== "string" || !resolve(folder, file).startsWith(resolve(folder) + "/") || !existsSync(join(folder, file))) return `the file for "${key}" is not in the folder of the plugin`;
    }
    return { ...manifest, description: String(manifest.description ?? "") };
  } catch (error) {
    return `plugin.json cannot be read: ${String((error as Error).message || error).slice(0, 200)}`;
  }
}

const isOn = (id: string) => get<{ on: boolean }>("plugin", id)?.on === true;

/** The plugins that are in the folders now. The folders are read at each call, so a new plugin shows with no restart. */
export function findPlugins(): FoundPlugin[] {
  const found = new Map<string, FoundPlugin>();
  for (const [n, parent] of PLUGIN_FOLDERS().entries()) {
    if (!existsSync(parent)) continue;
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const folder = join(parent, entry.name);
      if (!entry.isDirectory() || !existsSync(join(folder, "plugin.json"))) continue;
      const manifest = manifestIn(folder);
      if (typeof manifest === "string") { found.set(`?${folder}`, { id: entry.name, name: entry.name, description: "", folder, shipped: n === 0, on: false, problem: manifest, capabilities: [] }); continue; }
      found.set(manifest.id, { ...manifest, folder, shipped: n === 0, on: isOn(manifest.id), ...(problems.get(manifest.id) ? { problem: problems.get(manifest.id) } : {}), capabilities: running.get(manifest.id)?.capabilities ?? [] });
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function hostFor(plugin: FoundPlugin, mine: Running): PluginHost {
  const kind = `plugin:${plugin.id}`;
  return {
    id: plugin.id,
    capability(definition) {
      if (capabilityNamed(definition.name) && !mine.capabilities.includes(definition.name)) throw new Error(`there is a capability "${definition.name}" already`);
      registerCapability({
        risk: "write_local", default_gate: "free",
        describe: (cell) => ({ title: `${cell.name} uses ${definition.name}`, explanation: `A command of the plugin ${plugin.name}.` }),
        ...definition, plugin_id: plugin.id, for_each_agent: true,
      });
      mine.capabilities.push(definition.name);
    },
    route(method, path, handler) {
      mine.routes.push({ method, pattern: typeof path === "string" ? new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) : path, handler });
    },
    file(name, where) { mine.files.set(name, where); },
    onEvent(listener) {
      mine.stopListening.push(onEvent((event) => { try { listener(event); } catch (error) { console.error(`plugin ${plugin.id}: a listener failed`, error); } }));
    },
    forAgents(lines) { mine.forAgents.push(lines); },
    store: {
      get: (key) => get(kind, key), put: (key, value) => put(kind, key, value), all: () => list(kind), remove: (key) => remove(kind, key),
    },
    settings: (defaults) => ({ ...defaults, ...(get<{ settings?: object }>("plugin", plugin.id)?.settings ?? {}) }),
    saveSettings(settings) { put("plugin", plugin.id, { ...(get<object>("plugin", plugin.id) ?? {}), on: isOn(plugin.id), settings }); },
    emit: (type, summary, cell, details) => { emit(`plugin.${plugin.id}.${type}`, summary, cell ? { machine_id: cell.machine_id, cell_id: cell.id } : {}, details ?? {}); },
    agents: {
      get: (id) => cells.get(id), all: () => cells.all().filter((cell) => !cell.extension_id),
      named: (name) => cells.all().filter((cell) => !cell.extension_id && cell.name === name && machines.get(cell.machine_id)?.state === "running").at(-1),
      ownerOfTheFiles: ownerOfTheWorkspace, helpersOf: helpersIn, canStartAgents: (cell) => mayStandUpWorkcells(cell.capabilities),
    },
    tell: (cell, text) => { try { tellAnAgent(cell.id, text); } catch (error) { console.error(`plugin ${plugin.id}: a message for ${cell.name} was not given`, error); } },
    saves: {
      make: (cell, label, by, at) => { const save = makeSaveState(cell, label, by?.id ?? "user", at); return { name: save.name, at: save.at }; },
      named: (name) => { const save = saveStateNamed(name); return save ? { name: save.name, agent: save.cell_name, agent_id: save.cell_id, at: save.at, label: save.label, loaded: save.loaded.length } : null; },
      load: (by, name, why) => loadASaveState(by, name, why),
      canLoad: (cell) => LOAD_A_SAVE_STATE in cell.capabilities,
    },
    roomForOneMessage: (cell) => roomOfAMessage(cell), requireString, now,
  };
}

async function start(plugin: FoundPlugin): Promise<void> {
  await stop(plugin.id);
  problems.delete(plugin.id);
  if (!plugin.server) { running.set(plugin.id, { capabilities: [], routes: [], stopListening: [], forAgents: [], files: new Map() }); return; }
  const mine: Running = { capabilities: [], routes: [], stopListening: [], forAgents: [], files: new Map() };
  try {
    const file = join(plugin.folder, plugin.server);
    // The time of the last change is in the address, so that a file that the user changed is read again.
    const module = await import(`${pathToFileURL(file).href}?changed=${statSync(file).mtimeMs}`);
    if (typeof module.default !== "function") throw new Error(`${plugin.server} must have a default export that is a function`);
    const stopOfThePlugin = await module.default(hostFor(plugin, mine));
    if (typeof stopOfThePlugin === "function") mine.stop = stopOfThePlugin;
    running.set(plugin.id, mine);
  } catch (error) {
    release(mine);
    problems.set(plugin.id, `It did not start: ${String((error as Error)?.message || error).slice(0, 300)}`);
    throw new Error(`the plugin ${plugin.name} did not start: ${String((error as Error)?.message || error).slice(0, 300)}`);
  }
}

function release(mine: Running): void {
  for (const name of mine.capabilities) unregisterCapability(name);
  for (const stopListening of mine.stopListening) stopListening();
}

async function stop(id: string): Promise<void> {
  const mine = running.get(id);
  if (!mine) return;
  running.delete(id);
  try { await mine.stop?.(); } catch (error) { console.error(`plugin ${id}: its stop failed`, error); }
  release(mine);
}

/** Turn a plugin on or off. Only the user does this. */
export async function setPlugin(id: string, on: boolean): Promise<FoundPlugin> {
  const plugin = findPlugins().find((one) => one.id === id && !one.problem?.startsWith("plugin.json"));
  if (!plugin) throw new Error(`there is no plugin "${id}"`);
  if (on) await start(plugin); else await stop(id);
  put("plugin", id, { ...(get<object>("plugin", id) ?? {}), on });
  emit(on ? "plugin.on" : "plugin.off", `The user turned the plugin ${plugin.name} ${on ? "on" : "off"}`, {}, { plugin: id, folder: plugin.folder });
  return findPlugins().find((one) => one.id === id)!;
}

/** At the start of the Demiurge: start each plugin that the user turned on. One that fails stays off for this run and says why. */
export async function startPlugins(): Promise<void> {
  for (const plugin of findPlugins()) {
    if (!plugin.on || plugin.problem?.startsWith("plugin.json")) continue;
    await start(plugin).catch((error) => console.error(String(error?.message || error)));
  }
}

/** A request to a path of a plugin. Null when no plugin that is on has that path. */
export async function answerOfAPlugin(id: string, method: string, path: string, query: URLSearchParams, body: unknown): Promise<{ answer: unknown } | null> {
  for (const route of running.get(id)?.routes ?? []) {
    if (route.method === method && route.pattern.test(path)) return { answer: await route.handler({ query, body, path }) };
  }
  return null;
}

const TYPES_OF_FILES: Record<string, string> = { js: "text/javascript", json: "application/json", css: "text/css", png: "image/png", jpg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml", wav: "audio/wav", mp3: "audio/mpeg", vrm: "model/gltf-binary", glb: "model/gltf-binary" };

/**
 * A file that the cockpit part of a plugin asks for: one in the folder of the plugin, or with "+" in front one that
 * the server part named. Only for a plugin that is on.
 */
export function fileOfAPlugin(id: string, asked: string): { path: string; type: string; size: number } {
  const plugin = findPlugins().find((one) => one.id === id);
  if (!plugin?.on) throw new Error(`the plugin "${id}" is not on`);
  let path: string;
  if (asked.startsWith("+")) {
    const where = running.get(id)?.files.get(asked.slice(1));
    if (!where) throw new Error(`the plugin ${id} has no file named "${asked.slice(1)}"`);
    path = where();
  } else {
    path = resolve(plugin.folder, asked);
    if (!path.startsWith(resolve(plugin.folder) + "/")) throw new Error("the file is not in the folder of the plugin");
  }
  if (!path || !existsSync(path) || !statSync(path).isFile()) throw new Error(`there is no file ${asked.startsWith("+") ? path || asked : asked}`);
  return { path, type: TYPES_OF_FILES[path.split(".").pop()!.toLowerCase()] ?? "application/octet-stream", size: statSync(path).size };
}

/** The code of the cockpit part of a plugin that is on. */
export function cockpitPartOf(id: string): { code: string } {
  const plugin = findPlugins().find((one) => one.id === id);
  if (!plugin?.on || !plugin.cockpit) throw new Error(`the plugin "${id}" is not on, or it has no part for the cockpit`);
  return { code: readFileSync(join(plugin.folder, plugin.cockpit), "utf8") };
}

const linesFrom = (cell: Cell, which: keyof ForAgents): string => [...running.entries()].flatMap(([id, mine]) => mine.forAgents.map((lines) => {
  try { return lines[which]?.(cell) ?? ""; } catch (error) { console.error(`plugin ${id}: its line for agents failed`, error); return ""; }
})).filter(Boolean).join("\n");

/** What the plugins that are on say to an agent in its system prompt. Empty when none says a thing. */
export const linesOfPluginsFor = (cell: Cell): string => linesFrom(cell, "line");
/** What they say after the conversation of the agent was made shorter: a pointer to what the agent can ask, not the content. */
export const linesOfPluginsAfterShortening = (cell: Cell): string => linesFrom(cell, "lineAfterShortening");
