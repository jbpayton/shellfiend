// The pieces every view shares: the posture seal, gate and state marks, the capability map, event rows, the diff view.
import { SIGIL_CORE, SIGIL_PATHS } from "./themes.ts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CapabilityMap, MapEntry, Cell, CellState, DecidingAgent, EventRecord, Gate, Leg, Posture, PostureLevel, Snapshot } from "./api.ts";

// ---- words and numbers ------------------------------------------------------------------------------------------------

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}
export function count(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
export function ago(time: string | null | undefined): string {
  if (!time) return "";
  const seconds = Math.max(0, (Date.now() - new Date(time).getTime()) / 1000);
  if (seconds < 50) return `${Math.round(seconds)} s ago`;
  if (seconds < 3000) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}
/** How long until a time that is to come: "in 12 min". */
export function inTime(time: string | null | undefined): string {
  if (!time) return "";
  const seconds = (new Date(time).getTime() - Date.now()) / 1000;
  if (seconds < 50) return seconds < 5 ? "now" : `in ${Math.round(seconds)} s`;
  if (seconds < 3000) return `in ${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `in ${Math.round(seconds / 3600)} h`;
  return `in ${Math.round(seconds / 86400)} d`;
}
export const clock = (time: string): string => new Date(time).toLocaleTimeString([], { hour12: false });
export const dayAndClock = (time: string): string => {
  const date = new Date(time);
  return `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${date.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit" })}`;
};
export const shortPath = (path: string): string => path.replace(/^\/home\/[^/]+/, "~");
export const PROFILE_LABEL: Record<string, string> = {
  none: "No network", localhost_only: "Localhost only", approved_domains: "Approved domains", package_registries_via_proxy: "Package registries",
  public_web_via_proxy: "Public web through proxy", open_egress_guarded: "Open egress, guarded",
};
export const GATE_SAYS: Record<string, string> = {
  free: "The request goes through. The timeline does not record it.", logged: "The request goes through. The timeline records it.", cleared: "The request waits for approval. A deciding agent approves or refuses it, or gives it to you.",
  approval: "The request waits for your decision.", never: "The Demiurge refuses the request.", denied: "This workcell does not have it.",
};
/** Tick once a second or so, for "3 min ago" and elapsed times. */
export function useTick(ms = 5000): void {
  const [, set] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => set((n) => n + 1), ms); return () => window.clearInterval(timer); }, [ms]);
}

// ---- icons: small line drawings, one weight ----------------------------------------------------------------------------

