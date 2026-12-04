// Extensions: the family of skills, tools and plugins. The Tools tab shows each tool: code that an agent wrote to add a capability.
// A tool does not run until a person installs it. This view is where that person reads what it is, what the checks and the reviewer said, and decides.
import { useEffect, useState } from "react";
import { PluginsTab } from "./Plugins.tsx";
import type { Extension, GateLevel, Snapshot } from "../api.ts";
import { get, post, remove } from "../api.ts";
import { attempt, go, onEvent, say, useStore } from "../store.ts";
import { Button, Empty, Facts, GateChip, Icon, Panel, Sure, ago, bytes, useTick } from "../bits.tsx";
import { GateSelect } from "./Workcell.tsx";
import { SkillsTab } from "./Skills.tsx";

const GROUPS: [string, Extension["state"][], string][] = [
  ["Waiting for a decision", ["draft", "reviewed"], "An agent submitted these. They are not installed."],
  ["Installed", ["installed"], "Agents can call their capabilities through the gates of their workcells."],
  ["Rejected", ["rejected"], "The Demiurge keeps these to show you what was rejected."],
  ["Removed", ["removed"], "These are uninstalled. The record stays."],
];
const VERDICT: Record<string, { tone: string; label: string }> = {
  pass: { tone: "good", label: "reviewer: pass" },
  concerns: { tone: "wait", label: "reviewer: concerns" },
  reject: { tone: "bad", label: "reviewer: reject" },
};
const STATE_TONE: Record<string, string> = { draft: "wait", reviewed: "wait", installed: "good", rejected: "bad", removed: "" };

function VerdictChip({ extension }: { extension: Extension }) {
  if (!extension.review) return <span className="chip">not reviewed</span>;
  const verdict = VERDICT[extension.review.verdict] ?? { tone: "", label: extension.review.verdict };
  return <span className={`chip ${verdict.tone}`}>{verdict.label}</span>;
}

function Files({ extension, source }: { extension: Extension; source: Record<string, string> | null }) {
  const order = [...extension.files].sort((a, b) => Number(b.path === "manifest.json") - Number(a.path === "manifest.json"));
  const [at, setAt] = useState("manifest.json");
  const shown = order.find((file) => file.path === at) ?? order[0];
  if (!shown) return <Panel title="Files"><div className="pad dim">This record has no files left.</div></Panel>;
  const text = source?.[shown.path];
  return (
    <Panel title={`Files · ${order.length}`} aside={<span className="mono faint" title={extension.content_hash}>sha256 {extension.content_hash.slice(0, 12)}</span>}>
      <div className="tabs file-tabs">
        {order.map((file) => <button key={file.path} type="button" className={file.path === shown.path ? "on" : ""} onClick={() => setAt(file.path)}>{file.path}<span className="faint"> {bytes(file.bytes)}</span></button>)}
      </div>
      {text === undefined
        ? <div className="pad dim">{source ? "The contents of this file are no longer on the disk." : <span className="working">Reading the files</span>}</div>
        : <pre className="source"><ol>{text.replace(/\n$/, "").split("\n").map((line, n) => <li key={n}>{line || " "}</li>)}</ol></pre>}
    </Panel>
  );
}

