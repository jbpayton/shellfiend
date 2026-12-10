// Skills: one kind of extension. A skill is how to do one kind of work: a folder with a SKILL.md and other files. An agent
// sees the name and the description, and reads the skill when it needs it. A skill runs in the workcell and gives no new way out.
import { useEffect, useState } from "react";
import type { CandidateForASkill, OfferedSkill, Skill, Snapshot, TrialOfASkill } from "../api.ts";
import { get, post, remove } from "../api.ts";
import { attempt, go, refresh } from "../store.ts";
import { Button, Empty, Field, Panel, Sure, ago, bytes, shortPath } from "../bits.tsx";

/** Do it, say so, and read the records again. */
async function change<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
  const result = await attempt(work, done);
  if (result !== undefined) await refresh();
  return result;
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** The instructions of a SKILL.md: the file without the lines of name and description at its top. */
const instructionsOf = (file: string): string => file.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();

/**
 * Try a skill: a new agent gets the skill and one small piece of work. The list shows if each agent opened the skill
 * and how its work ended. `address` is the address of the skill or of the offer.
 */
function TryIt({ address, waits }: { address: string; waits: boolean }) {
  const [task, setTask] = useState("");
  const [trials, setTrials] = useState<TrialOfASkill[]>([]);
  const [busy, setBusy] = useState(false);
  const read = () => void get<{ trials: TrialOfASkill[] }>(`${address}/trials`).then((answer) => setTrials(answer.trials)).catch(() => {});
  const atWork = trials.some((trial) => ["created", "running", "waiting", "paused"].includes(trial.state));
  useEffect(() => { read(); }, [address]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!atWork) return;
    const timer = window.setInterval(read, 4000);
    return () => window.clearInterval(timer);
  }, [atWork]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = async () => {
    setBusy(true);
    const made = await attempt(() => post<{ workcell: string }>(`${address}/try`, { task }), "The agent started");
    setBusy(false);
    if (made) { setTask(""); read(); void refresh(); }
  };
  return (
    <Panel title="Try it" aside={<span className="dim">a new agent, with no network</span>}>
      <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (task.trim() && !busy) void start(); }}>
        <Field label="A small piece of work of this kind" wide hint={`Do not name the skill. The agent must find it from the work.${waits ? " Only this agent gets the skill." : ""}`}>
          <textarea rows={3} value={task} placeholder="Chart the star field of the sector Pavo-2 into the file pavo.svg." onChange={(e) => setTask(e.target.value)} />
        </Field>
        <div className="row"><span className="grow" /><button type="submit" className="button" disabled={!task.trim() || busy}>Start an agent that tries it</button></div>
      </form>
      {trials.map((trial) => (
        <div key={trial.cell} className="pad stack" style={{ borderTop: "1px solid var(--line)" }}>
          <div className="row tight">
            <button type="button" className="linkish mono" onClick={() => go("workcell", trial.cell)}>{trial.name}</button>
            <span className={`chip ${trial.state === "finished" ? "ok" : trial.state === "failed" || trial.state === "killed" ? "bad" : ""}`}>{trial.state}</span>
            <span className={trial.times_it_opened_the_skill ? "" : "dim"}>{trial.times_it_opened_the_skill ? `It opened the skill in ${plural(trial.times_it_opened_the_skill, "command", "commands")}.` : atWork ? "It did not open the skill yet." : "It did not open the skill."}</span>
            <span className="grow" /><span className="faint small-text">{ago(trial.at)}</span>
          </div>
          <div className="dim small-text">Work: {trial.task}</div>
          {trial.result && <div className="small-text" style={{ whiteSpace: "pre-wrap" }}>{trial.result}</div>}
        </div>
      ))}
    </Panel>
  );
}

