// The capabilities that ship with Shellfiend.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { registerCapability, requireString } from "./broker.ts";
import { cells, credentials } from "./registry.ts";
import { readNotes, removeNote, scopeInWords, scopeOfRepository, writeNote } from "./memory.ts";
import { checkpoint, exportBranch, httpsRemote } from "./machines.ts";
import type { Cell } from "./types.ts";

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
    handle: async (cell, args) => ({
      notes: readNotes(args.scope ? [scopeFor(cell, args.scope, cell.memory.reads, "reads")] : cell.memory.reads),
      you_read: cell.memory.reads, you_write: cell.memory.writes,
    }),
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
    name: "github.pr.create_draft",
    description: "Push the branch of this workcell to the GitHub remote of the repository and open a draft pull request. The user reviews the work in the pull request. The Demiurge does this with the token of the user. Commit your work first.",
    arguments: { title: "pull request title", body: "pull request description (what changed, how you tested it)" },
    // A draft pull request is itself the place where a person reviews the work, so by default nobody is asked first.
    risk: "user_visible", default_gate: "logged",
    describe: (cell, args) => {
      if (!cell.workspace) throw new Error("this workcell has no repository");
      // Checked before the gate: nobody should be asked to decide on something that cannot happen.
      if (!credentials.get("github")) throw new Error(NO_GITHUB_CREDENTIAL);
      const title = requireString(args, "title", 300);
      const body = typeof args.body === "string" ? args.body : "";
      return {
        title: `Open a draft pull request on ${cell.workspace.repo_name}: "${title}"`,
        explanation: `Push the branch ${cell.workspace.branch} to the GitHub remote of ${cell.workspace.repo_path} and open a draft pull request against ${cell.workspace.base_branch}, with the stored credential "github". The token stays with the Demiurge. Each person who can see the repository can see the pull request.`,
        destination: "github.com", payload_sample: `${title}\n\n${body}`.slice(0, 2000),
      };
    },
    handle: async (cell, args) => createDraftPullRequest(cell, requireString(args, "title", 300), typeof args.body === "string" ? args.body : ""),
  });
}

const NO_GITHUB_CREDENTIAL = 'the Demiurge has no credential named "github". The user can store one in Credentials';

async function createDraftPullRequest(cell: Cell, title: string, body: string): Promise<unknown> {
  const github = credentials.get("github");
  if (!github) throw new Error(NO_GITHUB_CREDENTIAL);
  const workspace = cell.workspace!;
  const remote = await run("git", ["-C", workspace.repo_path, "remote", "get-url", "origin"]).then((r) => r.stdout.trim(), () => "");
  const https = process.env.SHELLFIEND_GITHUB_GIT_URL || httpsRemote(remote);
  const match = /github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/.exec(remote);
  if (!https || !match) throw new Error(`the repository's origin (${remote || "none"}) is not a GitHub remote`);
  const [, owner, repo] = match;
  const { landing, branch, commit } = await exportBranch(cell);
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
    body: JSON.stringify({ title, body: `${body}\n\n---\nThe Shellfiend workcell \`${cell.name}\` opened this pull request.`, head: branch, base: workspace.base_branch, draft: true }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`GitHub refused the pull request (${response.status}): ${text.slice(0, 300)}`);
  const pull = JSON.parse(text);
  return { url: pull.html_url, number: pull.number, branch, commit, draft: true };
}
