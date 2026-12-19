// The application wall: what each workcell's browser shows, labelled with what that page can be trusted with, and a way
// to take the mouse and keyboard of one of them. The browsers run inside the machines; this only shows pictures.
// An application with a window that a workcell runs has a tile of the same kind. Its tile opens a live view.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApplicationFrame, BrowserFrame, Cell, Machine } from "../api.ts";
import { get, post } from "../api.ts";
import { go, say, useStore } from "../store.ts";
import { Button, Credentials, Empty, Icon, Profile, Seal, StateMark, Sure, ago, legsOfCell, useTick } from "../bits.tsx";
import { LiveApplication } from "./LiveApplication.tsx";

/** What kind of page this is, from its address alone. */
function trustOf(url: string | undefined): { tone: string; label: string; says: string } {
  if (!url || url === "about:blank") return { tone: "", label: "blank page", says: "Nothing is loaded." };
  try {
    const at = new URL(url);
    if (at.protocol === "file:") return { tone: "good", label: "local file", says: "A file inside the machine." };
    if (/^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\])$/.test(at.hostname)) return { tone: "good", label: "local preview", says: "A server in this machine sends this page. The agents that use the machine wrote what it shows." };
    return { tone: "wait", label: "untrusted public web", says: `${at.hostname} is on the public web. Text on this page can try to give instructions to the agent.` };
  } catch {
    return { tone: "wait", label: "untrusted", says: "The Demiurge cannot read the address." };
  }
}

function useVisible<T extends HTMLElement>(): [React.RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const watcher = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.05 });
    watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, []);
  return [ref, visible];
}

