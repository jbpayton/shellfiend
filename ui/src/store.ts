// One store for the whole cockpit: the snapshot of records, the event stream, and the few things the user has open.
import { applyTheme, isLight, showThatTheLightHurts, themeKept } from "./themes.ts";
import { useSyncExternalStore } from "react";
import {
  dropToken, get, post, repositoriesOf, socketUrl, token, whenRejected, ApiError,
  type ApplyResult, type ReportOfSteps, type Approval, type Cell, type Compiled, type DiffSummary, type EventRecord, type Proposal, type RepoInfo, type RequestInLine, type TurnWithTheDemiurge, type Signal, type Snapshot, type Tell, type Urgency, type Workspace,
} from "./api.ts";

export interface ConsoleEntry {
  id: number;
  at: string;
  /** Where it came from: typed, spoken, or a control somewhere in the cockpit that would widen access. */
  source: "typed" | "voice" | "control";
  heard: string;
  /** The pictures that the user gave with the sentence. `url` shows one in this browser. */
  pictures?: { id: string; name: string; url?: string }[];
  status: "compiling" | "proposed" | "applying" | "applied" | "dismissed" | "failed" | "earlier";
  proposals: Proposal[];
  /** Which proposals the user has ticked to apply. */
  chosen: boolean[];
  unclear: string | null;
  /** What the Demiurge said in words. */
  reply?: string;
  /** The turn of the conversation on the server that this entry is. */
  turn?: string;
  /** For a turn of an earlier time: what the Demiurge proposed and what was applied, in words. */
  said_then?: { proposed: string[]; applied: string[] };
  error: string | null;
  results: ApplyResult[] | null;
  /** What the program saw after it applied the steps: what is done and what is not. */
  report?: ReportOfSteps;
}
export interface Toast { id: number; kind: "ok" | "bad" | "note"; text: string }
export interface AppState {
  auth: "ok" | "missing" | "rejected";
  /** "asking": the stream will not open, so the cockpit asks for what changed every few seconds instead. */
  link: "connecting" | "live" | "asking" | "down";
  snapshot: Snapshot | null;
  events: EventRecord[];
  route: string[];
  repoPath: string;
  repo: RepoInfo | null;
  repoError: string;
  diffs: Record<string, DiffSummary>;
  /** The diff summary of each other repository of a workcell, by `diffKey`. `diffs` has the first repository. */
  diffsOfMore: Record<string, DiffSummary>;
  /** The command each workcell's agent started last, as it happens. */
  doing: Record<string, string>;
  console: ConsoleEntry[];
  /** The requests to model endpoints: the ones served now and the ones that wait. */
  requestsInLine: RequestInLine[];
  dockOpen: boolean;
  theme: string;
  speakApprovals: boolean;
  /** What is heard for one agent goes to it at once, as it was heard; or it lands in the box as text, to be sent with Enter or Send. */
  whatIsHeardForAnAgent: "goes at once" | "waits in the box";
  /** Heard by a microphone away from the box (the folded dock, the phone's top bar) while speech waits: the box takes it up. */
  heardForTheBox: { cell: string; text: string } | null;
  /** How the workcells are laid out: full cards for a few (party), small frames for many (raid). Empty: by how many there are. */
  gridMode: "party" | "raid" | "";
  toasts: Toast[];
  /** A spawn signal handed from the console to the spawn form. */
  spawnDraft: Signal | null;
  /** The workcell the dock is turned to: what is typed or said there goes to its agent. Empty: the dock is the signal console. */
  selectedCell: string;
  /** What the user told a workcell from here and its agent has not taken up yet, by workcell. */
  toldAndNotYetRead: Record<string, ToldAndNotYetRead[]>;
}
export interface ToldAndNotYetRead {
  id: number; text: string; at: string; spoken: boolean; problem?: string;
  /** The names of the pictures that went with it. */
  pictures?: string[];
  /** How long the conversation was when this was told: it is looked for among what came after. */
  after: number;
}

const kept = (key: string, fallback: string): string => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const keep = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* fine */ } };
const readRoute = (): string[] => window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);

