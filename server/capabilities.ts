// The capabilities that ship with Shellfiend.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { registerCapability, requireString } from "./broker.ts";
import { transcriptFor } from "./store.ts";
import { cells, credentials, stoodUpBy } from "./registry.ts";
import { markedAsData, theWorkcellReadUntrustedData, theWorkcellReadWhatIsAt } from "./a_workcell_that_read_untrusted_data.ts";
import { placeOfANote, readNotes, removeNote, scopeInWords, scopeOfRepository, writeNote } from "./memory.ts";
import { addRepository, checkpoint, exportBranch, findWorkspace, httpsRemote, ownerOfTheWorkspace, workspacesOf } from "./machines.ts";
import type { Cell, Workspace } from "./types.ts";

const run = promisify(execFile);

/** The scope a memory call means: the one named (which must be one this workcell holds), or its first. */
function scopeFor(cell: Cell, asked: unknown, held: string[], verb: string): string {
  if (!held.length) throw new Error(`this workcell ${verb} no memory scope`);
  if (asked === undefined || asked === null || asked === "") return held[0];
  const text = String(asked);
  // "repo" is what an agent tends to say for the notes of the repository it is working on.
  const named = text === "repo" && cell.workspace ? scopeOfRepository(cell.workspace.repo_path) : text;
  if (!held.includes(named)) throw new Error(`this workcell ${verb} ${held.map((scope) => `"${scope}"`).join(", ")}. "${text}" is not among them`);
  return named;
}

