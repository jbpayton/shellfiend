// The control plane's own API, for the UI. It listens on the loopback address, wants the session token on every call,
// and checks Host and Origin so that a web page open in the same browser cannot drive it. When the user switches it
// on there is a second door for their other devices, on this computer's local network address, over HTTPS and with
// its own token (see the_cockpit_on_other_devices.ts).
// No workcell can reach either: a machine has no route to the host at all, and the proxy refuses the control plane's
// port on this computer whatever a machine's private allow list says.
import { recipes } from "./applications_installed_on_a_machine.ts";
import { addApplicationsTo } from "./a_running_machine_gets_an_application.ts";
import { installAnApplication } from "./a_setup_agent_installs_an_application.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { PLUGIN_FOLDERS, answerOfAPlugin, cockpitPartOf, fileOfAPlugin, findPlugins, setPlugin } from "./plugins.ts";
import { createServer as createSecureServer } from "node:https";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, createReadStream } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve, dirname, extname, basename, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { findChannel, postsOn, startTelegramSignUpWithAToken } from "./channels_for_agents_people_and_gateways.ts";
import { channels } from "./registry.ts";
import { DATA_DIR, emit, eventsFor, get, newId, now, onEvent, put, transcriptFor } from "./store.ts";
import { agentOf, makeSaveState, saveStateNamed, saveStatesInTheWorkcellOf } from "./save_states_of_agents.ts";
import { bringBackFromASaveState } from "./workcells_standing_up_workcells.ts";
import { announceChange, approvals, cells, cellsOf, credentials, decidingAgents, extensions, machines, models, onChange, tokenLimitWhenNoneIsGiven, DEFAULT_DECIDING_AGENT } from "./registry.ts";
import { groups, keyInWords, rulesFromAbove, standing } from "./deciders.ts";
import { checkScope, listScopes, memoryChange, memoryHead, memoryHistory, readNotes, removeNote, restoreScope, undoMemoryChange, writeNote, USER_SCOPE } from "./memory.ts";
import { onLive } from "./live.ts";
import { allCapabilities, capability, sendsDataOut, withThoseOfEachAgent } from "./broker.ts";
import { capabilityMap, posture, PROFILE_TEXT } from "./policy.ts";
import { cellDiff, findWorkspace, createMachine, defaultCapabilities, defaultNetwork, destroyMachine, machineStats, writeCellEnvironment } from "./machines.ts";
import { askBeforeSendsAfterUntrustedData, sendsNeedApprovalAfterUntrustedData } from "./a_workcell_that_read_untrusted_data.ts";
import { MOST_BYTES_OF_A_PICTURE, endpointThatLooksAtPictures, setEndpointThatLooksAtPictures } from "./an_agent_looks_at_a_picture.ts";
import { endpointThatChecksUntrustedData, howUntrustedDataIsChecked, setHowUntrustedDataIsChecked } from "./a_check_of_untrusted_data_with_a_model.ts";
import { planSpawn, publicCell, repoInfo, spawn } from "./spawn.ts";
import { standingUpSummary } from "./workcells_standing_up_workcells.ts";
import { answerQuestion, closeQuestion, questionsForTheCockpit } from "./a_workcell_asks_for_the_user.ts";
import { attentionNow, inQuietHours, markSeen, setWaysToBeTold, tellATestAlert, waysToBeTold, FORMATS_OF_A_POST, TELL_IN_WORDS, URGENCIES, URGENCY_IN_WORDS, type Urgency } from "./workcells_that_need_attention.ts";
import { isRunning, kill, startAgent } from "./agent/loop.ts";
import { keepAPictureFromTheUser } from "./pictures_from_the_user.ts";
import { addRepositoryFromAFolder, addRepositoryFromAnAddress, listRepositories, makeRepository, setFolderForRepositories, takeOffTheList } from "./the_repositories_of_the_user.ts";
import { applySignal, appliedFromATurn, compileSignal, conversationWithTheDemiurge, describeSignal, describeWithPicturesOffered, forgetTheConversationWithTheDemiurge, loosens, removeMachineAndThoseThatUseIt, SIGNALS, type Signal } from "./signals.ts";
import { onLineOfRequests, requestsInLine } from "./agent/providers.ts";
import { testCommandsOfRepositories } from "./the_test_command_of_a_repository.ts";
import { timeSignalsForTheCockpit } from "./persistent_agents_and_time_signals.ts";
import { candidatesForASkill, makeASkillFromTheWorkOf, trialsOfASkill, tryASkill } from "./a_skill_from_the_work_of_an_agent.ts";
import { acceptOfferedSkill, fileOfSkill, filesOfOfferedSkill, findOfferedSkill, findSkill, libraryInBrief, offerSkillFromAFolder, rejectOfferedSkill, removeFileOfSkill, saveFileOfSkill, setPersonaOfTheDemiurge, removePersona, removeSkill, savePersona, saveSkill, setSkillsForNewAgents, textOfSkill } from "./the_library_of_personas_and_skills.ts";
import { deleteExtensionRecord, installExtension, readFiles, removeExtension, reviewExtension } from "./extensions.ts";
import { browserCommand, browserFrame } from "./browser.ts";
import { applicationCommand, applicationFrame, attachLiveView, setControls } from "./applications_with_a_window.ts";
import { attachTerminal } from "./terminal.ts";
import { KINDS_OF_SEARCH_PROVIDER, searchProvider, setSearchProvider } from "./web_search_through_a_search_provider.ts";
import { checkedRuntime, runtimesOfDocker, setRuntimeOfNewMachines } from "./the_runtime_of_a_machine.ts";
import { applyInOrderAndCheck } from "./the_demiurge_checks_what_it_did.ts";
import { attachAStoreToTheDemiurge, memoryOfTheDemiurge, takeAStoreFromTheDemiurge } from "./the_memory_of_the_demiurge.ts";
import { SIZE_OF_THE_MODELS, startOfTheSpeechServers, startTheSpeechServers, theSpeechServersCanStartHere } from "./the_speech_servers.ts";
import { mcpServersForTheCockpit, readTheToolsAgain, removeMcpServer, setIfAnMcpServerIsTrusted, setMcpServer, setToolOfAnMcpServer, startTheLoginOfAnMcpServer, theLoginOfAnMcpServerCameBack } from "./tools_of_mcp_servers.ts";
import { fileOfAWorkcell, folderOfAWorkcell, sendFileOfAView, sendFileOfAWorkcell, viewOfAPage } from "./the_files_of_a_workcell.ts";
import {
  addressOnTheLocalNetwork, certificateFor, forgetOtherDevices, namesOfThisComputer, resolvesToADoorOfTheControlPlane, theCockpitIsAt, thisPortIsTheControlPlanes,
  tokenForOtherDevices, type Certificate,
} from "./the_cockpit_on_other_devices.ts";
import {
  attachStore, changeOfStore, consolidateStore, createMemoryStore, setConsolidatesAt, detachStore, detailsOfStore, kindsOfStore, listMemoryStores, putStoreBack, readFileOfStore, removeMemoryStore, renameMemoryStore,
  pictureOfStore, searchFilesOfStore, settingsOfStore, useToolOfStore, visualizerOfStore, writeFileOfStore,
} from "./memory_stores.ts";
import { fileOfTheView } from "./the_service_for_associative_memory.ts";
import { whatTheDemiurgeDoes } from "./what_the_demiurge_does_with_nobody_asked.ts";
import { GATE_LEVELS, type Cell, type GateLevel, type Machine, type NetworkProfile, type NetworkShape } from "./types.ts";

const run = promisify(execFile);
const UI_DIRECTORY = join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "dist");
const TOKEN_FILE = join(DATA_DIR, "run", "session-token");
const DEFAULT_STT = "http://127.0.0.1:8091/v1/audio/transcriptions";
const DEFAULT_TTS = "http://127.0.0.1:8092/v1/audio/speech";

class Refusal extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const need = (condition: unknown, message: string, status = 400): void => { if (!condition) throw new Refusal(status, message); };

function sessionToken(): string {
  if (existsSync(TOKEN_FILE)) { const kept = readFileSync(TOKEN_FILE, "utf8").trim(); if (kept.length >= 32) return kept; }
  const token = randomBytes(24).toString("hex");
  writeFileSync(TOKEN_FILE, token + "\n", { mode: 0o600 });
  return token;
}

function setting<T>(name: string, fallback: T): T {
  const kept = get<{ value: T }>("setting", name);
  return kept && "value" in kept ? kept.value : fallback;
}

