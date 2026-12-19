// Broker settings: what the broker holds on behalf of the workcells and never hands over. Credentials (the secret is
// written once and not shown again), the models and which of them compiles, speech, who approves a request (you,
// an agent you instructed, or nobody), durable memory with its history, and how you are told that a workcell needs you.
import { useEffect, useState } from "react";
import qrcode from "qrcode-generator";
import type { Credential, DecidingAgent, GateLevel, Group, McpServer, ModelConfig, OtherDevicesWithLink, Signal, Snapshot, Tell, Urgency, WaysToBeTold } from "../api.ts";
import { get, onThisComputer, post, remove } from "../api.ts";
import { attempt, canSayAloud, go, notificationsAre, refresh, sayAloud, signal, signalsOfAMove, soundFor, toast, useStore } from "../store.ts";
import { Button, CapabilityColumns, Empty, Field, GateChip, Panel, Sure, Tags, ThreeColumns, WhoSelect, aboutChoices, ago, count, dayAndClock, shortPath, type ColumnOfThree, type EntryInThreeColumns } from "../bits.tsx";
import { GateSelect } from "./Workcell.tsx";

/** Do it, say so, and read the records again: not every one of these changes is announced on the stream. */
async function change<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
  const result = await attempt(work, done);
  if (result !== undefined) await refresh();
  return result;
}

// ---- credentials ------------------------------------------------------------------------------------------------------------

const NO_CREDENTIAL = { name: "", description: "", hosts: [] as string[], secret: "", read: "logged" as GateLevel, write: "approval" as GateLevel };

function CredentialForm({ snapshot, editing, onDone }: { snapshot: Snapshot; editing: Credential | null; onDone: () => void }) {
  const [form, setForm] = useState(NO_CREDENTIAL);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setForm(editing ? { name: editing.name, description: editing.description, hosts: editing.hosts, secret: "", read: editing.gates.read, write: editing.gates.write } : NO_CREDENTIAL);
  }, [editing?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const nameOk = /^[a-z][a-z0-9_]{1,30}$/.test(form.name);
  const taken = !editing && snapshot.credentials.some((c) => c.name === form.name);
  const why = !nameOk ? "The name has small letters, digits and underscores only. The first character is a letter."
    : taken ? "A credential with this name exists. Use Change on its row."
    : form.hosts.length === 0 ? "Give at least one host that the Demiurge can send the secret to."
    : !editing && form.secret.length < 8 ? "Type a secret of eight characters or more."
    : "";
  const save = async () => {
    setBusy(true);
    const saved = await change(() => post("/api/credentials", { name: form.name, description: form.description, hosts: form.hosts, ...(form.secret ? { secret: form.secret } : {}), gates: { read: form.read, write: form.write } }),
      editing ? `The credential ${form.name} is changed` : `The credential ${form.name} is stored`);
    setBusy(false);
    if (saved) { setForm(NO_CREDENTIAL); onDone(); }
  };
  return (
    <Panel title={editing ? `Change ${editing.name}` : "Store a credential"} aside={editing ? <Button small onClick={onDone}>Cancel</Button> : undefined}>
      <form className="pad stack" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (!why) void save(); }}>
        <div className="form-grid">
          <Field label="Name" hint="A signal or a spawn uses this name, for example github.">
            <input className="input mono" value={form.name} disabled={!!editing} spellCheck={false} placeholder="github" onChange={(e) => setForm({ ...form, name: e.target.value.trim().toLowerCase() })} />
          </Field>
          <Field label="What it is for">
            <input className="input" value={form.description} placeholder="Personal token, repository scope" onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <Field label="Hosts that can get the secret" hint="The Demiurge adds the secret only to requests for these hosts. *.example.org includes the subdomains." wide>
            <Tags values={form.hosts} onChange={(hosts) => setForm({ ...form, hosts })} placeholder="api.github.com" />
          </Field>
          <Field label={editing ? "New secret" : "Secret"} hint={editing ? "If this field is empty, the stored secret stays. You cannot read the stored secret." : "You write the secret one time. The Demiurge does not show it again, to you or to a workcell."} wide>
            <input className="input mono" type="password" autoComplete="new-password" value={form.secret} placeholder={editing ? "unchanged" : "paste the token"} onChange={(e) => setForm({ ...form, secret: e.target.value })} />
          </Field>
          <Field label="Gate for read requests" hint="GET and other requests that change nothing">
            <GateSelect value={form.read} levels={snapshot.vocabulary.gate_levels} onChange={(gate) => setForm({ ...form, read: gate as GateLevel })} />
          </Field>
          <Field label="Gate for write requests" hint="POST, PUT, DELETE and other requests that change something">
            <GateSelect value={form.write} levels={snapshot.vocabulary.gate_levels} onChange={(gate) => setForm({ ...form, write: gate as GateLevel })} />
          </Field>
        </div>
        <div className="row">
          <span className="dim grow small-text">{why}</span>
          <button type="submit" className="button button-primary" disabled={!!why || busy}>{editing ? "Save the change" : "Store it"}</button>
        </div>
      </form>
    </Panel>
  );
}

function CredentialsTab({ snapshot }: { snapshot: Snapshot }) {
  const [editing, setEditing] = useState<string>("");
  const credentials = snapshot.credentials;
  const holders = (name: string) => snapshot.cells.filter((cell) => cell.credentials.includes(name));
  const setGate = (credential: Credential, which: "read" | "write", gate: string) =>
    change(() => post("/api/credentials", { name: credential.name, hosts: credential.hosts, description: credential.description, gates: { ...credential.gates, [which]: gate } }), `The ${which} gate of ${credential.name} is now ${gate}`);
  return (
    <div className="stack">
      <Panel title={`Credentials · ${credentials.length}`} aside={<span className="dim">A workcell gets a placeholder. The Demiurge replaces it with the secret when the request goes out.</span>}>
        {credentials.length === 0
          ? <Empty title="No credential is stored">Store a credential below. Then grant it by name when you spawn, or with a signal. A workcell does not see the secret.</Empty>
          : <div className="scroll-x"><table className="table credentials">
              <thead><tr><th>Name</th><th>Sent only to</th><th>Read</th><th>Write</th><th title="Data that comes back from these hosts. A workcell that read untrusted data is marked, and its sends off this computer need approval after that.">Data that comes back</th><th>Given to</th><th /></tr></thead>
              <tbody>
                {credentials.map((credential) => (
                  <tr key={credential.name} className={editing === credential.name ? "on" : ""}>
                    <td><b className="mono">{credential.name}</b>{credential.description && <div className="dim small-text">{credential.description}</div>}
                      <div className="mono faint small-text nowrap" title="A workcell sees this text in the position of the secret.">{credential.placeholder}</div></td>
                    <td className="mono">{credential.hosts.join(", ")}{credential.rules.length > 0 && <div className="faint small-text">{credential.rules.length} more specific {credential.rules.length === 1 ? "rule" : "rules"} for write requests</div>}</td>
                    <td><GateSelect value={credential.gates.read} levels={snapshot.vocabulary.gate_levels} onChange={(gate) => setGate(credential, "read", gate)} /></td>
                    <td><GateSelect value={credential.gates.write} levels={snapshot.vocabulary.gate_levels} onChange={(gate) => setGate(credential, "write", gate)} /></td>
                    <td><TrustSelect trusted={!!credential.trusted} onChange={(trusted) => void change(() => post(`/api/credentials/${credential.name}/trusted`, { trusted }), trusted ? `The data that comes back with ${credential.name} is trusted` : `The data that comes back with ${credential.name} is untrusted`)} /></td>
                    <td>{holders(credential.name).length
                      ? holders(credential.name).map((cell) => <button key={cell.id} type="button" className="linkish mono" onClick={() => go("workcell", cell.id, "boundary")}>{cell.name} </button>)
                      : <span className="dim">no workcell</span>}</td>
                    <td className="nowrap actions">
                      <Button small onClick={() => setEditing(credential.name)}>Change</Button>
                      <Sure small icon="trash" sure="Remove it everywhere" onConfirm={() => change(() => remove(`/api/credentials/${credential.name}`), `The credential ${credential.name} is removed`)} title="Remove the secret from the Demiurge and from each workcell that holds it." />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>}
      </Panel>
      <CredentialForm snapshot={snapshot} editing={credentials.find((c) => c.name === editing) ?? null} onDone={() => setEditing("")} />
    </div>
  );
}

// ---- models, roles, speech ----------------------------------------------------------------------------------------------------

const NO_MODEL = { id: "", provider: "openai_compatible" as ModelConfig["provider"], base_url: "", model: "", key_credential: "", context_tokens: "", extra_body: "" };
const PROVIDER: Record<string, string> = { openai_compatible: "OpenAI-compatible", anthropic: "Anthropic" };

function ModelForm({ snapshot }: { snapshot: Snapshot }) {
  const [form, setForm] = useState(NO_MODEL);
  const [busy, setBusy] = useState(false);
  let extra: Record<string, unknown> | null = {};
  if (form.extra_body.trim()) { try { const parsed = JSON.parse(form.extra_body); extra = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null; } catch { extra = null; } }
  const why = !/^[\w.-]{1,40}$/.test(form.id) ? "Give the endpoint a short id. Use letters, digits, dots and dashes."
    : !/^https?:\/\//.test(form.base_url) ? "The endpoint must be an http or https address."
    : !form.model.trim() ? "Give the name of the model as the endpoint lists it."
    : extra === null ? "The extra request fields are not a JSON object."
    : "";
  const replaces = snapshot.models.some((m) => m.id === form.id);
  const save = async () => {
    setBusy(true);
    const saved = await change(() => post("/api/models", { id: form.id, provider: form.provider, base_url: form.base_url.trim(), model: form.model.trim(), key_credential: form.key_credential, context_tokens: Number(form.context_tokens) || undefined, extra_body: extra ?? {} }),
      `The model endpoint ${form.id} is ${replaces ? "changed" : "added"}`);
    setBusy(false);
    if (saved) setForm(NO_MODEL);
  };
  return (
    <Panel title="Add a model endpoint">
      <form className="pad stack" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (!why) void save(); }}>
        <div className="form-grid three">
          <Field label="Id" hint="A spawn uses this id.">
            <input className="input mono" value={form.id} spellCheck={false} placeholder="sonnet" onChange={(e) => setForm({ ...form, id: e.target.value.trim() })} />
          </Field>
          <Field label="Kind of endpoint">
            <select className="input" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as ModelConfig["provider"], base_url: form.base_url || (e.target.value === "anthropic" ? "https://api.anthropic.com" : "") })}>
              <option value="openai_compatible">OpenAI-compatible (chat completions)</option>
              <option value="anthropic">Anthropic (messages)</option>
            </select>
          </Field>
          <Field label="Key" hint={snapshot.credentials.length ? "Select a stored credential. Do not type the key here." : "Store the key under Credentials first. Then select it here."}>
            <select className="input" value={form.key_credential} onChange={(e) => setForm({ ...form, key_credential: e.target.value })}>
              <option value="">no key (a local endpoint)</option>
              {snapshot.credentials.map((credential) => <option key={credential.name} value={credential.name}>{credential.name}</option>)}
            </select>
          </Field>
          <Field label="Endpoint" wide>
            <input className="input mono" value={form.base_url} spellCheck={false} placeholder={form.provider === "anthropic" ? "https://api.anthropic.com" : "http://127.0.0.1:8090/v1"} onChange={(e) => setForm({ ...form, base_url: e.target.value })} />
          </Field>
          <Field label="Model name">
            <input className="input mono" value={form.model} spellCheck={false} placeholder="as the endpoint lists it" onChange={(e) => setForm({ ...form, model: e.target.value })} />
          </Field>
          <Field label="Context, in tokens" hint="Leave the field empty and Shellfiend asks the endpoint, also while agents work. If the endpoint does not say, the value is 32768.">
            <input className="input mono" value={form.context_tokens} placeholder="asks the endpoint" onChange={(e) => setForm({ ...form, context_tokens: e.target.value.replace(/\D/g, "") })} />
          </Field>
          <Field label="Extra request fields (JSON, optional)" hint="The Demiurge sends these fields with each request to this endpoint.">
            <input className="input mono" value={form.extra_body} spellCheck={false} placeholder='{"temperature": 0.2}' onChange={(e) => setForm({ ...form, extra_body: e.target.value })} />
          </Field>
        </div>
        <div className="row">
          <span className="dim grow small-text">{why || (replaces ? `This replaces the endpoint ${form.id}.` : "")}</span>
          <button type="submit" className="button button-primary" disabled={!!why || busy}>{replaces ? "Replace it" : "Add it"}</button>
        </div>
      </form>
    </Panel>
  );
}