function Decide({ extension, snapshot }: { extension: Extension; snapshot: Snapshot }) {
  const [gates, setGates] = useState<Record<string, GateLevel>>({});
  const [grant, setGrant] = useState(true);
  const [despite, setDespite] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  useEffect(() => { setGates({}); setDespite(false); setNote(""); }, [extension.id]);
  const act = async (label: string, work: () => Promise<unknown>, done: string) => { setBusy(label); await attempt(work, done); setBusy(""); };
  const state = extension.state;
  const stale = !!extension.review && extension.review.content_hash !== extension.content_hash;
  const missing = extension.manifest.credentials.filter((name) => !snapshot.credentials.some((c) => c.name === name));
  const why = !extension.review ? "It is not reviewed yet."
    : stale ? "The files changed after the review. Review it again first."
    : missing.length ? `It needs credentials that are not stored: ${missing.join(", ")}.`
    : state === "rejected" && !despite ? "The reviewer rejected it. To install it, select the box first."
    : "";
  return (
    <Panel title="Capabilities and their gates" aside={<span className="dim">{state === "installed" ? "as installed" : "select before you install"}</span>}>
      <table className="table compact capability-gates">
        <thead><tr><th>Capability</th><th>What it does</th><th>Gate</th></tr></thead>
        <tbody>
          {extension.manifest.capabilities.map((capability) => (
            <tr key={capability.name}>
              <td className="mono nowrap">{capability.name}<div className="faint small-text">{capability.risk.replace(/_/g, " ")}</div></td>
              <td>{capability.description}
                {Object.keys(capability.arguments ?? {}).length > 0 && <div className="mono faint small-text">{Object.entries(capability.arguments).map(([name, what]) => `${name}: ${what}`).join(" · ")}</div>}</td>
              <td>{state === "installed" || state === "removed"
                ? <GateChip gate={extension.gates[capability.name] ?? "approval"} />
                : <GateSelect value={gates[capability.name] ?? extension.gates[capability.name] ?? "approval"} levels={snapshot.vocabulary.gate_levels} onChange={(gate) => setGates({ ...gates, [capability.name]: gate as GateLevel })} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {(state === "draft" || state === "reviewed" || state === "rejected") && (
        <div className="pad stack decide">
          {state === "rejected" && (
            <label className="check despite"><input type="checkbox" checked={despite} onChange={(e) => setDespite(e.target.checked)} />
              <span>Install it. {extension.review?.verdict === "reject" ? "The reviewer said no, " : "It was rejected, "}but this is my decision.</span></label>
          )}
          <label className="check"><input type="checkbox" checked={grant} onChange={(e) => setGrant(e.target.checked)} /><span>Also give its capabilities to the workcells that exist now</span></label>
          <div className="row">
            <input className="input small grow" placeholder="Note for the record (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button kind="primary" icon="check" disabled={!!why || !!busy} title={why || "Start its machine. Agents can then call its capabilities."}
              onClick={() => act("installing", () => post(`/api/extensions/${extension.id}/install`, { gates, grant_to_existing_cells: grant, despite_rejection: despite, note }), `${extension.name} is installed`)}>
              {busy === "installing" ? "Installing…" : state === "rejected" ? "Install anyway" : "Install"}</Button>
            {state !== "rejected" && <Button kind="danger" icon="x" disabled={!!busy} onClick={() => act("rejecting", () => post(`/api/extensions/${extension.id}/reject`, { note }), `${extension.name} is rejected`)}>Reject</Button>}
            <Sure icon="trash" sure="Remove the record and its files" disabled={!!busy} onConfirm={() => act("deleting", async () => { await remove(`/api/extensions/${extension.id}`); go("extensions"); }, `The record of ${extension.name} is removed`)}>Remove the record</Sure>
          </div>
          {why && <div className="note warn">{why}</div>}
        </div>
      )}
      {state === "installed" && (
        <div className="pad row">
          <span className="dim grow">It runs in its own machine{extension.machine_id ? <> (<button type="button" className="linkish" onClick={() => go("machines", extension.machine_id!)}>{snapshot.machines.find((m) => m.id === extension.machine_id)?.name ?? extension.machine_id}</button>)</> : null} and can reach only the hosts above. It was installed {ago(extension.installed_at)}.{extension.note ? ` Note: ${extension.note}` : ""}</span>
          <Sure icon="x" sure="Uninstall it. Its capabilities then do not exist." disabled={!!busy} onConfirm={() => act("uninstalling", () => post(`/api/extensions/${extension.id}/uninstall`), `${extension.name} is uninstalled`)}>Uninstall</Sure>
        </div>
      )}
      {state === "removed" && (
        <div className="pad row">
          <span className="dim grow">It is uninstalled{extension.note ? `: ${extension.note}` : ""}. To use it again, an agent must submit it again.</span>
          <Sure icon="trash" sure="Remove the record and its files" disabled={!!busy} onConfirm={() => act("deleting", async () => { await remove(`/api/extensions/${extension.id}`); go("extensions"); }, `The record of ${extension.name} is removed`)}>Remove the record</Sure>
        </div>
      )}
    </Panel>
  );
}

function Detail({ extension, snapshot }: { extension: Extension; snapshot: Snapshot }) {
  const [more, setMore] = useState<{ id: string; source: Record<string, string>; submitted_by: string | null } | null>(null);
  const [reviewing, setReviewing] = useState("");
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let live = true;
    get<Extension>(`/api/extensions/${extension.id}`).then((full) => { if (live) setMore({ id: extension.id, source: full.source ?? {}, submitted_by: full.submitted_by ?? null }); }).catch((error) => { if (live) setProblem(say(error)); });
    return () => { live = false; };
  }, [extension.id, extension.content_hash, extension.state]);
  // A review runs in the background: it ends with a new review on the record, or with an event that says why not.
  useEffect(() => { if (reviewing && extension.review?.at !== reviewing) setReviewing(""); }, [extension.review?.at, reviewing]);
  useEffect(() => onEvent((event) => { if (event.type === "extension.review_failed" && event.details?.extension_id === extension.id) { setReviewing(""); setProblem(event.summary); } }), [extension.id]);
  const review = extension.review, test = extension.test;
  const source = more?.id === extension.id ? more.source : null;
  const by = more?.id === extension.id ? more.submitted_by : null;
  const stale = !!review && review.content_hash !== extension.content_hash;
  const canReview = extension.state !== "installed" && extension.state !== "removed";
  const askReview = async () => {
    setProblem(""); setReviewing(review?.at ?? "none");
    try { await post(`/api/extensions/${extension.id}/review`); } catch (error) { setReviewing(""); setProblem(say(error)); }
  };
  return (
    <div className="stack extension">
      <div className="extension-head">
        <Icon name="book" size={18} />
        <h2 className="mono">{extension.name}</h2>
        <span className="mono dim">{extension.manifest.version}</span>
        <span className={`chip ${STATE_TONE[extension.state]}`}>{extension.state}</span>
        <VerdictChip extension={extension} />
        <span className="grow" />
        <span className="dim small-text">submitted {ago(extension.submitted_at)}{extension.submitted_by_cell && <> by <button type="button" className="linkish" onClick={() => go("workcell", extension.submitted_by_cell!)}>{by ?? extension.submitted_by_cell}</button></>}</span>
      </div>
      <p className="extension-purpose">{extension.manifest.description || <span className="dim">The manifest gives no description.</span>}</p>
      {problem && <div className="note bad">{problem}</div>}

      <div className="columns extension-facts">
        <Panel title="What it can reach">
          <Facts rows={[
            ["Hosts", extension.manifest.network.hosts.length ? <span className="mono">{extension.manifest.network.hosts.join(", ")}</span> : <span className="dim">none: it has no network</span>],
            ["Credentials", extension.manifest.credentials.length
              ? <span>{extension.manifest.credentials.map((name) => <span key={name} className={`chip ${snapshot.credentials.some((c) => c.name === name) ? "wait" : "bad"}`} title={snapshot.credentials.some((c) => c.name === name) ? "It is stored. The Demiurge adds the secret to the request. The code does not see the secret." : "No credential with this name is stored"}>{name}{snapshot.credentials.some((c) => c.name === name) ? "" : " · not stored"}</span>)}</span>
              : <span className="dim">none asked for</span>],
            ["Runs", <span className="dim">in its own machine, one process for each call</span>],
          ]} />
        </Panel>
        <Panel title="Checks on the files" aside={<span className="dim">no model involved</span>}>
          {extension.checks.length
            ? <ul className="findings">{extension.checks.map((check, n) => <li key={n}>{check}</li>)}</ul>
            : <div className="pad dim">The checks found no problem with the sizes, the file types, hidden characters or the manifest.</div>}
        </Panel>
      </div>

      <div className="columns extension-facts">
        <Panel title="Its own test, run in its machine" aside={test ? <span className={test.passed ? "plus" : test.passed === false ? "minus" : "dim"}>{test.passed ? "passed" : test.passed === false ? "failed" : "did not run"}</span> : undefined}>
          {test
            ? <>
                <Facts rows={[
                  ["Command", <span className="mono">{test.command || "none named"}</span>],
                  ["Reached", test.reached.length ? <span className="mono">{test.reached.join(", ")}</span> : <span className="dim">no host</span>],
                  ["Refused", test.refused.length ? <span className="mono minus">{test.refused.join(", ")}</span> : <span className="dim">nothing: it tried no host that is not in the manifest</span>],
                  ["When", <span className="dim">{ago(test.at)}</span>],
                ]} />
                {test.output_tail.trim() && <pre className="test-tail">{test.output_tail.trim()}</pre>}
              </>
            : <div className="pad dim">The test did not run yet. It runs as part of the review, and can reach only the hosts in the manifest.</div>}
        </Panel>
        <Panel title="The reviewer" aside={canReview ? <Button small icon="refresh" disabled={!!reviewing} onClick={askReview}>{reviewing ? "Reviewing…" : review ? "Review again" : "Review it"}</Button> : undefined}>
          {review
            ? <div className={`pad stack verdict verdict-${review.verdict}`}>
                <div className="row"><VerdictChip extension={extension} /><span className="dim small-text">{review.model ? <>model <span className="mono">{review.model}</span> · </> : null}{ago(review.at)}</span></div>
                <p>{review.summary}</p>
                {review.findings.length > 0 && <ul className="findings bare">{review.findings.map((finding, n) => <li key={n}>{finding}</li>)}</ul>}
                {stale && <div className="note warn">The files changed after this review. The review describes an older version.</div>}
                <div className="faint small-text">This is the opinion of a model, not a guarantee. The gates below apply, whatever the model said.</div>
              </div>
            : <div className="pad dim">{reviewing ? <span className="working">Running its test and reading its code</span> : "This code is not reviewed yet."}</div>}
        </Panel>
      </div>

      <Decide extension={extension} snapshot={snapshot} />
      <Files extension={extension} source={source} />
    </div>
  );
}

/** The kinds of extension are the tabs: skills (see Skills.tsx) and tools. The route with no kind shows the tools, so that older links work.
 *  `extensions/skills/offer/<id>` shows one skill that an agent offers: `id` is then "offer" and `sub` is the id of the offer. */
export function ExtensionsView({ id, kind, sub }: { id?: string; kind?: "skills" | "tools" | "plugins"; sub?: string }) {
  useTick(20000);
  const snapshot = useStore((s) => s.snapshot);
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  const all = snapshot.extensions;
  const waiting = all.filter((e) => e.state === "draft" || e.state === "reviewed");
  const picked = all.find((e) => e.id === id) ?? waiting[0] ?? all.find((e) => e.state === "installed") ?? all[0];
  const skills = snapshot.library?.skills ?? [];
  const offered = snapshot.library?.offered_skills?.length ?? 0;
  const here = kind ?? (id || all.length ? "tools" : "skills");
  return (
    <div className="view">
      <div className="view-head">
        <h1>Extensions</h1>
        <span className="sub">A skill is instructions and files that an agent reads in its boundary. A tool is code that runs outside the workcell, can use a credential, and gets a review. A plugin is code that adds to the Demiurge or to the cockpit, and only you turn it on.</span>
      </div>
      <div className="tabs" style={{ marginBottom: 12 }}>
        <button type="button" className={here === "skills" ? "on" : ""} onClick={() => go("extensions", "skills")}>Skills <span className={`count ${offered ? "wait" : ""}`}>{offered ? `${skills.length} · ${offered} offered` : skills.length}</span></button>
        <button type="button" className={here === "tools" ? "on" : ""} onClick={() => go("extensions", "tools")}>Tools <span className={`count ${waiting.length ? "wait" : ""}`}>{waiting.length ? `${waiting.length} wait${waiting.length === 1 ? "s" : ""}` : all.length}</span></button>
        <button type="button" className={here === "plugins" ? "on" : ""} onClick={() => go("extensions", "plugins")}>Plugins <span className="count">{(snapshot.plugins ?? []).filter((plugin) => plugin.on).length ? `${(snapshot.plugins ?? []).filter((plugin) => plugin.on).length} on` : (snapshot.plugins ?? []).length}</span></button>
      </div>
      {here === "plugins" ? <PluginsTab snapshot={snapshot} /> : here === "skills" ? <SkillsTab id={id} offer={id === "offer" ? sub : undefined} snapshot={snapshot} />
        : all.length === 0
        ? <div className="panel"><Empty title="No tool is submitted">An agent writes a tool with <span className="mono">sf extension new &lt;name&gt;</span> and sends it with <span className="mono">sf extension submit</span>. The tool then shows here, tested and reviewed, and you install it or reject it.</Empty></div>
        : <div className="columns narrow-left extensions">
            <div className="stack">
              {GROUPS.map(([title, states, says]) => {
                const list = all.filter((e) => states.includes(e.state));
                if (!list.length) return null;
                return (
                  <Panel key={title} title={`${title} · ${list.length}`}>
                    <div className="extension-list" title={says}>
                      {list.map((extension) => (
                        <button key={extension.id} type="button" className={`extension-row ${picked?.id === extension.id ? "on" : ""}`} onClick={() => go("extensions", extension.id)}>
                          <span className="row tight"><b className="mono">{extension.name}</b><span className="mono faint">{extension.manifest.version}</span><span className="grow" /><VerdictChip extension={extension} /></span>
                          <span className="dim extension-row-says">{extension.manifest.description}</span>
                          <span className="faint small-text">{extension.manifest.capabilities.length} {extension.manifest.capabilities.length === 1 ? "capability" : "capabilities"} · {extension.manifest.network.hosts.join(", ") || "no network"} · {ago(extension.installed_at ?? extension.submitted_at)}</span>
                        </button>
                      ))}
                    </div>
                  </Panel>
                );
              })}
            </div>
            {picked && <Detail key={picked.id} extension={picked} snapshot={snapshot} />}
          </div>}
    </div>
  );
}