// ---- the door for the user's other devices ----------------------------------------------------------------------------

/** Which door a request came in by. Some things are for this computer only: opening the other door, above all. */
type Door = "this computer" | "other devices";
const otherDevices: { open: null | { address: string; port: number; certificate: Certificate; close: () => Promise<void> }; problem: string } = { open: null, problem: "" };
let openTheDoorForOtherDevices: () => Promise<void> = async () => {};
async function closeTheDoorForOtherDevices(): Promise<void> {
  const was = otherDevices.open;
  otherDevices.open = null;
  theCockpitIsAt({ on_the_local_network: "" });
  if (was) await was.close();
}
function otherDevicesInBrief() {
  const { open, problem } = otherDevices;
  return {
    wanted: setting("other_devices", false), open: !!open, problem,
    address: open ? `https://${open.address}:${open.port}` : "",
    also_as: open ? namesOfThisComputer().map((name) => `https://${name}:${open.port}`) : [],
    certificate: open ? { fingerprint: open.certificate.fingerprint, shown_by_a_browser: open.certificate.shown_by_a_browser, expires: open.certificate.expires, authority: `https://${open.address}:${open.port}/shellfiend-certificate-authority.crt` } : null,
  };
}

// ---- what the UI may see ------------------------------------------------------------------------------------------------

function snapshot() {
  const decided = approvals.all().filter((a) => a.status !== "pending").sort((a, b) => (b.decided_at ?? "").localeCompare(a.decided_at ?? "")).slice(0, 40);
  return {
    machines: machines.all().filter((m) => m.state !== "stopped" || cellsOf(m.id).length > 0),
    cells: cells.all().map(publicCell),
    approvals: { pending: approvals.all().filter((a) => a.status === "pending"), recent: decided },
    credentials: credentials.public(),
    models: models.all().map((model) => ({ ...model, tokens_when_no_limit_is_given: tokenLimitWhenNoneIsGiven(model.id) })),
    requests_in_line: requestsInLine(),
    memory: { scopes: listScopes(), head: memoryHead() },
    memory_stores: { kinds: kindsOfStore(), stores: listMemoryStores() },
    memory_of_the_demiurge: memoryOfTheDemiurge(),
    library: libraryInBrief(),
    time_signals: timeSignalsForTheCockpit(),
    test_commands_of_repositories: testCommandsOfRepositories(),
    new_workcell_capabilities: withThoseOfEachAgent(defaultCapabilities()),
    who_decides_in_words: Object.fromEntries([...Object.keys(standing().who_decides), ...cells.all().flatMap((c) => [...Object.keys(c.who_decides), ...Object.keys(c.who_decides_for_its_line)]),
      ...groups().flatMap((group) => Object.keys(group.who_decides))].map((key) => [key, keyInWords(key)])),
    groups: groups(),
    questions: questionsForTheCockpit(),
    deciding_agents: decidingAgents.all().map((agent) => ({ ...agent, is_default: agent.id === DEFAULT_DECIDING_AGENT })),
    channels: channels.all().map((channel) => ({ ...channel, posts: postsOn(channel.id, 1_000_000).length, last_post: postsOn(channel.id, 1)[0] ?? null })),
    standing: standing(), ask_before_sends_after_untrusted_data: sendsNeedApprovalAfterUntrustedData(),
    check_of_untrusted_data: { level: howUntrustedDataIsChecked(), model: endpointThatChecksUntrustedData() }, model_that_looks_at_pictures: endpointThatLooksAtPictures(),
    attention: { by_workcell: attentionNow(), ways: waysToBeTold(), quiet_hours_now: inQuietHours(), urgencies: URGENCIES, urgency_in_words: URGENCY_IN_WORDS, tell_in_words: TELL_IN_WORDS, formats_of_a_post: FORMATS_OF_A_POST },
    extensions: extensions.all().map(({ dir: _dir, ...rest }) => rest),
    plugins: findPlugins(),
    mcp_servers: mcpServersForTheCockpit(),
    what_the_demiurge_does: whatTheDemiurgeDoes(),
    capabilities: allCapabilities().map((c) => ({ name: c.name, description: c.description, arguments: c.arguments, risk: c.risk, default_gate: c.default_gate, extension_id: c.extension_id ?? null })),
    settings: {
      clearance_model: decidingAgents.get(DEFAULT_DECIDING_AGENT)?.model || "local",
      signal_model: get<{ id: string }>("setting", "signal_model")?.id || "local",
      stt_url: setting("stt_url", DEFAULT_STT), tts_url: setting("tts_url", DEFAULT_TTS), tts_voice: setting("tts_voice", ""), speech: speechServers(), recent_repos: setting<string[]>("recent_repos", []),
      other_devices: otherDevicesInBrief(),
      web_search: searchProvider(), kinds_of_search_provider: KINDS_OF_SEARCH_PROVIDER,
      machine_runtime: checkedRuntime(),
    },
    vocabulary: { gate_levels: GATE_LEVELS, network_profiles: PROFILE_TEXT, signals: SIGNALS },
  };
}

function cellDetail(cell: Cell) {
  const machine = machines.get(cell.machine_id)!;
  return {
    cell: publicCell(cell), machine, posture: posture(machine, cell), capability_map: capabilityMap(machine, { ...cell, capabilities: withThoseOfEachAgent(cell.capabilities) }, capability, allCapabilities().filter((c) => c.name !== "browser.report" && c.name !== "application.report").map((c) => c.name), (name) => { const definition = capability(name); return !!definition && sendsDataOut(definition, cell); }),
    approvals: approvals.all().filter((a) => a.cell_id === cell.id).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 30),
    checkpoints: eventsFor({ cell_id: cell.id, type_prefix: "snapshot.created", limit: 100 }).map((e) => ({ commit: e.details.commit, label: e.details.label, time: e.time, more: e.details.more ?? [] })).reverse(),
    standing_up: standingUpSummary(cell),
    // What is said above this workcell about who decides: by the workcells whose line it is in, nearest first, and by its group.
    who_decides_from_above: rulesFromAbove(cell),
    siblings: cellsOf(machine.id).filter((c) => c.id !== cell.id && !c.extension_id).map((c) => ({ id: c.id, name: c.name })),
  };
}

// ---- directories on this computer -----------------------------------------------------------------------------------