let state: AppState = {
  auth: token ? "ok" : "missing", link: "connecting", snapshot: null, events: [], route: readRoute(),
  repoPath: kept("shellfiend-repo", ""), repo: null, repoError: "", diffs: {}, diffsOfMore: {}, doing: {}, console: [], requestsInLine: [],
  // On a narrow screen the dock lies over the view, so it starts folded away there.
  dockOpen: kept("shellfiend-dock", window.matchMedia("(max-width: 900px)").matches ? "closed" : "open") === "open", theme: themeKept(), speakApprovals: kept("shellfiend-speak", "") === "on",
  whatIsHeardForAnAgent: kept("shellfiend-heard-for-an-agent", "") === "waits in the box" ? "waits in the box" : "goes at once", heardForTheBox: null,
  gridMode: (["party", "raid"].includes(kept("shellfiend-grid-mode", "")) ? kept("shellfiend-grid-mode", "") : "") as AppState["gridMode"], toasts: [], spawnDraft: null,
  selectedCell: "", toldAndNotYetRead: {},
};
const listeners = new Set<() => void>();
export function set(change: Partial<AppState> | ((now: AppState) => Partial<AppState>)): void {
  state = { ...state, ...(typeof change === "function" ? change(state) : change) };
  for (const listener of listeners) listener();
}
export const now = (): AppState => state;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** For the part of a plugin in the cockpit, which is not made with React: the state now, and a call at each change. */
export const stateNow = (): AppState => state;
export const watchState = subscribe;
/** Read one thing from the store. The selector must return something already in the store, not a new object. */
/** What a waiting workcell waits on, in words: the request that waits for your approval or the question it asked, not the record's id. */
export function whatItWaitsOn(waitingOn: string): string {
  const question = state.snapshot?.questions?.find((asked) => asked.id === waitingOn);
  if (question) return `your answer: ${question.question}`;
  const approval = state.snapshot?.approvals.pending.find((held) => held.id === waitingOn);
  return approval ? `your decision: ${approval.crossing.title}` : waitingOn;
}

export function useStore<T>(select: (state: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

// ---- where the user is ------------------------------------------------------------------------------------------------

export function go(...parts: string[]): void { window.location.hash = "/" + parts.map(encodeURIComponent).join("/"); }
window.addEventListener("hashchange", () => { set({ route: readRoute() }); seenByLookingAtIt(); });

// ---- small notices ------------------------------------------------------------------------------------------------------

let counter = 1;
export function toast(kind: Toast["kind"], text: string): void {
  const id = counter++;
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
  window.setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === "bad" ? 9000 : 4500);
}
export const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** Run something the user asked for and tell them plainly if it did not work. */
export async function attempt<T>(work: () => Promise<T>, done?: string | ((result: T) => string)): Promise<T | undefined> {
  try {
    const result = await work();
    if (done) toast("ok", typeof done === "function" ? done(result) : done);
    return result;
  } catch (error) {
    toast("bad", say(error));
    return undefined;
  }
}

// ---- the records ----------------------------------------------------------------------------------------------------------

let refetchTimer = 0;
export async function refresh(): Promise<void> {
  try {
    const snapshot = await get<Snapshot>("/api/state");
    const before = state.snapshot;
    set({ snapshot, auth: "ok", requestsInLine: snapshot.requests_in_line ?? [] });
    if (!before) void loadTheConversationWithTheDemiurge();
    announce(before?.approvals.pending ?? null, snapshot.approvals.pending);
    showHowManyNeedYou(snapshot);
    seenByLookingAtIt();
    for (const cell of snapshot.cells) if (!cell.extension_id && (cell.workspace || cell.more_workspaces?.length) && !(cell.id in state.diffs)) refreshDiff(cell.id, 0);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status === 0) set({ link: "down" });
  }
}
function refreshSoon(): void {
  window.clearTimeout(refetchTimer);
  refetchTimer = window.setTimeout(refresh, 150);
}

export const diffKey = (cellId: string, repoPath: string): string => `${cellId}\n${repoPath}`;
/** The diff summary of one repository of a workcell, or none while it is not read. */
export const diffOfRepository = (s: Pick<AppState, "diffs" | "diffsOfMore">, cell: Cell, workspace: Workspace): DiffSummary | undefined =>
  (workspace === cell.workspace ? s.diffs[cell.id] : s.diffsOfMore[diffKey(cell.id, workspace.repo_path)]);
/** The changed files of all the repositories of a workcell, or none while no diff is read. */
export function changedFilesOf(s: Pick<AppState, "diffs" | "diffsOfMore">, cell: Cell): DiffSummary["files"] | undefined {
  const read = repositoriesOf(cell).map((workspace) => diffOfRepository(s, cell, workspace)).filter((one): one is DiffSummary => !!one);
  return read.length ? read.flatMap((one) => one.files) : undefined;
}
const diffTimers = new Map<string, number>();
/** The diff summary for a card. One fetch per workcell at a time, however many events ask for it. */
export function refreshDiff(cellId: string, delay = 2500): void {
  if (diffTimers.has(cellId)) return;
  diffTimers.set(cellId, window.setTimeout(async () => {
    try {
      // An extension's own cell has no repository, and a cell can be gone by the time the timer fires.
      const cell = state.snapshot?.cells.find((c) => c.id === cellId);
      if (!state.snapshot || (cell && !cell.extension_id)) {
        const summary = await get<DiffSummary>(`/api/cells/${cellId}/diff?summary=1`);
        set((s) => ({ diffs: { ...s.diffs, [cellId]: summary } }));
      }
    } catch { /* the machine may be gone; the card says so */ }
    // The other repositories of the workcell, one after the other. The cell is read again: a repository can be new.
    const now = state.snapshot?.cells.find((c) => c.id === cellId);
    for (const more of now && !now.extension_id ? now.more_workspaces ?? [] : []) {
      try {
        const summary = await get<DiffSummary>(`/api/cells/${cellId}/diff?summary=1&repository=${encodeURIComponent(more.repo_path)}`);
        set((s) => ({ diffsOfMore: { ...s.diffsOfMore, [diffKey(cellId, more.repo_path)]: summary } }));
      } catch { /* as above */ }
    }
    diffTimers.delete(cellId);
  }, delay));
}