export function registerBuiltInCapabilities(): void {
  // The steps of the agent that are no longer in its conversation stay in the record. The agent reads them in small parts.
  registerCapability({
    name: "steps.read",
    description: "Read your own earlier steps from the record: what you said and which command you ran. Use it after old steps left your conversation. With workcell=<name>, read the steps of an agent that you started or that the user lets you monitor, to see what it does or did.",
    arguments: { last: "optional: how many of the last steps (default 20)", find: "optional: only steps that have this word in what you said or ran", step: "optional: the number of one step, to see its command and its output in full", workcell: "optional: the name of an agent that you started or that you monitor, to read its steps and not your own" },
    risk: "read_only", default_gate: "free", for_each_agent: true, answers_in_text: true,
    describe: (cell, args) => ({ title: args.workcell ? `${cell.name} reads the steps of ${String(args.workcell)}` : `${cell.name} reads its own earlier steps`, explanation: "The agent reads the record of its own conversation, of an agent that it started, or of an agent that the user lets it monitor." }),
    handle: async (cell, args) => {
      // An agent made its helpers and answers for their work, so it can see what they do. A different agent it sees
      // only when the user said that it monitors that agent.
      const asked = typeof args.workcell === "string" ? args.workcell.trim() : "";
      const mine = asked ? stoodUpBy(cell) : [], monitored = asked ? agentsThatItMonitors(cell) : [];
      const watched = asked ? monitored.find((one) => one.name === asked || one.id === asked) ?? null : null;
      const other = asked ? mine.find((one) => one.name === asked || one.id === asked) ?? watched : null;
      if (asked && !other) throw new Error(`You cannot read the steps of "${asked}". You read the steps of the agents that you started (${mine.map((one) => one.name).join(", ") || "none"}) and of the agents that the user lets you monitor (${monitored.map((one) => one.name).join(", ") || "none"}). Only the user gives that: a different gate on steps.read does not. Ask the user to let you monitor "${asked}"`);
      if (watched) return stepsOfAnAgentThatItMonitors(cell, watched, await readTheSteps(cell, watched, args));
      return readTheSteps(cell, other, args);
    },
  });
  registerCapability({
    name: "status.report", description: "Set the one-line status that the card of this workcell shows.", arguments: { text: "what you do at this time" },
    risk: "read_only", default_gate: "free",
    describe: (_cell, args) => ({ title: "Report status", explanation: String(args.text ?? "") }),
    handle: async (cell, args) => {
      const current = cells.get(cell.id)!;
      current.status_line = String(args.text ?? "").slice(0, 200);
      cells.save(current);
      return "noted";
    },
  });

  registerCapability({
    name: "memory.read", description: "Read the durable notes that the user and earlier workcells left for this work.", arguments: { scope: "optional: only this scope" },
    risk: "read_only", default_gate: "free",
    describe: (cell, args) => ({ title: "Read durable memory", explanation: `Read the notes in ${args.scope ? scopeFor(cell, args.scope, cell.memory.reads, "reads") : cell.memory.reads.join(", ")}.` }),
    handle: async (cell, args) => {
      const notes = readNotes(args.scope ? [scopeFor(cell, args.scope, cell.memory.reads, "reads")] : cell.memory.reads);
      theWorkcellReadWhatIsAt(cell.id, notes.map((note) => placeOfANote(note.scope, note.name)), "a note");
      return { notes, you_read: cell.memory.reads, you_write: cell.memory.writes };
    },
  });

  registerCapability({
    name: "memory.write",
    description: "Keep a durable note for later workcells. Examples are a convention of this repository, how to run something, and a fact that was hard to find. Put one fact in each note. If you give the name of a note that is there, the new note replaces it.",
    arguments: { text: "the note, complete in itself", name: "optional short name. To correct a note that is there, give its name", scope: "optional: which of the scopes you write (default: your first)" },
    risk: "write_local", default_gate: "logged",
    describe: (cell, args) => {
      const text = requireString(args, "text", 4000), scope = scopeFor(cell, args.scope, cell.memory.writes, "writes to");
      return { title: `Write a note to ${scopeInWords(scope)}`, explanation: `Scope ${scope}${args.name ? `, note "${String(args.name)}"` : ""}. The Demiurge keeps the change as a commit outside the machine. The user can undo it.`, payload_sample: text.slice(0, 2000) };
    },
    handle: async (cell, args) => writeNote({ scope: scopeFor(cell, args.scope, cell.memory.writes, "writes to"), name: typeof args.name === "string" ? args.name : undefined, text: requireString(args, "text", 4000) }, cell),
  });

  registerCapability({
    name: "memory.remove", description: "Remove a durable note that is wrong or no longer true.", arguments: { name: "the note's name, as memory.read shows it", scope: "optional: which of the scopes you write (default: your first)" },
    risk: "write_local", default_gate: "logged",
    describe: (cell, args) => {
      const scope = scopeFor(cell, args.scope, cell.memory.writes, "writes to");
      return { title: `Remove the note "${requireString(args, "name", 200)}" from ${scopeInWords(scope)}`, explanation: `Scope ${scope}. The Demiurge keeps the removal as a commit outside the machine. The user can undo it.` };
    },
    handle: async (cell, args) => removeNote(scopeFor(cell, args.scope, cell.memory.writes, "writes to"), requireString(args, "name", 200), cell),
  });

  registerCapability({
    name: "workspace.checkpoint", description: "Save a checkpoint of the workspace outside the machine. The user can roll back to it.", arguments: { label: "what this state is" },
    risk: "write_local", default_gate: "free",
    describe: (_cell, args) => ({ title: "Checkpoint the workspace", explanation: String(args.label ?? "") }),
    handle: async (cell, args) => checkpoint(cell, String(args.label ?? "checkpoint").slice(0, 120)),
  });

  registerCapability({
    name: "repository.add", description: "Ask for one more repository in your workcell: a clone in a folder of its own. The user decides. Give the path of the repository on the computer of the user.", arguments: { path: "the path of the repository on the computer of the user", why: "why you need it" },
    risk: "read_only", default_gate: "approval",
    describe: (cell, args) => {
      // Checked before the gate: nobody should be asked to decide on something that cannot happen.
      const path = requireString(args, "path", 400);
      if (!isAbsolute(path) || !existsSync(path)) throw new Error(`there is no folder "${path}" on the computer of the user, so nobody was asked. "path" is the full path of a Git repository there, for example /home/<user>/<repository>. If your goal does not give the path, ask the user for it`);
      return { title: `Give ${cell.name} one more repository: ${requireString(args, "path", 400)}`, explanation: `The agent says: ${String(args.why ?? "(no reason given)").slice(0, 600)}. The Demiurge puts a clone of the repository in the workcell, with a branch of its own. The agent can read all of it.` };
    },
    handle: async (cell, args) => { const added = await addRepository(ownerOfTheWorkspace(cell), requireString(args, "path", 400), cell.name); return { repository: added.repo_name, folder: added.path, branch: added.branch }; },
  });

  registerCapability({
    name: "github.pr.create_draft",
    description: "Push the branch of this workcell to the GitHub remote of the repository and open a draft pull request. The user reviews the work in the pull request. The Demiurge does this with the token of the user. Commit your work first.",
    arguments: { title: "pull request title", body: "pull request description (what changed, how you tested it)", repository: "optional: the name of the repository, when your workcell holds more than one" },
    // A draft pull request is itself the place where a person reviews the work, so by default nobody is asked first.
    risk: "user_visible", default_gate: "logged",
    describe: (cell, args) => {
      const workspace = repositoryForAPullRequest(cell, args.repository);
      // Checked before the gate: nobody should be asked to decide on something that cannot happen.
      if (!credentials.get("github")) throw new Error(NO_GITHUB_CREDENTIAL);
      const title = requireString(args, "title", 300);
      const body = typeof args.body === "string" ? args.body : "";
      return {
        title: `Open a draft pull request on ${workspace.repo_name}: "${title}"`,
        explanation: `Push the branch ${workspace.branch} to the GitHub remote of ${workspace.repo_path} and open a draft pull request against ${workspace.base_branch}, with the stored credential "github". The token stays with the Demiurge. Each person who can see the repository can see the pull request.`,
        destination: "github.com", payload_sample: `${title}\n\n${body}`.slice(0, 2000),
      };
    },
    handle: async (cell, args) => createDraftPullRequest(cell, repositoryForAPullRequest(cell, args.repository), requireString(args, "title", 300), typeof args.body === "string" ? args.body : ""),
  });
}

