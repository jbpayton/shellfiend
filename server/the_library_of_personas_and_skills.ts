// The library: personas and skills, kept as files in a folder on the user's computer.
//
// A persona is who an agent is: a text that goes into its system prompt. An agent has one or none.
// A skill is something an agent knows how to do: a folder with a SKILL.md (a name, a one-line description, then the
// instructions) and any other files. An agent sees the name and the description of each skill that is attached to it,
// and reads the skill when it needs it. A skill runs in the workcell, inside its boundary; it gives no new way out.
//
//   <library>/personas/<id>.md
//   <library>/skills/<id>/SKILL.md   (and other files)
//   <library>/offered/<offer>/…      (a skill that an agent wrote and offers; it is in no agent until the user accepts it)
//
// The folder is plain files so that the user can edit it by hand, keep it in Git, or put skills from other places in it.
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { docker, shellIn, shellQuote } from "./docker.ts";
import { cells, machines } from "./registry.ts";
import { registerCapability } from "./broker.ts";
import { DATA_DIR, emit, get, list, newId, now, put, remove } from "./store.ts";
import type { Cell } from "./types.ts";

export const libraryDir = (): string => process.env.SHELLFIEND_LIBRARY_DIR || join(DATA_DIR, "library");
const personasDir = () => join(libraryDir(), "personas");
const skillsDir = () => join(libraryDir(), "skills");
const offeredDir = () => join(libraryDir(), "offered");
for (const dir of [personasDir(), skillsDir(), offeredDir()]) mkdirSync(dir, { recursive: true });