function listDirectories(path: string) {
  const here = resolve(path || homedir());
  need(existsSync(here) && statSync(here).isDirectory(), `${here} is not a directory`);
  const directories = readdirSync(here, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => ({ name: entry.name, path: join(here, entry.name), is_repo: existsSync(join(here, entry.name, ".git")) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { path: here, parent: dirname(here) === here ? null : dirname(here), is_repo: existsSync(join(here, ".git")), directories };
}

// ---- routes ---------------------------------------------------------------------------------------------------------------

type Context = { params: string[]; query: URLSearchParams; body: any; request: IncomingMessage; door: Door };
type Route = [method: string, pattern: RegExp, handler: (context: Context) => unknown | Promise<unknown>];

const cellOf = (id: string): Cell => { const cell = cells.get(id); if (!cell) throw new Refusal(404, `there is no agent ${id}`); return cell; };

const RETURN_OF_AN_MCP_LOGIN = "/api/mcp-login-return";
const inHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const routes: Route[] = [
  // Plugins. Only the user turns one on: its server part runs with the reach of the Demiurge.
  ["GET", /^\/api\/plugins$/, () => ({ plugins: findPlugins(), folders: PLUGIN_FOLDERS() })],
  ["POST", /^\/api\/plugins\/([a-z][a-z0-9-]*)$/, async ({ params, body }) => setPlugin(params[0], body.on === true)],
  ["GET", /^\/api\/plugins\/([a-z][a-z0-9-]*)\/cockpit$/, ({ params }) => cockpitPartOf(params[0])],
  ...(["GET", "POST"] as const).map((method): Route => [method, /^\/api\/plugins\/([a-z][a-z0-9-]*)\/x\/(.*)$/, async ({ params, query, body }) => {
    const answered = await answerOfAPlugin(params[0], method, params[1], query, body);
    if (!answered) throw new Refusal(404, `the plugin ${params[0]} is not on, or it has nothing at ${params[1]}`);
    return answered.answer;
  }]),
  ["GET", /^\/api\/state$/, () => snapshot()],
  ["GET", /^\/api\/events$/, ({ query }) => eventsFor({
    cell_id: query.get("cell") || undefined, machine_id: query.get("machine") || undefined, type_prefix: query.get("type") || undefined,
    after: Number(query.get("after")) || undefined, limit: Math.min(1000, Number(query.get("limit")) || 200), search: query.get("search") || undefined,
  })],

  ["GET", /^\/api\/repo$/, ({ query }) => repoInfo(query.get("path") || "")],
  ["GET", /^\/api\/repositories$/, () => listRepositories()],
  // One of: {path} for a repository on this computer, {name} for a new one, {address, name?} for one from the web.
  ["POST", /^\/api\/repositories$/, ({ body }) => body.address ? addRepositoryFromAnAddress(body.address, body.name) : body.path ? addRepositoryFromAFolder(body.path) : makeRepository(body.name)],
  ["POST", /^\/api\/repositories\/(repo_[0-9a-f]{12})\/take-off-the-list$/, ({ params }) => takeOffTheList(params[0])],
  ["GET", /^\/api\/directories$/, ({ query }) => listDirectories(query.get("path") || "")],
  ["GET", /^\/api\/applications$/, () => ({ applications: recipes().map(({ folder: _folder, ...one }) => one) })],
  ["POST", /^\/api\/machines\/([\w-]+)\/applications$/, async ({ params, body }) => {
    const machine = machines.get(params[0]);
    need(!!machine, "there is no such machine");
    const names = Array.isArray(body.names) ? body.names.map(String) : [], another = String(body.another ?? "").trim();
    need(names.length > 0 || !!another, "say which application the machine gets");
    // The applications that have a recipe come with one restart. One that has none gets a setup agent first.
    const added = names.length ? (await addApplicationsTo(machine!, names)).added : [];
    const setup = another ? await installAnApplication({ name: another }, machine!.id) : null;
    return { added, ...(setup ? { setup_agent: setup.agent } : {}) };
  }],
  ["POST", /^\/api\/applications\/install$/, async ({ body }) => (await applySignal({ type: "install_application", name: body.name, machine: body.machine, how: body.how, model: body.model }, "button")).result],
  ["POST", /^\/api\/spawn\/plan$/, ({ body }) => planSpawn(body)],
  ["POST", /^\/api\/spawn$/, async ({ body }) => (await applySignal({ ...body, type: "spawn" }, body.source || "button")).result],

  ["POST", /^\/api\/machines$/, async ({ body }) => createMachine({ name: body.name, network: typeof body.network === "string" ? defaultNetwork(body.network) : body.network, cells_have_root: body.cells_have_root ?? false, limits: body.limits, image: typeof body.image === "string" ? body.image : undefined, gpu: body.gpu === true })],
  ["GET", /^\/api\/machines\/([\w-]+)\/stats$/, ({ params }) => { const machine = machines.get(params[0]); need(machine?.state === "running", "that machine is not running", 404); return machineStats(machine!); }],
  ["POST", /^\/api\/machines\/([\w-]+)\/private-destinations$/, async ({ params, body }) => {
    // Letting a machine reach something on this computer or the local network is the user's call alone, and it is written down.
    const machine = machines.get(params[0]); need(machine, "there is no such machine", 404);
    need(Array.isArray(body.private_allow) && body.private_allow.every((d: any) => typeof d?.host === "string" && Number(d.port) > 0), "private_allow must be a list of {host, port}");
    // The one private destination nobody can allow: the control plane itself. A workcell that could call this API could approve its own requests.
    for (const d of body.private_allow) need(!(await resolvesToADoorOfTheControlPlane(String(d.host), Number(d.port))), `${d.host}:${d.port} is the Demiurge. No machine can get access to the Demiurge.`);
    machine!.network.private_allow = body.private_allow.map((d: any) => ({ host: String(d.host), port: Number(d.port) }));
    machines.save(machine!);
    emit("signal.set_private_destinations", `The user set the private destinations of ${machine!.name} to: ${machine!.network.private_allow.map((d) => `${d.host}:${d.port}`).join(", ") || "none"}`, { machine_id: machine!.id }, { private_allow: machine!.network.private_allow, loosens: true });
    return machine!.network;
  }],
  ["DELETE", /^\/api\/machines\/([\w-]+)$/, async ({ params }) => {
    const machine = machines.get(params[0]); need(machine, "there is no such machine", 404);
    need(!machine!.extension_id, "this machine runs an installed extension. To destroy the machine, uninstall the extension.");
    await removeMachineAndThoseThatUseIt(machine!);
    return { destroyed: machine!.id };
  }],

  ["GET", /^\/api\/cells\/([\w-]+)$/, ({ params }) => cellDetail(cellOf(params[0]))],
  // ?summary=1 leaves the patch text out: enough for a card or a comparison table.
  ["GET", /^\/api\/cells\/([\w-]+)\/diff$/, async ({ params, query }) => {
    const cell = cellOf(params[0]);
    if (!cell.workspace) return { diff: "", stat: "no repository", files: [], commits: [], truncated: false };
    // With "repository": the diff of that one of the repositories of the workcell. With none: the first.
    const { diff, ...summary } = await cellDiff(cell, query.get("repository") ? findWorkspace(cell, query.get("repository")) : undefined);
    return query.get("summary") ? summary : { diff, ...summary };
  }],
  // The files of a workcell, read inside its machine as its Unix user. "path" is absolute or from the work folder; with none, the work folder.
  ["GET", /^\/api\/cells\/([\w-]+)\/files$/, async ({ params, query }) => { try { return await folderOfAWorkcell(cellOf(params[0]), query.get("path")); } catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); } }],
  ["GET", /^\/api\/cells\/([\w-]+)\/files\/read$/, async ({ params, query }) => { try { return await fileOfAWorkcell(cellOf(params[0]), query.get("path")); } catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); } }],
  // An address at which the cockpit shows one HTML file of a workcell as it looks, in a frame, with no script.
  ["POST", /^\/api\/cells\/([\w-]+)\/files\/page-as-it-looks$/, ({ params, body }) => { try { return viewOfAPage(cellOf(params[0]), String(body.path ?? "")); } catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); } }],
  // The token goes in the body of this request and not in a signal, so that it is in no record of a signal.
  ["POST", /^\/api\/channels\/([\w-]+)\/telegram$/, async ({ params, body }) => {
    try { return await startTelegramSignUpWithAToken(findChannel(params[0]).id, body.token); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); }
  }],
  ["GET", /^\/api\/channels\/([\w-]+)\/posts$/, ({ params, query }) => postsOn(findChannel(params[0]).id, Math.max(1, Math.min(500, Number(query.get("last")) || 200)))],
  ["GET", /^\/api\/cells\/([\w-]+)\/transcript$/, ({ params }) => transcriptFor(cellOf(params[0]).id)],
  // Save states of agents: a name for one moment of one agent. To load one brings the agent back as a helper in its workcell.
  ["GET", /^\/api\/cells\/([\w-]+)\/save-states$/, ({ params }) => saveStatesInTheWorkcellOf(cellOf(params[0])).map((save) => ({ ...save, agent_is_now: agentOf(save)?.state ?? "gone" }))],
  ["POST", /^\/api\/cells\/([\w-]+)\/save-states$/, ({ params, body }) => {
    try { return makeSaveState(cellOf(params[0]), String(body.label ?? "").trim() || "by the user", "user", body.at ? String(body.at) : undefined); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); }
  }],
  ["POST", /^\/api\/save-states\/([\w@.-]+)\/load$/, async ({ params, body }) => {
    const save = saveStateNamed(decodeURIComponent(params[0]));
    if (!save) throw new Refusal(404, "There is no save state with this name.");
    if (!String(body.why ?? "").trim()) throw new Refusal(400, "Say why the agent comes back: this is its first message.");
    try { const back = await bringBackFromASaveState(null, save, String(body.why).trim()); return { workcell: back.name, id: back.id }; } catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); }
  }],
  ["POST", /^\/api\/cells\/([\w-]+)\/signal$/, ({ params, body }) => applySignal({ ...body, cell: params[0] }, body.source || "button")],
  ["GET", /^\/api\/cells\/([\w-]+)\/browser$/, ({ params }) => browserFrame(cellOf(params[0]))],
  ["POST", /^\/api\/cells\/([\w-]+)\/browser$/, ({ params, body }) => browserCommand(cellOf(params[0]), String(body.command), Array.isArray(body.args) ? body.args : [])],
  ["GET", /^\/api\/cells\/([\w-]+)\/application$/, ({ params }) => applicationFrame(cellOf(params[0]))],
  ["POST", /^\/api\/cells\/([\w-]+)\/application$/, ({ params, body }) => applicationCommand(cellOf(params[0]), String(body.command), Array.isArray(body.args) ? body.args : [])],
  ["POST", /^\/api\/cells\/([\w-]+)\/application\/controls$/, ({ params, body }) => setControls(cellOf(params[0]), body)],

  ["POST", /^\/api\/signals\/apply$/, async ({ body }) => {
    need(Array.isArray(body.signals) && body.signals.length > 0 && body.signals.length <= 20, "signals must be a list of one to twenty signals");
    // The steps are applied in their order, and after each one the program looks if the change is there.
    const { results, report } = await applyInOrderAndCheck(body.signals as Signal[], body.source || "console");
    if (typeof body.turn !== "string") return { results, report };
    const notDone = report.not_done.map((one) => `${one.what}: ${one.why}`);
    appliedFromATurn(body.turn, report.done, notDone);
    if (!notDone.length) return { results, report };
    // A part was not done. The Demiurge is asked one time for a way to do it; what it proposes waits for the user as each proposal does.
    let follow_up: unknown;
    try {
      follow_up = await compileSignal(`[The cockpit, not the user] The user confirmed your proposal. The program applied it and looked at the result. Done: ${report.done.join("; ") || "nothing"}. NOT done: ${notDone.join("; ")}. If there is a way to do what the user asked for, propose it now, with only the steps that are still necessary. If there is none, say in one sentence what the user can do. Do not propose again what is done.`.slice(0, 2000), undefined, undefined, "A part of it was not done.");
    } catch { /* the report says what was not done */ }
    return { results, report, ...(follow_up ? { follow_up } : {}) };
  }],
  ["POST", /^\/api\/signals\/describe$/, ({ body }) => ({ says: describeWithPicturesOffered(body.signal, body.pictures_offered), loosens: loosens(body.signal) })],
  ["POST", /^\/api\/signals\/compile$/, ({ body }) => { need(typeof body.text === "string" && body.text.trim(), "there is no text to read"); return compileSignal(body.text.trim().slice(0, 2000), typeof body.repo_path === "string" && body.repo_path ? body.repo_path : undefined, typeof body.waits === "string" ? body.waits : undefined, undefined, body.pictures, true); }],
  ["POST", /^\/api\/library\/personas$/, ({ body }) => { const saved = savePersona(body); announceChange("library", saved.id); return saved; }],
  ["DELETE", /^\/api\/library\/personas\/([\w-]+)$/, ({ params }) => { const removed = removePersona(params[0]); announceChange("library", params[0]); return removed; }],
  ["GET", /^\/api\/library\/skills\/([\w-]+)$/, ({ params }) => ({ ...findSkill(params[0]), text: textOfSkill(params[0]) })],
  ["POST", /^\/api\/library\/skills$/, ({ body }) => { const saved = saveSkill(body); announceChange("library", saved.id); return saved; }],
  ["GET", /^\/api\/library\/skills\/([\w-]+)\/file$/, ({ params, query }) => fileOfSkill(params[0], query.get("path"))],
  ["POST", /^\/api\/library\/skills\/([\w-]+)\/file$/, ({ params, body }) => { const saved = saveFileOfSkill(params[0], body); announceChange("library", saved.id); return saved; }],
  ["DELETE", /^\/api\/library\/skills\/([\w-]+)\/file$/, ({ params, query }) => { const saved = removeFileOfSkill(params[0], query.get("path")); announceChange("library", saved.id); return saved; }],
  ["GET", /^\/api\/library\/skill-candidates$/, () => ({ candidates: candidatesForASkill() })],
  ["POST", /^\/api\/cells\/([\w-]+)\/make-a-skill$/, async ({ params, body }) => { try { return await makeASkillFromTheWorkOf(cellOf(params[0]), body.about); } catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); } }],
  ["GET", /^\/api\/library\/(?:skills|offered-skills)\/([\w-]+)\/trials$/, ({ params }) => ({ trials: trialsOfASkill(params[0]) })],
  ["POST", /^\/api\/library\/(?:skills|offered-skills)\/([\w-]+)\/try$/, async ({ params, body }) => { try { return await tryASkill(params[0], body); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); } }],
  ["POST", /^\/api\/library\/skills-from-a-folder$/, ({ body }) => { const offer = offerSkillFromAFolder(body.folder); announceChange("library", offer.id); return offer; }],
  ["DELETE", /^\/api\/library\/skills\/([\w-]+)$/, ({ params }) => { const removed = removeSkill(params[0]); announceChange("library", params[0]); return removed; }],
  ["POST", /^\/api\/library\/persona-of-the-demiurge$/, ({ body }) => { const persona = setPersonaOfTheDemiurge(body.persona); announceChange("library", "persona_of_the_demiurge"); return { persona_of_the_demiurge: persona?.id ?? null }; }],
  ["GET", /^\/api\/library\/offered-skills\/([\w-]+)$/, ({ params }) => ({ ...findOfferedSkill(params[0]), source: filesOfOfferedSkill(params[0]) })],
  ["POST", /^\/api\/library\/offered-skills\/([\w-]+)\/accept$/, ({ params }) => { const skill = acceptOfferedSkill(params[0]); announceChange("library", skill.id); return skill; }],
  ["POST", /^\/api\/library\/offered-skills\/([\w-]+)\/reject$/, ({ params }) => { const rejected = rejectOfferedSkill(params[0]); announceChange("library", params[0]); return rejected; }],
  ["POST", /^\/api\/library\/skills-for-new-agents$/, ({ body }) => { need(Array.isArray(body.skills), "skills must be a list"); const now = setSkillsForNewAgents(body.skills); announceChange("library", "skills_for_new_agents"); return { skills_for_new_agents: now }; }],
  ["GET", /^\/api\/demiurge\/conversation$/, () => conversationWithTheDemiurge()],
  ["GET", /^\/api\/demiurge\/memory$/, () => ({ stores: memoryOfTheDemiurge() })],
  ["POST", /^\/api\/demiurge\/memory$/, ({ body }) => attachAStoreToTheDemiurge(body.store, { writes: body.writes })],
  ["POST", /^\/api\/demiurge\/memory\/detach$/, ({ body }) => takeAStoreFromTheDemiurge(body.store)],
  ["DELETE", /^\/api\/demiurge\/conversation$/, () => forgetTheConversationWithTheDemiurge()],
  ["POST", /^\/api\/approvals\/([\w-]+)$/, ({ params, body }) => applySignal({ type: "decide", approval: params[0], decision: body.decision, note: body.note }, body.source || "button")],

  ["POST", /^\/api\/credentials$/, ({ body }) => {
    need(typeof body.name === "string" && /^[a-z][a-z0-9_]{1,30}$/.test(body.name), "the name of a credential must have only lower-case letters, digits and underscores");
    need(Array.isArray(body.hosts) && body.hosts.length > 0 && body.hosts.every((h: unknown) => typeof h === "string" && /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(h)), "give a minimum of one host that the secret can go to");
    const before = credentials.get(body.name);
    need(before || (typeof body.secret === "string" && body.secret.length >= 8), "the secret is missing");
    const gate = (value: unknown, fallback: GateLevel) => (GATE_LEVELS.includes(value as GateLevel) ? value as GateLevel : fallback);
    credentials.save({
      name: body.name, description: String(body.description ?? before?.description ?? "").slice(0, 300), hosts: body.hosts.map((h: string) => h.toLowerCase()),
      secret: typeof body.secret === "string" && body.secret ? body.secret : before!.secret,
      placeholder: before?.placeholder ?? `sf-placeholder-${body.name}-${randomBytes(6).toString("hex")}`,
      gates: { read: gate(body.gates?.read, before?.gates.read ?? "logged"), write: gate(body.gates?.write, before?.gates.write ?? "approval") },
      rules: Array.isArray(body.rules) ? body.rules : before?.rules ?? [], created_at: before?.created_at ?? now(),
      ...((body.trusted === undefined ? before?.trusted : body.trusted === true) ? { trusted: true } : {}),
    });
    emit("credential.saved", `The user ${before ? "changed" : "stored"} the credential ${body.name} for ${body.hosts.join(", ")}`, {}, { name: body.name, hosts: body.hosts });
    return credentials.public().find((c) => c.name === body.name);
  }],
  ["POST", /^\/api\/credentials\/([\w-]+)\/trusted$/, ({ params, body }) => {
    const credential = credentials.get(params[0]);
    need(credential, "there is no such credential", 404);
    const { trusted: _before, ...rest } = credential!;
    credentials.save({ ...rest, ...(body.trusted === true ? { trusted: true } : {}) });
    emit("credential.saved", body.trusted === true ? `The user said that the data that comes back with the credential ${params[0]} is trusted` : `The user said that the data that comes back with the credential ${params[0]} is not trusted`, {}, { name: params[0], trusted: body.trusted === true });
    return credentials.public().find((c) => c.name === params[0]);
  }],
  ["DELETE", /^\/api\/credentials\/([\w-]+)$/, async ({ params }) => {
    need(credentials.get(params[0]), "there is no such credential", 404);
    for (const cell of cells.all().filter((c) => c.credentials.includes(params[0]))) {
      cell.credentials = cell.credentials.filter((n) => n !== params[0]);
      cells.save(cell);
      if (machines.get(cell.machine_id)?.state === "running") await writeCellEnvironment(cell).catch(() => {});
    }
    credentials.drop(params[0]);
    emit("credential.removed", `The user removed the credential ${params[0]} from the Demiurge and from each workcell that had it`, {}, { name: params[0] });
    return { removed: params[0] };
  }],

  ["POST", /^\/api\/models$/, ({ body }) => {
    need(typeof body.id === "string" && /^[\w.-]{1,40}$/.test(body.id), "a model needs a short id");
    need(body.provider === "openai_compatible" || body.provider === "anthropic", 'provider must be "openai_compatible" or "anthropic"');
    need(typeof body.base_url === "string" && /^https?:\/\//.test(body.base_url) && typeof body.model === "string" && body.model, "base_url and model are necessary");
    if (body.key_credential) need(credentials.get(body.key_credential), `there is no stored credential "${body.key_credential}"`);
    return models.save({ id: body.id, provider: body.provider, base_url: body.base_url.replace(/\/$/, ""), model: body.model, key_credential: body.key_credential || "",
      context_tokens: Math.max(0, Math.floor(Number(body.context_tokens) || 0)), ...(Number(body.reply_tokens) > 0 ? { reply_tokens: Math.floor(Number(body.reply_tokens)) } : {}), ...(body.requests_at_a_time !== undefined && body.requests_at_a_time !== "" && Number(body.requests_at_a_time) >= 0 ? { requests_at_a_time: Math.floor(Number(body.requests_at_a_time)) } : {}), extra_body: body.extra_body && typeof body.extra_body === "object" ? body.extra_body : {},
      ...(body.extra_headers && typeof body.extra_headers === "object" ? { extra_headers: Object.fromEntries(Object.entries(body.extra_headers).map(([name, value]) => [name, String(value)])) } : {}) });
  }],
  // MCP servers. Only the user adds one: a server that is a command runs with all that the Demiurge can reach.
  ["POST", /^\/api\/mcp-servers$/, async ({ body }) => { try { return await setMcpServer(body); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); } }],
  ["POST", /^\/api\/mcp-servers\/([\w-]+)\/read-the-tools-again$/, async ({ params }) => { try { return await readTheToolsAgain(params[0]); } catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); } }],
  ["POST", /^\/api\/mcp-servers\/([\w-]+)\/tools\/([^/]+)$/, ({ params, body }) => { try { return setToolOfAnMcpServer(params[0], decodeURIComponent(params[1]), body); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); } }],
  // The login service sends the browser back to this computer, so a login starts only in the browser of this computer.
  ["POST", /^\/api\/mcp-servers\/([\w-]+)\/trusted$/, ({ params, body }) => { try { return setIfAnMcpServerIsTrusted(params[0], body.trusted === true); } catch (error) { throw new Refusal(404, String((error as Error)?.message || error)); } }],
  ["POST", /^\/api\/mcp-servers\/([\w-]+)\/login$/, async ({ params, body, door }) => {
    need(door === "this computer", "start the login of an MCP server in the browser of the computer that runs Shellfiend: the login service sends the browser back to that computer", 403);
    try { return await startTheLoginOfAnMcpServer(params[0], `http://127.0.0.1:${Number(process.env.SHELLFIEND_PORT) || 8666}${RETURN_OF_AN_MCP_LOGIN}`, String(body.client_id ?? "")); }
    catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); }
  }],
  ["DELETE", /^\/api\/mcp-servers\/([\w-]+)$/, ({ params }) => { removeMcpServer(params[0]); return { removed: params[0] }; }],
  ["DELETE", /^\/api\/models\/([\w.-]+)$/, ({ params }) => { need(models.all().length > 1, "this is the only model"); models.drop(params[0]); return { removed: params[0] }; }],
  // The user asks the Demiurge to start the speech servers on this computer. The answer comes at once; the state of the cockpit says how far it is.
  ["POST", /^\/api\/speech\/start$/, () => {
    try { return startTheSpeechServers(setting("stt_url", DEFAULT_STT), setting("tts_url", DEFAULT_TTS), () => { announceChange("settings", "speech"); void lookAtTheSpeechServers(); }); }
    catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); }
  }],
  // The runtimes that Docker has. To choose one for new machines, Shellfiend makes a machine with it first and sees that a workcell in it works.
  ["GET", /^\/api\/machine-runtimes$/, async () => ({ ...(await runtimesOfDocker()), chosen: checkedRuntime() })],
  ["POST", /^\/api\/settings$/, async ({ body }) => {
    if (body.machine_runtime !== undefined) { try { await setRuntimeOfNewMachines(String(body.machine_runtime ?? "")); } catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); } }
    // The search provider that is behind web.search: { kind, url, on }, or null for none. One that is switched on must answer one search.
    if (body.ask_before_sends_after_untrusted_data !== undefined) askBeforeSendsAfterUntrustedData(body.ask_before_sends_after_untrusted_data !== false);
    // The endpoint that looks at pictures for the agents: its id, or "" for the model of each agent.
    if (body.folder_for_repositories !== undefined) { try { setFolderForRepositories(body.folder_for_repositories); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); } }
    if (body.model_that_looks_at_pictures !== undefined) { try { setEndpointThatLooksAtPictures(body.model_that_looks_at_pictures); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); } }
    // How untrusted data is checked before an agent gets it: { level: off | warn | hold | review, model: the id of an endpoint, or "" for the model of the agent }.
    if (body.check_of_untrusted_data !== undefined) { try { setHowUntrustedDataIsChecked(body.check_of_untrusted_data ?? {}); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); } }
    if (body.web_search !== undefined) { try { await setSearchProvider(body.web_search); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); } }
    for (const key of ["clearance_model", "signal_model"] as const) if (body[key] !== undefined) { need(models.get(body[key]), `there is no model "${body[key]}"`); put("setting", key, { id: body[key] }); }
    // The model that reviews extensions and looks at "cleared" requests is the default deciding agent's.
    const reviewer = decidingAgents.get(DEFAULT_DECIDING_AGENT);
    if (body.clearance_model !== undefined && reviewer) decidingAgents.save({ ...reviewer, model: body.clearance_model });
    if (body.stt_url !== undefined) { need(/^https?:\/\//.test(body.stt_url), "stt_url must be an http address"); put("setting", "stt_url", { value: body.stt_url }); }
    if (body.tts_url !== undefined) { need(/^https?:\/\//.test(body.tts_url), "tts_url must be an http address"); put("setting", "tts_url", { value: body.tts_url }); }
    if (body.tts_voice !== undefined) put("setting", "tts_voice", { value: String(body.tts_voice).trim().slice(0, 60) });
    if (body.stt_url !== undefined || body.tts_url !== undefined) lookAtTheSpeechServers();
    emit("settings.changed", `The user changed the settings: ${Object.keys(body).join(", ")}`, {}, body);
    return snapshot().settings;
  }],

  // The cockpit on the user's other devices. Only this computer's own browser may open that door; any device may close it.
  ["GET", /^\/api\/other-devices$/, ({ door }) => ({
    ...otherDevicesInBrief(), asked_from: door,
    // The link carries the token, so it is handed out on request and never rides along in the state.
    link: otherDevices.open ? `https://${otherDevices.open.address}:${otherDevices.open.port}/#token=${tokenForOtherDevices()}` : "",
  })],
  ["POST", /^\/api\/other-devices$/, async ({ body, door }) => {
    need(typeof body.on === "boolean", "on must be true or false");
    need(!body.on || door === "this computer", "you can open the cockpit to other devices only from the browser of this computer", 403);
    put("setting", "other_devices", { value: body.on });
    if (body.on) await openTheDoorForOtherDevices(); else await closeTheDoorForOtherDevices();
    emit("settings.other_devices", body.on
      ? (otherDevices.open ? `Other devices can now open the cockpit at https://${otherDevices.open.address}:${otherDevices.open.port}` : `The Demiurge could not open the cockpit to other devices: ${otherDevices.problem}`)
      : "The cockpit is closed to other devices", {}, { on: body.on, asked_from: door, problem: otherDevices.problem });
    announceChange("setting", "other_devices");
    return otherDevicesInBrief();
  }],
  ["POST", /^\/api\/other-devices\/forget$/, ({ door }) => {
    forgetOtherDevices();
    emit("settings.other_devices_forgotten", "The Demiurge forgot all the other devices. A device must use the new link to open the cockpit again", {}, { asked_from: door });
    dropOtherDevices();
    return otherDevicesInBrief();
  }],

  // Which workcells need the user, and how the user is told.
  ["POST", /^\/api\/attention\/seen$/, ({ body }) => ({ marked_seen: markSeen(typeof body.cell === "string" && body.cell ? body.cell : "all") })],
  ["POST", /^\/api\/attention\/ways$/, ({ body }) => {
    const ways = setWaysToBeTold(body);
    emit("settings.changed", `The user changed how the Demiurge sends alerts: ${Object.keys(body).join(", ")}`, {}, { keys: Object.keys(body) });
    return ways;
  }],
  // A workcell's question to the user.
  ["POST", /^\/api\/questions\/([\w-]+)\/answer$/, ({ params, body }) => answerQuestion(params[0], body.text)],
  ["POST", /^\/api\/questions\/([\w-]+)\/close$/, ({ params }) => closeQuestion(params[0], "the user")],
  ["POST", /^\/api\/attention\/test$/, async ({ body }) => ({ ways_out_of_the_cockpit: await tellATestAlert(URGENCIES.includes(body.urgency) ? body.urgency as Urgency : "now") })],

  // Durable memory: notes in scopes, kept as a git repository outside every machine. Every change can be read back and undone.
  ["GET", /^\/api\/memory$/, ({ query }) => {
    const scope = query.get("scope") || undefined;
    return { scopes: listScopes(), notes: readNotes(scope ? [scope] : listScopes().map((s) => s.scope)), history: memoryHistory({ scope, limit: Math.min(500, Number(query.get("limit")) || 80) }) };
  }],
  ["GET", /^\/api\/memory\/changes\/([0-9a-f]{7,40})$/, ({ params }) => memoryChange(params[0])],
  ["POST", /^\/api\/memory\/notes$/, ({ body }) => {
    need(typeof body.text === "string" && body.text.trim(), "a note needs a text");
    return writeNote({ scope: checkScope(body.scope || USER_SCOPE), name: typeof body.name === "string" ? body.name : undefined, text: body.text }, "user");
  }],
  ["POST", /^\/api\/memory\/notes\/remove$/, ({ body }) => removeNote(checkScope(body.scope), String(body.name ?? ""), "user")],
  ["POST", /^\/api\/memory\/undo$/, ({ body }) => undoMemoryChange(String(body.commit ?? ""))],
  ["POST", /^\/api\/memory\/restore$/, ({ body }) => restoreScope(checkScope(body.scope), String(body.commit ?? ""), "user", body.after === true)],

  // Memory stores of every kind: notes, associative stores, folders of markdown files. One list, and each store can be
  // attached to many workcells. The notes routes above stay; a store of notes is read and written through them.
  ["GET", /^\/api\/memory-stores$/, () => ({ kinds: kindsOfStore(), stores: listMemoryStores() })],
  ["POST", /^\/api\/memory-stores$/, ({ body }) => createMemoryStore(body, "user")],
  ["GET", /^\/api\/memory-stores-visualizer\/(index\.js|style\.css)$/, ({ params }) => ({ text: fileOfTheView(params[0] as "index.js" | "style.css") })],
  ["GET", /^\/api\/memory-stores\/([^/]+)$/, ({ params }) => detailsOfStore(params[0])],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/remove$/, ({ params }) => removeMemoryStore(params[0])],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/rename$/, ({ params, body }) => renameMemoryStore(params[0], body.name)],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/attach$/, ({ params, body }) => {
    need(cells.get(String(body.cell ?? "")), "there is no such agent", 404);
    return attachStore(String(body.cell), params[0], { ...(body.tools !== undefined ? { tools: body.tools } : {}), ...(body.captures !== undefined ? { captures: body.captures } : {}), ...(body.injects !== undefined ? { injects: body.injects } : {}) }, "user");
  }],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/detach$/, ({ params, body }) => { need(cells.get(String(body.cell ?? "")), "there is no such agent", 404); return detachStore(String(body.cell), params[0]); }],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/tool$/, async ({ params, body }) => ({ result: await useToolOfStore(params[0], String(body.tool ?? ""), body.arguments && typeof body.arguments === "object" ? body.arguments : {}, "user") })],
  ["GET", /^\/api\/memory-stores\/([^/]+)\/changes\/([0-9a-f]{7,40})$/, ({ params }) => changeOfStore(params[0], params[1])],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/put-back$/, ({ params, body }) => putStoreBack(params[0], String(body.commit ?? ""), body.after === true, "user")],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/consolidate$/, ({ params }) => consolidateStore(params[0])],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/daily-pass$/, ({ params, body }) => setConsolidatesAt(params[0], body.at)],
  ["GET", /^\/api\/memory-stores\/([^/]+)\/settings$/, ({ params }) => settingsOfStore(params[0])],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/settings$/, ({ params, body }) => { need(body.values && typeof body.values === "object", "give the values to change"); return settingsOfStore(params[0], body.values); }],
  ["GET", /^\/api\/memory-stores\/([^/]+)\/files\/read$/, ({ params, query }) => readFileOfStore(params[0], query.get("file"))],
  ["GET", /^\/api\/memory-stores\/([^/]+)\/files\/search$/, ({ params, query }) => ({ lines: searchFilesOfStore(params[0], query.get("text")) })],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/files\/write$/, ({ params, body }) => writeFileOfStore(params[0], body.file, body.text, "user")],
  ["GET", /^\/api\/memory-stores\/([^/]+)\/view\/(.+)$/, ({ params, query }) => { const passed = new URLSearchParams(query); passed.delete("token"); return visualizerOfStore(params[0], "GET", params[1], passed.toString(), undefined); }],
  ["POST", /^\/api\/memory-stores\/([^/]+)\/view\/(.+)$/, ({ params, body }) => visualizerOfStore(params[0], "POST", params[1], "", body)],

  ["GET", /^\/api\/extensions\/([\w-]+)$/, ({ params }) => {
    const extension = extensions.get(params[0]); need(extension, "there is no such extension", 404);
    const { dir: _dir, ...rest } = extension!;
    return { ...rest, source: readFiles(extension!), submitted_by: extension!.submitted_by_cell ? cells.get(extension!.submitted_by_cell)?.name ?? null : null };
  }],
  ["POST", /^\/api\/extensions\/([\w-]+)\/review$/, ({ params }) => {
    need(extensions.get(params[0]), "there is no such extension", 404);
    void reviewExtension(params[0]).catch((error) => emit("extension.review_failed", `The review of ${params[0]} failed: ${String(error.message || error).slice(0, 200)}`, {}, { extension_id: params[0] }));
    return { reviewing: params[0] };
  }],
  ["POST", /^\/api\/extensions\/([\w-]+)\/install$/, async ({ params, body }) => {
    const { dir: _dir, ...rest } = await installExtension(params[0], { gates: body.gates, grant_to_existing_cells: body.grant_to_existing_cells, despite_rejection: body.despite_rejection === true, note: body.note });
    return rest;
  }],
  ["POST", /^\/api\/extensions\/([\w-]+)\/reject$/, async ({ params, body }) => {
    const extension = extensions.get(params[0]); need(extension && extension.state !== "installed", "there is no such draft", 404);
    extension!.state = "rejected"; extensions.save(extension!);
    await removeExtension(params[0], String(body.note || "the user rejected it"));
    return { rejected: params[0] };
  }],
  ["POST", /^\/api\/extensions\/([\w-]+)\/uninstall$/, async ({ params }) => { await removeExtension(params[0]); return { uninstalled: params[0] }; }],
  ["DELETE", /^\/api\/extensions\/([\w-]+)$/, ({ params }) => { deleteExtensionRecord(params[0]); return { removed: params[0] }; }],
];