const NAMED_KEYS = new Set(["Enter", "Backspace", "Tab", "Escape", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"]);

/** A tile shows the browser of a workcell, or the application with a window that it runs. */
type Kind = "browser" | "application";

function Tile({ cell, kind, machine, driving, onDrive }: { cell: Cell; kind: Kind; machine?: Machine; driving: boolean; onDrive: (on: boolean) => void }) {
  const [box, visible] = useVisible<HTMLElement>();
  const [frame, setFrame] = useState<(BrowserFrame & ApplicationFrame) | null>(null);
  const isBrowser = kind === "browser", reported = isBrowser ? cell.browser : cell.application, thing = isBrowser ? "browser" : "application";
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState("");
  const [address, setAddress] = useState("");
  const [edited, setEdited] = useState(false);
  const reading = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const typed = useRef({ text: "", timer: 0 });
  const wheel = useRef({ dy: 0, timer: 0 });
  const reachable = machine?.state === "running";
  const working = cell.state === "running" || cell.state === "waiting";
  const known = !!reported || !!frame?.running;

  const read = useCallback(async () => {
    if (reading.current || !reachable) return;
    reading.current = true;
    try { setFrame(await get<BrowserFrame & ApplicationFrame>(`/api/cells/${cell.id}/${kind}`)); }
    catch (error) { setProblem(say(error)); }
    reading.current = false;
  }, [cell.id, kind, reachable]);

  // One look when the tile comes into view; after that only while the agent is at work, or while a person is driving.
  useEffect(() => { if (visible && reported) void read(); }, [visible, cell.browser?.url, reported?.at, read]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!visible || !known || !reachable || !(working || driving)) return;
    const timer = window.setInterval(read, driving ? 2000 : 3500);
    return () => window.clearInterval(timer);
  }, [visible, known, reachable, working, driving, read]);
  useEffect(() => { if (!edited) setAddress(frame?.url ?? cell.browser?.url ?? ""); }, [frame?.url, cell.browser?.url, edited]);

  /** Commands go one after another, in the order they were made. */
  const send = (command: string, args: unknown[] = [], label = "") => {
    setBusy(label || command);
    queue.current = queue.current.then(async () => {
      try { await post(`/api/cells/${cell.id}/${kind}`, { command, args }); setProblem(""); }
      catch (error) { setProblem(say(error)); }
      if (command === "close") setFrame({ running: false, width: 1280, height: 800 }); else await read();
      setBusy("");
    });
  };
  const open = () => {
    const to = address.trim();
    if (!to) return;
    setEdited(false);
    send("open", [/^[a-z][a-z0-9+.-]*:/i.test(to) ? to : `https://${to}`], "opening");
  };
  const flushTyped = () => { const text = typed.current.text; typed.current.text = ""; window.clearTimeout(typed.current.timer); if (text) send("keys", [text], "typing"); };
  const onKey = (event: React.KeyboardEvent) => {
    if (!driving || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length === 1) {
      event.preventDefault();
      typed.current.text += event.key;
      window.clearTimeout(typed.current.timer);
      typed.current.timer = window.setTimeout(flushTyped, 350);
    } else if (NAMED_KEYS.has(event.key)) {
      event.preventDefault();
      flushTyped();
      send("press", [event.key], event.key);
    }
  };
  const onClick = (event: React.MouseEvent<HTMLImageElement>) => {
    if (!isBrowser) { go("browsers", cell.id); return; }
    if (!driving || !frame) { onDrive(true); return; }
    // The picture keeps its shape inside the element, so there can be empty bands at its sides or above and below it.
    const rect = event.currentTarget.getBoundingClientRect();
    const wide = frame.width || event.currentTarget.naturalWidth || 1280, high = frame.height || event.currentTarget.naturalHeight || 800;
    const scale = Math.min(rect.width / wide, rect.height / high);
    const left = rect.left + (rect.width - wide * scale) / 2, top = rect.top + (rect.height - high * scale) / 2;
    const x = Math.round((event.clientX - left) / scale), y = Math.round((event.clientY - top) / scale);
    if (x < 0 || y < 0 || x > wide || y > high) return;
    (event.currentTarget.parentElement as HTMLElement | null)?.focus();
    send("click_at", [x, y], "clicking");
  };
  const onWheel = (event: React.WheelEvent) => {
    if (!driving) return;
    wheel.current.dy += event.deltaY;
    window.clearTimeout(wheel.current.timer);
    wheel.current.timer = window.setTimeout(() => { const dy = Math.round(wheel.current.dy); wheel.current.dy = 0; if (dy) send("scroll", [dy], "scrolling"); }, 180);
  };

  const url = isBrowser ? frame?.url ?? cell.browser?.url : frame?.command ?? cell.application?.command;
  const title = frame?.title ?? reported?.title;
  const trust = !isBrowser ? { tone: "", label: "desktop", says: "The desktop of this workcell, with the applications that the agent opened. They run in the machine of this workcell." }
    : frame?.running || cell.browser ? trustOf(url) : { tone: "", label: "no browser", says: "This agent has no browser open." };
  const showing = frame?.running && frame.jpeg;
  const userHasTheControls = !isBrowser && cell.application?.controls === "user";
  const several = (frame?.applications?.length ?? 0) > 1 ? frame!.applications! : [];
  return (
    <article ref={box} className={`tile ${driving ? "driving" : ""} trust-${trust.tone || "none"}`}>
      <div className="tile-head">
        <Seal legs={legsOfCell(cell)} level={cell.posture_level} size={22} />
        <button type="button" className="card-name linklike" onClick={() => go("workcell", cell.id)} title="Open the page of this agent">{cell.name}</button>
        <StateMark state={cell.state} stays={cell.stays} />
        <span className="grow" />
        {busy && <span className="working small-text">{busy}</span>}
        {isBrowser && showing && !driving && <Button small icon="terminal" onClick={() => onDrive(true)} title="Take the mouse and keyboard of this browser">Drive</Button>}
        {!isBrowser && known && reachable && <Button small icon="play" onClick={() => go("browsers", cell.id)} title="Open the live view of this display. There you can take the controls.">Watch</Button>}
        {driving && <Button small kind="primary" icon="x" onClick={() => onDrive(false)}>Release the {thing}</Button>}
      </div>
      <div className="tile-trust" title={trust.says}>
        <span className={`chip ${trust.tone}`}>{trust.label}</span>
        {userHasTheControls && <span className="chip wait" title="You took the mouse and the keyboard of this display in its live view. Those of the agent wait.">{cell.application?.private ? "you have the controls · private" : "you have the controls"}</span>}
        <span className="tile-labels"><Credentials names={cell.credentials} />{machine ? <Profile profile={machine.network.profile} /> : <span className="dim">machine gone</span>}</span>
      </div>
      {!isBrowser && several.length > 0 && (
        <div className="tile-address">
          {/* With more than one application, each fills the display. A name brings that one to the front, only while the user has the controls. */}
          {several.length > 0 && <div className="segmented" title={userHasTheControls ? "The applications that this agent runs. Push a name to bring that application to the front." : "The applications that this agent runs. The bright one is in front. To change that, open the live view and take the controls."}>
            {several.map((name) => <button type="button" key={name} disabled={!userHasTheControls} className={name === frame?.in_front ? "on" : ""} onClick={() => send("switch", [name], "bringing to the front")}>{name}</button>)}
          </div>}
        </div>
      )}
      {isBrowser && (driving || !showing) && reachable && (
        <form className="tile-address" onSubmit={(event) => { event.preventDefault(); open(); }}>
          {driving && <Button small icon="left" onClick={() => send("back", [], "going back")} title="Back" />}
          <input className="input small mono" value={address} spellCheck={false} placeholder="https://… or http://localhost:8000/" onChange={(event) => { setAddress(event.target.value); setEdited(true); }} />
          <button type="submit" className="button small" disabled={!address.trim() || !!busy}>{showing ? "Go" : "Open a browser"}</button>
          {driving && <Button small icon="refresh" onClick={() => void read()} title="Look again" />}
          {driving && <Sure small icon="x" sure="Close the browser" onConfirm={() => { onDrive(false); send("close", [], "closing"); }} title="Close the browser of this agent" />}
        </form>
      )}
      <div className={`tile-stage ${showing ? "" : "empty"}`} tabIndex={driving ? 0 : -1} onKeyDown={onKey} onWheel={onWheel}>
        {showing
          ? <img src={`data:image/jpeg;base64,${frame!.jpeg}`} alt={`The ${thing} of ${cell.name}`} draggable={false} onClick={onClick} />
          : <div className="tile-none">
              <Icon name="globe" size={22} />
              <span>{frame?.private ? "You made this display private. The wall has no picture of it."
                : !reachable ? `The machine is not running. Thus the Demiurge cannot show its ${thing}.`
                : reported && !frame ? "Waiting for the picture"
                : reported ? `The ${thing} that this agent opened is closed.`
                : "This agent has no browser open."}</span>
            </div>}
      </div>
      {driving && <div className="tile-driving-note"><span>Clicks, the wheel and keys go to this {isBrowser ? "page" : "application"}. The timeline records them as yours.</span>
        <span className="row tight">{["Enter", "Tab", "Backspace", "Escape"].map((key) => <Button key={key} small onClick={() => send("press", [key], key)}>{key}</Button>)}</span></div>}
      {problem && <div className="tile-problem">{problem}</div>}
      <div className="tile-foot">
        <span className="mono tile-url" title={url}>{url || (isBrowser ? "no page" : "no application")}</span>
        {title && <span className="tile-title" title={title}>{title}</span>}
        {reported?.at && <span className="faint nowrap">{ago(reported.at)}</span>}
      </div>
    </article>
  );
}

