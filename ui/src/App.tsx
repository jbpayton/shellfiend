// The frame of the cockpit: the rail (where you are), the main view, and the dock that never goes away.
import { useEffect, useState, type ReactNode } from "react";
import { onThisComputer } from "./api.ts";
import { compile, go, setDock, setTheme, heardForAWorkcell, useStore } from "./store.ts";
import { Empty, Icon, Sigil, shortPath, useNarrow } from "./bits.tsx";
import { THEMES } from "./themes.ts";
import { Dock } from "./views/Dock.tsx";
import { Talk } from "./views/Talk.tsx";
import { GridView } from "./views/Grid.tsx";
import { ApprovalsView } from "./views/Approvals.tsx";
import { WorkcellView } from "./views/Workcell.tsx";
import { TimelineView } from "./views/Timeline.tsx";
import { RepositoryView } from "./views/Repository.tsx";
import { LiveApplication } from "./views/LiveApplication.tsx";
import { BrowsersView } from "./views/Browsers.tsx";
import { SpawnView } from "./views/Spawn.tsx";
import { ExtensionsView } from "./views/Extensions.tsx";
import { BrokerView } from "./views/Broker.tsx";
import { MemoryView } from "./views/Memory.tsx";
import { PersonasView } from "./views/Personas.tsx";
import { MachinesView } from "./views/Machines.tsx";
import { ChannelsView } from "./views/Channels.tsx";
import { MapView } from "./views/Map.tsx";
import { PluginView } from "./views/Plugins.tsx";

function Wordmark() {
  return (
    <div className="wordmark">
      <Sigil size={32} />
      <div><div className="wordmark-name">Shellfiend</div><div className="wordmark-sub">Doomroom Overdrive</div></div>
    </div>
  );
}

function NavLink({ to, icon, here, children, tally }: { to: string; icon: string; here: string; children: ReactNode; tally?: ReactNode }) {
  return <a href={`#/${to}`} className={here === to ? "here" : ""}><Icon name={icon} size={15} />{children}{tally}</a>;
}

/** The themes, as swatches: each one's accent on its own ground. The choice is kept by this browser. */
function ThemePicker() {
  const theme = useStore((s) => s.theme);
  return (
    <div className="themes" role="radiogroup" aria-label="Theme">
      {THEMES.map((one) => (
        <button key={one.key} type="button" role="radio" aria-checked={theme === one.key} className={theme === one.key ? "on" : ""} title={`${one.name}. ${one.says}`}
          style={{ background: one.ground, color: one.accent }} onClick={() => setTheme(one.key)}><i /></button>
      ))}
      <span className="themes-name">{THEMES.find((one) => one.key === theme)?.name}</span>
    </div>
  );
}