const NO_MCP_SERVER = { id: "", address: "", key: "" };

/**
 * MCP servers: programs that give tools to the agents through the Model Context Protocol. The Demiurge speaks with
 * the server, so a machine needs no way to it and holds none of its keys. Each tool has a gate.
 */
function McpServers({ snapshot }: { snapshot: Snapshot }) {
  const servers = snapshot.mcp_servers ?? [];
  const [form, setForm] = useState(NO_MCP_SERVER);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState("");
  const isAddress = /^https?:\/\//.test(form.address.trim());
  // For a command, the key is given as NAME=credential: the program gets the secret in that variable of its environment.
  const variables = Object.fromEntries(form.key.split(/[\s,]+/).filter((part) => part.includes("=")).map((part) => [part.slice(0, part.indexOf("=")), part.slice(part.indexOf("=") + 1)]));
  const why = !/^[a-z0-9][a-z0-9_-]{0,30}$/.test(form.id) ? "Give the server a short name. Use small letters, digits, - and _."
    : !form.address.trim() ? "Give the command that starts the server, or its http address."
    : !isAddress && form.key.trim() && !Object.keys(variables).length ? "For a command, give a key as NAME=credential. The program gets the secret in the variable NAME."
    : "";
  const add = async () => {
    setBusy(true);
    const saved = await change(() => post("/api/mcp-servers", isAddress ? { id: form.id, way: "http", url: form.address.trim(), key_credential: form.key.trim() } : { id: form.id, way: "command", command: form.address.trim(), environment: variables }),
      undefined);
    setBusy(false);
    if (saved) toast("ok", saved.login?.wanted ? `The MCP server ${form.id} wants a login. Push "Log in" in its row` : `The MCP server ${form.id} answers. Each of its tools waits for you at the gate "approval" until you give it a different gate`);
    if (saved) { setOpen(form.id); setForm(NO_MCP_SERVER); }
  };
  // The id that a login service gave the user for Shellfiend, for a service where a program cannot register itself.
  const [clientIds, setClientIds] = useState<Record<string, string>>({});
  const logIn = async (server: McpServer) => {
    // A browser opens a new tab only at the push of a button, so the tab is opened first and gets its address after.
    const tab = window.open("", "_blank");
    const login = await change(() => post<{ address: string; host: string }>(`/api/mcp-servers/${server.id}/login`, { client_id: clientIds[server.id] ?? "" }));
    if (!login) { tab?.close(); return; }
    if (tab) tab.location.href = login.address; else window.location.href = login.address;
    toast("ok", `The login page of ${login.host} is open in a new tab. Say yes there, and the tools of ${server.id} come here`);
  };
  const tool = (server: McpServer, name: string, body: Record<string, unknown>, done: string) => change(() => post(`/api/mcp-servers/${server.id}/tools/${encodeURIComponent(name)}`, body), done);
  return (
    <Panel title={`MCP servers · ${servers.length}`} aside={<span className="dim">Programs that give tools to the agents. The Demiurge speaks with them. A machine does not.</span>}>
      <div className="pad stack">
        <div className="dim">A tool of a server is a capability with a gate, like each other way out of a workcell. A new tool has the gate "approval": you see each call before it goes. An agent sees only the description that you accepted. If the server gives a different description later, the tool stops until you look at the change. A server that is a command runs on this computer with all that the Demiurge can reach, so add only a program that you trust. What a tool gives back is untrusted data until you say that the server is trusted: the agent gets it marked as data, and the workcell is marked.</div>
        {servers.map((server) => {
          const changed = server.tools.filter((one) => one.changed_to).length, shown = open === server.id;
          return (
            <div key={server.id} className="stack tight">
              <div className="row tight">
                <b className="mono">{server.id}</b>
                <span className={`chip ${server.login?.wanted ? "wait" : server.fault ? "bad" : server.on ? "good" : ""}`}>{server.login?.wanted ? "wants a login" : server.fault ? "does not answer" : server.on ? "on" : "off"}</span>
                {changed > 0 && <span className="chip bad">{changed} {changed === 1 ? "tool" : "tools"} changed</span>}
                <TrustSelect trusted={!!server.trusted} onChange={(trusted) => void change(() => post(`/api/mcp-servers/${server.id}/trusted`, { trusted }), trusted ? `The data from the MCP server ${server.id} is trusted` : `The data from the MCP server ${server.id} is untrusted`)} />
                <span className="mono dim grow" title={server.says_it_is ? `It says that it is: ${server.says_it_is}` : undefined}>{server.way === "http" ? server.url : server.command}</span>
                <button type="button" className="button small" onClick={() => setOpen(shown ? "" : server.id)}>{shown ? "Hide the tools" : `Show the ${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}`}</button>
                {server.on && <button type="button" className="button small" onClick={() => void change(() => post(`/api/mcp-servers/${server.id}/read-the-tools-again`, {}), `The MCP server ${server.id} gave its tools again`)}>Read the tools again</button>}
                <button type="button" className="button small" onClick={() => void change(() => post("/api/mcp-servers", { id: server.id, on: !server.on }), server.on ? `The MCP server ${server.id} is off. The agents no longer have its tools` : `The MCP server ${server.id} answers`)}>{server.on ? "Switch off" : "Switch on"}</button>
                <Sure small icon="trash" sure="Remove this server" onConfirm={() => change(() => remove(`/api/mcp-servers/${server.id}`), `The MCP server ${server.id} is removed`)} title="Remove this server" />
              </div>
              {server.login?.wanted
                ? <div className="row tight">
                  <button type="button" className="button small" title={`This opens the login page at ${new URL(server.login.service.authorization_endpoint).host}. The Demiurge stores the token that comes back as a credential. No agent gets it.`} onClick={() => void logIn(server)}>Log in at {new URL(server.login.service.authorization_endpoint).host}</button>
                  {(!server.login.service.registration_endpoint || server.login.client_id_is_from_the_user) && <input className="input mono" style={{ maxWidth: 280 }} spellCheck={false} placeholder="client id from the service" title="This service does not let a program register itself. Make a client for Shellfiend there and give its id here." value={clientIds[server.id] ?? server.login.client_id ?? ""} onChange={(e) => setClientIds({ ...clientIds, [server.id]: e.target.value })} />}
                  <span className="dim small-text">{server.fault}</span>
                </div>
                : server.fault && <div className="small-text result-bad">{server.fault}</div>}
              {shown && <div className="scroll-x"><table className="table">
                <thead><tr><th>Tool</th><th>What the server says that it does</th><th>Gate</th><th title="A tool that can change something or send data on needs approval after the workcell read untrusted data. A tool that only reads does not. The server says which it is, and you can change it.">After untrusted data</th></tr></thead>
                <tbody>
                  {server.tools.map((one) => (
                    <tr key={one.name}>
                      <td className="mono nowrap">{one.name}{one.gone && <div className="dim small-text">the server no longer gives it</div>}</td>
                      <td>
                        <div className="said-text">{one.description || <span className="dim">no description</span>}</div>
                        {Object.keys((one.input_schema?.properties ?? {}) as object).length > 0 && <div className="dim small-text mono">{Object.keys(one.input_schema.properties as object).join(", ")}</div>}
                        {one.changed_to && <div className="stack tight" style={{ marginTop: 6 }}>
                          <div className="small-text result-bad">The server now gives this in its place. The tool is stopped, and no agent sees the new text.</div>
                          <div className="said-text">{one.changed_to.description || <span className="dim">no description</span>}</div>
                          {JSON.stringify(one.changed_to.input_schema) !== JSON.stringify(one.input_schema) && <div className="dim small-text mono">now: {Object.keys((one.changed_to.input_schema?.properties ?? {}) as object).join(", ") || "no arguments"}</div>}
                          <div><Sure small sure="Accept the new text" onConfirm={() => tool(server, one.name, { accept_the_change: true }, `The tool ${one.name} works again, with the new description`)} title="The agents see the new description, and the tool works again">Accept the change</Sure></div>
                        </div>}
                      </td>
                      <td className="nowrap">{one.gone
                        ? <button type="button" className="button small" onClick={() => void tool(server, one.name, { remove: true }, `The tool ${one.name} is taken off the list`)}>Take it off the list</button>
                        : <GateSelect value={one.gate} levels={snapshot.vocabulary.gate_levels} onChange={(gate) => void tool(server, one.name, { gate }, `The tool ${one.name} of ${server.id} now has the gate "${gate}" for each agent that has no gate of its own for it`)} />}</td>
                      <td className="nowrap">{!one.gone && <select className="input small" style={{ width: "auto" }} value={one.only_reads ? "reads" : "sends"} onChange={(e) => void tool(server, one.name, { only_reads: e.target.value === "reads" }, e.target.value === "reads" ? `The tool ${one.name} only reads. It does not ask after untrusted data` : `The tool ${one.name} can send data out. It asks first after untrusted data`)}>
                        <option value="reads">only reads: does not ask</option><option value="sends">can send data: asks first</option></select>}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>}
            </div>
          );
        })}
        <div className="form-grid">
          <Field label="Name" hint="The agents call a tool as mcp.<name>.<tool>."><input className="input mono" value={form.id} spellCheck={false} placeholder="github" onChange={(e) => setForm({ ...form, id: e.target.value })} /></Field>
          <Field label="Command or address" hint="A command that starts the server on this computer, or the http address of a server."><input className="input mono" value={form.address} spellCheck={false} placeholder="npx -y @modelcontextprotocol/server-everything" onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
          <Field label="Key (optional)" hint={isAddress ? "The name of a stored credential. The Demiurge sends it in the Authorization header." : "NAME=credential. The program gets the secret of the stored credential in the variable NAME of its environment."}>
            <input className="input mono" value={form.key} spellCheck={false} placeholder={isAddress ? "credential" : "GITHUB_TOKEN=github"} list="stored-credentials" onChange={(e) => setForm({ ...form, key: e.target.value })} />
            <datalist id="stored-credentials">{snapshot.credentials.map((credential) => <option key={credential.name} value={credential.name} />)}</datalist>
          </Field>
        </div>
        <div className="row tight">
          <button type="button" className="button" disabled={!!why || busy} title={why || undefined} onClick={() => void add()}>{busy ? "Waits for the server…" : "Add the server"}</button>
          {why && (form.id || form.address) && <span className="dim small-text">{why}</span>}
        </div>
      </div>
    </Panel>
  );
}

/** The memory stores that the Demiurge has. The user attaches them, as for an agent. With none, the Demiurge has only the conversation. */
function MemoryOfTheDemiurge({ snapshot }: { snapshot: Snapshot }) {
  const attached = snapshot.memory_of_the_demiurge ?? [];
  const others = snapshot.memory_stores.stores.filter((store) => !attached.some((one) => one.store === store.id));
  const [fresh, setFresh] = useState("");
  const attach = (store: string, writes?: boolean, done?: string) => void change(() => post("/api/demiurge/memory", { store, ...(writes === undefined ? {} : { writes }) }), done);
  const hasNotesOfItsOwn = snapshot.memory_stores.stores.some((store) => store.id === "notes:demiurge");
  return (
    <Panel title="Memory of the Demiurge" aside={<span className="dim">{attached.length === 0 ? "The Demiurge has no memory store" : "Only your words go into its memory"}</span>}>
      <div className="pad stack">
        {attached.length === 0 && <div className="dim">The Demiurge remembers this conversation and nothing from earlier ones. Attach a memory store. The Demiurge then reads the store with each sentence that you say to it. It keeps there what you tell it to remember.</div>}
        {attached.map((one) => (
          <div key={one.store}>
            <div className="row tight">
              <button type="button" className="linkish" onClick={() => go("memory", one.store)}>{one.name}</button>
              <span className="faint small-text grow">{one.kind_name}</span>
              {one.can_write && <label className="check"><input type="checkbox" checked={one.writes} onChange={(e) => attach(one.store, e.target.checked)} />The Demiurge writes to it</label>}
              <button type="button" className="button small" onClick={() => void change(() => post("/api/demiurge/memory/detach", { store: one.store }), `The Demiurge no longer has the memory store ${one.name}`)}>Detach</button>
            </div>
            <div className="dim small-text" style={{ marginTop: 4 }}>{one.in_words}</div>
          </div>
        ))}
        <div className="row tight" style={{ flexWrap: "wrap" }}>
          {others.length > 0 && <>
            <select className="input small grow" value={fresh} aria-label="a memory store to attach to the Demiurge" onChange={(e) => setFresh(e.target.value)}>
              <option value="">Select a memory store</option>
              {others.map((store) => <option key={store.id} value={store.id}>{store.name} ({store.kind_name})</option>)}
            </select>
            <button type="button" className="button small" disabled={!fresh} onClick={() => { const store = fresh; setFresh(""); attach(store, undefined, "The Demiurge has the memory store"); }}>Attach it</button>
          </>}
          {!hasNotesOfItsOwn && <button type="button" className="button small" onClick={() => attach("new", undefined, "The Demiurge has a new store of notes")}>Make a store of notes for the Demiurge</button>}
        </div>
        <div className="dim small-text">The memory stores are on the <button type="button" className="linkish" onClick={() => go("memory")}>Memory page</button>. There you read, change and undo what the Demiurge kept. The Demiurge keeps only what you say to it. It does not keep text that an agent or a web page wrote.</div>
      </div>
    </Panel>
  );
}

function ModelsTab({ snapshot }: { snapshot: Snapshot }) {
  const settings = snapshot.settings;
  const [stt, setStt] = useState(settings.stt_url);
  useEffect(() => setStt(settings.stt_url), [settings.stt_url]);
  const [tts, setTts] = useState(settings.tts_url ?? "");
  const search = settings.web_search ?? null;
  const [searchUrl, setSearchUrl] = useState(search?.url ?? "");
  useEffect(() => setSearchUrl(search?.url ?? ""), [search?.url]);
  useEffect(() => setTts(settings.tts_url ?? ""), [settings.tts_url]);
  const speech = settings.speech, voices = speech?.voices ?? [];
  // An older Demiurge does not say if a server answers: then there is no mark.
  const answers = (does: boolean | undefined) => does === undefined ? null : <span className={`chip ${does ? "good" : "bad"}`}>{does ? "answers" : "does not answer"}</span>;
  const setting = (values: Record<string, string>, done: string) => change(() => post("/api/settings", values), done);
  const users = (id: string) => snapshot.cells.filter((cell) => cell.model === id && !cell.extension_id).length;
  return (
    <div className="stack">
      <Panel title={`Model endpoints · ${snapshot.models.length}`} aside={<span className="dim">The Demiurge sends the requests. A machine does not.</span>}>
        <div className="scroll-x"><table className="table models">
          <thead><tr><th>Id</th><th>Endpoint</th><th>Model</th><th>Key</th><th>Context</th><th>Used for</th><th /></tr></thead>
          <tbody>
            {snapshot.models.map((model) => (
              <tr key={model.id}>
                <td><b className="mono">{model.id}</b><div className="dim small-text">{PROVIDER[model.provider] ?? model.provider}</div></td>
                <td className="mono">{model.base_url}{Object.keys(model.extra_body ?? {}).length > 0 && <div className="faint small-text" title={JSON.stringify(model.extra_body)}>extra fields: {Object.keys(model.extra_body).join(", ")}</div>}</td>
                <td className="mono">{model.model}</td>
                <td>{model.key_credential ? <span className="chip wait">{model.key_credential}</span> : <span className="dim">no key</span>}</td>
                <td className="mono nowrap">{model.context_tokens ? count(model.context_tokens) : "asks the endpoint"}</td>
                <td>
                  {snapshot.deciding_agents.filter((agent) => agent.model === model.id).map((agent) => <span key={agent.id} className="chip run" title="A deciding agent runs on this model">{agent.name}</span>)}
                  {settings.signal_model === model.id && <span className="chip run">signals</span>}
                  <div className="dim small-text">{users(model.id)} {users(model.id) === 1 ? "agent" : "agents"}</div>
                </td>
                <td className="actions">{snapshot.models.length > 1
                  ? <Sure small icon="trash" sure="Remove this endpoint" onConfirm={() => change(() => remove(`/api/models/${encodeURIComponent(model.id)}`), `The model endpoint ${model.id} is removed`)} title="Remove this endpoint" />
                  : <span className="faint small-text" title="One endpoint must stay.">the only one</span>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </Panel>
      <Panel title="Who does what">
        <div className="pad form-grid">
          <Field label="The reviewer" hint={<>This deciding agent ships with Shellfiend. It reads the code of submitted extensions, and the requests with the gate “cleared” that no rule gives to someone else. Its instructions are under <button type="button" className="linkish" onClick={() => go("broker", "deciding")}>Who decides</button>.</>}>
            <select className="input" value={settings.clearance_model} onChange={(e) => setting({ clearance_model: e.target.value }, `The reviewer now runs on ${e.target.value}`)}>
              {snapshot.models.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}
            </select>
          </Field>
          <Field label="Signals" hint="This model makes proposed signals from what you type or say.">
            <select className="input" value={settings.signal_model} onChange={(e) => setting({ signal_model: e.target.value }, `The model ${e.target.value} now compiles the signals`)}>
              {snapshot.models.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}
            </select>
          </Field>
          {snapshot.model_that_looks_at_pictures !== undefined && (
            <Field label="Pictures" hint="An agent sees a picture itself when its model takes pictures. In each other case, a model that takes pictures answers in text. Select the endpoint for those answers.">
              <select className="input" value={snapshot.model_that_looks_at_pictures} onChange={(e) => void change(() => post("/api/settings", { model_that_looks_at_pictures: e.target.value }), e.target.value ? `The endpoint ${e.target.value} now looks at pictures` : "The model of each agent now looks at its pictures")}>
                <option value="">The model of the agent that asks</option>
                {snapshot.models.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}
              </select>
            </Field>
          )}
        </div>
      </Panel>
      <MemoryOfTheDemiurge snapshot={snapshot} />
      <Panel title="Web search" aside={<span className="dim">{search?.on ? "The agents have the tool web.search" : "The agents have no web search"}</span>}>
        <div className="pad stack">
          <div className="dim">With a search provider, each agent on a machine that can read the web gets the tool <span className="mono">web.search</span>. The Demiurge sends the query to the provider, so a machine needs no way to it. The provider can be on this computer. The kind for now is SearXNG, with "json" in the list "formats" of its settings.</div>
          <div className="form-grid">
            <Field label="Address of the SearXNG server" hint="For example http://127.0.0.1:8088. The Demiurge makes one search to see that the server answers, and then saves the address.">
              <form className="row tight" onSubmit={(e) => { e.preventDefault(); void change(() => post("/api/settings", { web_search: { kind: "searxng", url: searchUrl.trim(), on: true } }), "The search provider answers. The agents that start from now on are told about web.search"); }}>
                <input className="input mono grow" value={searchUrl} spellCheck={false} placeholder="http://127.0.0.1:8088" onChange={(e) => setSearchUrl(e.target.value)} />
                {search && <span className={`chip ${search.on ? "good" : ""}`}>{search.on ? "on" : "off"}</span>}
                <button type="submit" className="button" disabled={!/^https?:\/\//.test(searchUrl.trim()) || (searchUrl.trim() === (search?.url ?? "") && !!search?.on)}>{search && !search.on && searchUrl.trim() === search.url ? "Switch on" : "Save"}</button>
                {search?.on && <button type="button" className="button" onClick={() => void change(() => post("/api/settings", { web_search: { on: false } }), "Web search is off. The agents no longer have web.search")}>Switch off</button>}
              </form>
            </Field>
          </div>
        </div>
      </Panel>
      <McpServers snapshot={snapshot} />
      <Panel title="Speech" aside={<span className="dim">Shellfiend has a Compose profile for the two servers: <span className="mono">docker compose --profile speech up</span></span>}>
        <div className="pad stack">
          <div className="dim">Speech is optional. If the speech-to-text server does not answer, the Talk button does not work. If the server that speaks does not answer, the cockpit uses the voice of the browser. You can use any server that has the OpenAI speech endpoints.</div>
          <div className="form-grid">
            <Field label="Speech-to-text server" hint="The Talk button sends the recordings to this address.">
              <form className="row tight" onSubmit={(e) => { e.preventDefault(); if (stt !== settings.stt_url) void setting({ stt_url: stt.trim() }, "The address for speech to text is saved"); }}>
                <input className="input mono grow" value={stt} spellCheck={false} onChange={(e) => setStt(e.target.value)} />
                {answers(speech?.listens)}
                <button type="submit" className="button" disabled={stt.trim() === settings.stt_url || !/^https?:\/\//.test(stt.trim())}>Save</button>
              </form>
            </Field>
            <Field label="Server that speaks" hint="This server says the alerts and the new approvals aloud, when you set them to be spoken.">
              <form className="row tight" onSubmit={(e) => { e.preventDefault(); if (tts.trim() !== (settings.tts_url ?? "")) void setting({ tts_url: tts.trim() }, "The address of the server that speaks is saved"); }}>
                <input className="input mono grow" value={tts} spellCheck={false} onChange={(e) => setTts(e.target.value)} />
                {answers(speech?.speaks)}
                <button type="submit" className="button" disabled={tts.trim() === (settings.tts_url ?? "") || !/^https?:\/\//.test(tts.trim())}>Save</button>
              </form>
            </Field>
          </div>
          <div className="row tight">
            {voices.length > 0 && (
              <select className="input" style={{ width: "auto" }} aria-label="Voice" title="The voice that the server uses" value={settings.tts_voice ?? ""} onChange={(e) => setting({ tts_voice: e.target.value }, e.target.value ? `The voice is now ${e.target.value}` : "The server now uses its usual voice")}>
                <option value="">The voice of the server</option>
                {settings.tts_voice && !voices.includes(settings.tts_voice) && <option value={settings.tts_voice}>{settings.tts_voice}</option>}
                {voices.map((voice) => <option key={voice} value={voice}>{voice}</option>)}
              </select>
            )}
            {canSayAloud() && <Button icon="speaker" title={speech?.speaks ? "The server that speaks says a short sentence" : "The server that speaks does not answer. The voice of the browser says a short sentence."} onClick={() => sayAloud("This is the voice that the cockpit uses.")}>Speak a sentence</Button>}
          </div>
        </div>
      </Panel>
      <ModelForm snapshot={snapshot} />
    </div>
  );
}

// ---- who decides ------------------------------------------------------------------------------------------------------------

function AgentBlock({ agent, snapshot }: { agent: DecidingAgent; snapshot: Snapshot }) {
  const [instructions, setInstructions] = useState(agent.instructions);
  const [model, setModel] = useState(agent.model);
  useEffect(() => { setInstructions(agent.instructions); setModel(agent.model); }, [agent.instructions, agent.model]);
  const everywhere = Object.entries(snapshot.standing.who_decides).filter(([, who]) => who === agent.id).map(([key]) => snapshot.who_decides_in_words[key] ?? key);
  const inCells = snapshot.cells.filter((cell) => Object.values(cell.who_decides ?? {}).includes(agent.id));
  const changed = instructions.trim() !== agent.instructions || model !== agent.model;
  return (
    <div className="agent">
      <div className="row">
        <b>{agent.name}</b>
        {agent.is_default && <span className="chip run" title="Requests with the gate “cleared” go to this agent, unless a rule below gives them to someone else.">ships with Shellfiend</span>}
        <span className="dim grow small-text">
          {agent.is_default ? "It decides requests with the gate “cleared” that no rule gives to someone else." : everywhere.length + inCells.length === 0 ? "It decides nothing at this time. To give it requests, add a rule." : ""}
          {everywhere.length > 0 && <>{agent.is_default ? " Also, for every agent: " : "For every agent: "}{everywhere.join(", ")}</>}
          {inCells.length > 0 && <> · for {inCells.map((cell) => <button key={cell.id} type="button" className="linkish mono" onClick={() => go("workcell", cell.id, "boundary")}>{cell.name} </button>)}</>}
        </span>
        <select className="input small" style={{ width: "auto" }} value={model} onChange={(e) => setModel(e.target.value)} title="The model that this agent runs on">
          {snapshot.models.map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
        </select>
        {!agent.is_default && <Sure small icon="trash" sure="Remove it. You then decide its requests." onConfirm={() => signal({ type: "remove_deciding_agent", name: agent.id })} title="Remove this agent" />}
      </div>
      <textarea className="input" rows={Math.min(12, Math.max(3, instructions.split("\n").reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / 125)), 0)))} value={instructions} onChange={(e) => setInstructions(e.target.value)} aria-label={`Instructions for ${agent.name}`} />
      <div className="row">
        <span className="dim grow small-text">The agent gets your words as you write them. It can always pass a request on to you. Your instructions cannot make it allow what is set to “never”.</span>
        {changed && <Button small onClick={() => { setInstructions(agent.instructions); setModel(agent.model); }}>Discard</Button>}
        <Button small kind="primary" disabled={!changed || !instructions.trim()} onClick={() => signal({ type: "define_deciding_agent", name: agent.id, instructions: instructions.trim(), model })}>Save</Button>
      </div>
    </div>
  );
}

/** One group: who is in it, and the rules that hold for all of them. */
function GroupBlock({ group, snapshot }: { group: Group; snapshot: Snapshot }) {
  const agents = snapshot.deciding_agents;
  const [about, setAbout] = useState("everything");
  const [who, setWho] = useState("nobody");
  const members = group.workcells.map((id) => snapshot.cells.find((cell) => cell.id === id)).filter((cell) => !!cell);
  const rules = Object.entries(group.who_decides), gates = Object.entries(group.capability_gates);
  return (
    <div className="agent">
      <div className="row">
        <b className="mono">{group.name}</b>
        <span className="dim grow small-text">
          {members.length === 0 ? "No agent is in this group. Its rules stay for the next agent." : <>{members.length} {members.length === 1 ? "agent" : "agents"}: {members.map((cell, at) => <span key={cell!.id}>{at > 0 && ", "}<button type="button" className="linkish mono" onClick={() => go("workcell", cell!.id, "boundary")}>{cell!.name}</button></span>)}</>}
        </span>
      </div>
      {rules.map(([key, to]) => (
        <div key={key} className="row">
          <span className="grow">{snapshot.who_decides_in_words[key] ?? key}<span className="mono faint small-text"> {key}</span></span>
          <WhoSelect value={to} agents={agents} usual="As for every agent (remove this rule)" onChange={(next) => signal({ type: "set_who_decides", group: group.name, about: key, who: next })} />
        </div>
      ))}
      {gates.length > 0 && (
        <div className="row">
          <span className="dim">The workcell of a new agent in this group starts with:</span>
          {gates.map(([name, gate]) => <span key={name} className="nowrap"><span className="mono">{name}</span> <GateSelect value={gate} levels={snapshot.vocabulary.gate_levels} withDenied onChange={(next) => signal({ type: "set_capability_gate", group: group.name, capability: name, gate: next })} /></span>)}
        </div>
      )}
      <form className="row" onSubmit={(e) => { e.preventDefault(); void signal({ type: "set_who_decides", group: group.name, about, who }); }}>
        <span className="dim">Add a rule for this group:</span>
        <select className="input small" style={{ width: "auto", maxWidth: 300 }} value={about} onChange={(e) => setAbout(e.target.value)}>{aboutChoices(snapshot).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        <WhoSelect value={who} agents={agents} onChange={setWho} />
        <span className="grow" />
        <button type="submit" className="button small">Set for the group</button>
      </form>
    </div>
  );
}

/** The scale of the check of untrusted data with a model: from no check to your look at each output. */
function CheckWithAModel({ snapshot }: { snapshot: Snapshot }) {
  const check = snapshot.check_of_untrusted_data;
  // An older Demiurge does not have this check.
  if (!check) return null;
  const set = (values: { level?: string; model?: string }, done: string) => void change(() => post("/api/settings", { check_of_untrusted_data: values }), done);
  const LEVELS: [typeof check.level, string, string, string][] = [
    ["off", "No check", "No model reads the output. The mark on the workcell stays. This is the usual setting.", "Untrusted data is not checked with a model"],
    ["warn", "Warn the agent", "If the model finds such text, the agent gets the output with a warning, and you get a line in the timeline. The work goes on.", "A model checks untrusted data, and the agent gets a warning with a find"],
    ["hold", "Ask me about a find", "If the model finds such text, the output waits for your approval. The agent gets it with the warning after you approve.", "A model checks untrusted data, and a find waits for you"],
    ["review", "Ask me about everything", "The output of each command that read from an untrusted source waits for your approval, with a find or not.", "All data from an untrusted source waits for you"],
  ];
  return (
    <Panel title="A model checks untrusted data" aside={check.level !== "off" ? <span className="chip wait">a model checks</span> : undefined}>
      <div className="pad stack">
        <div className="dim">After a workcell read untrusted data, a model reads the output of each command before the agent gets it. The model answers one question: is there text in it that tries to give orders to an AI? This check finds the common attempts. It does not find all of them, so the mark and the question before a send do not change. Select a higher step if you want to see more, and a lower step if it asks too frequently.</div>
        <div className="choices four">
          {LEVELS.map(([level, title, says, done]) => (
            <button key={level} type="button" className={check.level === level ? "on" : ""} onClick={() => set({ level }, done)}><b>{title}</b><span>{says}</span></button>
          ))}
        </div>
        {check.level !== "off" && (
          <div className="row">
            <span className="dim">The model that checks:</span>
            <select className="input small" style={{ width: "auto" }} value={check.model} aria-label="The model that checks untrusted data" onChange={(e) => set({ model: e.target.value }, e.target.value ? `The endpoint ${e.target.value} checks untrusted data` : "The model of each agent checks the data for that agent")}>
              <option value="">The model of the agent that gets the data</option>
              {snapshot.models.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}
            </select>
            <span className="dim small-text grow">The check is a request of its own. It has nothing of the conversation of the agent in it.</span>
          </div>
        )}
      </div>
    </Panel>
  );
}

/** What the Demiurge does when you ask it for something in the cockpit: at once, after your yes, or not at all. One block is one kind of action. */
function WhatTheDemiurgeDoes({ snapshot }: { snapshot: Snapshot }) {
  const kinds = snapshot.what_the_demiurge_does;
  // An older Demiurge asks about everything.
  if (!kinds) return null;
  const COLUMN: Record<string, ColumnOfThree> = { at_once: "allowed", asks: "gated", blocked: "denied" };
  const HOW: Record<ColumnOfThree, string> = { allowed: "at_once", gated: "asks", denied: "blocked" };
  const entries: Record<ColumnOfThree, EntryInThreeColumns[]> = { allowed: [], gated: [], denied: [] };
  for (const kind of kinds) entries[COLUMN[kind.how] ?? "gated"].push({ key: kind.id, label: kind.name, detail: kind.what, more: () => <div className="dim small-text">The signals in this block: <span className="mono">{kind.signals.join(", ")}</span></div> });
  return (
    <Panel title="What the Demiurge does when you ask it" aside={entries.allowed.length ? <span className="chip wait">{entries.allowed.length} with no question</span> : undefined}>
      <div className="pad stack">
        <div className="dim">You say a sentence to the Demiurge, and it makes the changes that you asked for. Usually it shows you each change first, and waits for your yes. Here you set that for each kind of action. Drag a block to a different column, or select it. You can also say it: “stop asking me before you start agents”.</div>
        <ThreeColumns entries={entries} says={{ allowed: "It does it at once", gated: "It asks you first", denied: "It does not do it" }} onMove={(entry, to) => void signalsOfAMove([{ type: "set_what_the_demiurge_does", kind: entry.key, how: HOW[to] }])} />
        <div className="dim small-text">“Allowed” is only for a sentence that you say in this cockpit. A sentence that comes from a channel always waits for a yes. A change of this table also always waits for your yes. The buttons of the cockpit do not use this table.</div>
      </div>
    </Panel>
  );
}

/** The gates that the workcell of a new agent starts with, in the same three columns as the seal of a workcell. */
function GatesOfANewWorkcell({ snapshot }: { snapshot: Snapshot }) {
  const shown = snapshot.capabilities.map((capability) => {
    const set = (snapshot.new_workcell_capabilities[capability.name] ?? "denied") as GateLevel | "denied";
    return { label: capability.name, gate: (set === "denied" ? "never" : set) as GateLevel, source: "capability", detail: `${capability.description}${capability.name in snapshot.standing.capability_gates ? " You set this gate." : ""}`.trim(),
      change: { signal: "set_capability_gate" as const, capability: capability.name, set } };
  });
  const map = { allowed: shown.filter((one) => one.gate === "free" || one.gate === "logged"), gated: shown.filter((one) => one.gate === "cleared" || one.gate === "approval"), denied: shown.filter((one) => one.gate === "never") };
  return (
    <>
      <CapabilityColumns map={map} levels={snapshot.vocabulary.gate_levels} onSetSeveral={(changes) => void signalsOfAMove(changes.flatMap(({ entry, gate }): Signal[] => entry.change?.signal === "set_capability_gate" ? [{ type: "set_default_capability_gate", capability: entry.change.capability, gate }] : []))} />
      <div className="pad dim small-text">Drag a capability or a group to a different column. Select a group to see what is in it. Select a capability to see its gate.</div>
    </>
  );
}

function DecidingTab({ snapshot }: { snapshot: Snapshot }) {
  const agents = [...snapshot.deciding_agents].sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.created_at.localeCompare(b.created_at));
  const rules = Object.entries(snapshot.standing.who_decides);
  const [about, setAbout] = useState("github.pr.create_draft");
  const [who, setWho] = useState("nobody");
  const [fresh, setFresh] = useState({ name: "", model: "", instructions: "" });
  const all = snapshot.standing.who_decides["*"];
  const mode = rules.length === 0 ? "usual" : rules.length === 1 && all === "nobody" ? "nobody" : rules.length === 1 && all && all !== "me" ? "agent" : "own";
  const everything = (to: string) => signal({ type: "set_who_decides", about: "everything", who: to });
  const usual = async () => { for (const [key] of rules) await signal({ type: "set_who_decides", about: key, who: "default" }); };
  const overridden = snapshot.cells.filter((cell) => !cell.extension_id && Object.keys(cell.who_decides ?? {}).length + Object.keys(cell.who_decides_for_its_line ?? {}).length > 0);
  const groups = snapshot.groups ?? [];
  const addAgent = async () => {
    if (await signal({ type: "define_deciding_agent", name: fresh.name.trim(), instructions: fresh.instructions.trim(), ...(fresh.model ? { model: fresh.model } : {}) })) setFresh({ name: "", model: "", instructions: "" });
  };
  const taken = agents.some((agent) => agent.name.toLowerCase() === fresh.name.trim().toLowerCase());
  return (
    <div className="stack">
      <div className="note">A gate says <b>if</b> a request needs approval. This page says <b>who approves</b> it: you, an agent that has your instructions, or nobody. If nobody approves, the request goes through and is logged.
        You can also say it to the Demiurge: “stop asking me”, “let the reviewer handle the web”, “ask me again”. The Demiurge refuses what is set to “never”, whoever decides. These rules do not change network profiles.</div>
      <Panel title="After a workcell read untrusted data" aside={snapshot.ask_before_sends_after_untrusted_data === true ? <span className="chip wait">asks before each send</span> : undefined}>
        <div className="pad stack">
          <div className="dim">Untrusted data is data that a person or program other than you can write: a web page, a list of search results, what an MCP server or an outside API gives back, unless you said that the source is trusted. Such data can have text in it that tells an agent to send something out. A workcell that read such data is marked.</div>
          <div className="choices">
            <button type="button" className={snapshot.ask_before_sends_after_untrusted_data !== true ? "on" : ""} onClick={() => void change(() => post("/api/settings", { ask_before_sends_after_untrusted_data: false }), "Untrusted data no longer changes a gate")}>
              <b>Do not ask</b><span>The mark is made and shown, and it changes no gate. Each request goes as its gate says. A write with a credential of yours and a large send wait for approval. A small request to the web goes on. This is the usual setting.</span></button>
            <button type="button" className={snapshot.ask_before_sends_after_untrusted_data === true ? "on" : ""} onClick={() => void change(() => post("/api/settings", { ask_before_sends_after_untrusted_data: true }), "After untrusted data, the sends of a workcell off this computer need approval")}>
              <b>Ask before it sends data out</b><span>For work with private data. After the mark, each request that sends data off this computer needs approval, also when its gate is lower. Reads, changes in the workcell and posts that stay in Shellfiend go on. “Allow for this task” on the question stops the questions for that workcell.</span></button>
          </div>
        </div>
      </Panel>
      <CheckWithAModel snapshot={snapshot} />
      <WhatTheDemiurgeDoes snapshot={snapshot} />
      <Panel title="For every agent, now and later" aside={mode === "nobody" ? <span className="chip wait">nobody is asked</span> : undefined}>
        <div className="pad stack">
          <div className="choices">
            <button type="button" className={mode === "usual" ? "on" : ""} onClick={() => void usual()}>
              <b>The usual</b><span>The reviewer decides requests with the gate “cleared”. You decide requests with the gate “approval”.</span></button>
            <button type="button" className={mode === "agent" ? "on" : ""} onClick={() => void everything("reviewer")}>
              <b>An agent decides everything</b><span>The reviewer approves or refuses each request as your instructions say. It passes on to you only the requests that it cannot decide.</span></button>
            <button type="button" className={mode === "nobody" ? "on" : ""} onClick={() => void everything("nobody")}>
              <b>Nobody is asked</b><span>Each request that usually needs approval goes through and is logged. Nobody reads it first.</span></button>
          </div>
          {rules.length > 0 && (
            <table className="table compact">
              <thead><tr><th>When this needs approval</th><th>Who decides</th></tr></thead>
              <tbody>
                {rules.map(([key, to]) => (
                  <tr key={key}>
                    <td>{snapshot.who_decides_in_words[key] ?? key}<div className="mono faint small-text">{key}</div></td>
                    <td><WhoSelect value={to} agents={agents} usual="The usual (remove this rule)" onChange={(next) => signal({ type: "set_who_decides", about: key, who: next })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <form className="row" onSubmit={(e) => { e.preventDefault(); void signal({ type: "set_who_decides", about, who }); }}>
            <span className="dim">Add a rule:</span>
            <select className="input small" style={{ width: "auto", maxWidth: 340 }} value={about} onChange={(e) => setAbout(e.target.value)}>{aboutChoices(snapshot).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            <WhoSelect value={who} agents={agents} onChange={setWho} />
            <span className="grow" />
            <button type="submit" className="button">Add the rule</button>
          </form>
          <div className="dim small-text">The nearest rule applies. A rule on the agent is first. Then comes a rule for an agent above it and the agents that it started. Then comes a rule of its group, and then these rules. If more than one rule in the same place fits the request, the most specific rule applies.
            {overridden.length > 0 && <> Agents that have their own rules: {overridden.map((cell) => <button key={cell.id} type="button" className="linkish mono" onClick={() => go("workcell", cell.id, "boundary")}>{cell.name} </button>)}</>}</div>
        </div>
      </Panel>
      <Panel title={`Groups · ${groups.length}`} aside={<span className="dim">A group is a name for many agents. A rule here applies to all of them, and comes before the rules for every agent.</span>}>
        {groups.length === 0 && <Empty title="No groups">You can put an agent in a group from its Boundary tab. You can give the name of a group when you spawn. You can also say it: “put attempt-1 and attempt-2 in the group nightly”. Then “let the reviewer decide everything for the nightly group” applies to those agents and to each agent that joins later.</Empty>}
        {groups.map((group) => <GroupBlock key={group.name} group={group} snapshot={snapshot} />)}
      </Panel>
      <Panel title={`Deciding agents · ${agents.length}`} aside={<span className="dim">A deciding agent is a model with your instructions. It approves or refuses requests for you.</span>}>
        {agents.map((agent) => <AgentBlock key={agent.id} agent={agent} snapshot={snapshot} />)}
        <form className="agent" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (fresh.name.trim() && fresh.instructions.trim() && !taken) void addAgent(); }}>
          <div className="row">
            <input className="input small" style={{ width: 240 }} value={fresh.name} placeholder="Name of a new agent, for example Release clerk" onChange={(e) => setFresh({ ...fresh, name: e.target.value })} />
            <select className="input small" style={{ width: "auto" }} value={fresh.model} onChange={(e) => setFresh({ ...fresh, model: e.target.value })}>
              <option value="">on the model local</option>
              {snapshot.models.filter((m) => m.id !== "local").map((m) => <option key={m.id} value={m.id}>on the model {m.id}</option>)}
            </select>
            <span className="dim grow small-text">{taken ? "An agent with this name exists. Change it above." : ""}</span>
          </div>
          <textarea className="input" rows={2} value={fresh.instructions} placeholder="What the agent must allow, deny, and pass on to you. For example: “Allow draft pull requests that change only docs or tests. Ask me about the rest.”" onChange={(e) => setFresh({ ...fresh, instructions: e.target.value })} />
          <div className="row"><span className="grow" /><button type="submit" className="button button-primary" disabled={!fresh.name.trim() || !fresh.instructions.trim() || taken}>Make the agent</button></div>
        </form>
      </Panel>
      <Panel title="The gates a new workcell starts with" aside={<span className="dim">Workcells that exist keep their gates. Change those gates on the workcell.</span>}>
        <GatesOfANewWorkcell snapshot={snapshot} />
      </Panel>
    </div>
  );
}

// ---- the view -----------------------------------------------------------------------------------------------------------------

// ---- how you are told ---------------------------------------------------------------------------------------------------------

const TELLS: Tell[] = ["off", "now", "soon", "when_you_can"];
function TellSelect({ value, words, onChange }: { value: Tell; words: Record<Tell, string>; onChange: (tell: Tell) => void }) {
  return <select className="input" value={value} onChange={(e) => onChange(e.target.value as Tell)}>{TELLS.map((tell) => <option key={tell} value={tell}>{words[tell]}</option>)}</select>;
}
const FORMAT_SAYS: Record<string, string> = {
  json: "JSON: text, urgency, workcell, kind, at", ntfy: "ntfy: the line as the body, urgency as priority", slack: "Slack incoming hook: {text}", discord: "Discord hook: {content}",
};

function AlertsTab({ snapshot }: { snapshot: Snapshot }) {
  const { ways, tell_in_words: words, urgencies, urgency_in_words: urgencyWords, formats_of_a_post: formats } = snapshot.attention;
  const save = (values: Partial<WaysToBeTold>, done: string) => change(() => post("/api/attention/ways", values), done);
  const [command, setCommand] = useState(ways.command.command);
  useEffect(() => setCommand(ways.command.command), [ways.command.command]);
  const [added, setAdded] = useState({ name: "", url: "", format: "json", tell: "now" as Tell });
  const [permission, setPermission] = useState(notificationsAre());
  const [testUrgency, setTestUrgency] = useState<Urgency>("now");
  const [tested, setTested] = useState<{ way: string; ok: boolean; said: string }[] | null>(null);
  const [counts, setCounts] = useState({ quiet_minutes: ways.quiet_minutes, nearly_out_percent: ways.nearly_out_percent, same_command_times: ways.same_command_times, refusals: ways.refusals });
  useEffect(() => setCounts({ quiet_minutes: ways.quiet_minutes, nearly_out_percent: ways.nearly_out_percent, same_command_times: ways.same_command_times, refusals: ways.refusals }),
    [ways.quiet_minutes, ways.nearly_out_percent, ways.same_command_times, ways.refusals]);
  const countsChanged = (Object.keys(counts) as (keyof typeof counts)[]).some((key) => counts[key] !== ways[key]);
  const [quiet, setQuiet] = useState(ways.quiet_hours);
  useEffect(() => setQuiet(ways.quiet_hours), [ways.quiet_hours.on, ways.quiet_hours.from, ways.quiet_hours.until, ways.quiet_hours.lets_through_what_waits_on_you]);
  const quietChanged = (Object.keys(quiet) as (keyof typeof quiet)[]).some((key) => quiet[key] !== ways.quiet_hours[key]);
  const [again, setAgain] = useState(ways.repeat_unanswered);
  useEffect(() => setAgain(ways.repeat_unanswered), [ways.repeat_unanswered.every_minutes, ways.repeat_unanswered.times]);
  const againChanged = again.every_minutes !== ways.repeat_unanswered.every_minutes || again.times !== ways.repeat_unanswered.times;
  const addresses = ways.web_addresses;
  const test = async () => {
    setTested(null);
    const answer = await attempt(() => post<{ ways_out_of_the_cockpit: { way: string; ok: boolean; said: string }[] }>("/api/attention/test", { urgency: testUrgency }));
    if (answer) setTested(answer.ways_out_of_the_cockpit);
  };
  const number = (key: keyof typeof counts, label: string, hint: string) => (
    <Field label={label} hint={hint}><input className="input mono" type="number" value={counts[key]} onChange={(e) => setCounts({ ...counts, [key]: Number(e.target.value) })} /></Field>
  );
  return (
    <div className="stack">
      <Panel title="In this cockpit, while it is open" aside={<span className="dim">The grid always marks an agent that needs you. The title of the browser tab counts it.</span>}>
        <table className="table ways-table">
          <thead><tr><th>Way</th><th style={{ width: 290 }}>Tells you</th><th /></tr></thead>
          <tbody>
            <tr><td><b>Sound</b></td><td><TellSelect value={ways.sound} words={words} onChange={(tell) => save({ sound: tell }, `Sound: ${words[tell]}`)} /></td>
              <td className="dim">You hear two notes that go up when an agent waits for you, and two notes that go down when an agent has a problem. You hear one soft note when an agent is finished. A browser makes no sound until you click in the page one time.
                {" "}{urgencies.map((urgency) => <button key={urgency} type="button" className="linkish" style={{ marginRight: 8 }} onClick={() => soundFor(urgency)}>hear “{urgencyWords[urgency]}”</button>)}</td></tr>
            <tr><td><b>Desktop notification</b></td><td><TellSelect value={ways.desktop_notification} words={words} onChange={(tell) => save({ desktop_notification: tell }, `Desktop notification: ${words[tell]}`)} /></td>
              <td className="dim">{permission === "granted" ? "This browser allows notifications. If you click a notification, the agent opens."
                : permission === "unsupported" ? "This browser has no notifications."
                : permission === "denied" ? "This browser refused notifications for this page. To change that, use the site settings of the browser."
                : <>You did not allow notifications in this browser yet. <Button small onClick={async () => setPermission(await Notification.requestPermission())}>Allow notifications here</Button></>}</td></tr>
            <tr><td><b>Spoken</b></td><td><TellSelect value={ways.spoken} words={words} onChange={(tell) => save({ spoken: tell }, `Spoken: ${words[tell]}`)} /></td>
              <td className="dim">The browser reads the line aloud with its own voice. If the dock is set to read new approvals aloud, that voice reads each new approval one time, in full.</td></tr>
          </tbody>
        </table>
      </Panel>

      <Panel title="Outside the cockpit, from the Demiurge" aside={<span className="dim">These ways work when no cockpit is open.</span>}>
        <div className="pad stack">
          <p className="dim">The Demiurge sends one line that it writes from its own records, and a link that opens that agent in this cockpit. An example of a line is “tide-lead waits for your decision (the capability github.pr.create_draft)”. No text that an agent wrote leaves this computer in an alert. That includes a goal, a summary, a question to you, and the content of a request. The link has no token in it. A device that you did not let in yet sees only the page that asks for the token.</p>
          <Field label="A command on this computer" hint={<>The Demiurge runs the command as you for each alert, for a maximum of 15 seconds. It puts the alert in the environment of the command and not in the text of the command: <span className="mono">$SHELLFIEND_ALERT_TEXT</span>, <span className="mono">_URGENCY</span> (now, soon, when_you_can), <span className="mono">_WORKCELL</span>, <span className="mono">_KIND</span>, <span className="mono">_TIME</span>, <span className="mono">_LINK</span>. For example: <span className="mono">notify-send Shellfiend "$SHELLFIEND_ALERT_TEXT"</span></>}>
            <form className="row tight nowrap" onSubmit={(e) => { e.preventDefault(); void save({ command: { command, tell: command.trim() ? ways.command.tell : "off" } }, "The command is saved"); }}>
              <input className="input mono grow" value={command} spellCheck={false} placeholder='notify-send Shellfiend "$SHELLFIEND_ALERT_TEXT"' onChange={(e) => setCommand(e.target.value)} />
              <button type="submit" className="button" disabled={command.trim() === ways.command.command}>Save</button>
              <div style={{ width: 250, flex: "none" }}><TellSelect value={ways.command.tell} words={words} onChange={(tell) => save({ command: { command: ways.command.command, tell } }, `The command runs: ${words[tell]}`)} /></div>
            </form>
          </Field>
        </div>
        <table className="table ways-table">
          <thead><tr><th>Web address</th><th>Gets a POST at</th><th>As</th><th>Tells you</th><th /></tr></thead>
          <tbody>
            {addresses.map((entry) => (
              <tr key={entry.name}>
                <td><b className="mono">{entry.name}</b></td>
                <td className="mono" style={{ overflowWrap: "anywhere" }}>{entry.url}</td>
                <td title={FORMAT_SAYS[entry.format]}>{entry.format}</td>
                <td><TellSelect value={entry.tell} words={words} onChange={(tell) => save({ web_addresses: addresses.map((other) => other.name === entry.name ? { ...other, tell } : other) }, `${entry.name}: ${words[tell]}`)} /></td>
                <td className="actions"><Sure small icon="trash" sure="Remove it" onConfirm={() => save({ web_addresses: addresses.filter((other) => other.name !== entry.name) }, `${entry.name} is removed`)} title="Remove this address" /></td>
              </tr>
            ))}
            <tr>
              <td><input className="input mono" placeholder="phone" value={added.name} onChange={(e) => setAdded({ ...added, name: e.target.value })} /></td>
              <td><input className="input mono" placeholder="https://ntfy.sh/a-topic-only-you-know" spellCheck={false} value={added.url} onChange={(e) => setAdded({ ...added, url: e.target.value })} /></td>
              <td><select className="input" value={added.format} title={FORMAT_SAYS[added.format]} onChange={(e) => setAdded({ ...added, format: e.target.value })}>{formats.map((format) => <option key={format} value={format} title={FORMAT_SAYS[format]}>{format}</option>)}</select></td>
              <td><TellSelect value={added.tell} words={words} onChange={(tell) => setAdded({ ...added, tell })} /></td>
              <td className="actions"><Button small kind="primary" disabled={!added.name.trim() || !/^https?:\/\/\S+$/.test(added.url.trim())}
                onClick={async () => { if (await save({ web_addresses: [...addresses, { ...added, name: added.name.trim(), url: added.url.trim() }] }, `${added.name.trim()} is added`)) setAdded({ name: "", url: "", format: "json", tell: "now" }); }}>Add</Button></td>
            </tr>
          </tbody>
        </table>
        <div className="pad dim small-text">For a phone, give the address of a push service that accepts a POST, for example ntfy. For a chat room, give its incoming hook. For all other uses, give your own listener, which gets JSON. The Demiurge keeps each address and gives it to no workcell, because a person who has an address can use it as a password.
          You can write these two ways only here, not through the Demiurge. If you say “tell my phone about trouble too”, that changes only when the Demiurge uses a way that exists.</div>
      </Panel>

      <Panel title="Quiet hours and repeats" aside={snapshot.attention.quiet_hours_now ? <span className="chip wait">quiet now</span> : undefined}>
        <div className="pad stack">
          <p className="dim">In the quiet hours, the Demiurge makes no sound, shows no notification, speaks no line, runs no command and sends no POST. The grid still shows the marks. When the quiet hours end, one alert says what still applies. The times are from the clock of this computer.</p>
          <div className="row">
            <label className="check"><input type="checkbox" checked={quiet.on} onChange={(e) => setQuiet({ ...quiet, on: e.target.checked })} />Keep quiet from</label>
            <input className="input mono" type="time" style={{ width: 120 }} value={quiet.from} disabled={!quiet.on} onChange={(e) => setQuiet({ ...quiet, from: e.target.value })} aria-label="Start of the quiet hours" />
            <span className="dim">until</span>
            <input className="input mono" type="time" style={{ width: 120 }} value={quiet.until} disabled={!quiet.on} onChange={(e) => setQuiet({ ...quiet, until: e.target.value })} aria-label="End of the quiet hours" />
            <label className="check" title="Also in the quiet hours, the Demiurge tells you immediately about a request that waits for your decision, or a question from an agent."><input type="checkbox" checked={quiet.lets_through_what_waits_on_you} disabled={!quiet.on} onChange={(e) => setQuiet({ ...quiet, lets_through_what_waits_on_you: e.target.checked })} />except what waits for me</label>
            <span className="grow" />
            <Button kind="primary" disabled={!quietChanged || (quiet.on && (!quiet.from || !quiet.until || quiet.from === quiet.until))} onClick={() => void save({ quiet_hours: quiet }, quiet.on ? `The quiet hours are from ${quiet.from} until ${quiet.until}` : "No quiet hours")}>Save</Button>
          </div>
          <div className="row">
            <span>When an agent waits for you and gets no answer, the Demiurge repeats the alert each</span>
            <input className="input mono" type="number" min={0} max={720} style={{ width: 80 }} value={again.every_minutes} onChange={(e) => setAgain({ ...again, every_minutes: Number(e.target.value) })} aria-label="Minutes between repeats" />
            <span>minutes, a maximum of</span>
            <input className="input mono" type="number" min={1} max={20} style={{ width: 70 }} value={again.times} onChange={(e) => setAgain({ ...again, times: Number(e.target.value) })} aria-label="Number of repeats" />
            <span>times.</span>
            <span className="grow" />
            <Button kind="primary" disabled={!againChanged} onClick={() => void save({ repeat_unanswered: again }, again.every_minutes > 0 ? `The Demiurge repeats an alert each ${again.every_minutes} minutes, a maximum of ${again.times} times` : "The Demiurge sends each alert one time only")}>Save</Button>
          </div>
          <div className="dim small-text">With 0 minutes, the Demiurge sends an alert one time and does not repeat it. The Demiurge always sends an alert one time only for an agent that has a problem or that is finished. In the quiet hours, the Demiurge repeats an alert only if the quiet hours let through what waits for you.</div>
        </div>
      </Panel>

      <Panel title="When an agent needs you">
        <div className="pad stack">
          <p className="dim">The Demiurge does not ask an agent if it needs you. The Demiurge reads this from its own records. An agent always needs you when a request waits for your decision, or when an agent that has “user.ask” asks you a question. An agent that you spawned also needs you when it is failed or finished, and in the four conditions below. An agent that a different agent started reports to that agent.</p>
          <div className="form-grid">
            {number("quiet_minutes", "Quiet for, in minutes", "The agent is running and gives nothing for this time: no command, no output, no answer from its model.")}
            {number("same_command_times", "The same command, times in a row", "It is possible that the agent does the same steps again and again.")}
            {number("nearly_out_percent", "Share of a limit used, in percent", "The limit is for its turns, its minutes or its tokens. The Demiurge uses the largest of the three shares.")}
            {number("refusals", "Refusals at the boundary", "Counted from the last time that you marked the agent as seen.")}
          </div>
          <div><Button kind="primary" disabled={!countsChanged} onClick={() => void save(counts, "Saved")}>Save</Button></div>
        </div>
      </Panel>

      <Panel title="Try it">
        <div className="pad">
          <div className="row">
            <select className="input" style={{ width: 240 }} value={testUrgency} onChange={(e) => setTestUrgency(e.target.value as Urgency)}>{urgencies.map((urgency) => <option key={urgency} value={urgency}>as if an agent {urgencyWords[urgency]}</option>)}</select>
            <Button icon="bell" onClick={() => void test()}>Send a test alert</Button>
            <span className="dim">The test alert goes through each way that is not set to “never”, in this cockpit and outside it.</span>
          </div>
          {tested && (
            <div className="test-results">
              {tested.length === 0 && <span className="dim">No way outside the cockpit is on. The test alert was only what you heard or saw here.</span>}
              {tested.map((one) => <div key={one.way}><span className={`chip ${one.ok ? "good" : "bad"}`}>{one.ok ? "worked" : "failed"}</span> <b className="mono">{one.way}</b> <span className="dim">{one.said}</span></div>)}
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}

// ---- the cockpit on other devices ---------------------------------------------------------------------------------------

/** A QR code as plain squares. Always dark on white, whatever the theme: that is what a phone's camera reads best. */
export function QrCode({ text, size = 232, label = "A code to scan with a phone or tablet. It opens the cockpit and lets that device in." }: { text: string; size?: number; label?: string }) {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const count = code.getModuleCount(), quiet = 3;
  let path = "";
  for (let row = 0; row < count; row++) for (let column = 0; column < count; column++) if (code.isDark(row, column)) path += `M${column + quiet} ${row + quiet}h1v1h-1z`;
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${count + quiet * 2} ${count + quiet * 2}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#fff" /><path d={path} fill="#000" />
    </svg>
  );
}

function OtherDevicesTab({ snapshot }: { snapshot: Snapshot }) {
  const brief = snapshot.settings.other_devices;
  const [full, setFull] = useState<OtherDevicesWithLink | null>(null);
  const [copied, setCopied] = useState(false);
  const read = async () => { const answer = await attempt(() => get<OtherDevicesWithLink>("/api/other-devices")); if (answer) setFull(answer); };
  useEffect(() => { void read(); }, [brief.open, brief.address]);
  const link = full?.link ?? "";
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true); window.setTimeout(() => setCopied(false), 1600); } catch { /* the link is on the page to copy by hand */ } };
  return (
    <div className="stack">
      <Panel title="The cockpit on your laptop, tablet and phone" aside={<span className={`chip ${brief.open ? "good" : ""}`}>{brief.open ? "open on the local network" : "this computer only"}</span>}>
        <div className="pad stack">
          {!brief.open && (
            <>
              <p className="dim">At this time the cockpit answers only a browser on this computer. If you open it to your other devices, it also answers on the address of this computer on the local network. It then uses an encrypted connection and answers only devices that have a token of their own. It does not listen on the networks of the machines, and no workcell can get a way to it.</p>
              {brief.problem && <p className="minus">The cockpit did not open: {brief.problem}.</p>}
              {onThisComputer
                ? <div><Button kind="primary" icon="globe" onClick={() => change(() => post("/api/other-devices", { on: true }), "The cockpit is open to your other devices")}>Open the cockpit to my other devices</Button></div>
                : <p className="dim">You can open it only from the browser of this computer.</p>}
            </>
          )}
          {brief.open && (
            <div className="other-devices">
              <div className="other-devices-code">{link ? <QrCode text={link} /> : <span className="working">Reading the link</span>}</div>
              <div className="stack" style={{ minWidth: 0 }}>
                <div>
                  <div className="eyebrow">On a phone or tablet</div>
                  <p>Point its camera at the code. The link opens the cockpit and lets that device in. The device stays let in until you forget other devices.</p>
                </div>
                <div>
                  <div className="eyebrow">On a laptop</div>
                  <p>Open this link on the laptop. The link contains the token. Send it to yourself only by a way that you trust.</p>
                  <div className="row tight nowrap" style={{ marginTop: 6 }}>
                    <input className="input mono grow" readOnly value={link} onFocus={(e) => e.target.select()} />
                    <Button small onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</Button>
                  </div>
                </div>
                <div className="dim">The address without the token is <b className="mono">{brief.address}</b>{brief.also_as.length > 0 && <> (also {brief.also_as.map((name) => <span key={name} className="mono">{name} </span>)}if your network has a name for this computer)</>}. Without the token, the address shows only a page that asks for the token.</div>
                <div className="row">
                  <Sure icon="x" sure="Forget them all" onConfirm={async () => { await change(() => post("/api/other-devices/forget"), "The other devices are forgotten"); await read(); }} title="Make a new token. You must then let in each phone, tablet and laptop again with the new link.">Forget other devices</Sure>
                  <Sure icon="lock" sure="Close it" onConfirm={() => change(() => post("/api/other-devices", { on: false }), "The cockpit is closed to other devices")} title="The cockpit then does not answer on the local network. Only the browser of this computer can open it again.">Close to other devices</Sure>
                </div>
              </div>
            </div>
          )}
        </div>
      </Panel>
      {brief.open && brief.certificate && (
        <Panel title="The warning a browser shows the first time">
          <div className="pad stack">
            <p className="dim">This computer made its own certificate to encrypt the connection. No browser trusts this certificate, so each device shows a warning one time and asks if you want to continue. It is safe to continue if the certificate that the device shows has the first fingerprint below.
              To get no warning, install the certificate authority of this computer on the device and trust it. The Demiurge removed the private key of the authority immediately after the authority signed this one certificate. Thus the authority cannot sign a different certificate.</p>
            <dl className="facts">
              <div><dt>To install</dt><dd><a href={brief.certificate.authority}>shellfiend-certificate-authority.crt</a> <span className="dim">(it opens only from the address on the local network)</span></dd></div>
              <div><dt>This certificate</dt><dd className="mono" style={{ overflowWrap: "anywhere" }}>{brief.certificate.shown_by_a_browser}</dd></div>
              <div><dt>The authority</dt><dd className="mono" style={{ overflowWrap: "anywhere" }}>{brief.certificate.fingerprint}</dd></div>
              <div><dt>Good until</dt><dd>{new Date(brief.certificate.expires).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" })} <span className="dim">(The Demiurge makes it again a month before that date, and each time the address of this computer changes. You must then install the authority again.)</span></dd></div>
            </dl>
          </div>
        </Panel>
      )}
    </div>
  );
}

export function BrokerView({ tab }: { tab?: string }) {
  const snapshot = useStore((s) => s.snapshot);
  if (!snapshot) return <div className="view"><span className="working">Loading the records</span></div>;
  const here = tab === "models" || tab === "deciding" || tab === "alerts" || tab === "devices" ? tab : "credentials";
  const waysOn = snapshot.attention.ways, on = (tell: Tell) => (tell === "off" ? 0 : 1);
  const tabs: [string, string, number][] = [
    ["credentials", "Credentials", snapshot.credentials.length],
    ["models", "Models and speech", snapshot.models.length],
    ["deciding", "Who decides", snapshot.deciding_agents.length],
    ["alerts", "How you are told", on(waysOn.sound) + on(waysOn.desktop_notification) + on(waysOn.spoken) + on(waysOn.command.tell) + waysOn.web_addresses.filter((entry) => entry.tell !== "off").length],
    ["devices", "Other devices", snapshot.settings.other_devices.open ? 1 : 0],
  ];
  return (
    <div className="view">
      <div className="view-head">
        <h1>Demiurge settings</h1>
        <span className="sub">Here you set what the Demiurge keeps for the workcells and does not give to them. You also set who approves requests, and how the Demiurge tells you that an agent needs you.</span>
      </div>
      <div className="tabs" style={{ marginBottom: 12 }}>
        {tabs.map(([key, label, tally]) => <button key={key} type="button" className={here === key ? "on" : ""} onClick={() => go("broker", key)}>{label} <span className="count">{tally}</span></button>)}
      </div>
      {here === "credentials" && <CredentialsTab snapshot={snapshot} />}
      {here === "models" && <ModelsTab snapshot={snapshot} />}
      {here === "deciding" && <DecidingTab snapshot={snapshot} />}
      {here === "alerts" && <AlertsTab snapshot={snapshot} />}
      {here === "devices" && <OtherDevicesTab snapshot={snapshot} />}
    </div>
  );
}

/** The label of a source: is the data that comes back from it trusted. */
function TrustSelect({ trusted, onChange }: { trusted: boolean; onChange: (trusted: boolean) => void }) {
  return (
    <select className="input small" style={{ width: "auto" }} value={trusted ? "trusted" : "untrusted"} title="Untrusted: the agent gets the data marked as data, and the workcell is marked. Trusted: the data goes to the agent as it is." onChange={(e) => onChange(e.target.value === "trusted")}>
      <option value="untrusted">untrusted data</option><option value="trusted">trusted data</option>
    </select>
  );
}
