// An application that has no recipe. The user says its name ("install TextureCraft"). A setup agent gets a machine
// of its own, with the network and with root, and finds out how to install the application and how to start it. It
// writes what it found as a recipe (see applications_installed_on_a_machine.ts) and offers the recipe. The user sees
// the install script before anything is kept, because the script runs as root when an image is built. After the
// user allows it, the Demiurge builds an image from the usual one with only this recipe. A recipe that does not
// build is not kept: the agent gets the end of the build and corrects the script. A recipe that builds is saved,
// and from then on a new machine can get the application by its name.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR, emit, get, onEvent, put, remove } from "./store.ts";
import { callCapability, registerCapability, requireString } from "./broker.ts";
import { execIn } from "./docker.ts";
import { MACHINE_IMAGE, createMachine, destroyMachine, dockerCanGiveAGpu } from "./machines.ts";
import { addApplicationsTo } from "./a_running_machine_gets_an_application.ts";
import { cells, cellsOf, machines } from "./registry.ts";
import { spawn } from "./spawn.ts";
import { RECIPES_OF_THE_USER, imageWith, nameOfARecipe, recipes, type Recipe } from "./applications_installed_on_a_machine.ts";
import type { Cell } from "./types.ts";

export const OFFER_A_RECIPE = "application.offer_recipe", SAVE_A_RECIPE = "application.save_recipe";
const OFFERED = join(DATA_DIR, "run", "offered-recipes");
const MOST_FILES = 40, MOST_BYTES_OF_A_FILE = 200_000;

/** What the setup agent is told. Text for a model. */
const goalFor = (title: string, name: string, how: string): string => `Install the application "${title}" on this machine, and write a recipe so that other machines can get it.

${how ? `What the user said about it: ${how}\n\n` : ""}You have root (sudo) and the network. Work in these steps:
1. Find out how to install it on this system (Debian 12, x86-64) with no person present: a package of the system, a release file (.deb, .AppImage, .tar), pip or npm. Search the web when you do not know where it comes from. Use a release that has a version, not "latest".
2. Install it, and write down each command that was necessary. Leave out what you tried and did not need.
3. Start it with \`app start <command>\`, wait, and look with \`app look\`. Its window must show. If it needs a flag to work on a display with no monitor, find the flag.
4. See if it gives an agent a better way in than the mouse: a tool server (MCP), a scripting interface, a command line for work with no window. Try what you find.
5. Write the recipe in the folder ~/recipe:
   - application.json: {"name": "${name}", "title": "${title}", "about": "<one sentence: what it is for>", "uses_a_gpu": <true when it draws with a graphics processor, else false>}. Add "shows_content_from_outside": true only when its work is to show what other people wrote (a web browser, a program for mail or chat)
   - install.sh: a script for sh that installs it as root on a new machine, from nothing, with no question to a person. Begin with "set -eu". Give each download a version and check it with sha256sum. Remove the files that are only for the install.
   - notes/about: plain text for the agents that will use it. The first line says what the application is. Then how to start it, and the things to know that cost you time. Write only what you saw work.
   - notes/start (optional, executable): a script that starts it in the right way, when a plain command is not enough. \`app start ${name}\` runs it.
   - notes/tools (optional, executable): a script that runs its tool server on standard input and output, when it has one.
   Your work is to install it and to start it, not to learn all of it. When its window shows and you know how an agent begins with it, write the recipe. A few things to know are enough.
6. Offer the recipe: \`sf call ${OFFER_A_RECIPE} folder=recipe\`. The user reads the install script and decides. Then the Demiurge builds a new machine image from your script. If the build fails you get its last lines: correct install.sh and offer again.

Your result says what you installed, from where, which version, and what an agent can do with it. If the application cannot work here (it is for a different system, or it needs a licence that you do not have), say that plainly and write no recipe.`;

/** What the Demiurge knows about the work of one setup agent: the machine of the user that gets the application, and if its recipe was kept. */
interface ItsWork { for_machine?: string; kept?: boolean }
const WORK_OF_A_SETUP_AGENT = "work_of_a_setup_agent";

/** Start a setup agent for an application that has no recipe. With `forMachine`, that machine gets the application after the user allowed the recipe. */
export async function installAnApplication(asked: { name?: unknown; how?: unknown; model?: unknown }, forMachine?: string): Promise<{ machine: string; agent: string }> {
  const title = String(asked.name ?? "").trim().slice(0, 60), name = nameOfARecipe(title);
  if (!name) throw new Error("say the name of the application to install");
  const machine = await createMachine({ name: `setup-of-${name}`, network: { profile: "public_web_via_proxy" }, cells_have_root: true, gpu: await dockerCanGiveAGpu() });
  const made = await spawn({ goals: [goalFor(title, name, String(asked.how ?? "").trim().slice(0, 1000))], names: [`installs-${name}`], placement: machine.id,
    ...(typeof asked.model === "string" && asked.model ? { model: asked.model } : {}), capabilities: { [OFFER_A_RECIPE]: "free", [SAVE_A_RECIPE]: "approval" }, start: true });
  put<ItsWork>(WORK_OF_A_SETUP_AGENT, made.cells[0].id, forMachine ? { for_machine: forMachine } : {});
  return { machine: machine.name, agent: made.cells[0].name };
}