const PATHS: Record<string, string> = {
  play: "M6 4l9 6-9 6z", pause: "M6 4v12M14 4v12", stop: "M5 5h10v10H5z", tell: "M3 4h14v9H9l-4 4v-4H3z",
  flag: "M5 17V3M5 4h9l-2 3 2 3H5", fork: "M6 3v5a4 4 0 004 4 4 4 0 014 4v1M6 8v9M14 3v3", land: "M10 3v10M6 9l4 4 4-4M4 17h12",
  trash: "M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11", mic: "M10 3a2 2 0 012 2v5a2 2 0 01-4 0V5a2 2 0 012-2zM5 10a5 5 0 0010 0M10 15v3",
  terminal: "M3 4h14v12H3zM6 8l3 2-3 2M11 12h3", globe: "M10 3a7 7 0 100 14 7 7 0 000-14zM3 10h14M10 3c-3 3-3 11 0 14M10 3c3 3 3 11 0 14",
  shield: "M10 3l6 2v5c0 4-3 6-6 7-3-1-6-3-6-7V5z", clock: "M10 3a7 7 0 100 14 7 7 0 000-14zM10 6v4l3 2",
  book: "M4 4h5a2 2 0 012 2v10a2 2 0 00-2-2H4zM16 4h-5a2 2 0 00-2 2v10a2 2 0 012-2h5z", key: "M12.5 3a4.5 4.5 0 11-4.2 6.1L3 14.5V17h2.5l1-1v-1.5H8l1.4-1.4",
  server: "M3 4h14v5H3zM3 11h14v5H3zM6 6.5h.5M6 13.5h.5", folder: "M3 5h5l2 2h7v9H3z", grid: "M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z",
  chat: "M3 4h14v9H9l-4 3v-3H3z", map: "M5 5a2 2 0 100 4 2 2 0 000-4zM15 4a2 2 0 100 4 2 2 0 000-4zM10 13a2 2 0 100 4 2 2 0 000-4zM6.7 8l2.3 5.2M13.6 7.6L11 13.2M7 6.6l6 .1",
  store: "M4 6c0-1.7 2.7-3 6-3s6 1.3 6 3-2.7 3-6 3-6-1.3-6-3zM4 6v8c0 1.7 2.7 3 6 3s6-1.3 6-3V6M4 10c0 1.7 2.7 3 6 3s6-1.3 6-3",
  plus: "M10 4v12M4 10h12", x: "M5 5l10 10M15 5L5 15", check: "M4 10l4 4 8-9", warn: "M10 3l8 14H2zM10 8v4M10 14.5v.5",
  right: "M7 4l6 6-6 6", left: "M13 4l-6 6 6 6", down: "M4 7l6 6 6-6", up: "M4 13l6-6 6 6", branch: "M6 3v14M6 13c0-4 8-2 8-7M14 3v3",
  bell: "M5 14V9a5 5 0 0110 0v5l1.5 2h-13zM8.5 17.5a1.5 1.5 0 003 0", refresh: "M16 10a6 6 0 11-2-4.5M16 3v3h-3", compare: "M8 3v14M12 3v14M3 6h5M12 14h5",
  rewind: "M9 5L4 10l5 5M4 10h7a5 5 0 015 5", test: "M8 3v5l-4 8h12l-4-8V3M7 3h6", speaker: "M3 8v4h3l4 3V5L6 8zM13 7a4 4 0 010 6M15 5a7 7 0 010 10",
  clip: "M15.5 9.5l-5.6 5.6a3.2 3.2 0 01-4.5-4.5l6-6a2.1 2.1 0 013 3l-5.9 5.9a1 1 0 01-1.5-1.5l5.2-5.2",
  menu: "M3 5h14M3 10h14M3 15h14", sidebar: "M3 4h14v12H3zM12 4v12", dot: "M10 9a1 1 0 100 2 1 1 0 000-2z", upload: "M10 14V4M6 8l4-4 4 4M4 17h12", lock: "M5 9h10v8H5zM7 9V6a3 3 0 016 0v3",
  "chevron-right": "M8 5l5 5-5 5", "chevron-down": "M5 8l5 5 5-5",
};
export function Icon({ name, size = 14 }: { name: string; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.dot} />
    </svg>
  );
}

// ---- the mark ---------------------------------------------------------------------------------------------------------------

