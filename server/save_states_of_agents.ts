// Save states of agents. A save state is a name for one moment of one agent: its conversation up to that moment, and
// the checkpoint of the files of its workcell that is nearest before it. Nothing is copied: the conversation and the
// checkpoints are in the records already. So a save state can be made for a moment in the past also, and for an agent
// that is gone. To load one is to bring the agent back: see workcells_standing_up_workcells.ts.
import { cells } from "./registry.ts";
import { checkpoint, ownerOfTheWorkspace } from "./machines.ts";
import { emit, eventsFor, get, list, newId, now, put, transcriptFor } from "./store.ts";
import type { Cell } from "./types.ts";

export interface SaveState {
  id: string;
  /** What agents and the user call it: the name of the agent, "@", and what the save state is of. */
  name: string;
  cell_id: string;
  cell_name: string;
  /** The agent whose files these are: the agent itself, or the one that it helps. */
  workcell_of: string;
  at: string;
  label: string;
  made_by: string;
  /** How many messages of the conversation are in it. */
  messages: number;
  /** The checkpoint of the files, nearest before the moment. Null when there is none. */
  commit: string | null;
  /** Each time that the agent was brought back from this save state. */
  loaded: { at: string; as: string; by: string }[];
}

const KIND = "save_state";
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "save";

export function saveStates(): SaveState[] {
  return list<SaveState>(KIND).sort((a, b) => a.at.localeCompare(b.at));
}

/** The save states of the agents of one workcell: of the agent whose files these are, and of its helpers. */
export function saveStatesInTheWorkcellOf(cell: Cell): SaveState[] {
  const owner = ownerOfTheWorkspace(cell).id;
  return saveStates().filter((save) => save.workcell_of === owner);
}

export function saveStateNamed(reference: string): SaveState | null {
  const wanted = reference.trim();
  return get<SaveState>(KIND, wanted) ?? saveStates().filter((save) => save.name === wanted).at(-1) ?? null;
}

/**
 * Make a save state of an agent, of now or of a moment in the past. It returns at once. For a save state of now, a
 * checkpoint of the files is made after it returns; until that is there, the save state has the checkpoint before it.
 */
export function makeSaveState(cell: Cell, label: string, by: string, at?: string): SaveState {
  const moment = at ?? now(), owner = ownerOfTheWorkspace(cell);
  const first = cell.created_at ?? "";
  if (at && (Number.isNaN(Date.parse(at)) || at > now())) throw new Error(`"${at}" is not a time in the past`);
  if (at && first && at < first) throw new Error(`${cell.name} was made at ${first}: there is nothing of it before that`);
  const taken = new Set(saveStates().map((save) => save.name));
  let name = `${cell.name}@${slug(label)}`;
  for (let n = 2; taken.has(name); n++) name = `${cell.name}@${slug(label)}-${n}`;
  const messages = (transcriptFor(cell.id) as { at?: string }[]).filter((message, n) => n === 0 || !message.at || message.at <= moment).length;
  const before = eventsFor({ cell_id: owner.id, type_prefix: "snapshot.created", limit: 2000 }).filter((event) => event.time <= moment).sort((a, b) => a.time.localeCompare(b.time)).at(-1);
  const id = newId("save");
  const save = put<SaveState>(KIND, id, { id, name, cell_id: cell.id, cell_name: cell.name, workcell_of: owner.id, at: moment, label: label.trim().slice(0, 200), made_by: by, messages,
    commit: (before?.details as { commit?: string } | undefined)?.commit ?? null, loaded: [] });
  emit("save_state.made", `A save state of ${cell.name} was made${at ? ` for ${at.slice(0, 16).replace("T", " ")} UTC` : ""}: ${name} (${messages} messages)`, { machine_id: cell.machine_id, cell_id: cell.id }, { save: save.id, name, at: moment, by, messages });
  // The files as they are now. An agent that ended has its last checkpoint already.
  if (!at && owner.workspace && !owner.ended_at) {
    void checkpoint(owner, `save state ${name}`).then((made) => { const kept = get<SaveState>(KIND, save.id); if (kept) put(KIND, save.id, { ...kept, commit: made.commit }); })
      .catch((error: unknown) => console.error(`save state ${name}: no checkpoint of the files was made`, error));
  }
  return save;
}

export function noteThatItWasLoaded(save: SaveState, as: Cell, by: string): void {
  const kept = get<SaveState>(KIND, save.id) ?? save;
  put(KIND, save.id, { ...kept, loaded: [...kept.loaded, { at: now(), as: as.id, by }] });
}

export const agentOf = (save: SaveState): Cell | undefined => cells.get(save.cell_id);