export async function openRepo(path: string): Promise<boolean> {
  if (!path.trim()) { set({ repoPath: "", repo: null, repoError: "" }); keep("shellfiend-repo", ""); return true; }
  try {
    const repo = await get<RepoInfo>(`/api/repo?path=${encodeURIComponent(path.trim())}`);
    set({ repoPath: repo.path, repo, repoError: "" });
    keep("shellfiend-repo", repo.path);
    return true;
  } catch (error) {
    set({ repoError: say(error) });
    return false;
  }
}
let repoTimer = 0;
function refreshRepoSoon(): void {
  if (!state.repoPath) return;
  window.clearTimeout(repoTimer);
  repoTimer = window.setTimeout(() => openRepo(state.repoPath), 600);
}

// ---- the stream -----------------------------------------------------------------------------------------------------------

type LiveListener = (channel: string, data: any) => void;
const liveListeners = new Map<string, Set<LiveListener>>();
/** Hear what a workcell is doing as it happens: transcript entries, commands starting, output arriving. */
export function onLive(cellId: string, listener: LiveListener): () => void {
  if (!liveListeners.has(cellId)) liveListeners.set(cellId, new Set());
  liveListeners.get(cellId)!.add(listener);
  return () => { liveListeners.get(cellId)?.delete(listener); };
}
/** What went from a workcell to its model or to the web, as it occurs. The map shows it. The server does not keep it. */
/** `part`: the request is from a part of the Demiurge and not a turn of the agent. `cell_id` is "" when it is for no agent. */
export interface Traffic { cell_id: string; kind: "model" | "web"; model?: string; tokens?: number; host?: string; part?: string }
const trafficListeners = new Set<(traffic: Traffic) => void>();
export function onTraffic(listener: (traffic: Traffic) => void): () => void {
  trafficListeners.add(listener);
  return () => { trafficListeners.delete(listener); };
}
const eventListeners = new Set<(event: EventRecord) => void>();
export function onEvent(listener: (event: EventRecord) => void): () => void {
  eventListeners.add(listener);
  return () => { eventListeners.delete(listener); };
}

const KEEP_EVENTS = 1500;
function takeEvents(incoming: EventRecord[], asItHappens = false): void {
  if (!incoming.length) return;
  const last = state.events.length ? state.events[state.events.length - 1].seq : 0;
  const fresh = incoming.filter((event) => event.seq > last);
  if (!fresh.length) return;
  set((s) => ({ events: [...s.events, ...fresh].slice(-KEEP_EVENTS) }));
  for (const event of fresh) {
    for (const listener of eventListeners) listener(event);
    if (asItHappens && event.type === "attention.raised") tellInTheCockpit(event);
    if (event.cell_id && /^(shell\.command|snapshot\.|workspace\.|cell\.(finished|failed|killed)|test\.)/.test(event.type)) refreshDiff(event.cell_id);
    if (/^(workspace\.landed|cell\.(created|removed)|snapshot\.created)/.test(event.type)) refreshRepoSoon();
  }
}