// Speech is turned into text by a speech-to-text server on this computer; the text then goes through the signal
// compiler like anything typed. The audio is not kept.
async function transcribe(request: IncomingMessage): Promise<{ text: string }> {
  const audio = await readBody(request, 30 * 1024 * 1024);
  need(audio.length > 200, "there is no audio");
  const form = new FormData();
  const type = String(request.headers["content-type"] || "audio/wav");
  form.append("file", new Blob([new Uint8Array(audio)], { type }), type.includes("webm") ? "speech.webm" : type.includes("ogg") ? "speech.ogg" : "speech.wav");
  form.append("model", "whisper-1");
  form.append("response_format", "json");
  const url = setting("stt_url", DEFAULT_STT);
  const response = await fetch(url, { method: "POST", body: form, signal: AbortSignal.timeout(60_000) }).catch((error) => { throw new Refusal(502, `the speech-to-text server at ${url} did not answer (${error.message})`); });
  const text = await response.text();
  need(response.ok, `the speech-to-text server answered ${response.status}: ${text.slice(0, 200)}`, 502);
  try { return { text: String(JSON.parse(text).text ?? "").trim() }; } catch { return { text: text.trim() }; }
}

// Text is spoken by a text-to-speech server, when one answers. The cockpit uses the voice of the browser when none does.
async function speak(request: IncomingMessage): Promise<{ audio: Buffer; type: string }> {
  let asked: { text?: unknown };
  try { asked = JSON.parse((await readBody(request, 64 * 1024)).toString("utf8") || "{}"); } catch { throw new Refusal(400, "the request body is not JSON"); }
  const text = String(asked.text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
  need(text, "there is no text to speak");
  const url = setting("tts_url", DEFAULT_TTS), voice = setting("tts_voice", "");
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "tts-1", input: text, response_format: "wav", ...(voice ? { voice } : {}) }), signal: AbortSignal.timeout(60_000) })
    .catch((error) => { speechNow.speaks = false; throw new Refusal(502, `the text-to-speech server at ${url} did not answer (${error.message})`); });
  if (!response.ok) throw new Refusal(502, `the text-to-speech server answered ${response.status}: ${(await response.text().catch(() => "")).slice(0, 200)}`);
  return { audio: Buffer.from(await response.arrayBuffer()), type: response.headers.get("content-type") || "audio/wav" };
}