const NO_GITHUB_CREDENTIAL = 'the Demiurge has no credential named "github". The user can store one in Credentials';

/** The repository of the workcell that a pull request is for. With more than one, the agent must name it. */
function repositoryForAPullRequest(cell: Cell, reference: unknown): Workspace {
  const all = workspacesOf(cell);
  if (!all.length) throw new Error("this workcell has no repository");
  if (String(reference ?? "").trim()) return findWorkspace(cell, reference);
  if (all.length > 1) throw new Error(`this workcell holds ${all.length} repositories, and a pull request is for one. Call again with repository=<name>: ${all.map((one) => one.repo_name).join(", ")}`);
  return all[0];
}

async function createDraftPullRequest(cell: Cell, workspace: Workspace, title: string, body: string): Promise<unknown> {
  const github = credentials.get("github");
  if (!github) throw new Error(NO_GITHUB_CREDENTIAL);
  const remote = await run("git", ["-C", workspace.repo_path, "remote", "get-url", "origin"]).then((r) => r.stdout.trim(), () => "");
  const https = process.env.SHELLFIEND_GITHUB_GIT_URL || httpsRemote(remote);
  const match = /github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/.exec(remote);
  if (!https || !match) throw new Error(`the repository's origin (${remote || "none"}) is not a GitHub remote`);
  const [, owner, repo] = match;
  const { landing, branch, commit } = await exportBranch(ownerOfTheWorkspace(cell), workspace);
  const basic = Buffer.from(`x-access-token:${github.secret}`).toString("base64");
  // The token goes to git through the environment, not the command line, and only for this one push.
  const pushEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraheader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}` };
  try {
    await run("git", ["-C", landing, "push", "--force", https, `refs/heads/${branch}:refs/heads/${branch}`], { env: pushEnv });
  } catch (error) {
    throw new Error(`the push of ${branch} failed: ${String((error as any).stderr || error).replaceAll(github.secret, "[redacted]").slice(0, 400)}`);
  }
  const api = process.env.SHELLFIEND_GITHUB_API_URL || "https://api.github.com";
  const response = await fetch(`${api}/repos/${owner}/${repo}/pulls`, {
    method: "POST",
    headers: { Authorization: `Bearer ${github.secret}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "shellfiend" },
    body: JSON.stringify({ title, body: `${body}\n\n---\nThe Shellfiend agent \`${cell.name}\` opened this pull request.`, head: branch, base: workspace.base_branch, draft: true }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`GitHub refused the pull request (${response.status}): ${text.slice(0, 300)}`);
  const pull = JSON.parse(text);
  return { url: pull.html_url, number: pull.number, repository: workspace.repo_name, branch, commit, draft: true };
}

