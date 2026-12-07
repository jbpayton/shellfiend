// Plugins: the list of them with the switch for each (a tab of the Extensions page), and the page of one plugin.
// The cockpit part of a plugin is plain JavaScript that the Demiurge gives out. It is loaded here while the cockpit
// runs, so a new plugin needs no build of the cockpit.
import { useEffect, useRef, useState } from "react";
import { call, get, post, token, type Plugin, type Snapshot } from "../api.ts";
import { compile, go, refresh, stateNow, toast, useStore, watchState } from "../store.ts";
import { Button, Empty, Panel, Sure } from "../bits.tsx";

export function PluginsTab({ snapshot }: { snapshot: Snapshot }) {
  const [busy, setBusy] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  useEffect(() => { void get<{ folders: string[] }>("/api/plugins").then((found) => setFolders(found.folders)).catch(() => {}); }, []);
  const plugins = snapshot.plugins ?? [];
  const set = async (plugin: Plugin, on: boolean) => {
    setBusy(plugin.id);
    try { await post(`/api/plugins/${plugin.id}`, { on }); toast("ok", `${plugin.name} is ${on ? "on" : "off"}`); await refresh(); }
    catch (error) { toast("bad", String((error as Error).message || error)); await refresh(); }
    finally { setBusy(""); }
  };
  return (
    <div className="stack">
      <div className="note">A plugin is code that adds to the Demiurge, to the cockpit, or to both. Its server part runs with the full reach of the Demiurge, thus turn on only a plugin that you trust. While a plugin is off, agents do not have its commands, and nothing of it is in their conversation.</div>
      {plugins.length === 0
        ? <Panel><Empty title="No plugin was found">Put the folder of a plugin in one of the folders below. No build and no restart is necessary.</Empty></Panel>
        : plugins.map((plugin) => (
          <Panel key={plugin.folder} title={<>{plugin.name} <span className="dim">{plugin.version ?? ""}</span></>} aside={<span className={plugin.on ? "tests-passed" : "dim"}>{plugin.on ? "on" : "off"}</span>}>
            <div className="pad stack">
              <div>{plugin.description || "This plugin has no description."}</div>
              <div className="dim mono">{plugin.folder}{plugin.shipped ? " · comes with Shellfiend" : " · put there by you"}</div>
              {plugin.on && plugin.capabilities.length > 0 && <div className="dim">Commands that each agent has: <span className="mono">{plugin.capabilities.join(", ")}</span></div>}
              {plugin.problem && <div className="note bad">{plugin.problem}</div>}
              <div className="row">
                {plugin.on
                  ? <>
                      {plugin.cockpit && <Button kind="primary" onClick={() => go("plugin", plugin.id)}>Open its page</Button>}
                      <Button disabled={busy === plugin.id} onClick={() => void set(plugin, false)}>Turn off</Button>
                    </>
                  : !plugin.problem?.startsWith("plugin.json") && <Sure icon="check" sure="Turn it on. Its code runs with the reach of the Demiurge." disabled={busy === plugin.id} onConfirm={() => void set(plugin, true)}>Turn on</Sure>}
              </div>
            </div>
          </Panel>
        ))}
      <div className="dim">The Demiurge looks for plugins in: {folders.map((folder) => <span key={folder} className="mono">{folder} </span>)}</div>
    </div>
  );
}

/**
 * What the cockpit part of a plugin gets. The paths of the plugin, its files, the conversation with the Demiurge and
 * the speech of the cockpit. It is the same for the page of a plugin and for its part in the dock.
 */