/** Shellfiend's sigil, in the accent colour of the theme. */
export function Sigil({ size = 30 }: { size?: number }) {
  return (
    <svg className="sigil" width={size} height={size} viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {SIGIL_PATHS.map(([d, width]) => <path key={d} d={d} strokeWidth={width} />)}
      <circle {...SIGIL_CORE} fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Whether the screen is as narrow as a tablet held upright or a phone. The frame changes there: see App.tsx. */
export function useNarrow(): boolean {
  const query = "(max-width: 900px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query), changed = () => setNarrow(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  return narrow;
}

// ---- the posture seal ------------------------------------------------------------------------------------------------------
// Three arcs: what private data is inside, what untrusted input reaches it, what ways out it has. An arc is lit when that
// leg is present; the colour is the level the control plane computed. The same mark is used at every size.

type Legs = { private_data: boolean; untrusted_input: boolean; ways_out: boolean };
const LEG_NAMES: [keyof Legs, string][] = [["private_data", "Private data"], ["untrusted_input", "Untrusted input"], ["ways_out", "Ways out"]];
function arc(centre: number, radius: number, middle: number, sweep: number): string {
  const point = (degrees: number) => {
    const radians = (degrees * Math.PI) / 180;
    return `${(centre + radius * Math.cos(radians)).toFixed(2)} ${(centre + radius * Math.sin(radians)).toFixed(2)}`;
  };
  return `M ${point(middle - sweep / 2)} A ${radius} ${radius} 0 0 1 ${point(middle + sweep / 2)}`;
}
export function Seal({ legs, level, size = 28 }: { legs: Legs; level: PostureLevel; size?: number }) {
  const says = `Posture: ${level}. ${LEG_NAMES.map(([key, name]) => `${name}: ${legs[key] ? "present" : "absent"}`).join(". ")}.`;
  return (
    <svg className={`seal seal-${level}`} width={size} height={size} viewBox="0 0 40 40" role="img" aria-label={says}>
      <title>{says}</title>
      {LEG_NAMES.map(([key], index) => (
        <path key={key} className={legs[key] ? "seal-lit" : "seal-unlit"} d={arc(20, 15, -90 + index * 120, 98)} fill="none" strokeWidth={legs[key] ? 6 : 2.5} />
      ))}
      <circle cx="20" cy="20" r="3.2" className="seal-core" />
    </svg>
  );
}
export const legsOf = (posture: Posture): Legs => ({ private_data: posture.private_data.present, untrusted_input: posture.untrusted_input.present, ways_out: posture.ways_out.present });
export const legsOfCell = (cell: Cell): Legs => cell.posture_legs ?? { private_data: false, untrusted_input: false, ways_out: false };
export function Level({ level }: { level: PostureLevel }) {
  return <span className={`level level-${level}`}>{level}</span>;
}
const LEVEL_SAYS: Record<PostureLevel, string> = {
  contained: "Nothing can leave the workcell without your decision.", bounded: "Some data can leave, in limits that you can see.", exposed: "Private data, untrusted input and an open way out are together.",
};
/** The seal at full size with its three legs spelled out. Used before a spawn and in a workcell's boundary view. */
export function PostureBlock({ posture }: { posture: Posture }) {
  const legs: [string, Leg, string][] = [
    ["Private data inside", posture.private_data, "Nothing private is inside."],
    ["Untrusted input that reaches it", posture.untrusted_input, "It reads nothing that it did not get from you."],
    ["Ways out", posture.ways_out, "Nothing leaves the machine."],
  ];
  return (
    <div className={`posture posture-${posture.level}`}>
      <div className="posture-head">
        <Seal legs={legsOf(posture)} level={posture.level} size={76} />
        <div>
          <div className="eyebrow">Posture</div>
          <div className="posture-level"><Level level={posture.level} /> <span className="dim">{LEVEL_SAYS[posture.level]}</span></div>
          <p className="posture-statement">{posture.statement}</p>
        </div>
      </div>
      <div className="posture-legs">
        {legs.map(([name, leg, absent]) => (
          <div key={name} className={`posture-leg ${leg.present ? "present" : "absent"}`}>
            <div className="posture-leg-name"><span className="pip" />{name}</div>
            {leg.present ? <ul>{leg.what.map((item) => <li key={item}>{item}</li>)}</ul> : <div className="dim">{absent}</div>}
            {leg === posture.untrusted_input && posture.read_untrusted_data && <div className="small-text" style={{ marginTop: 6 }}><b>It read untrusted data</b> from {posture.read_untrusted_data.from.join(", ")}. {posture.read_untrusted_data.sends_need_approval ? "Each request that sends data off this computer now needs approval." : "This changes no gate: you turned that off."}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- marks ------------------------------------------------------------------------------------------------------------------

export function GateChip({ gate }: { gate: Gate | string }) {
  return <span className={`gate gate-${gate}`} title={GATE_SAYS[gate] ?? ""}>{gate}</span>;
}
const STATE_WORD: Record<CellState, string> = { created: "created", running: "running", paused: "paused", waiting: "waiting", finished: "finished", failed: "failed", killed: "stopped" };
/** A persistent agent whose work is done is not finished: it rests until the next signal. */
export const rests = (cell: Pick<Cell, "stays" | "state">): boolean => !!cell.stays && cell.state === "finished";
export function StateMark({ state, stays }: { state: CellState; /** The agent is a persistent agent. */ stays?: boolean }) {
  return <span className={`state state-${state}`}><i />{stays && state === "finished" ? "rests" : STATE_WORD[state]}</span>;
}
export function Profile({ profile }: { profile: string }) {
  const width = ["none", "localhost_only"].includes(profile) ? "closed" : ["approved_domains", "package_registries_via_proxy"].includes(profile) ? "narrow" : profile === "open_egress_guarded" ? "wide" : "open";
  return <span className={`profile profile-${width}`}><Icon name="globe" size={12} />{PROFILE_LABEL[profile] ?? profile}</span>;
}
export function Credentials({ names }: { names: string[] }) {
  return names.length
    ? <span className="creds has"><Icon name="key" size={12} />{names.join(", ")}</span>
    : <span className="creds none"><Icon name="key" size={12} />no credentials</span>;
}

export type ColumnOfThree = "allowed" | "gated" | "denied";
/**
 * One entry in the three columns. With `more`, you can move it: you drag it to a different column, or you select it and
 * use what `more` shows. Entries with the same `group` in one column are one block that opens. You can move the block.
 */
export interface EntryInThreeColumns { key: string; label: string; group?: string; chip?: ReactNode; detail?: string; note?: string; more?: (move: (to: ColumnOfThree) => void) => ReactNode }
const THREE_COLUMNS: ColumnOfThree[] = ["allowed", "gated", "denied"];
const COLUMN_TITLE: Record<ColumnOfThree, string> = { allowed: "Allowed", gated: "Gated", denied: "Denied" };
/** A column with more entries than this starts with its groups closed. */
const ENTRIES_BEFORE_A_COLUMN_IS_LONG = 12;

/**
 * Three columns: what occurs with no question, what stops for a decision first, and what cannot occur. An entry that
 * you can change moves to a different column when you drop it there. It opens when you select it, and shows its
 * other settings and a button for each column, for a screen that you touch. Entries of one group are one block. In a
 * long column the blocks start closed, and an entry that is not open shows two lines of its text.
 */
export function ThreeColumns({ entries, says, compact = false, onMove, onMoveSeveral }: {
  entries: Record<ColumnOfThree, EntryInThreeColumns[]>; says: Record<ColumnOfThree, string>; compact?: boolean; onMove?: (entry: EntryInThreeColumns, to: ColumnOfThree) => void;
  /** For a group that moves. Without it, each entry of the group moves with `onMove`. */
  onMoveSeveral?: (entries: EntryInThreeColumns[], to: ColumnOfThree) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [groupsSet, setGroupsSet] = useState<Record<string, boolean>>({});
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<ColumnOfThree | null>(null);
  const all = THREE_COLUMNS.flatMap((column) => entries[column].map((entry) => ({ entry, column })));
  const canMove = (entry: EntryInThreeColumns) => !!entry.more && !!onMove;
  const groupKey = (column: ColumnOfThree, group: string) => `${column}\n${group}`;
  const moveSeveral = (moved: EntryInThreeColumns[], to: ColumnOfThree) => { if (!moved.length) return; if (onMoveSeveral) onMoveSeveral(moved, to); else for (const entry of moved) onMove?.(entry, to); };
  const drop = (to: ColumnOfThree) => {
    const was = dragged;
    setDragged(null); setOver(null);
    if (!was) return;
    if (was.startsWith("group\n")) {
      const [, from, group] = was.split("\n");
      if (from !== to) moveSeveral(entries[from as ColumnOfThree].filter((entry) => entry.group === group && canMove(entry)), to);
      return;
    }
    const found = all.find((one) => one.entry.key === was);
    if (found && found.column !== to) onMove?.(found.entry, to);
  };
  const one = (entry: EntryInThreeColumns, column: ColumnOfThree, inGroup = false) => {
    const movable = canMove(entry), isOpen = open === entry.key, toggle = () => setOpen(isOpen ? null : entry.key);
    return (
      <div key={entry.key} className={`capmap-entry ${movable ? "movable" : ""} ${isOpen ? "open" : ""} ${inGroup ? "in-group" : ""}`} title={compact ? entry.detail : movable ? "Drag it to a different column, or select it to see its settings" : "Select it to see all its text"}
        draggable={movable} onDragStart={(e) => { e.stopPropagation(); e.dataTransfer.setData("text/plain", entry.label); e.dataTransfer.effectAllowed = "move"; setDragged(entry.key); }} onDragEnd={() => { setDragged(null); setOver(null); }}>
        <div className="capmap-line" role="button" tabIndex={0} aria-expanded={isOpen} onClick={toggle} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}>
          {movable && <i className="capmap-grip" aria-hidden="true" />}
          <span className={/^[a-z_]+\.[a-z_.-]+$/.test(entry.label) ? "mono" : ""}>{entry.label}</span>{entry.chip}
        </div>
        {!compact && entry.detail && <div className="capmap-detail">{entry.detail}</div>}
        {!compact && entry.note && <div className="capmap-decider">{entry.note}</div>}
        {isOpen && movable && (
          <div className="capmap-more">
            {entry.more!((to) => { if (to !== column) onMove!(entry, to); })}
            <div className="capmap-move"><span className="dim">Move to:</span>
              {THREE_COLUMNS.map((to) => <button key={to} type="button" className={`button small ${to === column ? "on" : ""}`} disabled={to === column} onClick={() => onMove!(entry, to)}>{COLUMN_TITLE[to]}</button>)}
            </div>
          </div>
        )}
      </div>
    );
  };
  return (
    <div className={`capmap ${compact ? "compact" : ""} ${dragged ? "dragging" : ""}`}>
      {THREE_COLUMNS.map((column) => {
        const inColumn = entries[column], long = inColumn.length > ENTRIES_BEFORE_A_COLUMN_IS_LONG;
        // A group with one entry is shown as the entry. The blocks are in the sequence of their first entries.
        const size = new Map<string, number>();
        for (const entry of inColumn) if (entry.group) size.set(entry.group, (size.get(entry.group) ?? 0) + 1);
        const blocks: ({ entry: EntryInThreeColumns } | { group: string; members: EntryInThreeColumns[] })[] = [];
        for (const entry of inColumn) {
          if (!entry.group || size.get(entry.group) === 1) { blocks.push({ entry }); continue; }
          const there = blocks.find((block) => "group" in block && block.group === entry.group) as { members: EntryInThreeColumns[] } | undefined;
          if (there) there.members.push(entry); else blocks.push({ group: entry.group, members: [entry] });
        }
        return (
          <div key={column} className={`capmap-column capmap-${column} ${long ? "long" : ""} ${over === column && dragged ? "over" : ""}`}
            onDragOver={(e) => { if (dragged) { e.preventDefault(); setOver(column); } }} onDragLeave={() => setOver((now) => (now === column ? null : now))} onDrop={(e) => { e.preventDefault(); drop(column); }}>
            <div className="capmap-title"><span>{COLUMN_TITLE[column]}</span><b>{inColumn.length}</b><em>{says[column]}</em></div>
            {inColumn.length === 0 && <div className="capmap-empty">Nothing</div>}
            {blocks.map((block) => {
              if ("entry" in block) return one(block.entry, column);
              const key = groupKey(column, block.group), isOpen = groupsSet[key] ?? !long, toMove = block.members.filter(canMove);
              const toggle = () => setGroupsSet((now) => ({ ...now, [key]: !isOpen }));
              return (
                <div key={key} className={`capmap-group ${isOpen ? "open" : ""}`}>
                  <div className={`capmap-group-head ${toMove.length ? "movable" : ""}`} role="button" tabIndex={0} aria-expanded={isOpen} title={toMove.length ? "Drag it to a different column to move all that is in it, or select it to see what is in it" : "Select it to see what is in it"}
                    draggable={toMove.length > 0} onDragStart={(e) => { e.dataTransfer.setData("text/plain", block.group); e.dataTransfer.effectAllowed = "move"; setDragged(`group\n${key}`); }} onDragEnd={() => { setDragged(null); setOver(null); }}
                    onClick={toggle} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}>
                    {toMove.length > 0 && <i className="capmap-grip" aria-hidden="true" />}
                    <span>{block.group}</span><b>{block.members.length}</b><Icon name={isOpen ? "chevron-down" : "chevron-right"} size={12} />
                  </div>
                  {!isOpen && !compact && <div className="capmap-detail capmap-in-it">{block.members.map((entry) => entry.label).join(", ")}</div>}
                  {isOpen && toMove.length > 1 && (
                    <div className="capmap-move capmap-move-all"><span className="dim">Move all {toMove.length} to:</span>
                      {THREE_COLUMNS.filter((to) => to !== column).map((to) => <button key={to} type="button" className="button small" onClick={() => moveSeveral(toMove, to)}>{COLUMN_TITLE[to]}</button>)}
                    </div>
                  )}
                  {isOpen && block.members.map((entry) => one(entry, column, true))}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

const SAYS_FOR_AN_AGENT: Record<ColumnOfThree, string> = { allowed: "Occurs without a decision", gated: "Stops at a gate first", denied: "Cannot occur" };
/** The gate that an entry gets when you drop it in a column. The other gates are in the entry, when it is open. */
const gateOfColumn = (entry: MapEntry, to: ColumnOfThree): string => to === "allowed" ? "logged" : to === "gated" ? "approval" : entry.change?.signal === "set_capability_gate" ? "denied" : "never";

/** The names of the groups for capabilities, by the first part of the name of the capability. A first part that is not here is its own name. */
const GROUP_OF_A_FIRST_PART: Record<string, string> = {
  memory: "Memory", time_signal: "Time signals", user: "Talk to you", repository: "Repositories", workcell: "Other agents", work: "Work list", channel: "Channels",
  github: "GitHub", extension: "Extensions and skills", skill: "Extensions and skills", status: "Reports to you", browser: "Reports to you", application: "Reports to you", steps: "Its own record", picture: "Pictures", workspace: "Its files",
};
const GROUP_OF_A_SOURCE: Record<string, string> = {
  machine: "The machine", workspace: "Its files", "network profile": "Network", "machine network": "Network", credential: "Credentials", memory: "Memory", "workcells of its own": "Other agents",
};
/** The group of an entry: the subject that it is about. */
function groupOf(entry: MapEntry): string {
  if (entry.source !== "capability") return GROUP_OF_A_SOURCE[entry.source] ?? entry.source;
  const parts = entry.label.split(".");
  if (parts[0] === "mcp") return parts.length > 2 ? `Tools of ${parts[1]}` : "Tools of MCP servers";
  return GROUP_OF_A_FIRST_PART[parts[0]] ?? parts[0].replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase());
}

/**
 * What a workcell can do, in three columns. With `onSetSeveral`, you can change each entry that has a gate of its own:
 * it gets each entry that changes and its new gate. A group that moves is many changes together.
 */
export function CapabilityColumns({ map, compact = false, onSetSeveral, levels = [] }: {
  map: CapabilityMap; compact?: boolean; onSetSeveral?: (changes: { entry: MapEntry; gate: string }[]) => void; levels?: string[];
}) {
  const byKey = new Map<string, MapEntry>();
  const shown = (entry: MapEntry): EntryInThreeColumns => {
    const key = entry.label + entry.source, change = entry.change;
    byKey.set(key, entry);
    return {
      key, label: entry.label, group: groupOf(entry), chip: <GateChip gate={entry.gate} />, detail: entry.detail,
      note: entry.decided_by || entry.rule_set ? `${entry.decided_by ? `decided by ${entry.decided_by}` : ""}${entry.decided_by && entry.rule_set ? " · " : ""}${entry.rule_set ?? ""}` : undefined,
      more: onSetSeveral && change ? () => (
        <label className="capmap-gate"><span className="dim">Its gate:</span>
          <select className={`input small gate-select gate-${change.set}`} value={change.set} onChange={(e) => onSetSeveral([{ entry, gate: e.target.value }])}>
            {levels.map((level) => <option key={level} value={level}>{level}: {GATE_SAYS[level]}</option>)}
            {change.signal === "set_capability_gate" && <option value="denied">denied: {GATE_SAYS.denied}</option>}
          </select>
          {change.signal === "set_network_gate" && <span className="dim small-text">This gate is for each agent on this machine.</span>}
        </label>
      ) : undefined,
    };
  };
  const entries = { allowed: map.allowed.map(shown), gated: map.gated.map(shown), denied: map.denied.map(shown) };
  const changesOf = (moved: EntryInThreeColumns[], to: ColumnOfThree) => moved.flatMap((one) => { const entry = byKey.get(one.key); return entry ? [{ entry, gate: gateOfColumn(entry, to) }] : []; });
  return <ThreeColumns entries={entries} says={SAYS_FOR_AN_AGENT} compact={compact}
    onMove={onSetSeveral ? (moved, to) => onSetSeveral(changesOf([moved], to)) : undefined} onMoveSeveral={onSetSeveral ? (moved, to) => onSetSeveral(changesOf(moved, to)) : undefined} />;
}

// ---- controls ---------------------------------------------------------------------------------------------------------------

export function Button({ icon, children, onClick, kind = "plain", disabled, title, small }: {
  icon?: string; children?: ReactNode; onClick?: () => void; kind?: "plain" | "primary" | "danger" | "ghost" | "warn"; disabled?: boolean; title?: string; small?: boolean;
}) {
  return (
    <button type="button" className={`button button-${kind} ${small ? "small" : ""} ${children ? "" : "icon-only"}`} onClick={onClick} disabled={disabled} title={title}>
      {icon && <Icon name={icon} size={small ? 12 : 14} />}{children}
    </button>
  );
}
/** A button for something that cannot be taken back: the first press arms it, the second does it. */
export function Sure({ icon, children, sure, onConfirm, kind = "danger", small, disabled, title }: {
  icon?: string; children?: ReactNode; sure: string; onConfirm: () => void; kind?: "danger" | "plain" | "warn" | "primary"; small?: boolean; disabled?: boolean; title?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const timer = window.setTimeout(() => setArmed(false), 3500); return () => window.clearTimeout(timer); }, [armed]);
  return armed
    ? <button type="button" className={`button button-${kind} armed ${small ? "small" : ""}`} onClick={() => { setArmed(false); onConfirm(); }}>{sure}</button>
    : <Button icon={icon} kind={kind === "danger" ? "plain" : kind} small={small} disabled={disabled} title={title} onClick={() => setArmed(true)}>{children}</Button>;
}
export function Field({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`field ${wide ? "wide" : ""}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}
/** A list of short values typed one at a time: domains, hosts. */
export function Tags({ values, onChange, placeholder }: { values: string[]; onChange: (values: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const fresh = draft.split(/[\s,]+/).map((value) => value.trim().toLowerCase()).filter(Boolean);
    if (fresh.length) onChange([...new Set([...values, ...fresh])]);
    setDraft("");
  };
  return (
    <div className="tags">
      {values.map((value) => <span key={value} className="tag mono">{value}<button type="button" onClick={() => onChange(values.filter((v) => v !== value))} aria-label={`remove ${value}`}>×</button></span>)}
      <input value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onBlur={add}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } else if (e.key === "Backspace" && !draft && values.length) onChange(values.slice(0, -1)); }} />
    </div>
  );
}
export function Panel({ title, aside, children, className = "" }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      {(title || aside) && <header className="panel-head"><h3>{title}</h3><div className="panel-aside">{aside}</div></header>}
      {children}
    </section>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><div className="empty-title">{title}</div>{children && <div className="empty-body">{children}</div>}</div>;
}
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="facts">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}

// ---- events -----------------------------------------------------------------------------------------------------------------

export const EVENT_FAMILIES: [string, string][] = [
  ["cell", "Agent"], ["agent", "Message"], ["shell", "Shell"], ["network", "Network"], ["boundary", "Boundary"], ["capability", "Capability"], ["credential", "Credential"],
  ["signal", "Signal"], ["snapshot", "Checkpoint"], ["test", "Tests"], ["workspace", "Workspace"], ["browser", "Browser"], ["extension", "Extension"], ["machine", "Machine"],
  ["approval", "Approval"], ["clearance", "Clearance"], ["terminal", "Terminal"], ["attention", "Needs you"],
];
export function eventTone(event: EventRecord): string {
  const type = event.type;
  if (/denied|failed|rejected|rebinding|lost|killed/.test(type)) return "bad";
  if (type === "test.result") return event.details.code === 0 ? "good" : "bad";
  if (type === "attention.raised") return event.details.urgency === "when_you_can" ? "plain" : "warn";
  if (/^signal\./.test(type)) return event.details.loosens ? "warn" : "signal";
  if (/^capability\.request/.test(type) && ["approval", "cleared"].includes(event.details.gate)) return "warn";
  if (/^(cell\.finished|workspace\.landed|extension\.installed)/.test(type)) return "good";
  if (/^(network|browser)\./.test(type)) return "net";
  if (/^(credential|extension|capability)\./.test(type)) return "cap";
  if (/^(shell|terminal)\./.test(type)) return "shell";
  return "plain";
}
export function EventRow({ event, cellName, open, onToggle, dense }: { event: EventRecord; cellName?: string; open?: boolean; onToggle?: () => void; dense?: boolean }) {
  return (
    <div className={`event tone-${eventTone(event)} ${open ? "open" : ""} ${dense ? "dense" : ""}`}>
      <button type="button" className={`event-line ${cellName !== undefined ? "with-cell" : ""}`} onClick={onToggle} disabled={!onToggle}>
        <time>{clock(event.time)}</time>
        <span className="event-type">{event.type}</span>
        {cellName !== undefined && <span className="event-cell">{cellName}</span>}
        <span className="event-summary">{event.summary}</span>
      </button>
      {open && <EventDetails event={event} />}
    </div>
  );
}
export function EventDetails({ event }: { event: EventRecord }) {
  const entries = Object.entries(event.details);
  return (
    <div className="event-details">
      <div className="event-full">{event.summary}</div>
      <dl>
        <div><dt>when</dt><dd>{new Date(event.time).toLocaleString()} · event {event.seq}</dd></div>
        {entries.map(([key, value]) => (
          <div key={key}><dt>{key}</dt><dd>{typeof value === "string" ? <pre>{value}</pre> : <pre>{JSON.stringify(value, null, 2)}</pre>}</dd></div>
        ))}
        {entries.length === 0 && <div><dt>details</dt><dd className="dim">none recorded</dd></div>}
      </dl>
    </div>
  );
}

// ---- diffs ------------------------------------------------------------------------------------------------------------------

interface DiffLine { kind: "add" | "del" | "same" | "hunk" | "meta"; text: string; before?: number; after?: number }
interface DiffFile { path: string; lines: DiffLine[]; added: number; removed: number }
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let before = 0, after = 0, inHunk = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const path = / b\/(.+)$/.exec(line)?.[1] ?? line.slice(11);
      file = { path, lines: [], added: 0, removed: 0 };
      files.push(file);
      inHunk = false;
    } else if (!file) {
      continue;
    } else if (line.startsWith("@@")) {
      const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      before = at ? Number(at[1]) : 0; after = at ? Number(at[2]) : 0; inHunk = true;
      file.lines.push({ kind: "hunk", text: line });
    } else if (!inHunk) {
      if (/^(new file|deleted file|rename|similarity|Binary|old mode|new mode)/.test(line)) file.lines.push({ kind: "meta", text: line });
    } else if (line.startsWith("+")) { file.lines.push({ kind: "add", text: line.slice(1), after: after++ }); file.added++; }
    else if (line.startsWith("-")) { file.lines.push({ kind: "del", text: line.slice(1), before: before++ }); file.removed++; }
    else if (line.startsWith("\\")) file.lines.push({ kind: "meta", text: line });
    else file.lines.push({ kind: "same", text: line.slice(1), before: before++, after: after++ });
  }
  return files;
}
export function DiffView({ diff, truncated }: { diff: string; truncated?: boolean }) {
  const files = useMemo(() => parseDiff(diff), [diff]);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  if (!files.length) return <Empty title="No changes">The workspace is the same as the commit that this workcell started from.</Empty>;
  return (
    <div className="diff">
      {files.map((file) => (
        <div key={file.path} className="diff-file">
          <button type="button" className="diff-file-head" onClick={() => setClosed({ ...closed, [file.path]: !closed[file.path] })}>
            <Icon name={closed[file.path] ? "right" : "down"} size={12} />
            <span className="mono">{file.path}</span>
            <span className="plus">+{file.added}</span><span className="minus">−{file.removed}</span>
          </button>
          {!closed[file.path] && (
            <div className="diff-lines">
              {file.lines.map((line, index) => (
                <div key={index} className={`diff-line diff-${line.kind}`}>
                  <span className="diff-number">{line.before ?? ""}</span><span className="diff-number">{line.after ?? ""}</span>
                  <span className="diff-sign">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
                  <code>{line.text || " "}</code>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      {truncated && <div className="note warn">The diff is too large to show in full. Open the terminal to see the remaining lines.</div>}
    </div>
  );
}
export function DiffStat({ files }: { files: { added: number; removed: number }[] }) {
  if (!files.length) return <span className="dim">no changes</span>;
  const added = files.reduce((sum, file) => sum + file.added, 0), removed = files.reduce((sum, file) => sum + file.removed, 0);
  return <span className="diffstat">{files.length} file{files.length === 1 ? "" : "s"} <span className="plus">+{added}</span> <span className="minus">−{removed}</span></span>;
}

/** Keep a scrolling box at its bottom while new content arrives, unless the user has scrolled up to read. */
export function useStickToBottom<T extends HTMLElement>(watch: unknown) {
  const box = useRef<T>(null);
  const stuck = useRef(true);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onScroll = () => { stuck.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60; };
    element.addEventListener("scroll", onScroll);
    return () => element.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => { const element = box.current; if (element && stuck.current) element.scrollTop = element.scrollHeight; }, [watch]);
  return box;
}

// ---- who decides ------------------------------------------------------------------------------------------------------------

const WHO_SAYS: Record<string, string> = { me: "I decide", nobody: "Nobody. The request goes through and is logged." };
/** Who decides, as a short phrase: you, nobody, or a deciding agent by its name. */
export const whoSays = (who: string, agents: DecidingAgent[]): string => WHO_SAYS[who] ?? `${agents.find((agent) => agent.id === who)?.name ?? who} decides`;

/** One select for "who decides": you, nobody, or one of the deciding agents. `usual` adds the choice of taking the rule away. */
export function WhoSelect({ value, agents, onChange, usual }: { value: string; agents: DecidingAgent[]; onChange: (who: string) => void; usual?: string }) {
  return (
    <select className="input small" style={{ width: "auto" }} value={value} onChange={(e) => onChange(e.target.value)}>
      {usual && <option value="default">{usual}</option>}
      <option value="me">{WHO_SAYS.me}</option>
      {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} decides</option>)}
      <option value="nobody">{WHO_SAYS.nobody}</option>
    </select>
  );
}

/** What a rule can be about, as the choices of a select: everything, the web, a capability, a credential. */
export function aboutChoices(snapshot: Snapshot): [string, string][] {
  return [
    ["everything", "Every request that needs approval"], ["web", "Everything that a workcell sends to or opens on the web"],
    ...snapshot.capabilities.map((c): [string, string] => [c.name, `The capability ${c.name}`]),
    ...snapshot.credentials.map((c): [string, string] => [c.name, `Each use of the credential ${c.name}`]),
  ];
}

/** A memory scope as a person would call it. */
export const scopeName = (scope: string): string => scope === "user" ? "your own notes" : scope.startsWith("repo:") ? `notes of ${scope.slice(5).split("/").pop()}` : `the “${scope}” notes`;
