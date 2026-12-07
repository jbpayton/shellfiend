// Looking into the memory stores: which stores there are, what one of them holds, and where a word is.
//
// The Demiurge and the agents use the same three lookups. None of them needs a list that somebody wrote into a
// prompt: the one who looks asks for a page, reads it, and asks for the next. So the number of stores and the size
// of a store can grow, and a prompt stays the same size.
//
//   the stores      a page of the list: name, kind, how much each holds
//   one store       a page of what it holds: notes, the files of a folder or one file, a view of an associative store
//   a search        the places where words are, in one store or in all of them
//
// Who looks decides what is seen. The Demiurge sees every store. An agent sees the notes that its workcell reads,
// the stores attached to it with their tools, and every store when the user gave it "all memory stores".
// All of this only reads.
import { readNotes } from "./memory.ts";
import { attachmentsOf, filesOfStore, listMemoryStores, readFileOfStore, searchFilesOfStore, useToolOfStore } from "./memory_stores.ts";
import type { MemoryStoreView } from "./memory_stores.ts";
import { registerCapability } from "./broker.ts";
import type { Cell } from "./types.ts";

export const THE_DEMIURGE = "the Demiurge";
export type Looker = typeof THE_DEMIURGE | Cell;

/** A page is cut by how much text it has, not by a count of things: one long note is a page, and so are forty short ones. */
const CHARACTERS_OF_ONE_PAGE = 12_000;
const STORES_ON_ONE_PAGE = 50, FILES_ON_ONE_PAGE = 100, PLACES_FOUND_AT_MOST = 40;

const canRead = (who: Looker, store: MemoryStoreView): boolean =>
  who === THE_DEMIURGE || who.memory.reads_all_stores === true
  || (store.kind === "notes" ? who.memory.reads.includes(store.scope!) : attachmentsOf(who).some((one) => one.store === store.id && one.tools !== "none"));

export const storesThatItCanRead = (who: Looker): MemoryStoreView[] => listMemoryStores().filter((store) => canRead(who, store));

const pageNumber = (asked: unknown, pages: number): number => {
  const number = asked === undefined || asked === null || asked === "" ? 1 : Number(asked);
  if (!Number.isInteger(number) || number < 1) throw new Error('"page" is a whole number, from 1');
  if (number > Math.max(pages, 1)) throw new Error(`there ${pages === 1 ? "is one page" : `are ${pages} pages`}, and you asked for page ${number}`);
  return number;
};
const aboutPages = (page: number, pages: number): { page: number; pages: number; next?: string } =>
  ({ page, pages: Math.max(pages, 1), ...(page < pages ? { next: `There is more: ask for page ${page + 1}.` } : {}) });

/** The store with this name, id or scope of notes, if the one who looks can read it. */
function theStore(who: Looker, asked: unknown): MemoryStoreView {
  const text = String(asked ?? "").trim(), lower = text.toLowerCase();
  if (!text) throw new Error('give "store": the name of a memory store, as the list of stores shows it');
  const all = listMemoryStores();
  const found = all.find((store) => store.id === text || store.name.toLowerCase() === lower || store.scope === text)
    // "ashfall-crawler" for "Notes of the repository ashfall-crawler", when no other store has that last word.
    ?? ((those) => those.length === 1 ? those[0] : undefined)(all.filter((store) => store.name.toLowerCase().endsWith(` ${lower}`)));
  if (!found) throw new Error(`there is no memory store "${text.slice(0, 80)}". Ask for the list of stores`);
  if (!canRead(who, found)) throw new Error(`this workcell cannot read the memory store "${found.name}". It reads: ${storesThatItCanRead(who).map((store) => `"${store.name}"`).join(", ") || "none"}. The user can give it more`);
  return found;
}

/** A page of the list of stores. */
export function pageOfTheStores(who: Looker, page?: unknown) {
  const all = storesThatItCanRead(who), pages = Math.ceil(all.length / STORES_ON_ONE_PAGE), number = pageNumber(page, pages);
  return {
    stores: all.slice((number - 1) * STORES_ON_ONE_PAGE, number * STORES_ON_ONE_PAGE).map((store) => ({ name: store.name, kind: store.kind_name, holds: store.holds || "not counted", what: store.in_words })),
    count: all.length, ...aboutPages(number, pages),
  };
}

/** A page of what one store holds. */
export async function pageOfAStore(who: Looker, asked: { store?: unknown; page?: unknown; file?: unknown; view?: unknown; key?: unknown }) {
  const store = theStore(who, asked.store);
  if (store.kind === "notes") {
    const notes = readNotes([store.scope!]).sort((a, b) => a.name.localeCompare(b.name));
    // Notes go on a page until the page is full. A note is never cut in two between pages.
    const pagesOfNotes: (typeof notes)[] = [];
    let used = 0;
    for (const note of notes) {
      if (!pagesOfNotes.length || used + note.text.length > CHARACTERS_OF_ONE_PAGE) { pagesOfNotes.push([]); used = 0; }
      pagesOfNotes[pagesOfNotes.length - 1].push(note);
      used += note.text.length;
    }
    const number = pageNumber(asked.page, pagesOfNotes.length);
    return { store: store.name, kind: store.kind_name, notes: (pagesOfNotes[number - 1] ?? []).map((note) => ({ name: note.name, text: note.text, written_by: note.written_by, updated_at: note.updated_at })), count: notes.length, ...aboutPages(number, pagesOfNotes.length) };
  }
  if (store.kind === "folder_of_markdown_files") {
    if (asked.file) {
      const { file, text } = readFileOfStore(store.id, asked.file), pages = Math.ceil(text.length / CHARACTERS_OF_ONE_PAGE), number = pageNumber(asked.page, pages);
      return { store: store.name, kind: store.kind_name, file, text: text.slice((number - 1) * CHARACTERS_OF_ONE_PAGE, number * CHARACTERS_OF_ONE_PAGE), ...aboutPages(number, pages) };
    }
    const files = filesOfStore(store.id), pages = Math.ceil(files.length / FILES_ON_ONE_PAGE), number = pageNumber(asked.page, pages);
    return { store: store.name, kind: store.kind_name, files: files.slice((number - 1) * FILES_ON_ONE_PAGE, number * FILES_ON_ONE_PAGE), count: files.length, ...aboutPages(number, pages), how: 'To read a file, ask again with "file" set to its name.' };
  }
  // An associative store has no first page and last page: it has views. The newest lines are the usual start.
  const view = String(asked.view ?? "recent").trim() || "recent";
  const result = await useToolOfStore(store.id, "browse", { view, ...(asked.key ? { key: String(asked.key) } : {}) }, "user");
  return { store: store.name, kind: store.kind_name, holds: store.holds, view, result,
    how: 'This store has views, not numbered pages. view=recent: the newest lines. view=timeline with key=<a range of dates, for example "last week" or "November 2026">: the lines of that time; go back range by range to read all of it. view=topics: its entities and relations. view=entity with key=<a name>. view=sources. To find something, use the search.' };
}