// The two speech servers are optional. The Demiurge looks from time to time whether each one answers, so that the
// cockpit can show a control only when there is something behind it.
const speechNow = { listens: false, speaks: false, voices: [] as string[] };
const speechServers = () => ({ ...speechNow, can_start: theSpeechServersCanStartHere(setting("stt_url", DEFAULT_STT), setting("tts_url", DEFAULT_TTS)), start: startOfTheSpeechServers(), size_of_the_models: SIZE_OF_THE_MODELS });
const answers = (url: string): Promise<boolean> => fetch(new URL("/health", url), { signal: AbortSignal.timeout(2000) }).then((response) => response.ok, () => false);
async function lookAtTheSpeechServers(): Promise<void> {
  const before = JSON.stringify(speechNow);
  const tts = setting("tts_url", DEFAULT_TTS);
  [speechNow.listens, speechNow.speaks] = await Promise.all([answers(setting("stt_url", DEFAULT_STT)), answers(tts)]);
  speechNow.voices = speechNow.speaks ? await fetch(new URL("/v1/audio/voices", tts), { signal: AbortSignal.timeout(2000) }).then((response) => response.json()).then((found: { voices?: unknown }) => (Array.isArray(found.voices) ? found.voices.map(String).slice(0, 200) : []), () => []) : [];
  if (JSON.stringify(speechNow) !== before) announceChange("settings", "speech");
}
void lookAtTheSpeechServers();
setInterval(() => void lookAtTheSpeechServers(), 30_000).unref();