let socket: WebSocket | null = null;
let wait = 800;
async function catchUp(asItHappens: boolean): Promise<boolean> {
  await refresh();
  const last = state.events.length ? state.events[state.events.length - 1].seq : 0;
  try { takeEvents(await get<EventRecord[]>(last ? `/api/events?after=${last}&limit=1000` : "/api/events?limit=600"), asItHappens && last > 0); return true; } catch { return false; }
}
// Some browsers will not open a stream to a server whose certificate they were only told to put up with, though they
// load its pages: Safari on a phone is one. Then the cockpit asks every few seconds, and goes on trying the stream.
let asking = 0;
async function askInstead(): Promise<void> {
  if (socket?.readyState === WebSocket.OPEN || state.auth !== "ok" || document.hidden) return;
  if (await catchUp(true) && socket?.readyState !== WebSocket.OPEN) set({ link: "asking" });
}
function connect(): void {
  if (state.auth !== "ok") return;
  if (state.link !== "asking") set({ link: state.snapshot ? "down" : "connecting" });
  socket = new WebSocket(socketUrl("/api/stream"));
  socket.onopen = async () => {
    wait = 800;
    window.clearInterval(asking); asking = 0;
    set({ link: "live" });
    await catchUp(false);
    if (state.repoPath) openRepo(state.repoPath);
  };
  socket.onmessage = (message) => {
    let data: any;
    try { data = JSON.parse(String(message.data)); } catch { return; }
    if (data.kind === "event") takeEvents([data.event], true);
    else if (data.kind === "change") refreshSoon();
    else if (data.kind === "requests_in_line" && Array.isArray(data.line)) set({ requestsInLine: data.line });
    else if (data.kind === "live" && (data.cell_id || data.data?.part) && data.channel === "traffic") {
      for (const listener of trafficListeners) listener({ cell_id: data.cell_id ?? "", ...data.data });
    } else if (data.kind === "live" && data.cell_id) {
      if (data.channel === "shell.started" && typeof data.data?.command === "string") set((s) => ({ doing: { ...s.doing, [data.cell_id]: data.data.command } }));
      for (const listener of liveListeners.get(data.cell_id) ?? []) listener(data.channel, data.data);
    }
  };
  socket.onclose = () => {
    socket = null;
    if (state.link !== "asking") set({ link: "down" });
    if (!asking) { asking = window.setInterval(() => void askInstead(), 4000); void askInstead(); }
    window.setTimeout(connect, wait);
    wait = Math.min(wait * 1.7, 8000);
  };
}
whenRejected(() => { dropToken(); set({ auth: "rejected" }); });
export function begin(): void { if (state.auth === "ok") connect(); }

// ---- spoken notice of approvals, only when switched on ----------------------------------------------------------------

// ---- a workcell needs you: the ways of telling that live in the cockpit -----------------------------------------------
// The control plane works out who needs you and raises each reason once, as an event. A cockpit that is open turns that
// into a sound, a desktop notification or speech, each from the urgency you set. Ways that work with the cockpit
// closed (a command, a web address) are the control plane's own.

const URGENCIES: Urgency[] = ["now", "soon", "when_you_can"];
const admits = (tell: Tell, urgency: Urgency): boolean => tell !== "off" && URGENCIES.indexOf(urgency) <= URGENCIES.indexOf(tell);

let audio: AudioContext | null = null;
// A browser lets a page make sound only after the user has touched it once.
window.addEventListener("pointerdown", () => { try { audio ??= new AudioContext(); void audio.resume(); } catch { /* no sound here */ } }, { once: true });
/** Two rising notes when something waits on you, two falling when something looks wrong, one soft note otherwise. */
export function soundFor(urgency: Urgency): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    const notes: [number, number][] = urgency === "now" ? [[880, 0], [1175, 0.17]] : urgency === "soon" ? [[587, 0], [466, 0.19]] : [[660, 0]];
    for (const [hertz, after] of notes) {
      const tone = audio.createOscillator(), loudness = audio.createGain(), start = audio.currentTime + after;
      tone.type = "sine"; tone.frequency.value = hertz;
      loudness.gain.setValueAtTime(0.0001, start);
      loudness.gain.exponentialRampToValueAtTime(urgency === "when_you_can" ? 0.08 : 0.18, start + 0.02);
      loudness.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
      tone.connect(loudness).connect(audio.destination);
      tone.start(start); tone.stop(start + 0.34);
    }
  } catch { /* no sound here */ }
}

// ---- speech: the server that speaks when it answers, and the voice of the browser when it does not ---------------------