/** The agents that the user lets this agent monitor. One that is gone is not in the list. */
export function agentsThatItMonitors(cell: Cell): Cell[] {
  return (cell.monitors ?? []).map((id) => cells.get(id)).filter((one): one is Cell => !!one);
}

/**
 * What an agent gets of an agent that it monitors: the state and the use first, then the steps. The steps hold what
 * the other agent read, so they come as data, and what the other agent read from an untrusted source counts for this one too.
 */
function stepsOfAnAgentThatItMonitors(cell: Cell, watched: Cell, steps: string): string {
  const from = `the steps of the agent ${watched.name}`;
  if (watched.read_untrusted_data) theWorkcellReadUntrustedData(cell.id, `${from}, which read untrusted data`);
  const used = watched.usage.prompt_tokens + watched.usage.completion_tokens;
  const about = [
    `${watched.name} is ${watched.state}${watched.state === "waiting" ? " (it waits for a decision of the user)" : ""}. It used ${used} tokens in ${watched.usage.turns} steps${watched.minutes_worked ? ` and ${Math.round(watched.minutes_worked)} minutes` : ""}.`,
    `Its goal: ${watched.goal.replace(/\s+/g, " ").slice(0, 400)}`,
    ...(watched.result ? [`Its last report: ${String(watched.result).replace(/\s+/g, " ").slice(0, 1500)}`] : []),
  ].join("\n");
  return markedAsData(from, `${about}\n\n${steps}`);
}

async function readTheSteps(cell: Cell, other: Cell | null, args: Record<string, unknown>): Promise<string> {
  const of = other ?? cell, who = other ? other.name : "You", has = other ? `${other.name} (${other.state}) has` : "You have", more = other ? ` workcell=${other.name}` : "";
  const said = transcriptFor(of.id);
  const steps = said.map((message, at) => ({ message, at })).filter(({ message }) => message.role === "assistant").map(({ message, at }, n) => ({ n: n + 1, at, message }));
  const commandOf = (message: { tool_calls?: { name: string; arguments: Record<string, unknown> }[] }) => (message.tool_calls ?? []).map((call) => call.name === "bash" ? String(call.arguments.command ?? "") : `finish: ${String(call.arguments.summary ?? "")}`).join("\n");
  if (args.step !== undefined && args.step !== "") {
    const one = steps.find((step) => step.n === Number(args.step));
    if (!one) throw new Error(`there is no step ${String(args.step)}. ${has} ${steps.length} steps.`);
    const outputs: string[] = [];
    for (let at = one.at + 1; at < said.length && said[at].role === "tool"; at++) outputs.push(String(said[at].content));
    const cut = (text: string, most: number) => text.length > most ? `${text.slice(0, most)}\n[... ${text.length - most} characters more]` : text;
    return `Step ${one.n} of ${steps.length}${other ? ` of ${other.name}` : ""}.\n${who} said: ${String(one.message.content).trim() || "(nothing)"}\n${who} ran:\n${cut(commandOf(one.message), 6000) || "(nothing)"}\nThe output:\n${cut(outputs.join("\n---\n"), 6000) || "(none)"}`;
  }
  const word = typeof args.find === "string" ? args.find.trim().toLowerCase() : "";
  const matching = word ? steps.filter((step) => `${step.message.content}\n${commandOf(step.message)}`.toLowerCase().includes(word)) : steps;
  const shown = matching.slice(-Math.max(1, Math.min(60, Number(args.last) || 20)));
  const line = (text: string, most: number) => text.replace(/\s+/g, " ").trim().slice(0, most);
  return `${has} ${steps.length} steps${word ? `, ${matching.length} with "${word}"` : ""}. ${shown.length < matching.length ? `The last ${shown.length}` : "All of them"}:\n`
    + shown.map((step) => `${step.n}. ${line(String(step.message.content), 200) || "(said nothing)"}${commandOf(step.message) ? ` | ran: ${line(commandOf(step.message), 110)}` : ""}`).join("\n")
    + `\nOne step in full: sf call steps.read${more} step=<number>`;
}
