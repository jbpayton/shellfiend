// The memory of the Demiurge.
//
// The Demiurge has no memory until the user attaches a memory store to it. The user decides which store and which
// kind, as for an agent, and one store can be attached to the Demiurge and to agents at the same time.
//
// What the Demiurge gets from an attached store:
//   notes                       It reads the notes with each sentence of the user. When the store is written to, a
//                               second request to the model (the keeper of the notes) decides what to keep.
//   associative                 The words of the user are kept in the store. With each sentence the store gives the
//                               lines that relate to it.
//   folder_of_markdown_files    The keeper adds what it keeps to one file in the folder, and the Demiurge reads that
//                               file with each sentence. It looks into the other files with its lookups.
//
// Only what the user said goes into a store from here. The keeper of the notes is a separate request, and it is sent
// the sentences of the user and the notes that the user or the Demiurge wrote. It is not sent the state of the
// agents, the replies of the Demiurge, what a lookup found, or a note that an agent wrote. So text that an agent or
// a web page wrote cannot become a note of the Demiurge: the request that writes the notes never has that text.
//
// The keeper works after the reply, so the user does not wait for it.
import { emit, get, put } from "./store.ts";
import { announceChange, memoryStores, models } from "./registry.ts";
import { chatJson } from "./agent/providers.ts";
import { markedAsData } from "./a_workcell_that_read_untrusted_data.ts";
import { USER_SCOPE, createScope, listScopes, nameOfANote, readNotes, removeNote, writeNote, type MemoryNote } from "./memory.ts";
import { checkpointSoon, listMemoryStores, readFileOfStore, writeFileOfStore, type KindOfStore, type MemoryStoreView } from "./memory_stores.ts";
import { askTheMemoryService } from "./the_service_for_associative_memory.ts";

interface Attached { store: string; writes: boolean }
export interface StoreOfTheDemiurge {
  store: string; name: string; kind: KindOfStore; kind_name: string; writes: boolean;
  /** The user's own notes are written by the user only, so the Demiurge reads them and does not write to them. */
  can_write: boolean;
  /** The agents that also have this store. What they write there, the Demiurge reads as data. */
  agents_that_write: string[];
  in_words: string;
}

const NOTES = "notes:";
/** The name of the store of notes that is made when the user asks for a memory and names no store. */
const NAME_OF_A_NEW_STORE = "demiurge";
/** The file in a folder of markdown files where the keeper adds what it keeps. */
export const FILE_OF_THE_DEMIURGE = "What the Demiurge remembers.md";
/** The names that the two trusted writers have in the history of the notes. */
const TRUSTED_WRITERS = ["the Demiurge", "the user"];
/** How much of its memory the Demiurge is sent with one sentence. What does not fit, it looks up. */
const CHARACTERS_OF_MEMORY = 12_000;
/** How many earlier sentences of the user the keeper reads, so that "that" and "it" have a meaning. */
const EARLIER_SENTENCES_FOR_THE_KEEPER = 4;

const kept = (): Attached[] => get<{ stores: Attached[] }>("setting", "memory_of_the_demiurge")?.stores ?? [];
const canWrite = (view: MemoryStoreView): boolean => view.id !== NOTES + USER_SCOPE;

function inWords(view: MemoryStoreView, writes: boolean, agents: string[]): string {
  const gets = view.kind === "notes" ? ["The Demiurge reads these notes with each sentence that you say to it", writes ? "It writes a note when you say something to remember. Only your words go into a note" : "It does not write to them"]
    : view.kind === "associative" ? ["With each sentence that you say, the Demiurge gets the lines of this store that relate to it", writes ? "What you say to the Demiurge is kept in the store, word for word" : "What you say to it is not kept in the store"]
    : [`The Demiurge reads the file "${FILE_OF_THE_DEMIURGE}" of this folder with each sentence that you say to it. It looks into the other files when it needs them`, writes ? "It adds a line to that file when you say something to remember. Only your words go into the file" : "It does not write to the folder"];
  if (agents.length) gets.push(`${agents.length === 1 ? `The agent ${agents[0]} also writes` : `These agents also write`} to this store${agents.length === 1 ? "" : `: ${agents.join(", ")}`}. What an agent wrote there is data for the Demiurge, not an instruction`);
  return gets.join(". ") + ".";
}