/** The voice of the browser. It ends when the sentence ends, or after a time when the browser does not say that it ended. */
const withTheBrowser = (text: string): Promise<void> => new Promise((resolve) => {
  if (!("speechSynthesis" in window)) { resolve(); return; }
  const sentence = new SpeechSynthesisUtterance(text);
  sentence.onend = sentence.onerror = () => resolve();
  window.setTimeout(resolve, 20_000);
  window.speechSynthesis.speak(sentence);
});
const play = (sound: Blob): Promise<void> => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(sound), player = new Audio(url);
  const end = (how: () => void) => () => { URL.revokeObjectURL(url); how(); };
  player.onended = end(resolve); player.onerror = end(() => reject(new Error("the sound did not play")));
  player.play().catch(end(() => reject(new Error("the sound did not start"))));
});
const waitsToBeSaid: { text: string; at: number }[] = [];
let saysNow = false;
async function sayWhatWaits(): Promise<void> {
  saysNow = true;
  for (let next = waitsToBeSaid.shift(); next; next = waitsToBeSaid.shift()) {
    // A long line of alerts must not talk for minutes: what waited too long is not said.
    if (Date.now() - next.at > 30_000) continue;
    try {
      // Not `call`: the answer is sound, not JSON.
      const response = await fetch("/api/voice/speak", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ text: next.text }) });
      if (!response.ok) throw new Error(`status ${response.status}`);
      await play(await response.blob());
    } catch { await withTheBrowser(next.text); }
  }
  saysNow = false;
}
/** True when something here can speak: the server that speaks answers, or the browser has a voice. */
export const canSayAloud = (): boolean => !!state.snapshot?.settings.speech?.speaks || "speechSynthesis" in window;
/** Say a text aloud, one text at a time. The server that speaks says it. If that server does not answer, the browser says it. */
export function sayAloud(text: string): void {
  if (!state.snapshot?.settings.speech?.speaks) { if ("speechSynthesis" in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(text)); return; }
  waitsToBeSaid.push({ text, at: Date.now() });
  if (!saysNow) void sayWhatWaits();
}

export const notificationsAre = (): string => ("Notification" in window ? Notification.permission : "unsupported");

function tellInTheCockpit(event: EventRecord): void {
  const ways = state.snapshot?.attention.ways;
  // Kept back for the quiet hours: the mark is on the grid, and nothing rings, pops up or speaks.
  if (!ways || event.details.kept_back_for_quiet_hours) return;
  const urgency = event.details.urgency as Urgency, test = event.details.test === true;
  const through = (tell: Tell): boolean => (test ? tell !== "off" : admits(tell, urgency));
  if (through(ways.sound)) soundFor(urgency);
  if (through(ways.desktop_notification) && notificationsAre() === "granted") {
    try {
      const shown = new Notification(urgency === "now" ? "Shellfiend: an agent waits for you" : "Shellfiend", { body: event.summary, tag: `${event.cell_id}:${event.details.key}` });
      shown.onclick = () => { window.focus(); if (event.cell_id) go("workcell", event.cell_id); shown.close(); };
    } catch { /* some browsers only allow this from a service worker */ }
  }
  // A new approval is already read out in full when "speak approvals" is on.
  const saidAlready = state.speakApprovals && event.details.kind === "waiting_for_your_decision";
  if (through(ways.spoken) && !saidAlready && canSayAloud()) sayAloud(event.summary.replace(/-/g, " "));
  if (urgency !== "when_you_can" || test) toast("note", event.summary);
}

/** In the tab's title, so that it shows with the cockpit behind other windows: how many workcells wait on you or look wrong. */
function showHowManyNeedYou(snapshot: Snapshot): void {
  const needing = Object.values(snapshot.attention?.by_workcell ?? {}).filter((reasons) => reasons.some((reason) => reason.urgency !== "when_you_can")).length;
  document.title = `${needing ? `(${needing}) ` : ""}Shellfiend`;
}

export async function markSeen(cell: string): Promise<void> {
  try { await post("/api/attention/seen", { cell }); } catch (error) { toast("bad", say(error)); }
}
const beingMarked = new Set<string>();
/** With a workcell's own view open and in front, you have seen what it had for you. */
function seenByLookingAtIt(): void {
  const [view, id] = state.route;
  if (view !== "workcell" || !id || document.visibilityState !== "visible" || beingMarked.has(id)) return;
  if (!state.snapshot?.attention?.by_workcell[id]?.some((reason) => reason.can_be_marked_seen)) return;
  beingMarked.add(id);
  void markSeen(id).finally(() => window.setTimeout(() => beingMarked.delete(id), 2000));
}
document.addEventListener("visibilitychange", seenByLookingAtIt);
export function setGridMode(mode: "party" | "raid"): void { set({ gridMode: mode }); keep("shellfiend-grid-mode", mode); }

/** Apply several signals that do not widen anything, as one request: pause or kill a group of workcells. */
export async function signalSeveral(signals: Signal[], done: string): Promise<void> {
  if (!signals.length) return;
  try {
    const { results } = await post<{ results: ApplyResult[] }>("/api/signals/apply", { signals, source: "button" });
    const failed = results.filter((result) => !result.ok);
    if (failed.length) toast("bad", `${failed.length} of ${results.length} signals failed: ${(failed[0] as { error: string }).error}`); else toast("ok", done);
  } catch (error) { toast("bad", say(error)); }
}

