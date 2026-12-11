// Memory stores. A store is a thing with tools: it holds what workcells learn, and a workcell uses it only when the
// store is attached to that workcell. One store can be attached to many workcells, and one workcell can have many
// stores. This view is the list of all stores, the form that makes a new one, and one page for each store.
import { useEffect, useState } from "react";
import type { KindOfStore, MemoryChange, MemoryStore, MemoryView as NotesOfAScope, Snapshot, StoreChange, StoreChangeDetail, StoreDetail, ToolsOfAStore } from "../api.ts";
import { addressWithTheToken, get, post } from "../api.ts";
import { attempt, go, refresh, useStore } from "../store.ts";
import { Button, Empty, Facts, Field, Icon, Panel, StateMark, Sure, ago, bytes, dayAndClock, shortPath } from "../bits.tsx";

/** Do it, say so, and read the records again. */
async function change<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
  const result = await attempt(work, done);
  if (result !== undefined) await refresh();
  return result;
}
const path = (store: MemoryStore, rest = "") => `/api/memory-stores/${encodeURIComponent(store.id)}${rest}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const TOOLS_IN_WORDS: Record<ToolsOfAStore, string> = { none: "No tools", read: "Tools that read", read_and_write: "Tools that read and write" };

// ---- the list ---------------------------------------------------------------------------------------------------------------

function NewStore({ snapshot, onDone }: { snapshot: Snapshot; onDone: () => void }) {
  const kinds = snapshot.memory_stores.kinds;
  const [kind, setKind] = useState<KindOfStore>(kinds.find((entry) => entry.kind === "associative" && entry.available) ? "associative" : "notes");
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const chosen = kinds.find((entry) => entry.kind === kind);
  const ready = !!name.trim() && !!chosen?.available && (kind !== "folder_of_markdown_files" || !!folder.trim());
  const make = async () => {
    setBusy(true);
    const made = await change(() => post<MemoryStore>("/api/memory-stores", { kind, name: name.trim(), ...(kind === "folder_of_markdown_files" ? { folder: folder.trim() } : {}) }), "The memory store is made");
    setBusy(false);
    if (made) { onDone(); go("memory", made.id); }
  };
  return (
    <Panel title="New memory store" aside={<button type="button" className="linkish" onClick={onDone}>cancel</button>}>
      <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void make(); }}>
        <div className="choices">
          {kinds.map((entry) => (
            <button key={entry.kind} type="button" className={kind === entry.kind ? "on" : ""} onClick={() => setKind(entry.kind)}>
              <b>{entry.name}</b><span>{entry.in_words}</span>
              {!entry.available && <span className="wait-text">Not available on this computer.</span>}
            </button>
          ))}
        </div>
        {chosen && !chosen.available && <div className="note warn">{chosen.why_not}</div>}
        <div className="form-grid">
          <Field label="Name" hint={kind === "notes" ? "Small letters, digits and hyphens. Agents use this name for the notes." : "You and the agents see this name."}>
            <input value={name} placeholder={kind === "notes" ? "harbor-facts" : "Tide research"} onChange={(e) => setName(e.target.value)} />
          </Field>
          {kind === "folder_of_markdown_files" && (
            <Field label="Folder on this computer" hint="The Demiurge adds no files to the folder. The history of changes is kept in the Shellfiend data directory.">
              <input className="mono" value={folder} placeholder="/home/you/Notes" onChange={(e) => setFolder(e.target.value)} />
            </Field>
          )}
        </div>
        <div className="row">
          <span className="dim grow">A new store is attached to no agent. Attach it on the page of the store, or when you spawn agents.</span>
          <button type="submit" className="button button-primary" disabled={!ready || busy}>{busy ? "Making the store" : "Make the store"}</button>
        </div>
      </form>
    </Panel>
  );
}

function ListOfStores({ snapshot }: { snapshot: Snapshot }) {
  const [making, setMaking] = useState(false);
  const stores = snapshot.memory_stores.stores;
  return (
    <div className="view">
      <div className="view-head">
        <h1>Memory</h1>
        <span className="sub">A memory store holds what agents learn. Attach one store to many agents, or many stores to one agent.</span>
        <span className="grow" />
        {!making && <Button kind="primary" icon="plus" onClick={() => setMaking(true)}>New memory store</Button>}
      </div>
      <div className="stack">
        {making && <NewStore snapshot={snapshot} onDone={() => setMaking(false)} />}
        <Panel>
          <table className="table">
            <thead><tr><th>Store</th><th>Kind</th><th>Holds</th><th>Attached to</th><th>With no tool call</th></tr></thead>
            <tbody>
              {stores.map((store) => {
                const live = store.attached.filter((a) => a.state === "running" || a.state === "waiting" || a.state === "paused");
                return (
                  <tr key={store.id} className="pick" onClick={() => go("memory", store.id)}>
                    <td><b>{store.name}</b>{store.folder && <div className="mono faint small-text">{shortPath(store.folder)}</div>}{store.scope?.startsWith("repo:") && <div className="mono faint small-text">{shortPath(store.scope.slice(5))}</div>}</td>
                    <td className="nowrap">{store.kind_name}</td>
                    <td className="nowrap">{store.holds || <span className="faint">not counted</span>}</td>
                    <td>{(snapshot.memory_of_the_demiurge ?? []).some((one) => one.store === store.id) && <div>the Demiurge</div>}
                      {store.attached.length === 0 ? <span className="faint">no agent</span>
                      : <span>{plural(store.attached.length, "agent", "agents")}{live.length > 0 && <span className="dim"> · {live.length} at work</span>}
                        {store.attached.length <= 4 && <div className="mono dim small-text">{store.attached.map((a) => a.cell_name).join(", ")}</div>}</span>}</td>
                    <td className="dim">{store.can_capture && <div>keeps the work of {store.attached.filter((a) => a.captures).length}</div>}{store.can_inject && <div>gives related lines to {store.attached.filter((a) => a.injects).length}</div>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}

// ---- the workcells of one store ---------------------------------------------------------------------------------------------

function ToolsSelect({ value, notes, onChange }: { value: ToolsOfAStore; notes: boolean; onChange: (tools: ToolsOfAStore) => void }) {
  return (
    <select className="input small" value={value} onChange={(e) => onChange(e.target.value as ToolsOfAStore)}>
      {!notes && <option value="none">{TOOLS_IN_WORDS.none}</option>}
      <option value="read">{notes ? "Reads the notes" : TOOLS_IN_WORDS.read}</option>
      <option value="read_and_write">{notes ? "Reads and writes the notes" : TOOLS_IN_WORDS.read_and_write}</option>
    </select>
  );
}

function WorkcellsOfStore({ store, snapshot }: { store: MemoryStore; snapshot: Snapshot }) {
  const notes = store.kind === "notes";
  const others = snapshot.cells.filter((cell) => !cell.extension_id && !store.attached.some((a) => a.cell_id === cell.id))
    .sort((a, b) => Number(["finished", "failed", "killed"].includes(a.state)) - Number(["finished", "failed", "killed"].includes(b.state)) || a.name.localeCompare(b.name));
  const [cell, setCell] = useState("");
  const [fresh, setFresh] = useState<{ tools: ToolsOfAStore; captures: boolean; injects: boolean }>({ tools: "read_and_write", captures: store.can_capture, injects: store.can_inject });
  const set = (cellId: string, part: Record<string, unknown>, done: string) => void change(() => post(path(store, "/attach"), { cell: cellId, ...part }), done);
  return (
    <div className="stack">
      <Panel title="Agents that have this store" aside={<span className="dim">{store.attached.length}</span>}>
        {(snapshot.memory_of_the_demiurge ?? []).some((one) => one.store === store.id) && <div className="pad dim">The Demiurge has this store as its memory. You change that under <button type="button" className="linkish" onClick={() => go("broker", "models")}>Demiurge settings</button>.</div>}
        {store.attached.length === 0 && <Empty title="No agent has this store">Attach it below. You can also attach it when you spawn agents.</Empty>}
        {store.attached.length > 0 && (
          <table className="table compact">
            <thead><tr><th>Agent</th><th>What it can call</th>{store.can_capture && <th>Its work is kept in the store</th>}{store.can_inject && <th>It gets related lines with each message</th>}<th /></tr></thead>
            <tbody>
              {store.attached.map((a) => (
                <tr key={a.cell_id}>
                  <td className="nowrap"><StateMark state={a.state} /> <button type="button" className="linkish mono" onClick={() => go("workcell", a.cell_id)}>{a.cell_name}</button></td>
                  <td><ToolsSelect value={a.tools} notes={notes} onChange={(tools) => set(a.cell_id, { tools }, "Changed")} /></td>
                  {store.can_capture && <td><input type="checkbox" checked={a.captures} aria-label={`keep the work of ${a.cell_name}`} onChange={(e) => set(a.cell_id, { captures: e.target.checked }, e.target.checked ? "Its work is kept from now on" : "Its work is not kept from now on")} /></td>}
                  {store.can_inject && <td><input type="checkbox" checked={a.injects} aria-label={`give related lines to ${a.cell_name}`} onChange={(e) => set(a.cell_id, { injects: e.target.checked }, "Changed")} /></td>}
                  <td className="right"><Button small onClick={() => void change(() => post(path(store, "/detach"), { cell: a.cell_id }), "The store is detached. What it holds stays.")}>Detach</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      <Panel title="Attach to an agent">
        <div className="pad stack">
          <div className="row">
            <select className="input" style={{ minWidth: 240 }} value={cell} onChange={(e) => setCell(e.target.value)}>
              <option value="">Select an agent</option>
              {others.map((one) => <option key={one.id} value={one.id}>{one.name} ({one.state})</option>)}
            </select>
            <ToolsSelect value={fresh.tools} notes={notes} onChange={(tools) => setFresh({ ...fresh, tools })} />
            {store.can_capture && <label className="check"><input type="checkbox" checked={fresh.captures} onChange={(e) => setFresh({ ...fresh, captures: e.target.checked })} />Keep its work in the store</label>}
            {store.can_inject && <label className="check"><input type="checkbox" checked={fresh.injects} onChange={(e) => setFresh({ ...fresh, injects: e.target.checked })} />Give it related lines with each message</label>}
            <span className="grow" />
            <Button kind="primary" disabled={!cell} onClick={() => { const to = cell; setCell(""); set(to, notes ? { tools: fresh.tools } : fresh, "The store is attached"); }}>Attach</Button>
          </div>
          <div className="dim small-text">
            {store.can_capture
              ? "The store keeps the work of an agent from the moment you attach it, not the work before. The agent makes no tool call for that. An agent that runs is told about the change with its next message."
              : "An agent that runs is told about the change with its next message."}
          </div>
        </div>
      </Panel>
    </div>
  );
}

// ---- notes ------------------------------------------------------------------------------------------------------------------

const CHANGE_WORD: Record<string, string> = { added: "added", changed: "changed", removed: "removed" };

function ChangeOfNotes({ change: entry, snapshot, scope, onDone }: { change: MemoryChange; snapshot: Snapshot; scope: string; onDone: () => void }) {
  const [patch, setPatch] = useState<string | null>(null);
  const cell = entry.cell_id ? snapshot.cells.find((c) => c.id === entry.cell_id) : undefined;
  const show = async () => { if (patch !== null) return setPatch(null); const read = await attempt(() => get<{ patch: string }>(`/api/memory/changes/${entry.commit}`)); if (read) setPatch(read.patch); };
  const act = async (work: () => Promise<unknown>, done: string) => { if (await change(work, done)) onDone(); };
  return (
    <div className={`memory-change ${entry.undone_by ? "undone" : ""}`}>
      <div className="row">
        <time className="mono dim nowrap" title={new Date(entry.time).toLocaleString()}>{dayAndClock(entry.time)}</time>
        <span className="nowrap">{cell ? <button type="button" className="linkish mono" onClick={() => go("workcell", cell.id)}>{cell.name}</button> : <span className={entry.by === "the user" ? "" : "mono"}>{entry.by === "the user" ? "you" : entry.by}</span>}</span>
        <span className="grow">{entry.notes.length ? entry.notes.map((note, index) => <span key={note.scope + note.name}>{index ? ", " : ""}{CHANGE_WORD[note.change]} <span className="mono">{note.name}</span></span>) : entry.summary}
          {entry.undoes && <span className="chip">an undo</span>}{entry.undone_by && <span className="chip">undone</span>}</span>
        <button type="button" className="linkish" onClick={() => void show()}>{patch === null ? "what changed" : "fold"}</button>
        {!entry.undone_by && entry.notes.length > 0 && <Button small onClick={() => void act(() => post("/api/memory/undo", { commit: entry.commit }), "That change is undone")} title="Undo this one change. The other changes stay.">Undo</Button>}
        {entry.notes.length > 0 && <Sure small sure="Put the notes back to here" kind="plain" onConfirm={() => void act(() => post("/api/memory/restore", { scope, commit: entry.commit, after: true }), "The notes are as they were immediately after that change")} title="Make these notes what they were immediately after this change. You can undo that too.">Back to here</Sure>}
      </div>
      {patch !== null && <pre className="memory-patch">{patch.split("\n").filter((line) => !/^(diff --git|index |--- |\+\+\+ |new file|deleted file)/.test(line)).join("\n").trim() || "Nothing in the notes changed."}</pre>}
    </div>
  );
}

function useNotes(store: MemoryStore, snapshot: Snapshot): [NotesOfAScope | null, () => void] {
  const scope = store.scope ?? "";
  const [view, setView] = useState<NotesOfAScope | null>(null);
  const [turn, setTurn] = useState(0);
  const head = snapshot.memory.head;
  useEffect(() => {
    let current = true;
    void get<NotesOfAScope>(`/api/memory?scope=${encodeURIComponent(scope)}`).then((read) => { if (current) setView(read); }).catch(() => {});
    return () => { current = false; };
  }, [scope, head, turn]);
  return [view, () => setTurn((n) => n + 1)];
}

function Notes({ store, snapshot }: { store: MemoryStore; snapshot: Snapshot }) {
  const scope = store.scope ?? "";
  const [view, again] = useNotes(store, snapshot);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ scope: string; name: string; text: string } | null>(null);
  const add = async () => { if (await change(() => post("/api/memory/notes", { scope, text: text.trim(), ...(name.trim() ? { name: name.trim() } : {}) }), "The note is written")) { setText(""); setName(""); again(); } };
  const save = async () => { if (editing && await change(() => post("/api/memory/notes", editing), "The note is changed")) { setEditing(null); again(); } };
  const notes = view?.notes.filter((note) => note.scope === scope) ?? [];
  return (
    <div className="stack">
      <Panel title="Notes" aside={view ? <span className="dim">{notes.length}</span> : undefined}>
        {view === null && <div className="pad"><span className="working">Reading the notes</span></div>}
        {view && notes.length === 0 && <Empty title="No notes">An agent that writes these notes keeps one with <span className="mono">sf call memory.write text="…"</span>. You can also write one below.</Empty>}
        {notes.map((note) => {
          const mine = editing && editing.name === note.name ? editing : null;
          return (
            <div key={note.name} className="memory">
              <div className="memory-text">
                {mine ? <textarea className="input" rows={3} value={mine.text} onChange={(e) => setEditing({ ...mine, text: e.target.value })} /> : <p>{note.text}</p>}
                <div className="small-text dim"><span className="mono">{note.name}</span> · last written by {note.written_by === "the user" ? "you" : note.written_by}{note.updated_at && ` · ${ago(note.updated_at)}`}</div>
              </div>
              <div className="memory-actions">
                {mine
                  ? <><Button small kind="primary" disabled={!mine.text.trim()} onClick={() => void save()}>Save</Button><Button small onClick={() => setEditing(null)}>Cancel</Button></>
                  : <><Button small onClick={() => setEditing({ scope: note.scope, name: note.name, text: note.text })}>Edit</Button>
                      <Button small icon="trash" onClick={async () => { if (await change(() => post("/api/memory/notes/remove", { scope: note.scope, name: note.name }), "The note is removed. The history keeps it.")) again(); }} title="Remove the note. It stays in the history, and Undo brings it back." /></>}
              </div>
            </div>
          );
        })}
      </Panel>
      <Panel title="Write a note">
        <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void add(); }}>
          <textarea className="input" rows={2} value={text} placeholder="One fact that is complete in itself: “Run the tests with make check. Do not change vendor/.”" onChange={(e) => setText(e.target.value)} />
          <div className="row">
            <input className="input small mono" style={{ width: 220 }} value={name} placeholder="name (optional)" onChange={(e) => setName(e.target.value)} />
            <span className="grow" />
            <button type="submit" className="button button-primary" disabled={!text.trim()}>Write the note</button>
          </div>
        </form>
      </Panel>
    </div>
  );
}

function HistoryOfNotes({ store, snapshot }: { store: MemoryStore; snapshot: Snapshot }) {
  const [view, again] = useNotes(store, snapshot);
  return (
    <Panel title="History" aside={view ? <span className="dim">{plural(view.history.length, "change", "changes")}, the newest first</span> : undefined}>
      {view === null && <div className="pad"><span className="working">Reading the history</span></div>}
      {view && view.history.length === 0 && <div className="pad dim">Nothing is written.</div>}
      {view?.history.map((entry) => <ChangeOfNotes key={entry.commit} change={entry} snapshot={snapshot} scope={store.scope ?? ""} onDone={again} />)}
    </Panel>
  );
}

// ---- the history of a store that is not notes -------------------------------------------------------------------------------

function ChangeOfStore({ store, change: entry, newest, onDone }: { store: MemoryStore; change: StoreChange; newest: boolean; onDone: () => void }) {
  const [detail, setDetail] = useState<StoreChangeDetail | null>(null);
  const show = async () => { if (detail) return setDetail(null); const read = await attempt(() => get<StoreChangeDetail>(path(store, `/changes/${entry.commit}`))); if (read) setDetail(read); };
  const back = async (after: boolean) => { if (await change(() => post(path(store, "/put-back"), { commit: entry.commit, after }), after ? "The store is as it was immediately after that change" : "The store is as it was before that change")) onDone(); };
  const who = entry.by === "the user" ? "you" : entry.by.replace(/^(workcell|agent) /, "");
  return (
    <div className="memory-change">
      <div className="row">
        <time className="mono dim nowrap" title={new Date(entry.time).toLocaleString()}>{dayAndClock(entry.time)}</time>
        <span className="nowrap">{entry.cell_id ? <button type="button" className="linkish mono" onClick={() => go("workcell", entry.cell_id!)}>{who}</button> : who}</span>
        <span className="grow">{entry.summary}</span>
        <button type="button" className="linkish" onClick={() => void show()}>{detail ? "fold" : "what changed"}</button>
        <Sure small sure="Put the store back" kind="plain" onConfirm={() => void back(false)} title="Make the store what it was before this change. That is a change too, and you can put the store back from it.">To before this</Sure>
        {!newest && <Sure small sure="Put the store back" kind="plain" onConfirm={() => void back(true)} title="Make the store what it was immediately after this change. That is a change too, and you can put the store back from it.">To after this</Sure>}
      </div>
      {detail && (
        <pre className="memory-patch">{[
          detail.settings_changed ? "The settings changed." : "",
          ...detail.files.map((file) => `${file.file}   +${file.added} -${file.removed}`),
          ...detail.tables.map((table) => `${table.table}: ${plural(table.lines_added, "row", "rows")} added, ${table.lines_removed} removed`),
        ].filter(Boolean).join("\n") || "Nothing that the store holds changed."}</pre>
      )}
    </div>
  );
}

function HistoryOfStore({ store, detail, again }: { store: MemoryStore; detail: StoreDetail | null; again: () => void }) {
  return (
    <div className="stack">
      <div className="note">Git keeps each change to this store. To undo a change, put the store back to what it was before the change. To go back to a point in time, put the store back to what it was after a change.
        {store.kind === "associative" && " The work of an agent is kept as one change a short time after the agent stops writing."}</div>
      <Panel title="History" aside={detail ? <span className="dim">{plural(detail.history.length, "change", "changes")}, the newest first</span> : undefined}>
        {!detail && <div className="pad"><span className="working">Reading the history</span></div>}
        {detail && detail.history.length === 0 && <div className="pad dim">Nothing has changed.</div>}
        {detail?.history.map((entry, index) => <ChangeOfStore key={entry.commit} store={store} change={entry} newest={index === 0} onDone={again} />)}
      </Panel>
    </div>
  );
}

// ---- an associative store ---------------------------------------------------------------------------------------------------

/** The engine's own view of the store, on a page of its own inside a frame. */
function Visualizer({ store }: { store: MemoryStore }) {
  return <iframe key={store.id} className="memory-visualizer" title={`What the memory store ${store.name} holds`} src={`/memory-visualizer.html?store=${encodeURIComponent(store.id)}`} />;
}

interface FoundItem { id?: string; kind?: string; score?: number; date?: string; speaker?: string; text?: string; fact?: string | null; outcome?: string | null }

function FoundItems({ result }: { result: unknown }) {
  const items: FoundItem[] | null = result && typeof result === "object" && Array.isArray((result as any).items) ? (result as any).items : null;
  if (!items) return <pre className="memory-patch" style={{ margin: 12 }}>{typeof result === "string" ? result : JSON.stringify(result, null, 2)}</pre>;
  if (items.length === 0) return <div className="pad dim">The store found nothing for that.</div>;
  return (
    <div>
      {items.map((item, index) => (
        <div key={item.id ?? index} className="memory">
          <div className="memory-text">
            <p>{item.text || item.fact || JSON.stringify(item)}</p>
            <div className="small-text dim">
              {[item.date, item.speaker && `said or done by ${item.speaker}`, item.kind === "window" ? "a line" : item.kind, typeof item.score === "number" && `score ${item.score.toFixed(2)}`].filter(Boolean).join(" · ")}
              {item.id && <span className="mono faint"> · {item.id}</span>}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function SearchOfStore({ store, again }: { store: MemoryStore; again: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [found, setFound] = useState<{ asked: string; how: string; result: unknown } | null>(null);
  const [note, setNote] = useState("");
  const ask = async (tool: "recall" | "associate") => {
    const asked = text.trim();
    if (!asked) return;
    setBusy(tool);
    const answer = await attempt(() => post<{ result: unknown }>(path(store, "/tool"), { tool, arguments: tool === "recall" ? { query: asked, limit: 20 } : { cue: asked, limit: 20 } }));
    setBusy("");
    if (answer) setFound({ asked, how: tool === "recall" ? "Lines that relate to" : "What the store connects to", result: answer.result });
  };
  const keep = async () => {
    setBusy("remember");
    const kept = await change(() => post(path(store, "/tool"), { tool: "remember", arguments: { content: note.trim() } }), "The note is in the store");
    setBusy("");
    if (kept) { setNote(""); again(); }
  };
  return (
    <div className="stack">
      <Panel title="Search the store">
        <form className="pad stack" onSubmit={(e) => { e.preventDefault(); void ask("recall"); }}>
          <textarea className="input" rows={2} value={text} placeholder="A question or a topic, in plain words. Time words such as “last week” make the search narrower." onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask("recall"); } }} />
          <div className="row">
            <span className="dim grow small-text">These are the same tools that an agent with this store calls: <span className="mono">memory.recall</span> and <span className="mono">memory.associate</span>.</span>
            <Button disabled={!text.trim() || !!busy} onClick={() => void ask("associate")} title="Start from a phrase and follow the connections of the store. Use it when you have no specific question.">{busy === "associate" ? "Searching" : "Follow connections"}</Button>
            <button type="submit" className="button button-primary" disabled={!text.trim() || !!busy}>{busy === "recall" ? "Searching" : "Find related lines"}</button>
          </div>
        </form>
      </Panel>
      {found && <Panel title={`${found.how} “${found.asked.length > 70 ? found.asked.slice(0, 70) + "…" : found.asked}”`} aside={<button type="button" className="linkish" onClick={() => setFound(null)}>clear</button>}><FoundItems result={found.result} /></Panel>}
      <Panel title="Put a note into the store">
        <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (note.trim() && !busy) void keep(); }}>
          <textarea className="input" rows={2} value={note} placeholder="Text that is complete in itself. The store keeps it word for word and finds it immediately." onChange={(e) => setNote(e.target.value)} />
          <div className="row"><span className="grow" /><button type="submit" className="button" disabled={!note.trim() || !!busy}>{busy === "remember" ? "Writing" : "Put it in the store"}</button></div>
        </form>
      </Panel>
    </div>
  );
}

/** The time of day at which the Demiurge starts a pass by itself, and the switch for it. */
function DailyPass({ store, again }: { store: MemoryStore; again: () => void }) {
  const now = store.consolidates_at ?? "";
  const [at, setAt] = useState(now || "03:00");
  useEffect(() => { if (now) setAt(now); }, [now]);
  const set = (value: string, done: string) => void change(() => post(path(store, "/daily-pass"), { at: value }), done).then(again);
  return (
    <div className="row">
      <label className="row tight"><input type="checkbox" checked={!!now} onChange={(e) => set(e.target.checked ? at : "", e.target.checked ? `A pass starts each day at ${at}` : "No pass starts by itself")} /> The Demiurge starts a pass each day at</label>
      <input type="time" className="mono" value={at} aria-label="the time of the daily pass" onChange={(e) => setAt(e.target.value)} onBlur={() => { if (now && at && at !== now) set(at, `A pass starts each day at ${at}`); }} />
      <span className="dim grow">{now ? "A day with no lines that wait has no pass. The Demiurge must run at that time." : "Start each pass with the button."}</span>
    </div>
  );
}

function Consolidation({ store, detail, again }: { store: MemoryStore; detail: StoreDetail | null; again: () => void }) {
  const status = detail?.status;
  const pass = status?.consolidation, running = !!pass?.running, last = pass?.last;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(again, 4000);
    return () => window.clearInterval(timer);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps
  const progress = pass?.progress ?? {};
  const models = status?.models;
  return (
    <Panel title="Consolidation pass">
      <div className="pad stack">
        <div className="dim">The store finds a line immediately after it gets the line. A consolidation pass reads the lines that wait and makes facts, entities and records of tasks from them.
          It uses the large model of the store{models?.sleep?.model ? <> (<span className="mono">{models.sleep.model}</span>)</> : null} and can take many minutes. Its requests wait in the line behind the work of the agents.</div>
        <DailyPass store={store} again={again} />
        {status && (
          <Facts rows={[
            ["Lines that wait", String(status.waits_for_consolidation)],
            ["State", running ? <span className="working">A pass is running{progress.step ? `: ${progress.step}` : ""}{progress.calls ? ` · ${progress.calls} model calls` : ""}</span> : "No pass is running"],
            ["Last pass", last ? <span>{String(last.status ?? "ended")}{last.ended ? ` · ${ago(new Date(Number(last.ended) * 1000).toISOString())}` : ""}{last.seconds ? ` · ${Math.round(Number(last.seconds))} s` : ""}</span> : <span className="dim">none</span>],
          ]} />
        )}
        {last?.error && <div className="note bad">{String(last.error).slice(0, 400)}</div>}
        <div className="row">
          <span className="grow" />
          <Sure kind="plain" sure="Start the pass" disabled={!status || running || status.waits_for_consolidation === 0} onConfirm={() => void change(() => post(path(store, "/consolidate")), "The consolidation pass started").then(again)}
            title={status?.waits_for_consolidation === 0 ? "No lines wait" : "The Demiurge saves the store in Git before the pass and after it, so you can put the store back."}>Start a consolidation pass</Sure>
        </div>
      </div>
    </Panel>
  );
}

// ---- a folder of markdown files ---------------------------------------------------------------------------------------------

function FilesOfStore({ store, detail, again }: { store: MemoryStore; detail: StoreDetail | null; again: () => void }) {
  const [file, setFile] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [lines, setLines] = useState<{ file: string; line: number; text: string }[] | null>(null);
  const [fresh, setFresh] = useState("");
  const open = async (which: string) => {
    setFile(which); setText(null); setDraft(null);
    const read = await attempt(() => get<{ text: string }>(path(store, `/files/read?file=${encodeURIComponent(which)}`)));
    if (read) setText(read.text);
  };
  const find = async () => {
    if (!search.trim()) return setLines(null);
    const read = await attempt(() => get<{ lines: { file: string; line: number; text: string }[] }>(path(store, `/files/search?text=${encodeURIComponent(search.trim())}`)));
    if (read) setLines(read.lines);
  };
  const save = async () => {
    if (draft === null) return;
    if (await change(() => post(path(store, "/files/write"), { file, text: draft }), "The file is written")) { setText(draft); setDraft(null); again(); }
  };
  const make = async () => {
    const name = fresh.trim().endsWith(".md") ? fresh.trim() : `${fresh.trim()}.md`;
    if (await change(() => post(path(store, "/files/write"), { file: name, text: `# ${name.replace(/\.md$/, "").split("/").pop()}\n` }), "The file is made")) { setFresh(""); again(); void open(name); }
  };
  const files = detail?.files ?? [];
  return (
    <div className="memory-layout">
      <div className="stack">
        <Panel title="Files" aside={detail ? <span className="dim">{files.length}</span> : undefined}>
          {!detail && <div className="pad"><span className="working">Reading the folder</span></div>}
          {detail && files.length === 0 && <div className="pad dim">The folder has no markdown files.</div>}
          {files.map((one) => (
            <button key={one.file} type="button" className={`memory-scope ${file === one.file ? "on" : ""}`} onClick={() => void open(one.file)} title={one.file}>
              <b className="mono">{one.file}</b><span className="dim">{bytes(one.bytes)} · changed {ago(one.changed_at)}</span>
            </button>
          ))}
        </Panel>
        <Panel title="New file">
          <form className="pad row" onSubmit={(e) => { e.preventDefault(); if (fresh.trim()) void make(); }}>
            <input className="input small mono grow" value={fresh} placeholder="Projects/New page.md" onChange={(e) => setFresh(e.target.value)} />
            <button type="submit" className="button small" disabled={!fresh.trim()}>Make it</button>
          </form>
        </Panel>
      </div>
      <div className="stack">
        <Panel title="Search the files">
          <form className="pad row" onSubmit={(e) => { e.preventDefault(); void find(); }}>
            <input className="input grow" value={search} placeholder="Words to find in the files" onChange={(e) => setSearch(e.target.value)} />
            <button type="submit" className="button" disabled={!search.trim()}>Search</button>
            {lines && <button type="button" className="linkish" onClick={() => { setLines(null); setSearch(""); }}>clear</button>}
          </form>
          {lines && lines.length === 0 && <div className="pad dim">No file has those words.</div>}
          {lines && lines.length > 0 && (
            <table className="table compact"><tbody>
              {lines.map((line, index) => (
                <tr key={index} className="pick" onClick={() => void open(line.file)}><td className="mono nowrap">{line.file}:{line.line}</td><td>{line.text}</td></tr>
              ))}
            </tbody></table>
          )}
        </Panel>
        {file && (
          <Panel title={<span className="mono">{file}</span>} aside={draft === null
            ? <Button small disabled={text === null} onClick={() => setDraft(text ?? "")}>Edit</Button>
            : <span className="row tight"><Button small kind="primary" onClick={() => void save()}>Save</Button><Button small onClick={() => setDraft(null)}>Cancel</Button></span>}>
            {text === null && <div className="pad"><span className="working">Reading the file</span></div>}
            {text !== null && draft === null && <pre className="memory-file">{text || "The file is empty."}</pre>}
            {draft !== null && <div className="pad"><textarea className="input mono" rows={22} value={draft} onChange={(e) => setDraft(e.target.value)} /></div>}
          </Panel>
        )}
        {!file && <Panel><Empty title="Select a file">The agents that have this store list, search, read and write these files. Each change that an agent or you make here goes into the history.</Empty></Panel>}
      </div>
    </div>
  );
}