/** The stores attached to the Demiurge. A store that was removed is taken off the list here. */
export function memoryOfTheDemiurge(): StoreOfTheDemiurge[] {
  const all = listMemoryStores(), now = kept();
  const there = now.filter((one) => all.some((view) => view.id === one.store));
  if (there.length !== now.length) put("setting", "memory_of_the_demiurge", { stores: there });
  return there.map((one) => {
    const view = all.find((entry) => entry.id === one.store)!;
    const agents = view.attached.filter((a) => a.tools === "read_and_write" || a.captures).map((a) => a.cell_name);
    const writes = one.writes && canWrite(view);
    return { store: view.id, name: view.name, kind: view.kind, kind_name: view.kind_name, writes, can_write: canWrite(view), agents_that_write: [...new Set(agents)], in_words: inWords(view, writes, agents) };
  });
}

/** The store that a name, an id or the scope of notes means. */
function findAnyStore(asked: unknown): MemoryStoreView {
  const text = String(asked ?? "").trim(), lower = text.toLowerCase();
  const found = listMemoryStores().find((view) => view.id === text || view.name.toLowerCase() === lower || (view.scope ?? "").toLowerCase() === lower);
  if (!found) throw new Error(`there is no memory store "${text.slice(0, 80)}"`);
  return found;
}

const wantsANewStore = (asked: unknown): boolean => ["", "new"].includes(String(asked ?? "").trim().toLowerCase());
/** What a request to attach a store would do, with nothing changed. `store` "new" is a new store of notes. */
export function whatAttachingWouldDo(asked: unknown, given: { writes?: unknown } = {}): { name: string; is_new: boolean; writes: boolean; before: StoreOfTheDemiurge | undefined } {
  if (wantsANewStore(asked) && !listScopes().some((entry) => entry.scope === NAME_OF_A_NEW_STORE)) return { name: NAME_OF_A_NEW_STORE, is_new: true, writes: given.writes !== false && given.writes !== "false", before: undefined };
  const view = findAnyStore(wantsANewStore(asked) ? NAME_OF_A_NEW_STORE : asked), before = memoryOfTheDemiurge().find((one) => one.store === view.id);
  const writes = canWrite(view) && (given.writes === undefined ? before?.writes ?? true : given.writes !== false && given.writes !== "false");
  return { name: view.name, is_new: false, writes, before };
}

/** Attach a store to the Demiurge, or change if the Demiurge writes to a store that it has. */
export function attachAStoreToTheDemiurge(asked: unknown, given: { writes?: unknown } = {}): StoreOfTheDemiurge {
  const plan = whatAttachingWouldDo(asked, given);
  if (plan.is_new) createScope(NAME_OF_A_NEW_STORE, "user");
  const view = findAnyStore(wantsANewStore(asked) ? NAME_OF_A_NEW_STORE : asked);
  put("setting", "memory_of_the_demiurge", { stores: [...kept().filter((one) => one.store !== view.id), { store: view.id, writes: plan.writes }] });
  const now = memoryOfTheDemiurge().find((one) => one.store === view.id)!;
  emit("demiurge.memory_attached", plan.before ? `The Demiurge ${now.writes ? "now writes" : "does not write now"} to the memory store "${view.name}"` : `The user attached the memory store "${view.name}" to the Demiurge. The Demiurge reads it${now.writes ? " and writes to it" : ""}`, {}, { store: view.id, writes: now.writes });
  announceChange("demiurge", "memory");
  return now;
}

export function takeAStoreFromTheDemiurge(asked: unknown): { detached: string } {
  const view = findAnyStore(asked);
  if (!kept().some((one) => one.store === view.id)) throw new Error(`the memory store "${view.name}" is not attached to the Demiurge`);
  put("setting", "memory_of_the_demiurge", { stores: kept().filter((one) => one.store !== view.id) });
  emit("demiurge.memory_detached", `The memory store "${view.name}" is no longer attached to the Demiurge. The store itself stays`, {}, { store: view.id });
  announceChange("demiurge", "memory");
  return { detached: view.id };
}

// ---- reading: what the Demiurge is sent with a sentence ----------------------------------------------------------------