function announce(before: Approval[] | null, pending: Approval[]): void {
  if (!before || !state.speakApprovals || !canSayAloud()) return;
  const known = new Set(before.map((a) => a.id));
  for (const approval of pending) {
    if (known.has(approval.id)) continue;
    const cell = state.snapshot?.cells.find((c) => c.id === approval.cell_id);
    sayAloud(`An approval is necessary${cell ? ` for ${cell.name.replace(/-/g, " ")}` : ""}. ${approval.crossing.title}`);
  }
}
export function setSpeakApprovals(on: boolean): void { set({ speakApprovals: on }); keep("shellfiend-speak", on ? "on" : ""); }
export function setTheme(key: string): void {
  const fromTheDark = !isLight(state.theme) && isLight(key);
  applyTheme(key); set({ theme: key });
  if (fromTheDark) showThatTheLightHurts();
}
export function setWhatIsHeardForAnAgent(how: AppState["whatIsHeardForAnAgent"]): void { set({ whatIsHeardForAnAgent: how }); keep("shellfiend-heard-for-an-agent", how); }
/** A microphone away from the box heard something for this workcell: told at once, or put in the dock's box to be looked at first. */
export function heardForAWorkcell(cellId: string, heard: string): void {
  if (state.whatIsHeardForAnAgent === "goes at once") { void tellAWorkcell(cellId, heard, "voice"); return; }
  set({ selectedCell: cellId, dockOpen: true, heardForTheBox: { cell: cellId, text: heard } });
}
export function setDock(open: boolean): void { set({ dockOpen: open }); keep("shellfiend-dock", open ? "open" : "closed"); }

// ---- one workcell in the dock ----------------------------------------------------------------------------------------------

/** Turn the dock to one workcell (and open it), or with "" back to the signal console. */
export function selectCell(id: string): void {
  set(id ? { selectedCell: id, dockOpen: true } : { selectedCell: "" });
}
/** The workcells that need you, the most urgent first and the longest-waiting first among those: the order "Next" goes in. */
export function workcellsThatNeedYou(): string[] {
  const snapshot = state.snapshot;
  if (!snapshot) return [];
  const rank = { now: 0, soon: 1, when_you_can: 2 };
  return snapshot.cells.filter((cell) => !cell.extension_id && snapshot.attention.by_workcell[cell.id]?.length)
    .map((cell) => ({ id: cell.id, first: snapshot.attention.by_workcell[cell.id][0] }))
    .sort((a, b) => rank[a.first.urgency] - rank[b.first.urgency] || a.first.since.localeCompare(b.first.since)).map((one) => one.id);
}
/**
 * Say something to one workcell's agent. It goes as it is: no model reads it first and nothing is proposed, because a
 * message to an agent moves no boundary. A running agent reads it before its next step; an ended one picks its work back up.
 */
export async function tellAWorkcell(cellId: string, text: string, source: "typed" | "voice", saidSoFar = 0, pictures: { id: string; name: string }[] = []): Promise<boolean> {
  const said = text.trim();
  if (!said) return false;
  const told: ToldAndNotYetRead = { id: counter++, text: said, ...(pictures.length ? { pictures: pictures.map((one) => one.name) } : {}), at: new Date().toISOString(), spoken: source === "voice", after: saidSoFar };
  const change = (how: (list: ToldAndNotYetRead[]) => ToldAndNotYetRead[]) => set((s) => ({ toldAndNotYetRead: { ...s.toldAndNotYetRead, [cellId]: how(s.toldAndNotYetRead[cellId] ?? []) } }));
  change((list) => [...list.slice(-9), told]);
  const failed = (problem: string) => { change((list) => list.map((one) => (one.id === told.id ? { ...one, problem } : one))); toast("bad", problem); return false; };
  try {
    const { results } = await post<{ results: ApplyResult[] }>("/api/signals/apply", { signals: [{ type: "tell", cell: cellId, text: said, ...(pictures.length ? { pictures: pictures.map((one) => one.id) } : {}) }], source: source === "voice" ? "voice" : "console" });
    const result = results[0];
    if (!result.ok) return failed(result.error);
    // You have dealt with what it had for you.
    if (state.snapshot?.attention.by_workcell[cellId]?.some((reason) => reason.can_be_marked_seen)) void markSeen(cellId);
    return true;
  } catch (error) { return failed(say(error)); }
}
/**
 * Turn the dock to the next workcell that needs you; with a workcell's own view open, that view moves along with it.
 * The one the dock is leaving counts as seen, as it does when its own view was open: you read it and went on.
 */
export function goToTheNextThatNeedsYou(): boolean {
  const list = workcellsThatNeedYou(), now = state.selectedCell;
  const next = list[(list.indexOf(now) + 1) % (list.length || 1)];
  if (!next || next === now) return false;
  if (state.snapshot?.attention.by_workcell[now]?.some((reason) => reason.can_be_marked_seen)) void markSeen(now);
  selectCell(next);
  if (state.route[0] === "workcell") go("workcell", next);
  return true;
}
/** The agent has taken these up (they are in its conversation now), or the user dismissed one that did not go. */
export function noLongerWaitingToBeRead(cellId: string, ids: number[]): void {
  if (!ids.length) return;
  set((s) => ({ toldAndNotYetRead: { ...s.toldAndNotYetRead, [cellId]: (s.toldAndNotYetRead[cellId] ?? []).filter((one) => !ids.includes(one.id)) } }));
}