const stagedFor = (cell: Cell): string => join(OFFERED, cell.id);

/** Copy the recipe that an agent wrote out of its workcell. Only plain files with plain names come, and not many. */
async function takeTheRecipeFrom(cell: Cell, folder: string): Promise<Recipe> {
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") throw new Error("the machine of this workcell is not running");
  const run = (script: string, ...args: string[]) => execIn(machine.container, ["bash", "-c", script, "recipe", ...args], { user: cell.unix_user, cwd: `/home/${cell.unix_user}`, timeout_ms: 30_000, max_output_bytes: 400_000 });
  const listed = await run('cd "$1" 2>/dev/null || { echo "no such folder: $1" >&2; exit 3; }; find . -type f -printf "%P\\t%s\\t%m\\n" | sort', folder);
  if (listed.code !== 0) throw new Error(listed.output.trim().slice(0, 200) || "the folder could not be read");
  const files = listed.output.trim().split("\n").filter(Boolean).map((line) => { const [path, size, mode] = line.split("\t"); return { path, size: Number(size), runs: (parseInt(mode, 8) & 0o111) !== 0 }; });
  if (files.length > MOST_FILES) throw new Error(`the recipe has ${files.length} files, and it can have ${MOST_FILES} at most. A recipe holds a script and notes, not the application itself`);
  for (const file of files) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(file.path)) throw new Error(`the recipe has a file with a name that is not plain: ${file.path.slice(0, 80)}`);
    if (file.size > MOST_BYTES_OF_A_FILE) throw new Error(`${file.path} has ${file.size} bytes, and a file of a recipe can have ${MOST_BYTES_OF_A_FILE} at most. A download belongs in install.sh, not in the recipe`);
  }
  for (const needed of ["application.json", "install.sh", "notes/about"]) if (!files.some((file) => file.path === needed)) throw new Error(`the recipe has no ${needed}`);
  const staged = stagedFor(cell);
  rmSync(staged, { recursive: true, force: true });
  for (const file of files) {
    const read = await run('base64 -w0 "$1/$2"', folder, file.path);
    if (read.code !== 0) throw new Error(`${file.path} could not be read`);
    mkdirSync(dirname(join(staged, file.path)), { recursive: true });
    writeFileSync(join(staged, file.path), Buffer.from(read.output.trim(), "base64"));
    chmodSync(join(staged, file.path), file.runs || file.path === "install.sh" ? 0o755 : 0o644);
  }
  let says: Record<string, unknown>;
  try { says = JSON.parse(readFileSync(join(staged, "application.json"), "utf8")); } catch { throw new Error("application.json is not JSON"); }
  const name = nameOfARecipe(says.name);
  if (!name || name !== says.name) throw new Error('application.json needs "name": lower case letters, digits and "-"');
  if (!String(says.title ?? "").trim() || !String(says.about ?? "").trim()) throw new Error('application.json needs "title" and "about"');
  return { name, title: String(says.title).slice(0, 60), about: String(says.about).slice(0, 300), uses_a_gpu: says.uses_a_gpu === true, ...(says.shows_content_from_outside === true ? { shows_content_from_outside: true } : {}), from: "user", folder: staged };
}

function staged(cell: Cell): Recipe {
  const folder = stagedFor(cell);
  if (!existsSync(join(folder, "application.json"))) throw new Error(`there is no offered recipe. Offer one first: sf call ${OFFER_A_RECIPE} folder=<folder>`);
  const says = JSON.parse(readFileSync(join(folder, "application.json"), "utf8")) as Record<string, unknown>;
  return { name: String(says.name), title: String(says.title), about: String(says.about), uses_a_gpu: says.uses_a_gpu === true, ...(says.shows_content_from_outside === true ? { shows_content_from_outside: true } : {}), from: "user", folder };
}