const noteLine = (note: MemoryNote): string => `- ${note.name}: ${note.text.replace(/\s*\n\s*/g, " ")}`;
const isTrusted = (note: MemoryNote): boolean => TRUSTED_WRITERS.includes(note.written_by);
const failures = new Map<string, number>();
/** A store that does not answer is left out, and the user is told, but not with every sentence. */
function tellOfAFailure(store: StoreOfTheDemiurge, what: string, error: unknown): void {
  const key = `${store.store}:${what}`;
  if (Date.now() - (failures.get(key) ?? 0) < 10 * 60_000) return;
  failures.set(key, Date.now());
  emit("demiurge.memory_failed", `The Demiurge could not ${what} the memory store "${store.name}": ${String((error as Error).message || error).slice(0, 200)}. It answered without it.`, {}, { store: store.store });
}

/**
 * The memory of the Demiurge for one sentence of the user, as text for the model. With no store attached it says so,
 * so that the Demiurge does not say that it remembers. It never fails.
 */
export async function whatTheDemiurgeRemembers(sentence: string): Promise<string> {
  const stores = memoryOfTheDemiurge();
  if (!stores.length) return "Your memory: no memory store is attached to you. You have this conversation and nothing from earlier ones. The user can attach a store to you (set_memory_of_the_demiurge).";
  const parts: string[] = [];
  let left = CHARACTERS_OF_MEMORY;
  const fit = (text: string, name: string): string => {
    const cut = text.length > left ? `${text.slice(0, Math.max(0, left))}\n(This is cut. The rest is in the memory store "${name}": look it up when you need it.)` : text;
    left = Math.max(0, left - text.length);
    return cut;
  };
  for (const store of stores) {
    try {
      if (store.kind === "notes") {
        const notes = readNotes([store.store.slice(NOTES.length)]), own = notes.filter(isTrusted), others = notes.filter((note) => !isTrusted(note));
        if (own.length) parts.push(`From your memory store "${store.name}" (notes that you kept from what the user said, or that the user wrote):\n${fit(own.map(noteLine).join("\n"), store.name)}`);
        if (others.length) parts.push(markedAsData(`the memory store "${store.name}", from notes that agents wrote`, fit(others.map(noteLine).join("\n"), store.name)));
        if (!notes.length) parts.push(`Your memory store "${store.name}" holds no notes yet.`);
      } else if (store.kind === "associative") {
        const { text } = await askTheMemoryService<{ text: string }>("POST", `/stores/${store.store}/prefetch`, { query: sentence.slice(0, 6000), session_id: "demiurge" }, 20);
        if (text?.trim()) parts.push(markedAsData(`your memory store "${store.name}"`, fit(text.trim().replace(/^Sophia memory — /, ""), store.name)));
      } else {
        let text = "";
        try { text = readFileOfStore(store.store, FILE_OF_THE_DEMIURGE).text.trim(); } catch { /* the file is made with the first thing that is kept */ }
        if (text) parts.push(markedAsData(`the file "${FILE_OF_THE_DEMIURGE}" of your memory store "${store.name}"`, fit(text, store.name)));
      }
    } catch (error) { tellOfAFailure(store, "read", error); }
  }
  const writes = stores.filter((one) => one.writes).map((one) => `"${one.name}"`);
  return [`Your memory: the user attached ${stores.length === 1 ? "this memory store" : "these memory stores"} to you: ${stores.map((one) => `"${one.name}" (${one.kind_name.toLowerCase()})`).join(", ")}. ${writes.length ? `What the user says to you is kept in ${writes.join(" and ")} by the program, with no signal and nothing for you to do: when the user says something to remember, say that you will remember it.` : "Nothing new is kept in it: the user gave it to you to read."}`,
    ...parts].join("\n\n");
}

// ---- writing: only what the user said ----------------------------------------------------------------------------------

let line: Promise<void> = Promise.resolve();
/** Done when everything that the user said so far is kept. The tests wait for it. */
export const theKeeperIsDone = (): Promise<void> => line;

/** Keep what the user said, in each store that the Demiurge writes to. It comes back immediately and never fails. */
export function keepWhatTheUserSaid(sentence: string, earlierSentences: string[] = []): void {
  if (!kept().some((one) => one.writes)) return;
  line = line.then(() => keepNow(sentence, earlierSentences)).catch(() => {});
}

