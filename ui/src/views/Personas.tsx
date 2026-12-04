// Personas. A persona is who an agent is: a text that goes into its system prompt. An agent has one or none. The personas
// are files in the library folder on the user's computer. This view is the list, the form that makes one, and the text of one.
import { useState } from "react";
import type { Persona, Snapshot } from "../api.ts";
import { post, remove } from "../api.ts";
import { attempt, go, refresh, useStore } from "../store.ts";
import { Button, Empty, Field, Panel, Sure, shortPath } from "../bits.tsx";

/** Do it, say so, and read the records again. */
async function change<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
  const result = await attempt(work, done);
  if (result !== undefined) await refresh();
  return result;
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The form for one persona. With no persona, it makes a new one. */
function OnePersona({ persona, snapshot, onCancel, onMade }: { persona: Persona | null; snapshot: Snapshot; onCancel?: () => void; onMade?: () => void }) {
  const [name, setName] = useState(persona?.name ?? "");
  const [description, setDescription] = useState(persona?.description ?? "");
  const [text, setText] = useState(persona?.text ?? "");
  const [busy, setBusy] = useState(false);
  const agents = (persona?.agents ?? []).map((id) => ({ id, name: snapshot.cells.find((cell) => cell.id === id)?.name ?? id }));
  /** The Demiurge has this persona also. */
  const ofTheDemiurge = !!persona && snapshot.library?.persona_of_the_demiurge === persona.id;
  const losers = [...agents.map((agent) => agent.name), ...(ofTheDemiurge ? [agents.length ? "the Demiurge" : "The Demiurge"] : [])];
  const changed = !persona || name.trim() !== persona.name || description.trim() !== persona.description || text.trim() !== persona.text;
  const ready = !!name.trim() && !!text.trim() && changed;
  const save = async () => {
    setBusy(true);
    const saved = await change(() => post<Persona>("/api/library/personas", { ...(persona ? { id: persona.id } : {}), name: name.trim(), description: description.trim(), text }), persona ? "The persona is changed" : "The persona is made");
    setBusy(false);
    if (saved && !persona) { onMade?.(); go("personas", saved.id); }
  };
  const takeAway = async () => { if (persona && await change(() => remove(`/api/library/personas/${encodeURIComponent(persona.id)}`), "The persona is removed")) go("personas"); };
  return (
    <Panel title={persona ? persona.name : "New persona"} aside={persona ? <span className="mono faint">{persona.id}.md</span> : onCancel ? <button type="button" className="linkish" onClick={onCancel}>cancel</button> : undefined}>
      <form className="pad stack" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void save(); }}>
        <div className="form-grid">
          <Field label="Name">
            <input value={name} placeholder="Careful reviewer" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Description" hint="One line. It tells you what the persona is for.">
            <input value={description} placeholder="Reads each change two times and says what is wrong." onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Field label="Text" wide hint="This text goes into the system prompt of each agent that has the persona.">
            <textarea rows={14} value={text} placeholder="You are a careful reviewer. You write short sentences. You say what is wrong first." onChange={(e) => setText(e.target.value)} />
          </Field>
        </div>
        <div className="row">
          <span className="dim grow">
            {!persona ? "A new persona is given to no agent. Give it on the page of an agent, or when you spawn agents."
              : agents.length === 0 ? (ofTheDemiurge ? "The Demiurge has this persona. No agent has it." : "No agent has this persona.")
              : <>{agents.length === 1 ? "1 agent has" : `${agents.length} agents have`} this persona: {agents.map((agent, index) => <span key={agent.id}>{index ? ", " : ""}<button type="button" className="linkish mono" onClick={() => go("workcell", agent.id, "boundary")}>{agent.name}</button></span>)}. An agent that runs is told about a change with its next step.{ofTheDemiurge ? " The Demiurge has this persona also." : ""}</>}
          </span>
          {persona && <Sure icon="trash" disabled={busy} sure={losers.length ? `Remove it. ${losers.join(", ")} will have no persona.` : "Remove the persona"} onConfirm={() => void takeAway()}
            title={ofTheDemiurge && !agents.length ? "The Demiurge loses the persona." : ofTheDemiurge ? `These agents and the Demiurge lose the persona: ${agents.map((agent) => agent.name).join(", ")}.` : agents.length ? `These agents lose the persona: ${agents.map((agent) => agent.name).join(", ")}.` : "No agent has this persona."}>Remove</Sure>}
          <button type="submit" className="button button-primary" disabled={!ready || busy}>{persona ? "Save the changes" : "Make the persona"}</button>
        </div>
      </form>
    </Panel>
  );
}

export function PersonasView({ id }: { id?: string }) {
  const snapshot = useStore((s) => s.snapshot);
  const [making, setMaking] = useState(false);
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  const personas = snapshot.library?.personas ?? [];
  const folder = snapshot.library?.folder ?? "";
  const picked = making ? undefined : personas.find((one) => one.id === id) ?? personas[0];
  const ofTheDemiurge = personas.find((one) => one.id === snapshot.library?.persona_of_the_demiurge)?.id ?? "none";
  const giveToTheDemiurge = (persona: string) => void change(() => post("/api/library/persona-of-the-demiurge", { persona }),
    persona === "none" ? "The Demiurge has no persona" : `The Demiurge has the persona ${personas.find((one) => one.id === persona)?.name ?? persona}`);
  return (
    <div className="view">
      <div className="view-head">
        <h1>Personas</h1>
        <span className="sub">A persona is who an agent is: a text that goes into its system prompt. An agent has one persona or none.</span>
      </div>
      <div className="columns narrow-left">
        <div className="stack">
          <Panel title="The persona of the Demiurge">
            <div className="pad">
              <Field label="Persona" hint={"The persona changes how the Demiurge talks to you. It changes nothing in what the Demiurge does. You can also tell the Demiurge in words, for example \"Talk like the ship's cook\"."}>
                <select className="input" value={ofTheDemiurge} onChange={(e) => giveToTheDemiurge(e.target.value)}>
                  <option value="none">No persona</option>
                  {personas.map((persona) => <option key={persona.id} value={persona.id}>{persona.name}</option>)}
                </select>
              </Field>
            </div>
          </Panel>
          <Panel title={`Personas · ${personas.length}`} aside={<Button small icon="plus" disabled={making || personas.length === 0} onClick={() => setMaking(true)}>New persona</Button>}>
            {personas.length === 0 && <Empty title="No persona is in the library">Make one with the form.</Empty>}
            <div className="extension-list">
              {personas.map((persona) => (
                <button key={persona.id} type="button" className={`extension-row ${picked?.id === persona.id ? "on" : ""}`} onClick={() => { setMaking(false); go("personas", persona.id); }}>
                  <span className="row tight"><b>{persona.name}</b><span className="grow" />{ofTheDemiurge === persona.id && <span className="faint small-text nowrap" title="The Demiurge has this persona.">the Demiurge ·</span>}<span className="faint small-text nowrap">{persona.agents.length ? plural(persona.agents.length, "agent", "agents") : "no agent"}</span></span>
                  {persona.description && <span className="dim extension-row-says">{persona.description}</span>}
                </button>
              ))}
            </div>
          </Panel>
          {folder && <div className="dim small-text">The personas are files in <span className="mono">{shortPath(folder)}/personas</span>.</div>}
        </div>
        {picked
          ? <OnePersona key={picked.id} persona={picked} snapshot={snapshot} />
          : <OnePersona key="new" persona={null} snapshot={snapshot} onMade={() => setMaking(false)} onCancel={personas.length ? () => setMaking(false) : undefined} />}
      </div>
    </div>
  );
}