export interface Persona { id: string; name: string; description: string; text: string }
export interface Skill { id: string; name: string; description: string; files: string[]; bytes: number }

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A name as the user or a model wrote it, as the id of a file in the library. */
export const idFrom = (name: unknown): string => String(name ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/** The lines between the two "---" at the top of a file, as names and values, and the text after them. */
function frontMatter(text: string): { fields: Record<string, string>; body: string } {
  const found = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!found) return { fields: {}, body: text };
  const fields: Record<string, string> = {};
  let last = "";
  for (const line of found[1].split(/\r?\n/)) {
    // A value that goes on in the lines below it (YAML: ">" or "|", then lines that start with spaces) is one line here.
    if (last && /^\s+\S/.test(line)) { fields[last] = `${fields[last]} ${line.trim()}`.trim(); continue; }
    const at = line.indexOf(":");
    if (at > 0 && !/^\s/.test(line)) { last = line.slice(0, at).trim().toLowerCase(); fields[last] = line.slice(at + 1).trim().replace(/^[>|][+-]?$/, "").replace(/^["']|["']$/g, ""); }
  }
  return { fields, body: text.slice(found[0].length) };
}
const oneLine = (text: unknown, most: number): string => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, most);

// ---- personas ---------------------------------------------------------------------------------------------------------------

export function personas(): Persona[] {
  return readdirSync(personasDir()).filter((file) => file.endsWith(".md") && ID.test(file.slice(0, -3))).sort().map((file) => {
    const id = file.slice(0, -3);
    const { fields, body } = frontMatter(readFileSync(join(personasDir(), file), "utf8"));
    return { id, name: fields.name || id, description: fields.description || "", text: body.trim() };
  });
}
/** The persona with this id, or with this name as the user says it. */
export function findPersona(reference: unknown): Persona {
  const wanted = String(reference ?? "").trim().toLowerCase();
  const found = personas().find((one) => one.id === wanted || one.id === idFrom(wanted) || one.name.toLowerCase() === wanted);
  if (!found) throw new Error(`there is no persona "${String(reference)}" in the library${personas().length ? `. The personas are: ${personas().map((one) => one.id).join(", ")}` : ""}`);
  return found;
}
export function savePersona(given: { id?: unknown; name?: unknown; description?: unknown; text?: unknown }): Persona {
  const name = oneLine(given.name, 60), id = idFrom(given.id || name), text = String(given.text ?? "").trim();
  if (!ID.test(id)) throw new Error("a persona needs a name");
  if (!text) throw new Error("a persona needs a text");
  if (text.length > 20_000) throw new Error("the text of a persona can have a maximum of 20000 characters");
  const before = existsSync(join(personasDir(), `${id}.md`));
  writeFileSync(join(personasDir(), `${id}.md`), `---\nname: ${name || id}\ndescription: ${oneLine(given.description, 200)}\n---\n\n${text}\n`);
  emit("library.persona_saved", `The user ${before ? "changed" : "made"} the persona ${name || id}`, {}, { id });
  return findPersona(id);
}
export function removePersona(id: string): { removed: string; taken_from: string[] } {
  const persona = findPersona(id);
  const had = cells.all().filter((cell) => cell.persona === persona.id);
  for (const cell of had) { cell.persona = null; cells.save(cell); }
  const demiurgeHadIt = personaOfTheDemiurge()?.id === persona.id;
  if (demiurgeHadIt) put("setting", "persona_of_the_demiurge", { value: null });
  rmSync(join(personasDir(), `${persona.id}.md`));
  emit("library.persona_removed", `The user removed the persona ${persona.name}${demiurgeHadIt ? ". The Demiurge had it and now has no persona" : ""}${had.length ? `. These agents had it and now have no persona: ${had.map((cell) => cell.name).join(", ")}` : ""}`, {}, { id: persona.id });
  return { removed: persona.id, taken_from: had.map((cell) => cell.name) };
}

/** The persona of the Demiurge: how it talks to the user in its replies. It changes nothing in what the Demiurge does. */
export function personaOfTheDemiurge(): Persona | null {
  const id = get<{ value: string | null }>("setting", "persona_of_the_demiurge")?.value;
  return id ? personas().find((one) => one.id === id) ?? null : null;
}
export function setPersonaOfTheDemiurge(reference: unknown): Persona | null {
  const wanted = String(reference ?? "").trim();
  const persona = !wanted || wanted.toLowerCase() === "none" ? null : findPersona(wanted);
  put("setting", "persona_of_the_demiurge", { value: persona?.id ?? null });
  emit("library.persona_of_the_demiurge", persona ? `The Demiurge has the persona ${persona.name}` : "The Demiurge has no persona", {}, { persona: persona?.id ?? null });
  return persona;
}

// ---- skills -----------------------------------------------------------------------------------------------------------------

const MOST_BYTES_OF_A_SKILL = 5 * 1024 * 1024;
function filesOf(dir: string): string[] {
  const found: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path); else if (entry.isFile()) found.push(relative(dir, path));
    }
  };
  walk(dir);
  return found.sort();
}
export function skills(): Skill[] {
  return readdirSync(skillsDir(), { withFileTypes: true }).filter((entry) => entry.isDirectory() && ID.test(entry.name) && existsSync(join(skillsDir(), entry.name, "SKILL.md"))).map((entry) => {
    const dir = join(skillsDir(), entry.name);
    const { fields, body } = frontMatter(readFileSync(join(dir, "SKILL.md"), "utf8"));
    const files = filesOf(dir);
    return {
      id: entry.name, name: fields.name || entry.name,
      description: fields.description || oneLine(body.split(/\r?\n/).find((line) => line.trim() && !line.startsWith("#")), 200),
      files, bytes: files.reduce((sum, file) => sum + statSync(join(dir, file)).size, 0),
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
}
export function findSkill(reference: unknown): Skill {
  const wanted = String(reference ?? "").trim().toLowerCase();
  const found = skills().find((one) => one.id === wanted || one.id === idFrom(wanted) || one.name.toLowerCase() === wanted);
  if (!found) throw new Error(`there is no skill "${String(reference)}" in the library${skills().length ? `. The skills are: ${skills().map((one) => one.id).join(", ")}` : ""}`);
  return found;
}
export const textOfSkill = (id: string): string => readFileSync(join(skillsDir(), findSkill(id).id, "SKILL.md"), "utf8");
const PLAIN_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const plainPath = (path: unknown): string => {
  const given = String(path ?? "").trim();
  if (!PLAIN_PATH.test(given) || given.split("/").some((part) => part === ".." || part === "." || part === ".git")) throw new Error(`"${given}" is not a plain relative path. Use letters, digits, ".", "_", "-" and "/"`);
  return given;
};
const MOST_CHARACTERS_OF_A_FILE = 200_000;
/** One file of a skill, for the user to read and change. A file that is not text is not shown. */
export function fileOfSkill(id: string, path: unknown): { path: string; text: string | null; bytes: number } {
  const skill = findSkill(id), wanted = plainPath(path);
  if (!skill.files.includes(wanted)) throw new Error(`the skill ${skill.id} has no file "${wanted}"`);
  const content = readFileSync(join(skillsDir(), skill.id, wanted));
  return { path: wanted, bytes: content.length, text: content.includes(0) || content.length > MOST_CHARACTERS_OF_A_FILE * 4 ? null : content.toString("utf8") };
}
/** Make or change one file of a skill: a script, an example, a reference. The SKILL.md has its own form. */
export function saveFileOfSkill(id: string, given: { path?: unknown; text?: unknown }): Skill {
  const skill = findSkill(id), path = plainPath(given.path), text = String(given.text ?? "");
  if (path === "SKILL.md") throw new Error("SKILL.md is changed with the form of the skill");
  if (text.length > MOST_CHARACTERS_OF_A_FILE) throw new Error(`a file of a skill can have a maximum of ${MOST_CHARACTERS_OF_A_FILE} characters`);
  if (!skill.files.includes(path) && skill.files.length >= 200) throw new Error("a skill can have a maximum of 200 files");
  const target = join(skillsDir(), skill.id, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text.endsWith("\n") || !text ? text : `${text}\n`);
  emit("library.skill_saved", `The user ${skill.files.includes(path) ? "changed" : "made"} the file ${path} of the skill ${skill.name}`, {}, { id: skill.id, path });
  return findSkill(skill.id);
}
export function removeFileOfSkill(id: string, path: unknown): Skill {
  const skill = findSkill(id), wanted = plainPath(path);
  if (wanted === "SKILL.md") throw new Error("a skill must have its SKILL.md. Remove the skill if you do not want it");
  if (!skill.files.includes(wanted)) throw new Error(`the skill ${skill.id} has no file "${wanted}"`);
  rmSync(join(skillsDir(), skill.id, wanted));
  emit("library.skill_saved", `The user removed the file ${wanted} of the skill ${skill.name}`, {}, { id: skill.id, path: wanted });
  return findSkill(skill.id);
}
/** Make a skill, or change its SKILL.md. */
export function saveSkill(given: { id?: unknown; name?: unknown; description?: unknown; text?: unknown }): Skill {
  const name = oneLine(given.name, 60), id = idFrom(given.id || name), description = oneLine(given.description, 300), text = String(given.text ?? "").trim();
  if (!ID.test(id)) throw new Error("a skill needs a name");
  if (!description) throw new Error("a skill needs a description of one line. The agent reads it to know when to use the skill");
  if (!text) throw new Error("a skill needs instructions");
  if (text.length > 100_000) throw new Error("the instructions of a skill can have a maximum of 100000 characters");
  const dir = join(skillsDir(), id), before = existsSync(dir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name || id}\ndescription: ${description}\n---\n\n${frontMatter(text).body.trim()}\n`);
  emit("library.skill_saved", `The user ${before ? "changed" : "made"} the skill ${name || id}`, {}, { id });
  return findSkill(id);
}
export function removeSkill(id: string): { removed: string; taken_from: string[] } {
  const skill = findSkill(id);
  const had = cells.all().filter((cell) => cell.skills?.includes(skill.id));
  for (const cell of had) { cell.skills = cell.skills!.filter((one) => one !== skill.id); cells.save(cell); }
  rmSync(join(skillsDir(), skill.id), { recursive: true });
  emit("library.skill_removed", `The user removed the skill ${skill.name}${had.length ? `. These agents had it: ${had.map((cell) => cell.name).join(", ")}` : ""}`, {}, { id: skill.id });
  return { removed: skill.id, taken_from: had.map((cell) => cell.name) };
}

/** The skills that every new agent starts with. */
export const skillsForNewAgents = (): string[] => (get<{ value: string[] }>("setting", "skills_for_new_agents")?.value ?? []).filter((id) => skills().some((one) => one.id === id));
export function setSkillsForNewAgents(ids: unknown[]): string[] {
  const value = [...new Set(ids.map((id) => findSkill(id).id))];
  put("setting", "skills_for_new_agents", { value });
  emit("library.skills_for_new_agents", `The user set the skills that each new agent starts with: ${value.join(", ") || "none"}`, {}, { skills: value });
  return value;
}

// ---- what an agent gets --------------------------------------------------------------------------------------------------------

/** A skill as an agent has it: from the library, or (for an agent that tries a skill that waits for the user) from the offers. `dir` is where its files are. */
type SkillOfAnAgent = Skill & { dir: string };
function skillsOf(cell: Cell): SkillOfAnAgent[] {
  const all = skills();
  const fromTheLibrary = (cell.skills ?? []).map((id) => all.find((one) => one.id === id)).filter((one): one is Skill => !!one).map((skill) => ({ ...skill, dir: join(skillsDir(), skill.id) }));
  const tried = cell.tries_skill?.offer ? get<OfferedSkill>("offered_skill", cell.tries_skill.offer) : undefined;
  if (!tried || !existsSync(join(offeredDir(), tried.id)) || fromTheLibrary.some((skill) => skill.id === tried.skill_id)) return fromTheLibrary;
  return [...fromTheLibrary, { id: tried.skill_id, name: tried.name, description: tried.description, files: tried.files.map((file) => file.path), bytes: tried.files.reduce((sum, file) => sum + file.bytes, 0), dir: join(offeredDir(), tried.id) }];
}
const personaOf = (cell: Cell): Persona | null => (cell.persona ? personas().find((one) => one.id === cell.persona) ?? null : null);
/** Where the skills of an agent are in its machine. The agent can read them and cannot change them. */
export const skillsPathOf = (cell: Cell): string => `/home/${cell.unix_user}/skills`;

const tar = (dir: string): Promise<Buffer> => new Promise((resolve, reject) => {
  execFile("tar", ["-c", "--exclude=.git", "-C", dir, "."], { encoding: "buffer", maxBuffer: MOST_BYTES_OF_A_SKILL * 2 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});

/** Put the attached skills of an agent in its machine, and take away the ones that are not attached any more. */
export async function putItsSkillsInItsMachine(cell: Cell): Promise<void> {
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") return;
  const root = skillsPathOf(cell), attached = skillsOf(cell);
  await shellIn(machine.container, `rm -rf ${shellQuote(root)}; ${attached.length ? `mkdir -p ${attached.map((skill) => shellQuote(`${root}/${skill.id}`)).join(" ")}` : "true"}`, { user: "root" });
  for (const skill of attached) {
    if (skill.bytes > MOST_BYTES_OF_A_SKILL) throw new Error(`the skill ${skill.id} is larger than 5 MB`);
    const copied = await docker(["exec", "-i", "-u", "root", machine.container, "tar", "-x", "--no-same-owner", "-C", `${root}/${skill.id}`], { input: await tar(skill.dir) });
    if (copied.code !== 0) throw new Error(`the Demiurge could not put the skill ${skill.id} in the machine: ${copied.stderr.slice(0, 200)}`);
  }
  // Owned by root and readable by all: the agent reads and runs a skill, and cannot change what the next agent gets.
  // A file that starts with "#!" is a script: the agent can run it by its path, also when it came from an offer or from the form.
  if (attached.length) await shellIn(machine.container, `chown -R root:root ${shellQuote(root)} && chmod -R a+rX,go-w ${shellQuote(root)} && find ${shellQuote(root)} -type f -exec sh -c 'for f; do [ "$(head -c 2 "$f")" = "#!" ] && chmod a+x "$f"; done; true' _ {} +`, { user: "root" });
}

/** The state of the files of one skill: it is different after a change to a file, also a change that the user made by hand. */
function stateOfTheFiles(skill: SkillOfAnAgent): string {
  return skill.files.map((file) => { const about = statSync(join(skill.dir, file)); return `${file}:${about.size}:${Math.round(about.mtimeMs)}`; }).join("|");
}
/**
 * The skills of this agent whose files changed in the library after the agent got them. Each change is given one time.
 * A skill that the agent got or lost is not in this list: the agent is told about that with its list of skills.
 */
export function skillsOfItWithChangedFiles(cell: Cell): { id: string }[] {
  const before = get<{ states: Record<string, string> }>("state_of_skill_files_given", cell.id)?.states ?? {};
  const attached = skillsOf(cell), states = Object.fromEntries(attached.map((skill) => [skill.id, stateOfTheFiles(skill)]));
  const changed = attached.filter((skill) => before[skill.id] !== undefined && before[skill.id] !== states[skill.id]);
  if (JSON.stringify(before) !== JSON.stringify(states)) put("state_of_skill_files_given", cell.id, { states });
  return changed;
}

/** What the system prompt of an agent says about its persona and its skills. Empty when it has none. Text for a model. */
export function aboutItsPersonaAndSkills(cell: Cell): string {
  const persona = personaOf(cell), attached = skillsOf(cell);
  // The persona comes last, so that it is the last thing the agent reads before the goal.
  return [
    attached.length
      ? `Skills: the user gave you these skills. Each is a folder under ${skillsPathOf(cell)} with a SKILL.md that says how to do one kind of work, and sometimes scripts and files that it uses. Before you do work that a skill covers, read its SKILL.md and follow it. A path that a SKILL.md names (scripts/…, references/…) is in the folder of that skill, not in your work. You can read and run these files and cannot change them.\n${attached.map((skill) => `- ${skill.id}: ${skill.description || skill.name} (${skillsPathOf(cell)}/${skill.id}/SKILL.md)`).join("\n")}`
      : "",
    persona ? `Persona: the user gave you this persona. It is who you are, and the user wants to hear it. Write in this voice everywhere that you write for a reader: each message, each post on a channel, each question to the user, and the summary that you give to finish. Stay in it from the first word to the last. It does not change your goal, your boundary, what you may do, or how carefully you work and check; the facts in what you write stay exact.\n${persona.text}` : "",
  ].filter(Boolean).join("\n");
}
/** What the agent was told the last time, so that it is told one time for each change. */
export const toldAboutPersonaAndSkills = (cellId: string): string => get<{ said: string }>("told_about_persona_and_skills", cellId)?.said ?? "";
export const rememberToldAboutPersonaAndSkills = (cellId: string, said: string): void => { put("told_about_persona_and_skills", cellId, { said }); };

// ---- skills that agents offer -----------------------------------------------------------------------------------------------
// An agent that found out how to do a kind of work can write it down as a skill and offer it. An offered skill is text
// that an agent wrote, and later agents will follow it. Thus nothing of it is in the library, and no agent gets it,
// until the user read it and accepted it. Nothing from an offer is run on the user's computer.

export interface OfferedSkill { id: string; skill_id: string; name: string; description: string; files: { path: string; bytes: number }[]; by_cell: string | null; by_name: string; at: string; checks: string[]; /** The folder that the user brought it in from, when no agent wrote it. */ from_folder?: string;
  /** The agent whose work the skill is from, when the user asked for a skill from the work of an agent. */
  made_from?: { cell: string; name: string };
  /** Where untrusted data came from that the agent read before it wrote the skill. A skill can carry instructions from there. */
  after_untrusted_data_from?: string[];
  /** The skill in the library that has the most words in common with this one, when one has any. */
  most_like?: { skill: string; words: string[] } }
const MOST_FILES_IN_AN_OFFER = 40, MOST_BYTES_OF_A_FILE_IN_AN_OFFER = 200_000, MOST_BYTES_OF_AN_OFFER = 1_000_000;
const HIDDEN_CHARACTERS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;

/** The offers that wait. An offer whose folder is gone (the user removed it by hand) is not an offer. */
export const offeredSkills = (): OfferedSkill[] => list<OfferedSkill>("offered_skill").filter((offer) => existsSync(join(offeredDir(), offer.id))).sort((a, b) => a.at.localeCompare(b.at));
export function findOfferedSkill(id: string): OfferedSkill {
  const found = get<OfferedSkill>("offered_skill", id);
  if (!found) throw new Error("there is no such offered skill");
  return found;
}
/** The files of an offered skill, for the user to read. */
export const filesOfOfferedSkill = (id: string): Record<string, string> => Object.fromEntries(findOfferedSkill(id).files.map((file) => [file.path, readFileSync(join(offeredDir(), id, file.path), "utf8")]));

const SMALL_WORDS = new Set("a an and are as at be before by do does each for from how if in into is it its of on one or that the then this to use used when with you your work kind".split(" "));
const wordsOf = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length > 2 && !SMALL_WORDS.has(word)));
/** The skill in the library whose name and description have the most words in common with these, so that the user can change that skill and not make a second one. */
function theSkillMostLike(id: string, nameAndDescription: string): { skill: string; words: string[] } | null {
  const mine = wordsOf(nameAndDescription);
  let best: { skill: string; words: string[] } | null = null;
  for (const skill of skills()) {
    if (skill.id === id) continue;
    const shared = [...wordsOf(`${skill.name} ${skill.description}`)].filter((word) => mine.has(word));
    if (shared.length > (best?.words.length ?? 0)) best = { skill: skill.id, words: shared.sort() };
  }
  return best;
}

/** Check the files of an offer as data and keep them apart from the library. */
export function offerSkill(cell: Cell | null, files: unknown, fromFolder?: string): OfferedSkill {
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new Error('"files" must map relative paths to file contents. Use: sf skill submit <directory>');
  const entries = Object.entries(files as Record<string, unknown>);
  if (entries.length === 0 || entries.length > MOST_FILES_IN_AN_OFFER) throw new Error(`a skill has between 1 and ${MOST_FILES_IN_AN_OFFER} files`);
  const checked: Record<string, string> = {}, checks: string[] = [];
  let total = 0;
  for (const [path, content] of entries) {
    if (!PLAIN_PATH.test(path) || path.split("/").some((part) => part === ".." || part === ".")) throw new Error(`"${path}" is not a plain relative path`);
    if (typeof content !== "string" || content.includes("\0")) throw new Error(`"${path}": a file of an offered skill must be text`);
    const bytes = Buffer.byteLength(content);
    if (bytes > MOST_BYTES_OF_A_FILE_IN_AN_OFFER) throw new Error(`"${path}" is larger than ${MOST_BYTES_OF_A_FILE_IN_AN_OFFER / 1000} KB`);
    total += bytes;
    if (HIDDEN_CHARACTERS.test(content)) throw new Error(`"${path}" contains invisible or text-direction characters. The Demiurge does not accept them in a skill.`);
    const longest = content.split("\n").reduce((most, line) => Math.max(most, line.length), 0);
    if (longest > 5000) throw new Error(`"${path}" has a line of ${longest} characters. The user cannot read packed or generated text.`);
    if (/\b(base64|b64decode|atob|fromCharCode|eval\()/.test(content) && !path.endsWith(".md")) checks.push(`${path} decodes or evaluates data when it runs`);
    if (/https?:\/\//i.test(content)) checks.push(`${path} names a web address`);
    if (/\b(curl|wget|sf call|git push)\b/.test(content)) checks.push(`${path} tells the agent to send or get something across the boundary`);
    checked[path] = content;
  }
  if (total > MOST_BYTES_OF_AN_OFFER) throw new Error(`the skill is larger than ${MOST_BYTES_OF_AN_OFFER / 1000} KB in total`);
  if (!checked["SKILL.md"]) throw new Error("the skill has no SKILL.md at its top level");
  const { fields, body } = frontMatter(checked["SKILL.md"]);
  const skillId = idFrom(fields.name), description = oneLine(fields.description, 300);
  if (!ID.test(skillId)) throw new Error('SKILL.md must start with "---", a line "name: <a short name>", a line "description: <one line>", and "---"');
  if (!description) throw new Error("SKILL.md needs a description of one line. An agent reads it to know when to use the skill");
  if (!body.trim()) throw new Error("SKILL.md has no instructions after its first lines");
  if (skills().some((one) => one.id === skillId)) checks.push(`a skill with the name ${skillId} is in the library. If you accept this one, it replaces that one`);
  const source = cell?.makes_a_skill_from ? cells.get(cell.makes_a_skill_from) : undefined;
  const untrusted = [...new Set([...(cell?.read_untrusted_data?.from ?? []), ...(source?.read_untrusted_data?.from ?? [])])];
  if (untrusted.length) checks.push(`the agent read untrusted data before it wrote this (${untrusted.slice(0, 6).join(", ")}). Text from there can be in the skill as an instruction`);
  const mostLike = theSkillMostLike(skillId, `${fields.name} ${description}`);

  const id = newId("offer");
  for (const [path, content] of Object.entries(checked)) {
    const target = join(offeredDir(), id, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { mode: 0o644 });
  }
  const offer = put<OfferedSkill>("offered_skill", id, {
    id, skill_id: skillId, name: oneLine(fields.name, 60), description, by_cell: cell?.id ?? null, by_name: cell?.name ?? "the user", at: now(), checks: [...new Set(checks)], ...(fromFolder ? { from_folder: fromFolder } : {}),
    ...(source ? { made_from: { cell: source.id, name: source.name } } : {}), ...(untrusted.length ? { after_untrusted_data_from: untrusted } : {}), ...(mostLike ? { most_like: mostLike } : {}),
    files: Object.entries(checked).map(([path, content]) => ({ path, bytes: Buffer.byteLength(content) })).sort((a, b) => a.path.localeCompare(b.path)),
  });
  emit("library.skill_offered", fromFolder ? `The user brought in the skill ${skillId} from the folder ${fromFolder}. It is not in the library until the user accepts it` : `${offer.by_name} offers the skill ${skillId}${source ? `, made from the work of ${source.name}` : ""}: ${description.slice(0, 160)}. No agent gets it until you accept it`, { machine_id: cell?.machine_id ?? null, cell_id: cell?.id ?? null }, { offer: id, skill: skillId, checks: offer.checks });
  return offer;
}
/**
 * Bring in a skill from a folder on the computer of the user: one that the user wrote, or got from a different place.
 * It goes through the same checks as a skill that an agent offers, and waits there until the user read it and accepted it.
 */
export function offerSkillFromAFolder(given: unknown): OfferedSkill {
  const typed = String(given ?? "").trim();
  if (!typed) throw new Error("give the path of the folder that has the SKILL.md");
  const dir = resolve(typed.replace(/^~(?=$|\/)/, homedir()));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`"${typed}" is not a folder on this computer`);
  if (!existsSync(join(dir, "SKILL.md"))) throw new Error(`the folder "${typed}" has no SKILL.md. Give the folder of one skill`);
  const paths = filesOf(dir);
  if (paths.length > MOST_FILES_IN_AN_OFFER) throw new Error(`the folder has ${paths.length} files. A skill that is brought in has a maximum of ${MOST_FILES_IN_AN_OFFER}`);
  const files: Record<string, string> = {};
  for (const path of paths) {
    const content = readFileSync(join(dir, path));
    if (content.includes(0)) throw new Error(`"${path}" is not text. Only text files can be brought in. Remove it from the folder, or put it into the skill by hand after you accept the skill`);
    files[path] = content.toString("utf8");
  }
  return offerSkill(null, files, dir);
}

/** The user read an offered skill and wants it: it goes into the library. No agent gets it from this. */
export function acceptOfferedSkill(id: string): Skill {
  const offer = findOfferedSkill(id);
  const target = join(skillsDir(), offer.skill_id), replaced = existsSync(target);
  if (replaced) rmSync(target, { recursive: true });
  cpSync(join(offeredDir(), id), target, { recursive: true });
  rmSync(join(offeredDir(), id), { recursive: true, force: true });
  remove("offered_skill", id);
  emit("library.skill_accepted", `The user accepted the skill ${offer.skill_id} ${offer.from_folder ? `from the folder ${offer.from_folder}` : `that ${offer.by_name} offered`}. It is in the library${replaced ? " and replaces the skill that had that name" : ""}`, {}, { offer: id, skill: offer.skill_id });
  return findSkill(offer.skill_id);
}
export function rejectOfferedSkill(id: string): { rejected: string } {
  const offer = findOfferedSkill(id);
  rmSync(join(offeredDir(), id), { recursive: true, force: true });
  remove("offered_skill", id);
  emit("library.skill_rejected", `The user rejected the skill ${offer.skill_id} that ${offer.by_name} offered`, {}, { offer: id, skill: offer.skill_id });
  return { rejected: id };
}

// An agent can offer a skill. It cannot put one in the library or give one to an agent.
const recentOffers = new Map<string, number[]>();
export function registerSkillCapabilities(): void {
  registerCapability({
    name: "skill.submit",
    description: "Offer a skill that you wrote (a directory with a SKILL.md and the files it uses) to the user, so that later agents can do this kind of work the way you found. Use: sf skill submit <directory>. The user reads it and decides if it goes into the library.",
    arguments: { files: "a map of relative path to file content (sf skill submit makes this)" }, risk: "write_external", default_gate: "logged", sends_data_out: () => false,
    describe: (_cell, args) => {
      const paths = args.files && typeof args.files === "object" ? Object.keys(args.files as object) : [];
      return { title: `Offer a skill to the user (${paths.length} files)`, explanation: `Files: ${paths.slice(0, 30).join(", ")}. The offer puts nothing in the library and gives nothing to an agent.` };
    },
    handle: async (cell, args) => {
      const stamps = (recentOffers.get(cell.id) ?? []).filter((t) => t > Date.now() - 3600_000);
      if (stamps.length >= 6) throw new Error("This agent offered six skills in the last hour. Wait until the user looks at them.");
      recentOffers.set(cell.id, [...stamps, Date.now()]);
      const offer = offerSkill(cell, args.files);
      return { offer: offer.id, skill: offer.skill_id, state: "offered", next: "The user reads it and decides if it goes into the library. You cannot put it there yourself, and no agent has it until then. Continue with your work, and say in your summary that the skill waits for the user." };
    },
  });
}

/** The library as the cockpit shows it, with the agents that have each thing. */
export function libraryInBrief() {
  const all = cells.all().filter((cell) => !cell.extension_id);
  return {
    folder: libraryDir(),
    personas: personas().map((persona) => ({ ...persona, agents: all.filter((cell) => cell.persona === persona.id).map((cell) => cell.id) })),
    skills: skills().map((skill) => ({ ...skill, agents: all.filter((cell) => cell.skills?.includes(skill.id)).map((cell) => cell.id) })),
    skills_for_new_agents: skillsForNewAgents(),
    persona_of_the_demiurge: personaOfTheDemiurge()?.id ?? null,
    offered_skills: offeredSkills(),
  };
}