export function BrowsersView({ watching }: { /** The agent whose applications the user watches live, on top of the wall. */ watching?: string }) {
  useTick(15000);
  const snapshot = useStore((s) => s.snapshot);
  const [driving, setDriving] = useState("");
  const [all, setAll] = useState(false);
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  const machineOf = (cell: Cell) => snapshot.machines.find((machine) => machine.id === cell.machine_id);
  const cells = snapshot.cells.filter((cell) => !cell.extension_id);
  const withBrowser = cells.filter((cell) => cell.browser);
  const withApplication = cells.filter((cell) => cell.application);
  const without = cells.filter((cell) => !cell.browser && machineOf(cell)?.state === "running");
  const open = withBrowser.length + withApplication.length;
  const shown: { cell: Cell; kind: Kind }[] = [...withApplication.map((cell) => ({ cell, kind: "application" as const })),
    ...[...withBrowser, ...(all || open === 0 ? without : [])].map((cell) => ({ cell, kind: "browser" as const }))];
  return (
    <div className="view">
      <div className="view-head">
        <h1>Application wall</h1>
        <span className="sub">The browsers and the applications with a window that agents run. Each runs in the machine of its workcell, and its traffic goes through the proxy of the machine.</span>
        <span className="grow" />
        {open > 0 && without.length > 0 && (
          <div className="segmented"><button type="button" className={all ? "" : "on"} onClick={() => setAll(false)}>Open now · {open}</button><button type="button" className={all ? "on" : ""} onClick={() => setAll(true)}>All agents · {cells.length}</button></div>
        )}
      </div>
      {cells.length === 0 && <div className="panel"><Empty title="No agents, so nothing to show">Spawn an agent. When the agent opens a page or starts an application, it shows here.
        <div><Button kind="primary" onClick={() => go("spawn")}>Spawn agents</Button></div></Empty></div>}
      {cells.length > 0 && open === 0 && <div className="note" style={{ marginBottom: 12 }}>No agent has a browser or an application open. An agent opens them with the <span className="mono">browser</span> and <span className="mono">app</span> commands. You can also open a browser on a tile below.</div>}
      {watching && <div className="live-over"><LiveApplication cellId={watching} onClose={() => go("browsers")} /></div>}
      {/* One group for each machine: an application is installed on a machine, and it is open on the desktop of a workcell there. */}
      {[...new Set(shown.map(({ cell }) => cell.machine_id))].map((machineId) => {
        const machine = snapshot.machines.find((one) => one.id === machineId);
        return (
          <section key={machineId} className="wall-machine">
            <div className="wall-machine-head">
              <Icon name="server" size={14} />
              {machine ? <button type="button" className="linklike mono" onClick={() => go("machines", machine.id)} title="Open the page of this machine">{machine.name}</button> : <span className="dim">machine gone</span>}
              {machine?.applications && <span className="dim small-text">{machine.applications.length ? `installed: ${machine.applications.join(", ")}` : "no application installed"}</span>}
            </div>
            <div className="wall">
              {shown.filter(({ cell }) => cell.machine_id === machineId).map(({ cell, kind }) => <Tile key={`${kind} ${cell.id}`} cell={cell} kind={kind} machine={machine} driving={driving === `${kind} ${cell.id}`} onDrive={(on) => setDriving(on ? `${kind} ${cell.id}` : "")} />)}
            </div>
          </section>
        );
      })}
    </div>
  );
}