export function registerRecipesFromSetupAgents(): void {
  // The machine of a setup agent was only for its work. When the agent ended and its recipe is kept, the machine goes.
  onEvent((event) => {
    if (!event.cell_id || !["cell.finished", "cell.failed", "cell.killed"].includes(event.type)) return;
    const work = get<ItsWork>(WORK_OF_A_SETUP_AGENT, event.cell_id), machine = machines.get(cells.get(event.cell_id)?.machine_id ?? "");
    if (!work) return;
    if (!work.kept || !machine || machine.state !== "running" || cellsOf(machine.id).some((other) => other.id !== event.cell_id)) return;
    remove(WORK_OF_A_SETUP_AGENT, event.cell_id);
    void destroyMachine(machine).catch(() => {});
  });
  registerCapability({
    name: OFFER_A_RECIPE, description: "Offer the recipe that you wrote for an application: a folder with application.json, install.sh and notes/about. The user reads the install script and decides. Then the Demiurge builds a machine image from it, and you get the result.",
    arguments: { folder: "the folder of the recipe, from your home folder or with a full path" }, risk: "read_only", default_gate: "free", answers_in_text: true,
    describe: (cell, args) => ({ title: `${cell.name} offers a recipe for an application`, explanation: `The Demiurge reads the folder ${String(args.folder ?? "").slice(0, 120)} from the workcell. Nothing is kept until the user allows it.` }),
    handle: async (cell, args) => {
      const recipe = await takeTheRecipeFrom(cell, requireString(args, "folder", 400).trim());
      const answer = await callCapability(cell, SAVE_A_RECIPE, {});
      if (answer.status !== "ok") { rmSync(stagedFor(cell), { recursive: true, force: true }); throw new Error(answer.reason || `the recipe for ${recipe.title} was not kept`); }
      return String(answer.result);
    },
  });
  registerCapability({
    name: SAVE_A_RECIPE, description: `Do not call it directly: ${OFFER_A_RECIPE} uses it.`, arguments: {}, risk: "write_local", default_gate: "approval", shown_by: OFFER_A_RECIPE, answers_in_text: true,
    describe: (cell) => {
      const recipe = staged(cell), again = recipes().find((one) => one.name === recipe.name);
      const goesTo = machines.get(get<ItsWork>(WORK_OF_A_SETUP_AGENT, cell.id)?.for_machine ?? "");
      return {
        title: `Keep a recipe that installs ${recipe.title}`,
        explanation: `${cell.name} wrote how to install ${recipe.title}: ${recipe.about} If you allow it, the Demiurge runs the install script below as root in a new machine image, to see that it works. Then each new machine can get ${recipe.title}${recipe.uses_a_gpu ? ", with the graphics processor of this computer" : ""}.${recipe.shows_content_from_outside ? ` The recipe says that ${recipe.title} shows content from outside: after an agent starts it, the sends of that agent off this computer need approval.` : ""}${again ? ` This takes the place of the recipe for ${again.title} that ${again.from === "user" ? "you have" : "comes with Shellfiend"}.` : ""}${goesTo?.state === "running" ? ` Then the machine ${goesTo.name} gets it: that machine stops for some minutes and starts again.` : ""} The script comes from an agent that read the web: read it before you allow it.`,
        destination: `the recipes on this computer (${readdirSync(join(recipe.folder, "notes")).length} files of notes)`,
        payload_sample: readFileSync(join(recipe.folder, "install.sh"), "utf8").slice(0, 6000),
      };
    },
    handle: async (cell) => {
      const recipe = staged(cell);
      // From the usual image and nothing else: the recipe must not need what the agent left on its own machine.
      try { await imageWith(MACHINE_IMAGE, [recipe]); }
      catch (error) { throw new Error(`${(error as Error).message}\nThe recipe is not kept. Correct install.sh so that it works on a new machine, and offer the recipe again.`); }
      const kept = join(RECIPES_OF_THE_USER, recipe.name);
      mkdirSync(RECIPES_OF_THE_USER, { recursive: true });
      rmSync(kept, { recursive: true, force: true });
      renameSync(recipe.folder, kept);
      emit("application.recipe_kept", `There is now a recipe for ${recipe.title}, written by ${cell.name}. A new machine can get it`, { machine_id: cell.machine_id, cell_id: cell.id }, { name: recipe.name, uses_a_gpu: recipe.uses_a_gpu });
      const work = get<ItsWork>(WORK_OF_A_SETUP_AGENT, cell.id) ?? {}, goesTo = machines.get(work.for_machine ?? "");
      put<ItsWork>(WORK_OF_A_SETUP_AGENT, cell.id, { ...work, kept: true });
      let there = "";
      if (goesTo?.state === "running") {
        try { await addApplicationsTo(goesTo, [recipe.name]); there = ` The machine ${goesTo.name}, which the user wanted it on, has it now.`; }
        catch (error) { there = ` The machine ${goesTo.name} did not get it: ${String((error as Error).message).slice(0, 300)}. Say that in your result.`; }
      }
      return `The recipe for ${recipe.title} is kept. An image with only your install script was built, so the script works on a new machine.${there} Say in your result what an agent can do with ${recipe.title}.`;
    },
  });
}