// ---- the server ------------------------------------------------------------------------------------------------------------

function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => { size += chunk.length; if (size > limit) { reject(new Refusal(413, "the request is too large")); request.destroy(); } else chunks.push(chunk); });
    request.on("end", () => resolveBody(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2", ".ico": "image/x-icon", ".map": "application/json" };

function serveUi(path: string, response: ServerResponse, secure = false): void {
  let file = resolve(UI_DIRECTORY, "." + (path === "/" ? "/index.html" : path));
  if (!file.startsWith(UI_DIRECTORY + sep) || !existsSync(file) || !statSync(file).isFile()) file = join(UI_DIRECTORY, "index.html");
  if (!existsSync(file)) {
    response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("The cockpit of Shellfiend is not built. Run: npm run build:ui\n");
    return;
  }
  response.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": file.endsWith(".html") ? "no-store" : "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    // One page is made to be shown in a frame of the cockpit: the view of what a memory store holds. No other page is.
    "X-Frame-Options": file === join(UI_DIRECTORY, "memory-visualizer.html") ? "SAMEORIGIN" : "DENY",
    ...(secure ? { "Strict-Transport-Security": "max-age=86400" } : {}),
  });
  createReadStream(file).pipe(response);
}

/** Sockets held open by other devices; closed when those devices are forgotten or their door shuts. */
let dropOtherDevices: () => void = () => {};

