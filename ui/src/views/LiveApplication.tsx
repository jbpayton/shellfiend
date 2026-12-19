// The live view of the applications of one workcell. The wall shows pictures. This shows the display itself while the
// user watches, through noVNC. The user starts as one who watches, and can take the controls: the mouse and the
// keyboard of the display. While the user has them, those of the agent wait. The display runs inside the machine.
import { useEffect, useRef, useState } from "react";
import type RFB from "@novnc/novnc";
import type { ApplicationFrame } from "../api.ts";
import { get, post, socketUrl } from "../api.ts";
import { attempt, go, say, useStore } from "../store.ts";
import { Button, Icon, Seal, StateMark, Sure, legsOfCell } from "../bits.tsx";

export function LiveApplication({ cellId, alone, onClose }: { cellId: string; /** In a window of its own, with no cockpit around it. */ alone?: boolean; onClose: () => void }) {
  const cell = useStore((s) => s.snapshot?.cells.find((one) => one.id === cellId));
  const asked = useStore((s) => s.snapshot?.questions?.find((one) => one.cell_id === cellId && one.for_the_display));
  const holder = useRef<HTMLDivElement>(null);
  const display = useRef<RFB | null>(null);
  const [link, setLink] = useState<"connecting" | "open" | "closed">("connecting");
  const [why, setWhy] = useState("");
  const [attemptNumber, setAttemptNumber] = useState(0);
  const [names, setNames] = useState<{ all: string[]; front: string }>({ all: [], front: "" });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const mine = cell?.application?.controls === "user", isPrivate = mine && !!cell?.application?.private;
  const running = !!cell?.application;

  useEffect(() => {
    if (!holder.current || !running) return;
    setLink("connecting");
    let left = false;
    // noVNC is loaded when the user opens a live view, not with the cockpit.
    void import("@novnc/novnc").then(({ default: Display }) => {
      if (left || !holder.current) return;
      const rfb = new Display(holder.current, socketUrl(`/api/cells/${cellId}/application/live`));
      rfb.scaleViewport = true; rfb.viewOnly = true; rfb.focusOnClick = true; rfb.background = "#000";
      rfb.addEventListener("connect", () => setLink("open"));
      rfb.addEventListener("disconnect", () => { setLink("closed"); setWhy("The connection to the display stopped."); });
      display.current = rfb;
    });
    return () => { left = true; display.current?.disconnect(); display.current = null; };
  }, [cellId, running, attemptNumber]);
  // One connection for the two modes. The page sends the mouse and the keys only while the user has the controls.
  useEffect(() => { if (display.current) { display.current.viewOnly = !mine; if (mine) display.current.focus(); } }, [mine, link]);

  const readNames = () => void get<ApplicationFrame>(`/api/cells/${cellId}/application`).then((frame) => setNames({ all: frame.applications ?? [], front: frame.in_front ?? "" })).catch(() => {});
  useEffect(readNames, [cellId, cell?.application?.command, cell?.application?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const controls = async (body: { who: "user" | "agent"; private?: boolean; note?: string }, said: string) => {
    setBusy(true);
    if (await attempt(() => post(`/api/cells/${cellId}/application/controls`, body), said) && body.who === "agent") setNote("");
    setBusy(false);
  };
  const command = async (name: string, args: unknown[] = []) => {
    try { await post(`/api/cells/${cellId}/application`, { command: name, args }); } catch (error) { setWhy(say(error)); }
    if (name === "close") onClose(); else readNames();
  };
  const inAWindow = () => { window.open(`${window.location.pathname}#/application/${cellId}`, `shellfiend-application-${cellId}`, "popup,width=1320,height=930"); onClose(); };

  if (!cell) return <div className="live"><div className="live-none">There is no such agent.</div></div>;
  return (
    <div className={`live ${mine ? "mine" : ""} ${alone ? "alone" : ""}`}>
      <div className="live-head">
        <Seal legs={legsOfCell(cell)} level={cell.posture_level} size={22} />
        <button type="button" className="card-name linklike" onClick={() => { if (!alone) go("workcell", cell.id); }} title={alone ? undefined : "Open the page of this agent"}>{cell.name}</button>
        <StateMark state={cell.state} stays={cell.stays} />
        {names.all.length > 1 && <div className="segmented" title={mine ? "The applications that this agent runs. Push a name to bring that application to the front." : "The applications that this agent runs. The bright one is in front. To change that, take the controls."}>
          {names.all.map((name) => <button type="button" key={name} disabled={!mine} className={name === names.front ? "on" : ""} onClick={() => void command("switch", [name])}>{name}</button>)}
        </div>}
        <span className="mono dim live-command" title={cell.application?.command}>{cell.application?.command}</span>
        <span className="grow" />
        {running && <Sure small sure="Close them" onConfirm={() => void command("close")} title="Close the applications of this agent, and its display">Close the applications</Sure>}
        {!alone && running && <Button small onClick={inAWindow} title="Open this live view in a window of its own. You can put the window on a different monitor.">Open in a window</Button>}
        <Button small icon="x" onClick={onClose}>{alone ? "Close the window" : "Back to the wall"}</Button>
      </div>
      {asked && <div className="live-asked"><Icon name="warn" size={15} /><span><b>{cell.name} asks you:</b> {asked.question}</span></div>}
      <div className="live-bar">
        {!mine && <>
          <span className={`link link-${link === "open" ? "live" : link === "closed" ? "down" : "connecting"}`}><i />{link === "open" ? "live" : link === "connecting" ? "connecting" : why}</span>
          <span className="dim">You watch. The agent has the controls: the mouse and the keyboard of this display.</span>
          <span className="grow" />
          {link === "closed" && running && <Button small icon="refresh" onClick={() => setAttemptNumber(attemptNumber + 1)}>Connect again</Button>}
          <Button small kind="primary" icon="terminal" disabled={busy || link !== "open"} onClick={() => void controls({ who: "user" }, "")} title="Take the mouse and the keyboard of this display. Those of the agent wait until you give them back.">Take the controls</Button>
        </>}
        {mine && <>
          <span className="live-mine"><i />You have the controls. The mouse and the keys of the agent wait. Its tools do not wait.</span>
          <label className="live-private" title="While the display is private, the agent cannot look at it, and the wall shows no picture of it. A tool of the application that makes pictures is not stopped.">
            <input type="checkbox" checked={isPrivate} disabled={busy} onChange={(event) => void controls({ who: "user", private: event.target.checked }, "")} />Private</label>
          <span className="grow" />
          <input className="input small live-note" value={note} placeholder={asked ? "Your answer to the agent (optional)" : "A note for the agent (optional)"} onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") void controls({ who: "agent", note }, `${cell.name} has the controls again`); }} />
          <Button small kind="primary" icon="check" disabled={busy} onClick={() => void controls({ who: "agent", note }, `${cell.name} has the controls again`)} title="Give the mouse and the keyboard back to the agent. The agent is told to look at the display again.">Give back</Button>
        </>}
      </div>
      <div className="live-stage">
        {running ? <div className="live-display" ref={holder} />
          : <div className="live-none">This agent has no application open.</div>}
      </div>
    </div>
  );
}
