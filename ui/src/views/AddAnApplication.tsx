// A machine that runs gets an application. The machine stops and starts again for it, so this says what that means
// for this machine before the user starts it: the files stay, the open programs close, and its agents continue.
import { useEffect, useState } from "react";
import type { Cell, Machine, Recipe } from "../api.ts";
import { get, post } from "../api.ts";
import { say, toast } from "../store.ts";
import { Button } from "../bits.tsx";

export function AddAnApplication({ machine, cells }: { machine: Machine; cells: Cell[] }) {
  const [open, setOpen] = useState(false);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [another, setAnother] = useState("");
  const [working, setWorking] = useState(false);
  useEffect(() => { if (open) void get<{ applications: Recipe[] }>("/api/applications").then((answer) => setRecipes(answer.applications)).catch(() => {}); }, [open]);
  if (!machine.applications || machine.state !== "running" || machine.extension_id) return null;
  if (!open) return <Button small icon="plus" onClick={() => setOpen(true)}>Add an application</Button>;
  const notThere = recipes.filter((recipe) => !machine.applications!.includes(recipe.name));
  const atWork = cells.filter((cell) => cell.machine_id === machine.id && ["running", "waiting"].includes(cell.state) && !cell.extension_id).map((cell) => cell.name);
  const install = async () => {
    setWorking(true);
    try {
      const did = await post<{ added: string[]; setup_agent?: string }>(`/api/machines/${machine.id}/applications`, { names: chosen, another: another.trim() });
      if (did.added.length) toast("ok", `${machine.name} runs again, with ${did.added.join(" and ")}.`);
      if (did.setup_agent) toast("ok", `The setup agent ${did.setup_agent} finds out how to install ${another.trim()}. It asks you before ${machine.name} gets it.`);
      setChosen([]); setAnother(""); setOpen(false);
    } catch (error) { toast("bad", say(error)); }
    setWorking(false);
  };
  return (
    <div className="field" style={{ marginTop: 6 }}>
      {notThere.map((recipe) => (
        <label key={recipe.name} className="check" style={{ alignItems: "baseline", height: "auto", padding: "3px 0" }}>
          <input type="checkbox" disabled={working} checked={chosen.includes(recipe.name)} onChange={(e) => setChosen(e.target.checked ? [...chosen, recipe.name] : chosen.filter((name) => name !== recipe.name))} />
          <span style={{ minWidth: 0 }}><span>{recipe.title}</span><span className="field-hint" style={{ display: "block" }}>{recipe.about}</span></span>
        </label>
      ))}
      <input className="input small" style={{ marginTop: 6 }} disabled={working} placeholder="Another application: its name" value={another} onChange={(e) => setAnother(e.target.value)} />
      <span className="field-hint">For an application that is not in the list, a setup agent finds out how to install it. You read its install script first.</span>
      <div className="note warn" style={{ marginTop: 8 }}>
        {working ? `The Demiurge installs it. ${machine.name} starts again when it is done. This can take some minutes.`
          : `${machine.name} stops for some minutes and starts again. Its files stay. Each program that is open on it closes.${atWork.length ? ` ${atWork.join(", ")} ${atWork.length === 1 ? "stops" : "stop"} for that time and then ${atWork.length === 1 ? "continues" : "continue"}.` : ""}`}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <Button kind="primary" small disabled={working || (!chosen.length && !another.trim())} onClick={() => void install()}>Install and restart</Button>
        <Button kind="ghost" small disabled={working} onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
