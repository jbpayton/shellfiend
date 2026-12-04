// The test command of a repository.
//
// An agent chooses the test command that it gives when it finishes, and it can choose a narrow one: one test that
// passes while the suite fails. So the user can set the test command of a repository one time. When an agent
// finishes, the Demiurge then runs that command in each repository of the workcell that the agent changed, and the
// command of the agent is not used. The record of the tests says who chose the command.
import { get, list, put, remove, emit } from "./store.ts";
import { announceChange } from "./registry.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

interface TestCommandOfARepository { repo_path: string; command: string; set_at: string }

export const testCommandOf = (repoPath: string): string => get<TestCommandOfARepository>("test_command_of_a_repository", repoPath)?.command ?? "";
export const testCommandsOfRepositories = (): Record<string, string> => Object.fromEntries(list<TestCommandOfARepository>("test_command_of_a_repository").map((one) => [one.repo_path, one.command]));

/** The top folder of the repository that a path is in. */
export async function repositoryAt(path: unknown): Promise<string> {
  const given = String(path ?? "").trim();
  if (!given) throw new Error("give the path of the repository on this computer");
  try { return (await run("git", ["-C", given, "rev-parse", "--show-toplevel"])).stdout.trim(); } catch { throw new Error(`${given} is not a git repository on this computer`); }
}

/** Set the test command of a repository. An empty command takes it away. */
export async function setTestCommandOf(path: unknown, command: unknown): Promise<{ repo_path: string; command: string }> {
  const repo = await repositoryAt(path), text = String(command ?? "").trim();
  if (text.length > 2000) throw new Error("a test command can be at most 2000 characters");
  if (text) put<TestCommandOfARepository>("test_command_of_a_repository", repo, { repo_path: repo, command: text, set_at: new Date().toISOString() });
  else remove("test_command_of_a_repository", repo);
  emit("repository.test_command", text ? `The test command of ${repo} is now: ${text.slice(0, 200)}` : `${repo} has no test command of its own now`, {}, { repo_path: repo, command: text });
  announceChange("repository", repo);
  return { repo_path: repo, command: text };
}