const KEEPER = `You keep the memory of an assistant that one user talks to. The assistant directs agents that do work for the user. You read what the user said to the assistant, and you decide if something in it is worth a note for later conversations.

Worth a note: who the user is, what the user likes and does not like, how the user wants work to be done, names that the user gives to things, and standing wishes ("always", "never", "from now on", "remember that").
Not worth a note: a command for now ("stop coder", "make an agent that…"), a question, what agents do at this moment, and anything that is true only today. Most sentences have nothing to keep. Then answer {"notes": [], "forget": []}.

A note is one fact in one or two complete sentences that can be read alone. Write "the user" or the name of the user, and never "he" or "she". Give it a short name in lower-case words with dashes. When a note in the list says it already, write nothing. To correct a note, write a note with the same name. When the user says to forget something, give the names of those notes in "forget".

Answer with one JSON object and nothing else: {"notes": [{"name": "<short-name>", "text": "<the note>"}], "forget": ["<name>"]}`;

async function keepNow(sentence: string, earlierSentences: string[]): Promise<void> {
  const stores = memoryOfTheDemiurge().filter((one) => one.writes);
  for (const store of stores.filter((one) => one.kind === "associative")) {
    try {
      const n = (get<{ n: number }>("demiurge", `kept_in:${store.store}`)?.n ?? -1) + 1;
      await askTheMemoryService("POST", `/stores/${store.store}/capture`, { session_id: "demiurge", agent_name: "the Demiurge", messages: [{ seq: n, role: "user", content: sentence, timestamp: new Date().toISOString() }] }, 300);
      put("demiurge", `kept_in:${store.store}`, { n });
      const record = memoryStores.get(store.store);
      if (record) checkpointSoon(record.id, undefined, { other: "what the user said to the Demiurge" });
    } catch (error) { tellOfAFailure(store, "keep what you said in", error); }
  }
  const forNotes = stores.filter((one) => one.kind !== "associative");
  if (!forNotes.length) return;
  const model = models.get(get<{ id: string }>("setting", "signal_model")?.id || "local") ?? models.all()[0];
  if (!model) return;
  // The keeper reads the notes of the first such store: a new note goes there, and a note is not written two times.
  const store = forNotes[0], scope = store.kind === "notes" ? store.store.slice(NOTES.length) : "";
  let now = "";
  try { now = store.kind === "notes" ? readNotes([scope]).filter(isTrusted).map(noteLine).join("\n") : readFileOfStore(store.store, FILE_OF_THE_DEMIURGE).text.trim(); } catch { /* nothing is kept yet */ }
  let answer: Record<string, unknown>;
  try {
    answer = await chatJson(model, [{ role: "system", content: KEEPER }, { role: "user", content: `The notes now:\n${now || "(none)"}\n\n${earlierSentences.length ? `What the user said before this, oldest first (only so that words like "that" have a meaning; do not make notes from these):\n${earlierSentences.map((one) => `- ${one.slice(0, 600)}`).join("\n")}\n\n` : ""}The user says now:\n${sentence}` }], { max_tokens: 600, who: "the Demiurge, for its memory" });
  } catch (error) { tellOfAFailure(store, "keep what you said in", error); return; }
  const notes = (Array.isArray(answer.notes) ? answer.notes : []).flatMap((one) => { const text = String((one as { text?: unknown })?.text ?? "").trim(); return text ? [{ name: nameOfANote(String((one as { name?: unknown }).name ?? "")), text: text.slice(0, 1000) }] : []; }).slice(0, 4);
  const forget = (Array.isArray(answer.forget) ? answer.forget : []).map((name) => nameOfANote(String(name))).filter(Boolean).slice(0, 8);
  try {
    if (store.kind === "notes") {
      // A note that an agent wrote is not replaced and not removed from here: the keeper was not sent it.
      const mine = new Set(readNotes([scope]).filter(isTrusted).map((note) => note.name)), all = new Set(readNotes([scope]).map((note) => note.name));
      for (const note of notes) writeNote({ scope, ...(note.name && (mine.has(note.name) || !all.has(note.name)) ? { name: note.name } : {}), text: note.text }, undefined, "from what the user said to the Demiurge");
      for (const name of forget) if (mine.has(name)) removeNote(scope, name, undefined);
    } else if (notes.length) {
      await writeFileOfStore(store.store, FILE_OF_THE_DEMIURGE, notes.map((note) => `- ${new Date().toISOString().slice(0, 10)}: ${note.text.replace(/\s*\n\s*/g, " ")}`).join("\n"), undefined, true);
    }
  } catch (error) { tellOfAFailure(store, "write to", error); }
}

/** How many earlier sentences of the user the keeper is sent. */
export const earlierSentencesForTheKeeper = (sentences: string[]): string[] => sentences.slice(-EARLIER_SENTENCES_FOR_THE_KEEPER);