// ---- maintenance ------------------------------------------------------------------------------------------------------------

function Maintenance({ store, detail, again }: { store: MemoryStore; detail: StoreDetail | null; again: () => void }) {
  const [name, setName] = useState(store.name);
  useEffect(() => setName(store.name), [store.name]);
  const notes = store.kind === "notes";
  const models = detail?.status?.models;
  const removes = notes ? "The notes are removed from all agents that read them. The history keeps them."
    : store.kind === "associative" ? "The Demiurge detaches the store from all agents and moves its files to a directory named .removed in the Shellfiend data directory. It deletes nothing."
    : "The Demiurge detaches the store from all agents. The folder and its files stay as they are.";
  return (
    <div className="stack">
      {store.kind === "associative" && <Consolidation store={store} detail={detail} again={again} />}
      <Panel title="About this store">
        <Facts rows={[
          ["Kind", store.kind_name],
          ["Holds", store.holds || "not counted"],
          ...(store.folder ? [["Folder", <span className="mono">{store.folder}</span>] as [string, React.ReactNode]] : []),
          ...(store.scope ? [["Name for agents", <span className="mono">{store.scope}</span>] as [string, React.ReactNode]] : []),
          ...(detail?.status ? [["Size on disk", bytes(detail.status.bytes)] as [string, React.ReactNode]] : []),
          ...(models ? [["Models", <span className="mono">{[models.embed?.model && `${models.embed.model} finds lines`, models.decider?.model && `${models.decider.model} selects lines`, models.sleep?.model && `${models.sleep.model} consolidates`].filter(Boolean).join(" · ")}</span>] as [string, React.ReactNode]] : []),
          ...(store.created_at ? [["Made", `${dayAndClock(store.created_at)}${store.created_by ? ` by ${store.created_by === "user" || store.created_by === "the user" ? "you" : store.created_by}` : ""}`] as [string, React.ReactNode]] : []),
          ["History", notes ? "All notes are in one Git repository in the Shellfiend data directory." : store.kind === "associative" ? "The store is a Git repository in the Shellfiend data directory." : "A Git history in the Shellfiend data directory. Nothing is added to the folder."],
        ]} />
      </Panel>
      {!notes && (
        <Panel title="Name">
          <form className="pad row" onSubmit={(e) => { e.preventDefault(); if (name.trim() && name.trim() !== store.name) void change(() => post(path(store, "/rename"), { name: name.trim() }), "The name is changed"); }}>
            <input className="input grow" value={name} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="button" disabled={!name.trim() || name.trim() === store.name}>Change the name</button>
          </form>
        </Panel>
      )}
      <Panel title="Remove the store">
        <div className="pad row">
          <span className="dim grow">{store.can_be_removed ? removes : "These notes cannot be removed. Each agent on the repository uses them, and the notes of the user are for all agents."}</span>
          {store.can_be_removed && <Sure icon="trash" sure="Remove the store" onConfirm={async () => { if (await change(() => post(path(store, "/remove")), "The store is removed")) go("memory"); }}>Remove</Sure>}
        </div>
      </Panel>
    </div>
  );
}