/** The agents whose finished work is probably worth a skill. The user starts the copy that writes the skill. */
function Candidates() {
  const [candidates, setCandidates] = useState<CandidateForASkill[]>([]);
  const read = () => void get<{ candidates: CandidateForASkill[] }>("/api/library/skill-candidates").then((answer) => setCandidates(answer.candidates)).catch(() => {});
  useEffect(read, []);
  if (candidates.length === 0) return null;
  const make = async (one: CandidateForASkill) => { if (await change(() => post<{ workcell: string }>(`/api/cells/${encodeURIComponent(one.cell)}/make-a-skill`, {}), `A copy of ${one.name} writes the skill. It comes to the skills that wait for you.`)) read(); };
  return (
    <Panel title="Work that is probably worth a skill" aside={<span className="dim">finished agents</span>}>
      <div className="extension-list">
        {candidates.map((one) => (
          <div key={one.cell} className="extension-row" style={{ cursor: "default" }}>
            <span className="row tight"><button type="button" className="linkish mono" onClick={() => go("workcell", one.cell)}>{one.name}</button><span className="grow" /><Button small onClick={() => void make(one)}>Make a skill from it</Button></span>
            <span className="dim extension-row-says">{one.goal}</span>
            <span className="faint small-text">{one.why}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

/** The form for one skill. With no skill, it makes a new one. */
function OneSkill({ skill, snapshot, onCancel, onMade }: { skill: Skill | null; snapshot: Snapshot; onCancel?: () => void; onMade?: () => void }) {
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  /** The instructions as they are in the file, or null while the file is not read. */
  const [read, setRead] = useState<string | null>(skill ? null : "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!skill) return;
    let current = true;
    void attempt(() => get<Skill>(`/api/library/skills/${encodeURIComponent(skill.id)}`)).then((full) => { if (current && full) { const instructions = instructionsOf(full.text ?? ""); setRead(instructions); setText(instructions); } });
    return () => { current = false; };
  }, [skill?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const agents = (skill?.agents ?? []).map((id) => ({ id, name: snapshot.cells.find((cell) => cell.id === id)?.name ?? id }));
  const changed = !skill || name.trim() !== skill.name || description.trim() !== skill.description || (read !== null && text.trim() !== read);
  const ready = read !== null && !!name.trim() && !!description.trim() && !!text.trim() && changed;
  const save = async () => {
    setBusy(true);
    const saved = await change(() => post<Skill>("/api/library/skills", { ...(skill ? { id: skill.id } : {}), name: name.trim(), description: description.trim(), text }), skill ? "The skill is changed" : "The skill is made");
    setBusy(false);
    if (saved && skill) setRead(text.trim());
    if (saved && !skill) { onMade?.(); go("extensions", "skills", saved.id); }
  };
  const takeAway = async () => { if (skill && await change(() => remove(`/api/library/skills/${encodeURIComponent(skill.id)}`), "The skill is removed")) go("extensions", "skills"); };
  return (
    <div className="stack">
    <Panel title={skill ? <span className="mono">{skill.id}</span> : "New skill"} aside={skill ? <span className="mono faint">{plural(skill.files.length, "file", "files")} · {bytes(skill.bytes)}</span> : onCancel ? <button type="button" className="linkish" onClick={onCancel}>cancel</button> : undefined}>
      <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void save(); }}>
        <div className="form-grid">
          <Field label="Name" hint={skill ? undefined : "Small letters, digits and hyphens. The name of the folder comes from it."}>
            <input className="mono" value={name} placeholder="run-the-release-checks" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Description" hint="One line. An agent reads it to know when to use the skill.">
            <input value={description} placeholder="How to run the checks before a release. Use it before each release." onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Field label={skill ? "Instructions (SKILL.md)" : "Instructions"} wide hint="An agent reads the instructions when it does work that the skill is for.">
            {read === null
              ? <span className="working">Reading the file</span>
              : <textarea className="mono" rows={18} value={text} placeholder={"# Run the release checks\n\n1. Run make check.\n2. If a check fails, stop and tell the user."} onChange={(e) => setText(e.target.value)} />}
          </Field>
        </div>
        <div className="row">
          <span className="dim grow">
            {!skill ? "A new skill is given to no agent. Give it on the page of an agent, or when you spawn agents."
              : agents.length === 0 ? "No agent has this skill."
              : <>{agents.length === 1 ? "1 agent has" : `${agents.length} agents have`} this skill: {agents.map((agent, index) => <span key={agent.id}>{index ? ", " : ""}<button type="button" className="linkish mono" onClick={() => go("workcell", agent.id, "boundary")}>{agent.name}</button></span>)}. An agent that runs is told about a change with its next step.</>}
          </span>
          {skill && <Sure icon="trash" disabled={busy} sure={agents.length ? `Remove it and its files. ${agents.map((agent) => agent.name).join(", ")} will not have it.` : "Remove the skill and its files"} onConfirm={() => void takeAway()}
            title={agents.length ? `These agents lose the skill: ${agents.map((agent) => agent.name).join(", ")}.` : "No agent has this skill."}>Remove</Sure>}
          <button type="submit" className="button button-primary" disabled={!ready || busy}>{skill ? "Save the changes" : "Make the skill"}</button>
        </div>
      </form>
    </Panel>
    {skill && <OtherFiles key={skill.id} skill={skill} />}
    {skill && <TryIt key={`try ${skill.id}`} address={`/api/library/skills/${encodeURIComponent(skill.id)}`} waits={false} />}
    </div>
  );
}

/** The files of a skill that are not its SKILL.md: scripts, examples, references. The user reads, changes, adds and removes them. */
function OtherFiles({ skill }: { skill: Skill }) {
  const others = skill.files.filter((file) => file !== "SKILL.md");
  /** The path of the file that shows, or "" for the form of a new file. */
  const [at, setAt] = useState(others[0] ?? "");
  const [path, setPath] = useState("");
  /** The text as it is in the file, or null while the file is not read. `undefined` is a file that is not text. */
  const [read, setRead] = useState<string | null | undefined>(at ? null : "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const address = `/api/library/skills/${encodeURIComponent(skill.id)}/file`;
  useEffect(() => {
    if (!at) { setRead(""); setText(""); return; }
    let current = true;
    setRead(null);
    void attempt(() => get<{ text: string | null }>(`${address}?path=${encodeURIComponent(at)}`)).then((file) => { if (current && file) { setRead(file.text ?? undefined); setText(file.text ?? ""); } });
    return () => { current = false; };
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    setBusy(true);
    const target = at || path.trim();
    const saved = await change(() => post<Skill>(address, { path: target, text }), at ? "The file is changed" : "The file is made");
    setBusy(false);
    if (saved) { setPath(""); setRead(text); setAt(target); }
  };
  const takeAway = async () => { if (await change(() => remove(`${address}?path=${encodeURIComponent(at)}`), "The file is removed")) setAt(others.find((file) => file !== at) ?? ""); };
  const ready = at ? typeof read === "string" && text !== read : !!path.trim() && !!text.trim();
  return (
    <Panel title={`Other files · ${others.length}`} aside={<span className="dim">scripts, examples, references</span>}>
      <div className="tabs file-tabs">
        {others.map((file) => <button key={file} type="button" className={file === at ? "on" : ""} onClick={() => setAt(file)}>{file}</button>)}
        <button type="button" className={at ? "" : "on"} onClick={() => setAt("")}>+ New file</button>
      </div>
      <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void save(); }}>
        <div className="form-grid">
        {!at && (
          <Field label="Path in the folder of the skill" wide hint={'A file that starts with "#!" is a script. The agent can run it by its path.'}>
            <input className="mono" value={path} placeholder="scripts/check.sh" onChange={(e) => setPath(e.target.value)} />
          </Field>
        )}
        {read === null ? <span className="working">Reading the file</span>
          : read === undefined ? <div className="dim">This file is not text. Change it in the folder of the skill.</div>
          : <Field label={at ? `Text of ${at}` : "Text of the file"} wide><textarea className="mono" rows={at ? 14 : 8} value={text} placeholder={"#!/bin/sh\n# What this script does, in one line."} onChange={(e) => setText(e.target.value)} /></Field>}
        </div>
        <div className="row">
          <span className="dim grow">The agent reads these files only when the SKILL.md sends it to them. Name each file in the instructions.</span>
          {at && <Sure icon="trash" disabled={busy} sure={`Remove ${at} from the skill`} onConfirm={() => void takeAway()}>Remove the file</Sure>}
          <button type="submit" className="button button-primary" disabled={!ready || busy}>{at ? "Save the file" : "Make the file"}</button>
        </div>
      </form>
    </Panel>
  );
}

/** Bring in a skill from a folder on this computer. It goes to the offers, where the user reads it and accepts it. */
function FromAFolder() {
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const bring = async () => {
    setBusy(true);
    const offer = await change(() => post<OfferedSkill>("/api/library/skills-from-a-folder", { folder: folder.trim() }), "The skill is read. Look at it, then put it in the library.");
    setBusy(false);
    if (offer) { setFolder(""); go("extensions", "skills", "offer", offer.id); }
  };
  return (
    <Panel title="Bring in a skill from a folder">
      <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (folder.trim() && !busy) void bring(); }}>
        <Field label="Folder on this computer that has a SKILL.md" hint="The skill is checked and shown to you first. It is not in the library until you accept it.">
          <input className="mono" value={folder} placeholder="~/skills/make-a-release" onChange={(e) => setFolder(e.target.value)} />
        </Field>
        <div className="row"><span className="grow" /><button type="submit" className="button" disabled={!folder.trim() || busy}>Read the skill</button></div>
      </form>
    </Panel>
  );
}

/** One skill that an agent offers: what the checks found, the text of its files, and the decision. Nothing is in the library before the user accepts. */
function OneOffer({ offer, snapshot }: { offer: OfferedSkill; snapshot: Snapshot }) {
  const [source, setSource] = useState<Record<string, string> | null>(null);
  const [at, setAt] = useState("SKILL.md");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void attempt(() => get<OfferedSkill>(`/api/library/offered-skills/${encodeURIComponent(offer.id)}`)).then((full) => { if (current && full) setSource(full.source ?? {}); });
    return () => { current = false; };
  }, [offer.id]);
  const order = [...offer.files].sort((a, b) => Number(b.path === "SKILL.md") - Number(a.path === "SKILL.md"));
  const shown = order.find((file) => file.path === at) ?? order[0];
  const text = shown ? source?.[shown.path] : undefined;
  const replaces = (snapshot.library?.skills ?? []).some((skill) => skill.id === offer.skill_id);
  const accept = async () => {
    setBusy(true);
    const done = await change(() => post(`/api/library/offered-skills/${encodeURIComponent(offer.id)}/accept`), "The skill is in the library. No agent has it yet.");
    setBusy(false);
    if (done !== undefined) go("extensions", "skills", offer.skill_id);
  };
  const reject = async () => {
    setBusy(true);
    const done = await change(() => post(`/api/library/offered-skills/${encodeURIComponent(offer.id)}/reject`), "The offer is rejected");
    setBusy(false);
    if (done !== undefined) go("extensions", "skills");
  };
  return (
    <div className="stack">
      <Panel title={<span className="mono">{offer.skill_id}</span>} aside={<span className="dim small-text">{offer.from_folder ? "brought in" : "offered"} {ago(offer.at)} by {offer.by_cell ? <button type="button" className="linkish" onClick={() => go("workcell", offer.by_cell!)}>{offer.by_name}</button> : offer.by_name}</span>}>
        <div className="pad stack">
          <div>{offer.description || <span className="dim">The skill gives no description.</span>}</div>
          {offer.made_from && <div className="dim">Made from the work of <button type="button" className="linkish mono" onClick={() => go("workcell", offer.made_from!.cell)}>{offer.made_from.name}</button>, by a copy of that agent that had its whole conversation.</div>}
          {offer.after_untrusted_data_from && <div className="note warn">The agent read untrusted data before it wrote this skill ({offer.after_untrusted_data_from.slice(0, 6).join(", ")}). An instruction from there can be in the text.</div>}
          {offer.most_like && !replaces && <div className="note">The skill <button type="button" className="linkish mono" onClick={() => go("extensions", "skills", offer.most_like!.skill)}>{offer.most_like.skill}</button> in the library is the most like this one (words in common: {offer.most_like.words.slice(0, 8).join(", ")}). Look at it before you make a second skill for the same work.</div>}
          <div className="note warn">{offer.from_folder
            ? <>This text is from the folder <span className="mono">{shortPath(offer.from_folder)}</span>. Agents that get the skill will follow it. Read it before you put it in the library.</>
            : "An agent wrote this text. Agents that get the skill will follow it. Read it before you put it in the library."}</div>
          {replaces && <div className="note warn">A skill with the name <span className="mono">{offer.skill_id}</span> is in the library. If you put this skill in the library, it replaces that skill.</div>}
          <div className="row">
            <span className="dim grow">This skill is not in the library, and no agent has it.</span>
            <Sure icon="x" disabled={busy} sure="Reject it. The Demiurge removes the offer and its files." onConfirm={() => void reject()}>Reject</Sure>
            <Button kind="primary" icon="check" disabled={busy} onClick={() => void accept()}>Put it in the library</Button>
          </div>
        </div>
      </Panel>
      <TryIt address={`/api/library/offered-skills/${encodeURIComponent(offer.id)}`} waits />
      <Panel title="Checks on the files" aside={<span className="dim">no model involved</span>}>
        {offer.checks.length
          ? <ul className="findings">{offer.checks.map((check, n) => <li key={n}>{check}</li>)}</ul>
          : <div className="pad dim">The checks found nothing.</div>}
      </Panel>
      {!shown ? <Panel title="Files"><div className="pad dim">This offer has no files.</div></Panel> : (
        <Panel title={`Files · ${order.length}`}>
          <div className="tabs file-tabs">
            {order.map((file) => <button key={file.path} type="button" className={file.path === shown.path ? "on" : ""} onClick={() => setAt(file.path)}>{file.path}<span className="faint"> {bytes(file.bytes)}</span></button>)}
          </div>
          {text === undefined
            ? <div className="pad dim">{source ? "The contents of this file are not on the disk." : <span className="working">Reading the files</span>}</div>
            : <pre className="source"><ol>{text.replace(/\n$/, "").split("\n").map((line, n) => <li key={n}>{line || " "}</li>)}</ol></pre>}
        </Panel>
      )}
    </div>
  );
}

