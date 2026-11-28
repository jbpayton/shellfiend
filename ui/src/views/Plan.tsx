// What a spawn would create, shown before anything exists: the posture, the machines, the network, and the capability map.
import { useState } from "react";
import type { GateLevel, SpawnPlan } from "../api.ts";
import { CapabilityColumns, Credentials, Facts, GateChip, Level, PostureBlock, Profile, Seal, count, legsOf, scopeName, shortPath } from "../bits.tsx";

function planFacts(plan: SpawnPlan): [string, React.ReactNode][] {
  const network = plan.network;
  // The server also tells if they can start helpers in their own workcell.
  const may = plan.may_stand_up_workcells as (SpawnPlan["may_stand_up_workcells"] & { in_its_workcell?: GateLevel | null }) | undefined;
  const standsUp = may?.in_its_workcell || may?.beside_it || may?.on_their_own_machines ? may : null;
  const separate = !standsUp ? "" : standsUp.beside_it && standsUp.on_their_own_machines ? "beside it or on machines of their own" : standsUp.beside_it ? "beside it on its machine" : standsUp.on_their_own_machines ? "on machines of their own" : "";
  return [
    ["Workcells", <span>{plan.workcells.length} · <span className="mono">{plan.workcells.map((w, n) => w.name ?? `workcell ${n + 1}`).join(", ")}</span></span>],
    ["Repository", plan.repo ? <span className="mono">{shortPath(plan.repo)}</span> : <span className="dim">none: an empty home directory</span>],
    ["Machines", <span>{plan.machines}{plan.shared && <span className="dim"> · separate Unix users, not separate machines</span>}</span>],
    ["Root", plan.cells_have_root ? "root inside the machine" : "no root: an ordinary Unix user"],
    ["Network", <span><Profile profile={network.profile} /> <span className="dim">{plan.network_says}</span></span>],
    ...(network.approved_domains.length ? [["Domains", <span className="mono">{network.approved_domains.join(", ")}</span>] as [string, React.ReactNode]] : []),
    ["Web requests", <span className="sending"><span>read <GateChip gate={network.gates.web_read} /></span><span>small sends <GateChip gate={network.gates.web_send_small} /></span><span>large sends <GateChip gate={network.gates.web_send_large} /></span></span>],
    ["Credentials", <Credentials names={plan.credentials} />],
    ...(plan.open_repositories?.length ? [["Open repositories", <span><span className="mono">{plan.open_repositories.map((entry) => `${entry.repository} as ${entry.credential}`).join(", ")}</span> <span className="dim">pushes and changes in them go through, and nobody is asked</span></span>] as [string, React.ReactNode]] : []),
    ...(Object.keys(plan.who_decides ?? {}).length ? [["Who decides", <span>{Object.entries(plan.who_decides).map(([key, who]) => `${plan.who_decides_in_words?.[key] ?? key}: ${who === "me" ? "you" : who === "nobody" ? "nobody is asked" : who}`).join(" · ")}</span>] as [string, React.ReactNode]] : []),
    ...(plan.group ? [["Group", <span><span className="mono">{plan.group}</span>{plan.group_says?.length ? <span className="dim"> · the rules of the group: {plan.group_says.map((rule) => `${rule.in_words}: ${rule.who === "me" ? "you" : rule.who === "nobody" ? "nobody is asked" : rule.who}`).join(" · ")}</span> : <span className="dim"> · the group has no rules</span>}</span>] as [string, React.ReactNode]] : []),
    ["Memory", <span>reads {plan.memory.reads.map(scopeName).join(", ") || "nothing"} <span className="dim">· writes {plan.memory.writes.map(scopeName).join(", ") || "nothing"}. Nobody is asked, and Git keeps each change.</span></span>],
    ...(plan.memory_stores?.length ? [["Memory stores", <span>{plan.memory_stores.map((store, index) => (
      <span key={store.name}>{index ? ", " : ""}<b>{store.name}</b>{store.is_new && <span className="chip">new</span>} <span className="dim">{store.kind_name.toLowerCase()} · {store.tools === "none" ? "no tools" : store.tools === "read" ? "tools that read" : "tools that read and write"}{store.captures ? " · keeps their work" : ""}{store.injects ? " · gives them related lines" : ""}</span></span>
    ))}</span>] as [string, React.ReactNode]] : []),
    ["Model", <span className="mono">{plan.model}</span>],
    ["Limits", <span className="mono">{plan.limits.max_minutes} min · {count(plan.limits.max_tokens)} tokens</span>],
    ...(standsUp ? [["Workcells of its own", <span>can make {plan.limits.max_workcells_stood_up} in all, {standsUp.in_its_workcell ? `as helpers in its workcell${separate ? `, and as workcells ${separate}` : ""}` : separate} <GateChip gate={(standsUp.in_its_workcell ?? standsUp.beside_it ?? standsUp.on_their_own_machines)!} /> <span className="dim">Each gets no more than its parent has. Together they can use many times these limits.</span></span>] as [string, React.ReactNode]] : []),
  ];
}

/** The plan at full size, for the spawn view. */
export function PlanView({ plan }: { plan: SpawnPlan }) {
  return (
    <div className="plan">
      <PostureBlock posture={plan.posture} />
      <div className="panel"><Facts rows={planFacts(plan)} /></div>
      {plan.workcells.length > 1 && new Set(plan.workcells.map((w) => w.goal)).size > 1 && (
        <div className="panel">
          <table className="table compact"><tbody>
            {plan.workcells.map((w, n) => <tr key={n}><td className="mono nowrap">{w.name ?? `workcell ${n + 1}`}</td><td>{w.goal}</td></tr>)}
          </tbody></table>
        </div>
      )}
      <div>
        <div className="eyebrow seal-title"><Seal legs={legsOf(plan.posture)} level={plan.posture.level} size={18} />The seal: what each workcell can do, and what stops first</div>
        <CapabilityColumns map={plan.capability_map} />
      </div>
    </div>
  );
}

/** The same plan folded small, for a spawn proposal in the console. */
export function PlanBrief({ plan }: { plan: SpawnPlan }) {
  const [open, setOpen] = useState(false);
  const map = plan.capability_map;
  return (
    <div className={`plan-brief posture-${plan.posture.level}`}>
      <div className="plan-brief-head">
        <Seal legs={legsOf(plan.posture)} level={plan.posture.level} size={34} />
        <div><Level level={plan.posture.level} /><p>{plan.posture.statement}</p></div>
      </div>
      <Facts rows={planFacts(plan).filter(([name]) => !["Web requests", "Model", "Limits"].includes(name))} />
      <button type="button" className="plan-brief-map" onClick={() => setOpen(!open)}>
        <span className="plus">{map.allowed.length} allowed</span><span className="wait-text">{map.gated.length} gated</span><span className="minus">{map.denied.length} denied</span>
        <span className="grow" /><span className="linkish">{open ? "hide the map" : "show the map"}</span>
      </button>
      {open && <CapabilityColumns map={map} compact />}
    </div>
  );
}