export function startApi(): Promise<{ url: string; token: string }> {
  const bind = process.env.SHELLFIEND_BIND || "127.0.0.1";
  const port = Number(process.env.SHELLFIEND_PORT) || 8666;
  const token = sessionToken();
  thisPortIsTheControlPlanes(port);
  const same = (given: string, kept: string): boolean => given.length === kept.length && timingSafeEqual(Buffer.from(given), Buffer.from(kept));
  // A page from elsewhere can make this browser send requests here, but it cannot set our Host, cannot be our Origin
  // and does not know the token. Each door has its own hosts, origins and token; neither accepts the other's.
  const doors: Record<Door, { hosts: Set<string>; origins: Set<string>; token: () => string }> = {
    "this computer": { hosts: new Set([`127.0.0.1:${port}`, `localhost:${port}`, `${bind}:${port}`]), origins: new Set(), token: () => token },
    "other devices": { hosts: new Set(), origins: new Set(), token: tokenForOtherDevices },
  };
  for (const host of doors["this computer"].hosts) doors["this computer"].origins.add(`http://${host}`);
  if (process.env.SHELLFIEND_DEV_ORIGIN) doors["this computer"].origins.add(process.env.SHELLFIEND_DEV_ORIGIN);
  const admit = (door: Door, request: IncomingMessage, url: URL): string | null => {
    if (!doors[door].hosts.has(String(request.headers.host).toLowerCase())) return "this address is not an address of the Demiurge";
    const origin = request.headers.origin;
    if (origin && !doors[door].origins.has(origin.toLowerCase())) return "the Demiurge does not accept requests from other sites";
    const given = String(request.headers.authorization || "").replace(/^Bearer /, "") || url.searchParams.get("token") || "";
    return same(given, doors[door].token()) ? null : "the session token is missing or incorrect";
  };

  const answer = (door: Door) => async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url || "/", "http://control");
    if (!url.pathname.startsWith("/api/")) {
      if (!doors[door].hosts.has(String(request.headers.host).toLowerCase())) { response.writeHead(403).end("incorrect host"); return; }
      // The authority that signed this door's certificate, for a device whose owner wants the warning gone. It is public by nature.
      if (door === "other devices" && url.pathname === "/shellfiend-certificate-authority.crt" && otherDevices.open) {
        response.writeHead(200, { "Content-Type": "application/x-x509-ca-cert", "Content-Disposition": 'attachment; filename="shellfiend-certificate-authority.crt"', "Cache-Control": "no-store" });
        response.end(otherDevices.open.certificate.authority);
        return;
      }
      serveUi(url.pathname, response, door === "other devices");
      return;
    }
    const send = (status: number, value: unknown) => {
      const text = JSON.stringify(value ?? null);
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(text);
    };
    // A file of a page that the cockpit shows in a frame. The frame cannot send the session token: the random name in the address is the key.
    const ofAView = request.method === "GET" ? /^\/api\/page-as-it-looks\/([0-9a-f]{36})\/(.+)$/.exec(url.pathname) : null;
    if (ofAView) {
      const host = String(request.headers.host).toLowerCase();
      if (!doors[door].hosts.has(host)) { response.writeHead(403).end("incorrect host"); return; }
      let relative = "";
      try { relative = decodeURIComponent(ofAView[2]); } catch { response.writeHead(400).end("incorrect address"); return; }
      sendFileOfAView(ofAView[1], relative, `${door === "other devices" ? "https" : "http"}://${host}`, response);
      return;
    }
    // The browser comes back from the login service of an MCP server. The login service made this address, so it has no
    // session token: the state in it is the key, good one time. Only the door of this computer takes it.
    if (request.method === "GET" && url.pathname === RETURN_OF_AN_MCP_LOGIN) {
      if (door !== "this computer" || !doors[door].hosts.has(String(request.headers.host).toLowerCase())) { response.writeHead(403).end("incorrect host"); return; }
      const came = await theLoginOfAnMcpServerCameBack(url.searchParams).catch((error) => ({ done: false, says: String((error as Error)?.message || error).slice(0, 300) }));
      response.writeHead(came.done ? 200 : 400, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" });
      response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Shellfiend</title><body style="background:#0b0b0d;color:#e8e6e3;font:16px/1.5 system-ui,sans-serif;padding:48px 24px;max-width:560px;margin:auto"><h1 style="font-size:18px;color:${came.done ? "#7bd88f" : "#ff5a66"}">${came.done ? "The login is done" : "The login is not done"}</h1><p>${inHtml(came.says)}</p></body>`);
      return;
    }
    try {
      const refused = admit(door, request, url);
      if (refused) throw new Refusal(refused.includes("token") ? 401 : 403, refused);
      if (request.method === "POST" && url.pathname === "/api/voice/transcribe") { send(200, await transcribe(request)); return; }
      // The bytes of one picture that a memory store keeps.
      const kept = request.method === "GET" ? /^\/api\/memory-stores\/([^/]+)\/pictures\/([\w.]+)$/.exec(url.pathname) : null;
      if (kept) {
        const picture = pictureOfStore(decodeURIComponent(kept[1]), kept[2]);
        if (!picture) throw new Refusal(404, "this memory store has no such picture");
        response.writeHead(200, { "Content-Type": picture.type, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" });
        createReadStream(picture.path).pipe(response);
        return;
      }
      // A picture that the user gives: the bytes are the body. The answer has the id that a sentence then names.
      if (request.method === "POST" && url.pathname === "/api/pictures") {
        try { send(200, keepAPictureFromTheUser(await readBody(request, MOST_BYTES_OF_A_PICTURE + 1024), url.searchParams.get("name") ?? "")); } catch (error) { throw new Refusal(400, String((error as Error)?.message || error)); }
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/voice/speak") {
        const spoken = await speak(request);
        response.writeHead(200, { "Content-Type": spoken.type, "Content-Length": String(spoken.audio.length), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        response.end(spoken.audio);
        return;
      }
      // A file of a plugin for its cockpit part: a library, a picture, a model.
      const ofAPlugin = request.method === "GET" ? /^\/api\/plugins\/([a-z][a-z0-9-]*)\/file\/(.+)$/.exec(url.pathname) : null;
      if (ofAPlugin) {
        let file;
        try { file = fileOfAPlugin(ofAPlugin[1], decodeURIComponent(ofAPlugin[2])); } catch (error) { throw new Refusal(404, String((error as Error)?.message || error)); }
        response.writeHead(200, { "Content-Type": file.type, "Content-Length": String(file.size), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        createReadStream(file.path).pipe(response);
        return;
      }
      // The bytes of one file of a workcell, or a folder as an archive: not JSON, so it is answered here.
      const bytes = request.method === "GET" ? /^\/api\/cells\/([\w-]+)\/files\/(download|archive)$/.exec(url.pathname) : null;
      if (bytes) {
        const cell = cellOf(decodeURIComponent(bytes[1]));
        try { sendFileOfAWorkcell(cell, url.searchParams.get("path"), bytes[2] === "archive", response); } catch (error) { throw new Refusal(409, String((error as Error)?.message || error)); }
        return;
      }
      for (const [method, pattern, handler] of routes) {
        const match = request.method === method ? pattern.exec(url.pathname) : null;
        if (!match) continue;
        let body: any = {};
        if (method !== "GET") {
          const raw = (await readBody(request, 4 * 1024 * 1024)).toString("utf8");
          try { body = raw ? JSON.parse(raw) : {}; } catch { throw new Refusal(400, "the request body is not JSON"); }
          need(body && typeof body === "object" && !Array.isArray(body), "the request body must be a JSON object");
        }
        send(200, await handler({ params: match.slice(1).map(decodeURIComponent), query: url.searchParams, body, request, door }));
        return;
      }
      throw new Refusal(404, `there is nothing at ${request.method} ${url.pathname}`);
    } catch (error) {
      const status = error instanceof Refusal ? error.status : 400;
      if (!(error instanceof Refusal)) console.error("api", request.method, url.pathname, (error as Error).message);
      send(status, { error: String((error as Error).message || error) });
    }
  };

  // Three kinds of socket: one stream of everything that happens, a terminal per workcell, and the live view of its display.
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const watchers = new Set<WebSocket>();
  const fromOtherDevices = new Set<WebSocket>();
  dropOtherDevices = () => { for (const socket of fromOtherDevices) socket.close(1008, "this device was forgotten"); };
  const broadcast = (message: unknown) => { const text = JSON.stringify(message); for (const socket of watchers) if (socket.readyState === socket.OPEN) socket.send(text); };
  onEvent((event) => broadcast({ kind: "event", event }));
  onLive((message) => broadcast({ kind: "live", ...message }));
  onLineOfRequests((line) => broadcast({ kind: "requests_in_line", line }));
  const pending = new Set<string>();
  onChange((what) => {
    // Many records change in a burst; tell the UI once that its picture is stale.
    if (pending.size === 0) setTimeout(() => { broadcast({ kind: "change", what: [...pending] }); pending.clear(); }, 120);
    pending.add(what);
  });
  const upgrade = (door: Door) => (request: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => {
    const url = new URL(request.url || "/", "http://control");
    const terminal = /^\/api\/cells\/([\w-]+)\/(terminal|application\/live)$/.exec(url.pathname);
    if (admit(door, request, url) || (url.pathname !== "/api/stream" && !terminal)) { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      if (door === "other devices") { fromOtherDevices.add(ws); ws.on("close", () => fromOtherDevices.delete(ws)); }
      if (terminal) {
        const cell = cells.get(terminal[1]);
        if (!cell) { ws.close(1008, "there is no such agent"); return; }
        void (terminal[2] === "terminal" ? attachTerminal : attachLiveView)(ws, cell).catch((error) => ws.close(1011, String(error.message || error).slice(0, 100)));
        return;
      }
      watchers.add(ws);
      ws.on("close", () => watchers.delete(ws));
      ws.on("error", () => watchers.delete(ws));
    });
  };

  const server = createServer(answer("this computer"));
  server.on("upgrade", upgrade("this computer"));

  openTheDoorForOtherDevices = async () => {
    await closeTheDoorForOtherDevices();
    otherDevices.problem = "";
    try {
      const address = await addressOnTheLocalNetwork();
      if (!address) throw new Error("this computer has no address on a local network at this time");
      const certificate = await certificateFor(address);
      const door = doors["other devices"];
      door.hosts.clear(); door.origins.clear();
      for (const name of [address, ...namesOfThisComputer()]) { door.hosts.add(`${name}:${port}`); door.origins.add(`https://${name}:${port}`); }
      const secure: Server = createSecureServer({ key: certificate.key, cert: certificate.chain, minVersion: "TLSv1.2" }, answer("other devices"));
      secure.on("upgrade", upgrade("other devices"));
      // Its own address and nothing wider: listening on every interface would also listen on the networks machines live on.
      await new Promise<void>((opened, failed) => { secure.once("error", failed); secure.listen(port, address, () => { secure.off("error", failed); opened(); }); });
      secure.on("error", (error) => console.error("the door for other devices", error.message));
      otherDevices.open = {
        address, port, certificate,
        close: () => new Promise<void>((closed) => { dropOtherDevices(); secure.close(() => closed()); secure.closeAllConnections(); }),
      };
      theCockpitIsAt({ on_the_local_network: `https://${address}:${port}` });
    } catch (error) {
      otherDevices.problem = String((error as Error).message || error);
    }
  };

  return new Promise((resolveStart, reject) => {
    server.once("error", reject);
    server.listen(port, bind, async () => {
      const here = `http://${bind === "0.0.0.0" ? "127.0.0.1" : bind}:${port}`;
      theCockpitIsAt({ on_this_computer: here });
      if (setting("other_devices", false) || process.env.SHELLFIEND_OTHER_DEVICES === "1") await openTheDoorForOtherDevices();
      resolveStart({ url: `${here}/#token=${token}`, token });
    });
  });
}