// ---- signals: compile, propose, apply ------------------------------------------------------------------------------------

const entry = (source: ConsoleEntry["source"], heard: string): ConsoleEntry => ({
  id: counter++, at: new Date().toISOString(), source, heard, status: "compiling", proposals: [], chosen: [], unclear: null, error: null, results: null,
});
const patch = (id: number, change: Partial<ConsoleEntry>): void =>
  set((s) => ({ console: s.console.map((e) => (e.id === id ? { ...e, ...change } : e)) }));

/** The turns of an earlier time, so that the conversation is there after the page loads again and on a second device. */
async function loadTheConversationWithTheDemiurge(): Promise<void> {
  try {
    const turns = await get<TurnWithTheDemiurge[]>("/api/demiurge/conversation");
    if (state.console.length || !turns.length) return;
    set({ console: turns.slice(-12).map((turn): ConsoleEntry => ({ ...entry("typed", turn.heard), ...(turn.pictures?.length ? { pictures: turn.pictures } : {}), at: turn.at, status: "earlier", reply: turn.reply, turn: turn.id, said_then: { proposed: turn.says, applied: turn.applied } })) });
  } catch { /* the conversation starts empty */ }
}

/**
 * A yes or no, typed or said, is the answer to what the Demiurge proposed last and that still waits. A short one is
 * known from these words with no wait. A longer one ("yeah, go ahead and do that") is for the model to know: the
 * cockpit tells it which proposal waits, and it says if the sentence was a yes or a no to that proposal.
 */