// ---- one store --------------------------------------------------------------------------------------------------------------

function useDetail(store: MemoryStore): [StoreDetail | null, () => void] {
  const [detail, setDetail] = useState<StoreDetail | null>(null);
  const [turn, setTurn] = useState(0);
  // The list in the snapshot changes when the server says the store changed. Then the details are read again.
  const seen = JSON.stringify([store.name, store.holds, store.attached.length]);
  useEffect(() => {
    if (store.kind === "notes") return;
    let current = true;
    void get<StoreDetail>(path(store)).then((read) => { if (current) setDetail(read); }).catch(() => {});
    return () => { current = false; };
  }, [store.id, seen, turn]); // eslint-disable-line react-hooks/exhaustive-deps
  return [detail, () => setTurn((n) => n + 1)];
}

// ---- the pictures of an associative store -----------------------------------------------------------------------------------

interface PictureOfStore { id: string; file: string; bytes: number; name: string; kept_at: number; session_id: string; description: string | null; described_by: string | null; looks: { at: number; text: string }[] }

/** The pictures that agents looked at, each with what a model said about it. A search of the store finds these words. */
function PicturesOfStore({ store, snapshot }: { store: MemoryStore; snapshot: Snapshot }) {
  const [pictures, setPictures] = useState<PictureOfStore[] | null>(null);
  const [open, setOpen] = useState<PictureOfStore | null>(null);
  useEffect(() => { setPictures(null); void get<{ pictures: PictureOfStore[] }>(path(store, "/view/pictures")).then((answer) => setPictures(answer.pictures), () => setPictures([])); }, [store.id, store.holds]);
  const address = (one: PictureOfStore) => addressWithTheToken(path(store, `/pictures/${one.file}`));
  const by = (one: PictureOfStore) => snapshot.cells.find((cell) => cell.id === one.session_id)?.name ?? "an agent that is gone";
  if (!pictures) return <span className="working">Loading the pictures</span>;
  if (!pictures.length) return <Empty title="No pictures">When an agent that this store records looks at a picture, the store keeps the picture and what the model said about it. A search then finds the picture by those words.</Empty>;
  return (
    <div className="stack">
      <div className="dim">The store keeps each picture that an agent looked at, with what a model said about it. The words are written by a model. They are found by a search, and an agent that recalls them gets the words, not the picture.</div>
      <div className="pictures-of-store">
        {pictures.map((one) => (
          <button key={one.id} type="button" className="picture-of-store" onClick={() => setOpen(one)} title="Show the picture and each look at it">
            <img src={address(one)} alt="" loading="lazy" />
            <b className="mono">{one.name}</b>
            <span className="dim small-text">{by(one)} · {dayAndClock(new Date(one.kept_at * 1000).toISOString())} · {bytes(one.bytes)}</span>
            <span className="picture-says">{one.description ?? "No model described it."}</span>
          </button>
        ))}
      </div>
      {open && (
        <Panel title={open.name} aside={<Button small icon="x" onClick={() => setOpen(null)}>Close</Button>}>
          <div className="pad picture-open">
            <a href={address(open)} target="_blank" rel="noreferrer" title="Open the picture at its full size"><img src={address(open)} alt="" /></a>
            <div className="stack">
              <div className="dim small-text">Looked at by {by(open)}. Described by {open.described_by ?? "no model"}.</div>
              {open.looks.length === 0 && <div>{open.description ?? "No model described it."}</div>}
              {open.looks.map((look, index) => <div key={index} className="picture-look"><time className="dim small-text">{dayAndClock(new Date(look.at * 1000).toISOString())}</time><div>{look.text}</div></div>)}
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
}

const TABS: Record<KindOfStore, [string, string][]> = {
  notes: [["contents", "Notes"], ["workcells", "Agents"], ["history", "History"], ["maintenance", "Maintenance"]],
  associative: [["contents", "Contents"], ["search", "Search"], ["pictures", "Pictures"], ["workcells", "Agents"], ["history", "History"], ["maintenance", "Maintenance"]],
  folder_of_markdown_files: [["contents", "Files"], ["workcells", "Agents"], ["history", "History"], ["maintenance", "Maintenance"]],
};

function OneStore({ store, tab, snapshot }: { store: MemoryStore; tab?: string; snapshot: Snapshot }) {
  const [detail, again] = useDetail(store);
  const tabs = TABS[store.kind];
  const here = tabs.some(([key]) => key === tab) ? tab! : "contents";
  const shown = detail?.store ?? store;
  const frame = store.kind === "associative" && here === "contents";
  return (
    <div className={`view ${frame ? "fill" : ""}`}>
      <div className="view-head">
        <button type="button" className="button button-ghost icon-only" aria-label="All memory stores" title="All memory stores" onClick={() => go("memory")}><Icon name="left" size={15} /></button>
        <h1>{store.name}</h1>
        <span className="sub">{store.kind_name}{shown.holds ? ` · ${shown.holds}` : ""} · {store.attached.length ? `attached to ${plural(store.attached.length, "agent", "agents")}` : "attached to no agent"}</span>
      </div>
      <div className="tabs" style={{ marginBottom: 12 }}>
        {tabs.map(([key, label]) => <button key={key} type="button" className={here === key ? "on" : ""} onClick={() => go("memory", store.id, key)}>{label}{key === "workcells" && <> <span className="count">{store.attached.length}</span></>}</button>)}
      </div>
      {here === "contents" && store.kind === "notes" && <Notes store={store} snapshot={snapshot} />}
      {here === "contents" && store.kind === "associative" && <Visualizer store={store} />}
      {here === "contents" && store.kind === "folder_of_markdown_files" && <FilesOfStore store={store} detail={detail} again={again} />}
      {here === "search" && store.kind === "associative" && <SearchOfStore store={store} again={again} />}
      {here === "pictures" && store.kind === "associative" && <PicturesOfStore store={store} snapshot={snapshot} />}
      {here === "workcells" && <WorkcellsOfStore store={store} snapshot={snapshot} />}
      {here === "history" && (store.kind === "notes" ? <HistoryOfNotes store={store} snapshot={snapshot} /> : <HistoryOfStore store={store} detail={detail} again={again} />)}
      {here === "maintenance" && <Maintenance store={store} detail={detail} again={again} />}
    </div>
  );
}

export function MemoryView({ id, tab }: { id?: string; tab?: string }) {
  const snapshot = useStore((s) => s.snapshot);
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  if (!id) return <ListOfStores snapshot={snapshot} />;
  const store = snapshot.memory_stores.stores.find((one) => one.id === id);
  if (!store) {
    return (
      <div className="view">
        <div className="view-head"><h1>Memory</h1></div>
        <Panel><Empty title="This memory store is not here">It was removed, or the address is wrong. <button type="button" className="linkish" onClick={() => go("memory")}>See all memory stores</button></Empty></Panel>
      </div>
    );
  }
  return <OneStore store={store} tab={tab} snapshot={snapshot} />;
}
