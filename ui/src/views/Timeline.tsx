// The timeline: every event the control plane recorded, filtered, live, with each event's details one click away.
// Used whole for the global view and narrowed to one workcell inside the workcell's own view.
import { useEffect, useMemo, useState } from "react";
import { get, type EventRecord } from "../api.ts";
import { onEvent, useStore } from "../store.ts";
import { EVENT_FAMILIES, Empty, EventRow, useStickToBottom } from "../bits.tsx";

const LIMIT = 600;

export function EventBrowser({ cellId, withScope }: { cellId?: string; withScope?: boolean }) {
  const snapshot = useStore((s) => s.snapshot);
  const [family, setFamily] = useState("");
  const [cell, setCell] = useState(cellId ?? "");
  const [machine, setMachine] = useState("");
  const [typed, setTyped] = useState("");
  const [text, setText] = useState("");
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const [follow, setFollow] = useState(true);
  const box = useStickToBottom<HTMLDivElement>(follow ? events : null);

  useEffect(() => { const timer = window.setTimeout(() => setText(typed.trim()), 300); return () => window.clearTimeout(timer); }, [typed]);
  useEffect(() => { setCell(cellId ?? ""); }, [cellId]);
  useEffect(() => {
    let current = true;
    setLoading(true);
    const query = new URLSearchParams({ limit: String(LIMIT) });
    if (cell) query.set("cell", cell);
    if (machine) query.set("machine", machine);
    if (family) query.set("type", family + ".");
    if (text) query.set("search", text);
    get<EventRecord[]>(`/api/events?${query}`).then((found) => { if (current) { setEvents(found); setLoading(false); } }, () => { if (current) setLoading(false); });
    const wanted = text.toLowerCase();
    const stop = onEvent((event) => {
      if (cell && event.cell_id !== cell) return;
      if (machine && event.machine_id !== machine) return;
      if (family && !event.type.startsWith(family + ".")) return;
      if (wanted && !(event.summary + " " + event.type + " " + JSON.stringify(event.details)).toLowerCase().includes(wanted)) return;
      setEvents((had) => (had.length && had[had.length - 1].seq >= event.seq ? had : [...had.slice(-(LIMIT * 2)), event]));
    });
    return () => { current = false; stop(); };
  }, [cell, machine, family, text]);

  const names = useMemo(() => new Map((snapshot?.cells ?? []).map((c) => [c.id, c.name])), [snapshot]);
  const cells = (snapshot?.cells ?? []).filter((c) => !machine || c.machine_id === machine);
  return (
    <div className="timeline">
      <div className="timeline-filters">
        <div className="filter-chips">
          <button type="button" className={family === "" ? "on" : ""} onClick={() => setFamily("")}>All</button>
          {EVENT_FAMILIES.map(([prefix, label]) => <button key={prefix} type="button" className={family === prefix ? "on" : ""} onClick={() => setFamily(family === prefix ? "" : prefix)}>{label}</button>)}
        </div>
        <div className="row">
          {withScope && (
            <>
              <select className="input small" value={cell} onChange={(e) => setCell(e.target.value)} aria-label="workcell">
                <option value="">Every workcell</option>
                {cells.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select className="input small" value={machine} onChange={(e) => { setMachine(e.target.value); setCell(""); }} aria-label="machine">
                <option value="">Every machine</option>
                {(snapshot?.machines ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.state === "running" ? "" : ` (${m.state})`}</option>)}
              </select>
            </>
          )}
          <input className="input small grow" placeholder="Text in the summary or the details: a host, a path, a command" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <label className="check"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />Follow</label>
          <span className="dim mono">{loading ? "…" : `${events.length}${events.length >= LIMIT ? "+" : ""} events`}</span>
        </div>
      </div>
      <div className="timeline-list" ref={box}>
        {!loading && events.length === 0 && <Empty title="No events match">Remove some filters, or wait. New events show here when they occur.</Empty>}
        {events.map((event) => (
          <EventRow key={event.seq} event={event} cellName={withScope ? (event.cell_id ? names.get(event.cell_id) ?? "removed" : "") : undefined}
            open={open === event.seq} onToggle={() => setOpen(open === event.seq ? null : event.seq)} />
        ))}
      </div>
    </div>
  );
}

export function TimelineView() {
  return (
    <div className="view fill">
      <div className="view-head"><h1>Timeline</h1><span className="sub">All events that occurred, in sequence. Click an event to see what the Demiurge recorded with it.</span></div>
      <div className="panel fill"><EventBrowser withScope /></div>
    </div>
  );
}