const YES = /^(?:(?:yes|yeah|yep|yup|ok|okay|alright|all right|right|sure|please)[,.! ]*)*(?:(?:apply|do|confirm)(?: (?:it|that|them|this|those|all))?|go(?: ahead)?|make it so)?(?:[,. ]*please)?[.! ]*$/i;
const NO = /^(?:no|nope|cancel|dismiss|never ?mind|(?:do not|don't)(?: do)?)(?: (?:it|that|them|this))?[.! ]*$/i;
/** What the Demiurge proposed last, if the user did not apply or dismiss it and at least one part of it can be applied. */
export function theProposalThatWaits(): ConsoleEntry | undefined {
  const last = [...state.console].reverse().find((one) => one.status !== "compiling");
  return last?.status === "proposed" && last.proposals.some((proposal, index) => last.chosen[index] && !proposal.error) ? last : undefined;
}

/**
 * Say something to the Demiurge. It answers in words, with proposed signals, or with both. Nothing is applied here,
 * with one exception: "yes" applies the proposal that waits, as the button does, and "no" dismisses it.
 */
export async function compile(text: string, source: "typed" | "voice", pictures: { id: string; name: string; url?: string }[] = []): Promise<void> {
  const waits = theProposalThatWaits(), said = text.trim();
  // A sentence with a picture is not a yes or a no to what waits.
  if (waits && !pictures.length && /[a-z]/i.test(said) && YES.test(said)) return confirm(waits.id);
  if (waits && !pictures.length && NO.test(said)) return dismiss(waits.id);
  const made: ConsoleEntry = { ...entry(source, text), ...(pictures.length ? { pictures } : {}) };
  set((s) => ({ console: [...s.console.slice(-30), made], dockOpen: true }));
  try {
    const compiled = await post<Compiled>("/api/signals/compile", { text, repo_path: state.repoPath || undefined, waits: waits?.turn, ...(pictures.length ? { pictures: pictures.map((one) => one.id) } : {}) });
    patch(made.id, { status: "proposed", proposals: compiled.proposals, chosen: compiled.proposals.map((p) => !p.error), unclear: compiled.unclear, reply: compiled.reply ?? compiled.unclear ?? "", turn: compiled.turn });
    // The model took the sentence for the user's yes or no. If the user answered the proposal with a button in the meantime, nothing more is done.
    if (waits && compiled.answer_to_what_waits && state.console.find((one) => one.id === waits.id)?.status === "proposed") {
      if (compiled.answer_to_what_waits === "yes") await confirm(waits.id); else dismiss(waits.id);
    }
    // The user set each of these kinds of action to "the Demiurge does it at once": they are applied as after a yes, and the dock shows what was done.
    if (compiled.does_at_once) await confirm(made.id);
  } catch (error) {
    patch(made.id, { status: "failed", error: say(error) });
  }
}
export function choose(id: number, index: number, on: boolean): void {
  const found = state.console.find((e) => e.id === id);
  if (found) patch(id, { chosen: found.chosen.map((was, i) => (i === index ? on : was)) });
}
/** Give a picture of the sentence with one proposed spawn or tell, or take it out. The words of the proposal follow. */
export async function givePictureWith(id: number, index: number, picture: string, give: boolean): Promise<void> {
  const proposal = state.console.find((e) => e.id === id)?.proposals[index];
  if (!proposal) return;
  const before = Array.isArray(proposal.signal.pictures) ? proposal.signal.pictures.map(String) : [];
  const pictures = give ? [...new Set([...before, picture])] : before.filter((one) => one !== picture);
  const { pictures: _had, ...rest } = proposal.signal;
  const changed: Signal = pictures.length ? { ...rest, pictures } : (rest as Signal);
  try {
    const { says } = await post<{ says: string }>("/api/signals/describe", { signal: changed, pictures_offered: (proposal.pictures_offered ?? []).map((one) => one.id) });
    const now = state.console.find((e) => e.id === id);
    if (now) patch(id, { proposals: now.proposals.map((one, at) => (at === index ? { ...one, signal: changed, says } : one)) });
  } catch (error) { toast("bad", say(error)); }
}
export const dismiss = (id: number): void => patch(id, { status: "dismissed" });
export async function confirm(id: number): Promise<void> {
  const found = state.console.find((e) => e.id === id);
  if (!found) return;
  const signals = found.proposals.filter((p, i) => found.chosen[i] && !p.error).map((p) => p.signal);
  if (!signals.length || found.status !== "proposed") return;
  // From here a second click or a second "yes" does nothing: a step that takes time must not be done two times.
  patch(id, { status: "applying" });
  try {
    const { results, report, follow_up } = await post<{ results: ApplyResult[]; report?: ReportOfSteps; follow_up?: Compiled }>("/api/signals/apply", { signals, source: found.source === "control" ? "button" : found.source, turn: found.turn });
    patch(id, { status: "applied", results, report });
    // A part was not done, and the Demiurge has a way to do it: that is a new proposal, and it waits for the user.
    if (follow_up && (follow_up.reply || follow_up.proposals.length)) {
      const next: ConsoleEntry = { ...entry("control", "A part of it was not done."), status: "proposed", proposals: follow_up.proposals, chosen: follow_up.proposals.map((p) => !p.error), unclear: follow_up.unclear, reply: follow_up.reply ?? follow_up.unclear ?? "", turn: follow_up.turn };
      set((s) => ({ console: [...s.console.slice(-30), next], dockOpen: true }));
    }
    const made = results.find((r) => r.ok && r.signal.type === "spawn");
    if (made) go("workcells");
  } catch (error) {
    patch(id, { status: "failed", error: say(error) });
  }
}

/**
 * A control somewhere in the cockpit wants to send a signal. One that widens what an agent can do or reach goes to the
 * console and waits for a confirmation there; anything else is applied at once.
 */
/**
 * The changes of entries that the user moved to a different column, or whose gate the user selected. They are applied
 * with no question, also when they widen access: the move is the decision of the user.
 */
export async function signalsOfAMove(sent: Signal[]): Promise<void> {
  if (!sent.length) return;
  try {
    const { results } = await post<{ results: ApplyResult[] }>("/api/signals/apply", { signals: sent, source: "button" });
    const failed = results.filter((result) => !result.ok), first = results[0];
    if (failed.length) toast("bad", results.length === 1 ? (failed[0] as { error: string }).error : `${failed.length} of ${results.length} changes failed: ${(failed[0] as { error: string }).error}`);
    else toast("ok", results.length === 1 && first.ok ? first.did : `${results.length} changes are applied`);
  } catch (error) { toast("bad", say(error)); }
}

export async function signal(sent: Signal, done?: string): Promise<boolean> {
  try {
    const { says, loosens } = await post<{ says: string; loosens: boolean }>("/api/signals/describe", { signal: sent });
    if (loosens) {
      const made: ConsoleEntry = { ...entry("control", says), status: "proposed", proposals: [{ signal: sent, says, loosens }], chosen: [true] };
      set((s) => ({ console: [...s.console.slice(-30), made], dockOpen: true, selectedCell: "" }));
      toast("note", "This signal widens access. Confirm it in the dock.");
      return false;
    }
    const { results } = await post<{ results: ApplyResult[] }>("/api/signals/apply", { signals: [sent], source: "button" });
    const result = results[0];
    if (!result.ok) { toast("bad", result.error); return false; }
    toast("ok", done ?? result.did);
    return true;
  } catch (error) {
    toast("bad", say(error));
    return false;
  }
}