function hostFor(id: string, rest: string[], onChange: (tell: () => void) => () => void) {
  const bytes = async (path: string, init?: RequestInit): Promise<Response> => {
    const response = await fetch(path, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) } });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `status ${response.status}`);
    return response;
  };
  const file = async (path: string): Promise<Blob> => (await bytes(`/api/plugins/${id}/file/${path.split("/").map(encodeURIComponent).join("/")}`)).blob();
  return {
    get: (path: string) => get(`/api/plugins/${id}/x/${path}`), post: (path: string, body: unknown) => post(`/api/plugins/${id}/x/${path}`, body),
    go, toast, route: rest, onChange,
    /** A file in the folder of the plugin, or with "+" in front one that its server part named. */
    file,
    /** A JavaScript module in the folder of the plugin, loaded: `const { THREE } = await host.module("vendor/three.js")`. */
    module: async (path: string): Promise<any> => {
      const address = URL.createObjectURL(new Blob([await (await file(path)).text()], { type: "text/javascript" }));
      try { return await import(/* @vite-ignore */ address); } finally { URL.revokeObjectURL(address); }
    },
    /** The conversation of the user with the Demiurge, as the dock shows it. */
    demiurge: {
      conversation: () => stateNow().console.map((entry) => ({ id: entry.id, at: entry.at, source: entry.source, heard: entry.heard, status: entry.status, reply: entry.reply || entry.unclear || "", proposals: entry.proposals.length, error: entry.error ?? "", not_done: (entry.results ?? []).filter((result) => !result.ok).length, report: entry.report?.says ?? "" })),
      say: (text: string, source: "typed" | "voice" = "typed") => compile(text, source),
      requestsInLine: () => stateNow().requestsInLine,
      agents: () => (stateNow().snapshot?.cells ?? []).filter((cell) => !cell.extension_id).map((cell) => ({ id: cell.id, name: cell.name, state: cell.state, status_line: cell.status_line })),
      waitingForTheUser: () => (stateNow().snapshot?.approvals.pending.length ?? 0) + (stateNow().snapshot?.questions?.length ?? 0),
    },
    /** f is called at each change of the state of the cockpit. It gives back the function that stops the calls. */
    watch: (tell: () => void) => watchState(tell),
    speech: {
      canSpeak: () => !!stateNow().snapshot?.settings.speech?.speaks, canListen: () => stateNow().snapshot?.settings.speech?.listens !== false,
      /** Which speech servers answer, and how far a start of them by the Demiurge is. Null before the cockpit knows. */
      state: () => stateNow().snapshot?.settings.speech ?? null,
      /** Ask the Demiurge to start the speech servers on this computer. `state()` says how far it is. */
      start: async (): Promise<void> => { await call("POST", "/api/speech/start"); },
      /** The sound of a text from the server that speaks, to play and to look at. The plugin plays it. */
      speak: async (text: string, voice?: string): Promise<Blob> => (await bytes("/api/voice/speak", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, ...(voice ? { voice } : {}) }) })).blob(),
      /** The words in a recording. */
      transcribe: async (audio: Blob): Promise<string> => (await call<{ text: string }>("POST", "/api/voice/transcribe", undefined, { type: audio.type.split(";")[0], data: audio })).text,
    },
    theme: () => document.documentElement.dataset.theme ?? "",
  };
}

/** Load the cockpit part of a plugin and give one of its functions the element to draw in. */
function usePartOfAPlugin(id: string, on: boolean, name: "mount" | "mountInDock", rest: string[]) {
  const place = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState("");
  // The cockpit tells the plugin when an event came from the Demiurge, a short time after the last one.
  const lastEvent = useStore((s) => (s.events.length ? s.events[s.events.length - 1].seq : 0));
  const changed = useRef(new Set<() => void>());
  useEffect(() => {
    const timer = setTimeout(() => { for (const tell of changed.current) tell(); }, 400);
    return () => clearTimeout(timer);
  }, [lastEvent]);
  useEffect(() => {
    if (!on || !place.current) return;
    let unmount: (() => void) | void, closed = false;
    const host = hostFor(id, rest, (tell) => { changed.current.add(tell); return () => changed.current.delete(tell); });
    void (async () => {
      try {
        const { code } = await get<{ code: string }>(`/api/plugins/${id}/cockpit`);
        const address = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
        const module = await import(/* @vite-ignore */ address);
        URL.revokeObjectURL(address);
        if (closed || !place.current) return;
        if (typeof module[name] !== "function") throw new Error(`the cockpit part of the plugin has no function ${name}`);
        unmount = module[name](place.current, host);
        setProblem("");
      } catch (error) { setProblem(String((error as Error).message || error)); }
    })();
    return () => { closed = true; changed.current.clear(); try { unmount?.(); } catch { /* the plugin is gone */ } };
  }, [id, on]);
  return { place, problem };
}

/** The part of one plugin at the top of the conversation with the Demiurge in the dock. */
function PluginInTheDock({ id }: { id: string }) {
  const { place, problem } = usePartOfAPlugin(id, true, "mountInDock", []);
  return <>{problem && <div className="note bad">The part of the plugin {id} did not load: {problem}</div>}<div ref={place} className="plugin-in-dock" /></>;
}
/** Each plugin that is on and has a part for the dock. */
export function PluginsInTheDock() {
  const ids = useStore((s) => (s.snapshot?.plugins ?? []).filter((plugin) => plugin.on && plugin.cockpit && plugin.dock).map((plugin) => plugin.id).join(" "));
  return <>{ids.split(" ").filter(Boolean).map((id) => <PluginInTheDock key={id} id={id} />)}</>;
}

/** The page of one plugin: the cockpit part of the plugin draws into it. */
export function PluginView({ id, rest }: { id: string; rest: string[] }) {
  const plugin = useStore((s) => s.snapshot?.plugins?.find((one) => one.id === id));
  const on = !!plugin?.on && !!plugin.cockpit;
  const { place, problem } = usePartOfAPlugin(id, on, "mount", rest);
  if (!plugin) return <div className="view"><Panel><Empty title="There is no such plugin">Look at Extensions, Plugins.</Empty></Panel></div>;
  if (!on) return <div className="view"><div className="view-head"><h1>{plugin.name}</h1></div><Panel><Empty title="This plugin is off">Turn it on in Extensions, Plugins.</Empty><div className="pad"><Button onClick={() => go("extensions", "plugins")}>Open Plugins</Button></div></Panel></div>;
  return <>{problem && <div className="view"><div className="note bad">The page of the plugin did not load: {problem}</div></div>}<div ref={place} style={{ flex: 1, minHeight: 0, overflowY: "auto" }} /></>;
}