/** The places where these words are: in one store, or in every store that the one who looks can read. */
export async function searchInTheStores(who: Looker, asked: { text?: unknown; store?: unknown }) {
  const text = String(asked.text ?? "").trim(), words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) throw new Error('give "text": the words to look for');
  const where = asked.store ? [theStore(who, asked.store)] : storesThatItCanRead(who);
  const found: Record<string, unknown>[] = [], notLookedIn: string[] = [];
  let more = false;
  for (const store of where) {
    if (found.length >= PLACES_FOUND_AT_MOST) { more = true; break; }
    try {
      if (store.kind === "notes") {
        for (const note of readNotes([store.scope!])) {
          if (!words.every((word) => note.name.toLowerCase().includes(word) || note.text.toLowerCase().includes(word))) continue;
          const at = Math.max(0, note.text.toLowerCase().indexOf(words[0]) - 80);
          found.push({ store: store.name, note: note.name, text: `${at ? "…" : ""}${note.text.slice(at, at + 400)}${note.text.length > at + 400 ? "…" : ""}` });
        }
      } else if (store.kind === "folder_of_markdown_files") {
        for (const hit of searchFilesOfStore(store.id, text, PLACES_FOUND_AT_MOST - found.length)) found.push({ store: store.name, ...hit });
      } else {
        found.push({ store: store.name, lines_that_relate: await useToolOfStore(store.id, "recall", { query: text }, "user") });
      }
    } catch (error) { notLookedIn.push(`${store.name}: ${String((error as Error).message || error).slice(0, 200)}`); }
  }
  return { text, looked_in: where.length, found: found.slice(0, PLACES_FOUND_AT_MOST), ...(more || found.length > PLACES_FOUND_AT_MOST ? { more: "There are more places than these. Use more words, or name one store." } : {}), ...(notLookedIn.length ? { not_looked_in: notLookedIn } : {}) };
}

/** What an agent is told about these lookups, in the line about its memory. */
export const HOW_AN_AGENT_LOOKS_INTO_THE_STORES = "`sf call memory.list_stores` lists the memory stores that you can read, `sf call memory.read_store store=<name>` reads one a page at a time, and `sf call memory.search_stores text=<words>` finds words in them.";

export function registerCapabilitiesForLookingIntoMemoryStores(): void {
  const forAll = (cell: Cell): string => cell.memory.reads_all_stores ? "every memory store (the user gave this workcell all of them to read)" : "the memory stores that this workcell reads";
  registerCapability({
    name: "memory.list_stores", description: "List the memory stores that you can read: the name of each, its kind and how much it holds. The list comes a page at a time.", arguments: { page: "optional: the number of the page, from 1" },
    risk: "read_only", default_gate: "free", for_each_agent: true,
    describe: (cell) => ({ title: "List the memory stores", explanation: `List ${forAll(cell)}.` }),
    handle: async (cell, args) => pageOfTheStores(cell, args.page),
  });
  registerCapability({
    name: "memory.read_store", description: "Read what one memory store holds, a page at a time. Notes come with their full text. A folder of markdown files comes as a list of its files; give file=<name> to read one. An associative store comes as a view (the answer says which views there are).",
    arguments: { store: "the name of the store, as memory.list_stores shows it", page: "optional: the number of the page, from 1", file: "for a folder of markdown files: the file to read", view: "for an associative store: recent, timeline, topics, entity, sources", key: "for an associative store: what the view is of (a range of dates, a name)" },
    risk: "read_only", default_gate: "free", for_each_agent: true,
    describe: (_cell, args) => ({ title: `Read the memory store ${String(args.store ?? "").slice(0, 80)}`, explanation: "Read one page of what the store holds." }),
    handle: (cell, args) => pageOfAStore(cell, args),
  });
  registerCapability({
    name: "memory.search_stores", description: "Find words in the memory stores that you can read: in all of them, or in one.", arguments: { text: "the words to look for", store: "optional: only this store" },
    risk: "read_only", default_gate: "free", for_each_agent: true,
    describe: (cell, args) => ({ title: `Search the memory stores for "${String(args.text ?? "").slice(0, 80)}"`, explanation: `Look in ${args.store ? `the store ${String(args.store).slice(0, 80)}` : forAll(cell)}.` }),
    handle: (cell, args) => searchInTheStores(cell, args),
  });
}
