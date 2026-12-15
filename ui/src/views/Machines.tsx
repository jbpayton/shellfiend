// Machines: the containers the workcells live in. A machine is one trust zone: its network rules hold for every
// workcell on it, and workcells that share one are told apart, not walled off from each other.
import { useEffect, useState } from "react";
import type { Cell, Machine, Snapshot } from "../api.ts";
import { get, post, remove } from "../api.ts";
import { attempt, go, useStore } from "../store.ts";
import { Button, Empty, Facts, Icon, Panel, Profile, Seal, StateMark, Sure, ago, bytes, dayAndClock, legsOfCell } from "../bits.tsx";
import { NetworkPanel } from "./Workcell.tsx";
import { AddAnApplication } from "./AddAnApplication.tsx";

interface Stats { cpu_percent: number; memory_mb: number; pids: number; by_user: Record<string, { cpu: number; memory_mb: number; processes: number }> }

const MACHINE_TONE: Record<string, string> = { running: "run", starting: "wait", stopped: "", failed: "bad" };
const megabytes = (mb: number): string => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);

function useStats(machine: Machine): { stats: Stats | null; problem: string } {
  const [stats, setStats] = useState<Stats | null>(null);
  const [problem, setProblem] = useState("");
  const alive = machine.state === "running";
  useEffect(() => {
    setStats(null); setProblem("");
    if (!alive) return;
    let stopped = false;
    const read = async () => {
      try { const answer = await get<Stats>(`/api/machines/${machine.id}/stats`); if (!stopped) { setStats(answer); setProblem(""); } }
      catch (error) { if (!stopped) setProblem(error instanceof Error ? error.message : String(error)); }
    };
    void read();
    const timer = window.setInterval(read, 5000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [machine.id, alive]);
  return { stats, problem };
}

function Load({ machine, cells }: { machine: Machine; cells: Cell[] }) {
  const { stats, problem } = useStats(machine);
  if (machine.state !== "running") return <Panel title="Load"><div className="pad dim">The machine is {machine.state}, so there is nothing to measure.</div></Panel>;
  const memoryShare = stats ? Math.min(1, stats.memory_mb / (machine.limits.memory_gb * 1024)) : 0;
  const cpuShare = stats ? Math.min(1, stats.cpu_percent / (machine.limits.cpus * 100)) : 0;
  const pidShare = stats ? Math.min(1, stats.pids / machine.limits.pids) : 0;
  const users = Object.entries(stats?.by_user ?? {}).sort((a, b) => b[1].memory_mb - a[1].memory_mb);
  const who = (user: string) => cells.find((cell) => cell.unix_user === user);
  return (
    <Panel title="Load" aside={<span className="dim">{problem || (stats ? "measured every five seconds" : "measuring")}</span>}>
      <div className="pad stack">
        <div className="gauges">
          <div className="gauge"><div className="eyebrow">Processor</div><b className="mono">{stats ? `${stats.cpu_percent.toFixed(1)}%` : "…"}</b><span className="dim">of {machine.limits.cpus} {machine.limits.cpus === 1 ? "core" : "cores"}</span><div className="meter"><i style={{ width: `${cpuShare * 100}%` }} className={cpuShare > 0.8 ? "high" : ""} /></div></div>
          <div className="gauge"><div className="eyebrow">Memory</div><b className="mono">{stats ? megabytes(stats.memory_mb) : "…"}</b><span className="dim">of {machine.limits.memory_gb} GB</span><div className="meter"><i style={{ width: `${memoryShare * 100}%` }} className={memoryShare > 0.8 ? "high" : ""} /></div></div>
          <div className="gauge"><div className="eyebrow">Processes</div><b className="mono">{stats ? stats.pids : "…"}</b><span className="dim">of {machine.limits.pids}</span><div className="meter"><i style={{ width: `${pidShare * 100}%` }} className={pidShare > 0.8 ? "high" : ""} /></div></div>
        </div>
        {users.length > 0 && (
          <table className="table compact">
            <thead><tr><th>Unix user</th><th>Agent</th><th className="num">Processes</th><th className="num">Processor</th><th className="num">Memory</th></tr></thead>
            <tbody>
              {users.map(([user, use]) => {
                const cell = who(user);
                return (
                  <tr key={user}>
                    <td className="mono">{user}</td>
                    <td>{cell ? <button type="button" className="linkish" onClick={() => go("workcell", cell.id)}>{cell.name}</button> : <span className="dim">{user === "root" ? "the services of the machine" : "no agent"}</span>}</td>
                    <td className="mono num">{use.processes}</td><td className="mono num">{use.cpu.toFixed(1)}%</td><td className="mono num">{megabytes(use.memory_mb)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </Panel>
  );
}

/** Reaching this computer or the local network is not something a signal can grant: it is set here, by hand, and written down. */
function PrivateDestinations({ machine }: { machine: Machine }) {
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const list = machine.network.private_allow;
  const save = (next: { host: string; port: number }[], done: string) => attempt(() => post(`/api/machines/${machine.id}/private-destinations`, { private_allow: next }), done);
  const ok = /^[\w.:-]+$/.test(host.trim()) && Number(port) > 0 && Number(port) < 65536;
  const add = async () => {
    const entry = { host: host.trim(), port: Number(port) };
    if (list.some((d) => d.host === entry.host && d.port === entry.port)) return;
    if (await save([...list, entry], `${machine.name} can now reach ${entry.host}:${entry.port}`)) { setHost(""); setPort(""); }
  };
  return (
    <Panel title="Private destinations" aside={<span className="dim">this computer and the local network</span>}>
      <div className="pad stack">
        <div className="note warn">The Demiurge refuses all private destinations, and the network profile does not change that. Each entry here is one exception, for all workcells on this machine. Only you can make an entry, and the timeline records it.</div>
        {list.length === 0
          ? <span className="dim">None. This machine can reach nothing on this computer or on the local network.</span>
          : <div className="tags">{list.map((d) => (
              <span key={`${d.host}:${d.port}`} className="tag wait">{d.host}:{d.port}
                <button type="button" title={`Remove ${d.host}:${d.port} from the list`} onClick={() => save(list.filter((other) => other !== d), `${machine.name} cannot reach ${d.host}:${d.port} from now on`)}><Icon name="x" size={10} /></button>
              </span>))}</div>}
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (ok) void add(); }}>
          <input className="input small mono grow" placeholder="host or address, for example 192.168.2.40" value={host} spellCheck={false} onChange={(e) => setHost(e.target.value)} />
          <input className="input small mono" style={{ width: 84 }} placeholder="port" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} />
          <button type="submit" className="button small button-warn" disabled={!ok}>Allow this destination</button>
        </form>
      </div>
    </Panel>
  );
}

function Detail({ machine, snapshot }: { machine: Machine; snapshot: Snapshot }) {
  const cells = snapshot.cells.filter((cell) => cell.machine_id === machine.id);
  const live = cells.filter((cell) => ["running", "waiting", "paused"].includes(cell.state));
  const extension = machine.extension_id ? snapshot.extensions.find((e) => e.id === machine.extension_id) : undefined;
  return (
    <div className="stack machine">
      <div className="machine-head">
        <Icon name="server" size={18} />
        <h2 className="mono">{machine.name}</h2>
        <span className={`chip ${MACHINE_TONE[machine.state] ?? ""}`}>{machine.state}</span>
        <Profile profile={machine.network.profile} />
        {machine.cells_have_root && <span className="chip wait" title="Workcells here can become root inside the container">workcells have root</span>}
        <span className="grow" />
        {machine.extension_id
          ? <Button small icon="book" onClick={() => go("extensions", machine.extension_id!)} title="The Demiurge removes this machine when you uninstall or remove its extension">Go to its extension</Button>
          : <Sure small kind="danger" icon="trash" sure={live.length ? `Stop ${live.length} and remove` : "Remove the machine"}
              onConfirm={async () => { if (await attempt(() => remove(`/api/machines/${machine.id}`), `The machine ${machine.name} is removed`)) go("machines"); }}
              title="Remove the machine, the agents that use it and their workcells. Work that did not land is lost. The branches that are in your repository stay.">Remove</Sure>}
      </div>
      {machine.error && <div className="note bad">{machine.error}</div>}
      {extension && <div className="note">The Demiurge made this machine for the extension <button type="button" className="linkish mono" onClick={() => go("extensions", extension.id)}>{extension.name}</button> ({extension.state === "installed" ? "installed" : `${extension.state}, not installed`}). The test of the extension ran here, and its calls run here after it is installed. The machine reaches only the hosts that the extension declared. Agents call the extension through the Demiurge and do not go into the machine.</div>}
      {!machine.extension_id && cells.length > 1 && <div className="note">{cells.length} agents share this machine as separate Unix users. The records show which agent did what, but nothing keeps their workcells apart. If work must stay apart from other work, give it its own machine.</div>}
      <div className="columns">
        <Panel title="The machine">
          <Facts rows={[
            ["Container", <span className="mono">{machine.container}</span>],
            ["Image", <span className="mono">{machine.image}</span>],
            ["Address", <span className="mono">{machine.address} <span className="faint">in {machine.subnet}</span></span>],
            ["Limits", <span className="mono">{machine.limits.cpus} cores · {machine.limits.memory_gb} GB · {machine.limits.pids} processes</span>],
            ["Desktop", machine.applications ? "Each workcell has a desktop of its own, where its applications show" : <span className="dim">The image of this machine has no desktop</span>],
            ...(machine.applications ? [["Applications", <div>{machine.applications.length ? <span className="mono">{machine.applications.join(", ")}</span> : <span className="dim">None is installed. An agent can start any command that opens a window.</span>}<div style={{ marginTop: 6 }}><AddAnApplication machine={machine} cells={cells} /></div></div>] as [string, React.ReactNode]] : []),
            ...(machine.gpu ? [["Graphics", "The machine has the graphics processor of this computer"] as [string, React.ReactNode]] : []),
            ["Root", machine.cells_have_root ? "Workcells can become root inside the container" : "Workcells are ordinary users"],
            ["Made", <span title={machine.created_at}>{dayAndClock(machine.created_at)} <span className="faint">· {ago(machine.created_at)}</span></span>],
          ]} />
        </Panel>
        <Load machine={machine} cells={cells} />
      </div>
      <Panel title={`Agents on it · ${cells.length}`}>
        {cells.length === 0
          ? <Empty title="No agent is on this machine">To put agents on this machine, use the spawn form. If the machine has no more use, remove it.</Empty>
          : <table className="table compact">
              <thead><tr><th /><th>Agent</th><th>State</th><th>Goal</th><th className="num">Sent</th><th className="num">Requests</th></tr></thead>
              <tbody>
                {cells.map((cell) => (
                  <tr key={cell.id} className="pick" onClick={() => go("workcell", cell.id)}>
                    <td style={{ width: 28 }}><Seal legs={legsOfCell(cell)} level={cell.posture_level} size={18} /></td>
                    <td className="nowrap"><b>{cell.name}</b><div className="mono faint small-text">{cell.unix_user}</div>
                      {cell.application && <div className="small-text dim" style={{ whiteSpace: "normal", maxWidth: 260 }}>on its desktop: <span className="mono">{cell.application.command}</span></div>}
                      <div className="row tight nowrap" style={{ marginTop: 6 }} onClick={(event) => event.stopPropagation()}>
                        <Button small icon="folder" onClick={() => go("workcell", cell.id, "files")} title={`Look through the files of ${cell.name}`}>Files</Button>
                        <Button small icon="terminal" onClick={() => go("workcell", cell.id, "terminal")} title={`Open a shell on this machine as ${cell.unix_user}`}>Terminal</Button>
                        {cell.application && <Button small icon="play" onClick={() => go("browsers", cell.id)} title="Open the live view of this desktop. There you can take the controls.">Watch</Button>}
                      </div></td>
                    <td className="nowrap"><StateMark state={cell.state} stays={cell.stays} /></td>
                    <td className="dim machine-goal">{cell.goal}</td>
                    <td className="mono num">{bytes(cell.usage.upload_bytes)}</td>
                    <td className="mono num">{cell.usage.requests}</td>
                  </tr>
                ))}
              </tbody>
            </table>}
      </Panel>
      {!machine.extension_id && (
        <div className="columns">
          <NetworkPanel machine={machine} snapshot={snapshot} />
          <PrivateDestinations machine={machine} />
        </div>
      )}
      {machine.extension_id && (
        <Panel title="Network">
          <Facts rows={[
            ["Profile", <Profile profile={machine.network.profile} />],
            ["Reaches", machine.network.approved_domains.length ? <span className="mono">{machine.network.approved_domains.join(", ")}</span> : <span className="dim">nothing outside</span>],
            ["Set by", "The manifest of the extension, as the review saw it. To change it, submit the extension again."],
          ]} />
        </Panel>
      )}
    </div>
  );
}

export function MachinesView({ id }: { id?: string }) {
  const snapshot = useStore((s) => s.snapshot);
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  const machines = [...snapshot.machines].sort((a, b) => Number(!!a.extension_id) - Number(!!b.extension_id) || b.created_at.localeCompare(a.created_at));
  const picked = machines.find((machine) => machine.id === id) ?? machines[0];
  const cellsOn = (machine: Machine) => snapshot.cells.filter((cell) => cell.machine_id === machine.id);
  return (
    <div className="view">
      <div className="view-head">
        <h1>Machines</h1>
        <span className="sub">A machine is the container that holds workcells, and agents work in the workcells. Each machine has one set of network rules.</span>
      </div>
      {machines.length === 0
        ? <div className="panel"><Empty title="No machine exists">When you spawn agents, the Demiurge makes the machine that they need. It is not necessary to make a machine here first.
            <div><Button kind="primary" onClick={() => go("spawn")}>Spawn agents</Button></div></Empty></div>
        : <div className="columns narrow-left machines">
            <div className="panel machine-list">
              {machines.map((machine) => {
                const cells = cellsOn(machine);
                const live = cells.filter((cell) => ["running", "waiting", "paused"].includes(cell.state)).length;
                return (
                  <button key={machine.id} type="button" className={`machine-row ${machine.id === picked?.id ? "on" : ""}`} onClick={() => go("machines", machine.id)}>
                    <span className="row tight"><b className="mono">{machine.name}</b><span className="grow" /><span className={`chip ${MACHINE_TONE[machine.state] ?? ""}`}>{machine.state}</span></span>
                    <span className="row tight small-text dim">
                      <Profile profile={machine.network.profile} />
                      <span>· {machine.extension_id ? "for an extension" : `${cells.length} ${cells.length === 1 ? "agent" : "agents"}${live ? `, ${live} at work` : ""}`}</span>
                    </span>
                    {machine.applications && <span className="small-text dim">desktop{machine.applications.length ? ` · ${machine.applications.join(", ")}` : ""}</span>}
                    {machine.network.private_allow.length > 0 && <span className="small-text wait-text">reaches {machine.network.private_allow.length} private {machine.network.private_allow.length === 1 ? "destination" : "destinations"}</span>}
                  </button>
                );
              })}
            </div>
            {picked && <Detail key={picked.id} machine={picked} snapshot={snapshot} />}
          </div>}
    </div>
  );
}