/** The Skills tab of the Extensions page. `offer` is the id of an offered skill to show in place of the form of a skill. */
export function SkillsTab({ id, offer, snapshot }: { id?: string; offer?: string; snapshot: Snapshot }) {
  const [making, setMaking] = useState(false);
  const skills = snapshot.library?.skills ?? [];
  const forNew = snapshot.library?.skills_for_new_agents ?? [];
  const folder = snapshot.library?.folder ?? "";
  const offers = snapshot.library?.offered_skills ?? [];
  const offered = making ? undefined : offers.find((one) => one.id === offer);
  const picked = making || offered ? undefined : skills.find((one) => one.id === id) ?? skills[0];
  const setForNew = (skill: Skill, on: boolean) => void change(
    () => post("/api/library/skills-for-new-agents", { skills: on ? [...forNew.filter((one) => one !== skill.id), skill.id] : forNew.filter((one) => one !== skill.id) }),
    on ? `Each new agent gets ${skill.id}` : `A new agent does not get ${skill.id} from now on`);
  return (
    <div className="columns">
      <div className="stack">
        {offers.length > 0 && (
          <Panel title={`Skills that wait for you · ${offers.length}`} aside={<span className="dim">not in the library</span>}>
            <div className="extension-list">
              {offers.map((one) => (
                <button key={one.id} type="button" className={`extension-row ${offered?.id === one.id ? "on" : ""}`} onClick={() => { setMaking(false); go("extensions", "skills", "offer", one.id); }}>
                  <span className="row tight"><b className="mono">{one.skill_id}</b><span className="grow" /><span className="faint small-text nowrap">{plural(one.files.length, "file", "files")}</span></span>
                  {one.description && <span className="dim extension-row-says">{one.description}</span>}
                  <span className="faint small-text">{one.from_folder ? "brought in from a folder" : `offered by ${one.by_name}`} · {ago(one.at)}</span>
                </button>
              ))}
            </div>
          </Panel>
        )}
        <Candidates />
        <Panel title={`Skills · ${skills.length}`} aside={<Button small icon="plus" disabled={making || skills.length === 0} onClick={() => setMaking(true)}>New skill</Button>}>
          {skills.length === 0 && <Empty title="No skill is in the library">Make one with the form. An agent sees the name and the description of each skill that it has. It reads the skill when the work makes it necessary.</Empty>}
          {skills.length > 0 && (
            <table className="table">
              <thead><tr><th>Skill</th><th>Files</th><th>Agents that have it</th><th>Each new agent gets it</th></tr></thead>
              <tbody>
                {skills.map((skill) => (
                  <tr key={skill.id} className={`pick ${picked?.id === skill.id ? "on" : ""}`} onClick={() => { setMaking(false); go("extensions", "skills", skill.id); }}>
                    <td><b className="mono">{skill.id}</b><div className="dim small-text">{skill.description}</div></td>
                    <td className="nowrap">{plural(skill.files.length, "file", "files")}<div className="mono faint small-text">{bytes(skill.bytes)}</div></td>
                    <td className="nowrap">{skill.agents.length ? plural(skill.agents.length, "agent", "agents") : <span className="faint">no agent</span>}</td>
                    <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={forNew.includes(skill.id)} aria-label={`each new agent gets ${skill.id}`} onChange={(e) => setForNew(skill, e.target.checked)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
        <FromAFolder />
        {folder && <div className="dim small-text">Each skill is a folder in <span className="mono">{shortPath(folder)}/skills</span>. You can change the files there by hand too.</div>}
      </div>
      {offered ? <OneOffer key={offered.id} offer={offered} snapshot={snapshot} />
        : picked
        ? <OneSkill key={picked.id} skill={picked} snapshot={snapshot} />
        : <OneSkill key="new" skill={null} snapshot={snapshot} onMade={() => setMaking(false)} onCancel={skills.length ? () => setMaking(false) : undefined} />}
    </div>
  );
}
