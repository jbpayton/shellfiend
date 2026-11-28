// What was said in a workcell: the conversation between the user, the agent and its commands, read from the control
// plane and then kept up as it happens. The workcell's own view shows all of it; the dock shows the words and leaves the
// commands out.
import { useEffect, useState } from "react";
import { get, type Cell, type TranscriptEntry } from "./api.ts";
import { onLive, useStore } from "./store.ts";

export interface WhatWasSaid {
  loaded: boolean;
  list: TranscriptEntry[];
  /** The command the agent is in the middle of, with its output so far. */
  live: { command: string; output: string } | null;
}

export function useWhatWasSaid(cell: Cell): WhatWasSaid {
  const [log, setLog] = useState<{ loaded: boolean; list: TranscriptEntry[] }>({ loaded: false, list: [] });
  const [live, setLive] = useState<WhatWasSaid["live"]>(null);
  // Without the stream nothing arrives as it happens, so the conversation is read again whenever the workcell has moved on.
  const link = useStore((s) => s.link);
  const movedOn = link === "live" ? "" : `${cell.usage.turns}:${cell.state}`;
  useEffect(() => { setLog({ loaded: false, list: [] }); setLive(null); }, [cell.id]);
  useEffect(() => {
    let current = true;
    get<TranscriptEntry[]>(`/api/cells/${cell.id}/transcript`).then((found) => {
      if (current) setLog((had) => ({ loaded: true, list: [...found, ...had.list.filter((entry) => (entry.n ?? -1) >= found.length)] }));
    }, () => { if (current) setLog((had) => ({ ...had, loaded: true })); });
    return () => { current = false; };
  }, [cell.id, movedOn]);
  useEffect(() => onLive(cell.id, (channel, data) => {
    if (channel === "transcript") {
      setLog((had) => (had.loaded && data.n !== undefined && data.n < had.list.length ? had : { ...had, list: [...had.list, { at: new Date().toISOString(), ...data }] }));
      if (data.role === "tool") setLive(null);
    } else if (channel === "shell.started") setLive({ command: String(data.command ?? ""), output: "" });
    else if (channel === "shell.output") setLive((had) => ({ command: had?.command ?? "", output: ((had?.output ?? "") + String(data.text ?? "")).slice(-16000) }));
  }), [cell.id]);
  return { ...log, live };
}