function Rail({ here, open }: { here: string; open: boolean }) {
  const snapshot = useStore((s) => s.snapshot);
  const link = useStore((s) => s.link);
  const repo = useStore((s) => s.repo);
  const repoPath = useStore((s) => s.repoPath);
  const events = useStore((s) => s.events);
  const route1 = useStore((s) => s.route[1]);
  const cells = snapshot?.cells.filter((cell) => !cell.extension_id) ?? [];
  const running = cells.filter((cell) => cell.state === "running").length;
  const pending = (snapshot?.approvals.pending.length ?? 0) + (snapshot?.questions?.length ?? 0);
  // Workcells that wait on you or look wrong. One that only finished does not turn the rail amber.
  const needing = cells.filter((cell) => snapshot?.attention.by_workcell[cell.id]?.some((reason) => reason.urgency !== "when_you_can")).length;
  const drafts = (snapshot?.extensions.filter((e) => e.state === "draft" || e.state === "reviewed").length ?? 0) + (snapshot?.library?.offered_skills?.length ?? 0);
  return (
    <nav className={`rail ${open ? "open" : ""}`}>
      <Wordmark />
      <button type="button" className="rail-repo" onClick={() => go("repository")} title={repoPath ? `A new agent starts on ${repoPath} unless you name a different repository. Push to see all repositories.` : "No repository is selected for new agents. Push to see all repositories."}>
        <b>{repo?.name ?? (repoPath ? repoPath.split("/").pop() : "No repository selected")}</b>
        <span>{repoPath ? "New agents start on it" : "Select one for new agents"}</span>
      </button>
      <div className="nav">
        <div className="nav-group">Work</div>
        <NavLink here={here} to="workcells" icon="grid" tally={needing ? <span className="count wait" title="Agents that wait for you or that have a problem">{needing} need{needing === 1 ? "s" : ""} you</span> : <span className={`count ${running ? "run" : ""}`}>{running ? `${running} running` : cells.length || ""}</span>}>Agents</NavLink>
        <NavLink here={here} to="map" icon="map">Map</NavLink>
        <NavLink here={here} to="channels" icon="chat" tally={<span className="count">{snapshot?.channels?.filter((channel) => !channel.archived_at).length || ""}</span>}>Channels</NavLink>
        <NavLink here={here} to="spawn" icon="plus">Spawn</NavLink>
        <NavLink here={here} to="repository" icon="branch">Repositories</NavLink>
        <NavLink here={here} to="browsers" icon="globe" tally={<span className="count">{cells.filter((cell) => cell.browser).length + cells.filter((cell) => cell.application).length || ""}</span>}>Application wall</NavLink>
        <div className="nav-group">Boundary</div>
        <NavLink here={here} to="approvals" icon="bell" tally={pending ? <span className="count wait">{pending}</span> : undefined}>Approvals</NavLink>
        <NavLink here={here} to="timeline" icon="clock">Timeline</NavLink>
        <NavLink here={here} to="machines" icon="server" tally={<span className="count">{snapshot?.machines.filter((m) => m.state === "running").length || ""}</span>}>Machines</NavLink>
        <div className="nav-group">Demiurge</div>
        <NavLink here={here} to="extensions" icon="book" tally={drafts ? <span className="count wait" title="Tools and offered skills that wait for your decision">{drafts}</span> : <span className="count">{snapshot?.extensions.filter((e) => e.state === "installed").length || ""}</span>}>Extensions</NavLink>
        <NavLink here={here} to="personas" icon="speaker" tally={<span className="count">{snapshot?.library?.personas.length || ""}</span>}>Personas</NavLink>
        <NavLink here={here} to="memory" icon="store" tally={<span className="count">{snapshot?.memory_stores.stores.length || ""}</span>}>Memory</NavLink>
        <NavLink here={here} to="broker" icon="key">Demiurge settings</NavLink>
        {(snapshot?.plugins ?? []).some((plugin) => plugin.on && plugin.cockpit && plugin.rail) && <div className="nav-group">Plugins</div>}
        {(snapshot?.plugins ?? []).filter((plugin) => plugin.on && plugin.cockpit && plugin.rail).map((plugin) => (
          <a key={plugin.id} href={`#/plugin/${plugin.id}`} className={here === "plugin" && route1 === plugin.id ? "here" : ""}><Icon name={plugin.rail!.icon || "book"} size={15} />{plugin.rail!.label}</a>
        ))}
      </div>
      <div className="rail-foot">
        <ThemePicker />
        <div className={`link link-${link}`}><i />{link === "live" ? "the Demiurge is live" : link === "asking" ? "asks every 4 s" : link === "connecting" ? "connecting" : "the Demiurge does not answer"}</div>
        <div style={{ marginTop: 3 }}>{events.length ? `event ${events[events.length - 1].seq}` : "no events"}</div>
      </div>
    </nav>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return <div className="toasts">{toasts.map((toast) => <div key={toast.id} className={`toast toast-${toast.kind}`}>{toast.text}</div>)}</div>;
}

function NotBuilt({ name }: { name: string }) {
  return <div className="view"><div className="view-head"><h1>{name}</h1></div><div className="panel"><Empty title="Not built yet">The file ui/STATE.md lists this view as not started.</Empty></div></div>;
}

export function App() {
  const auth = useStore((s) => s.auth);
  const link = useStore((s) => s.link);
  const route = useStore((s) => s.route);
  const snapshot = useStore((s) => s.snapshot);
  const dockOpen = useStore((s) => s.dockOpen);
  const selectedCell = useStore((s) => s.selectedCell);
  const repoPath = useStore((s) => s.repoPath);
  // On a tablet held upright or a phone the rail is a drawer and the dock lies over the view; each opens from the bar on top.
  const narrow = useNarrow();
  const [railOpen, setRailOpen] = useState(false);
  useEffect(() => setRailOpen(false), [route.join("/")]);
  if (auth !== "ok") {
    return (
      <main className="gate-screen">
        <Wordmark />
        <p>{onThisComputer
          ? (auth === "missing"
            ? "This page has no session token. Open the start URL that the Demiurge printed when it started. The URL ends in #token=…"
            : "The Demiurge refused this session token. Open the start URL that the Demiurge printed when it last started.")
          : (auth === "missing"
            ? "The Demiurge did not let this device in. Go to the cockpit on the computer that the Demiurge runs on. Open Demiurge settings, then Other devices. Scan the code there, or open its link on this device."
            : "The Demiurge does not let this device in now. The other devices were forgotten, or this link is old. On the computer that the Demiurge runs on, open Demiurge settings, then Other devices. Scan the code again.")}</p>
      </main>
    );
  }
  // The live view of one application in a window of its own: no rail and no dock around it.
  if (route[0] === "application" && route[1]) return <main className="live-window"><LiveApplication cellId={route[1]} alone onClose={() => window.close()} /></main>;
  const cells = snapshot?.cells.filter((cell) => !cell.extension_id) ?? [];
  const here = route[0] || (cells.length || repoPath ? "workcells" : "repository");
  const pending = snapshot?.approvals.pending ?? [];
  const questions = snapshot?.questions ?? [];
  const waiting = pending.length + questions.length;
  const selected = cells.find((cell) => cell.id === selectedCell);
  let view: ReactNode;
  switch (here) {
    case "workcells": view = <GridView />; break;
    case "approvals": view = <ApprovalsView />; break;
    case "workcell": view = <WorkcellView id={route[1] ?? ""} tab={route[2]} />; break;
    case "timeline": view = <TimelineView />; break;
    case "repository": view = <RepositoryView sub={route[1]} />; break;
    case "browsers": view = <BrowsersView watching={route[1]} />; break;
    case "spawn": view = <SpawnView />; break;
    case "channels": view = <ChannelsView id={route[1]} />; break;
    case "map": view = <MapView />; break;
    case "extensions": view = route[1] === "skills" || route[1] === "tools" || route[1] === "plugins" ? <ExtensionsView kind={route[1]} id={route[2]} sub={route[3]} /> : <ExtensionsView id={route[1]} />; break;
    case "personas": view = <PersonasView id={route[1]} />; break;
    case "memory": view = <MemoryView id={route[1]} tab={route[2]} />; break;
    // The notes were a tab of the broker settings before memory stores had a page of their own.
    case "broker": view = route[1] === "memory" ? <MemoryView /> : <BrokerView tab={route[1]} />; break;
    case "machines": view = <MachinesView id={route[1]} />; break;
    case "plugin": view = <PluginView id={route[1] ?? ""} rest={route.slice(2)} />; break;
    default: view = <NotBuilt name={here} />;
  }
  return (
    <div className={`app ${dockOpen ? "" : "dock-closed"}`}>
      <Rail here={here === "workcell" ? "workcells" : here} open={railOpen} />
      {narrow && (railOpen || dockOpen) && <button type="button" className="scrim" aria-label="Close" onClick={() => { setRailOpen(false); if (dockOpen) setDock(false); }} />}
      <main className="main">
        {narrow && (
          <header className="topbar">
            <button type="button" className="button button-ghost icon-only" aria-label="Where to go" onClick={() => setRailOpen(true)}><Icon name="menu" size={18} /></button>
            <a className="topbar-mark" href="#/workcells"><Sigil size={24} /><span>Shellfiend</span></a>
            <span className="grow" />
            <Talk bare title={selected ? `Say it to ${selected.name}` : "Say a signal to the Demiurge"}
              onHeard={(heard) => { setDock(true); if (selected) heardForAWorkcell(selected.id, heard); else void compile(heard, "voice"); }} />
            <button type="button" className={`button ${waiting ? "button-warn" : "button-ghost"}`} onClick={() => setDock(true)}>
              <Icon name={waiting ? "bell" : "tell"} size={15} />{waiting ? `${waiting} waiting` : "Console"}
            </button>
          </header>
        )}
        {link === "down" && <div className="down-bar">The Demiurge does not answer. The cockpit tries again. It is possible that what you see is old.</div>}
        {!narrow && !dockOpen && waiting > 0 && (
          <button type="button" className="waiting-bar" onClick={() => setDock(true)}>
            <Icon name="bell" />{[
              pending.length === 1 ? "One request waits for your approval" : pending.length ? `${pending.length} requests wait for your approval` : "",
              questions.length === 1 ? "one question waits for your answer" : questions.length ? `${questions.length} questions wait for your answer` : "",
            ].filter(Boolean).join(", ").replace(/^o/, "O")}
            <span className="mono">{pending[0]?.crossing.title ?? questions[0].question}</span>
          </button>
        )}
        {view}
      </main>
      <Dock />
      <Toasts />
    </div>
  );
}
