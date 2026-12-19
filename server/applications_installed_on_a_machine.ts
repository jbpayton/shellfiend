// Applications that a machine can get. The image that every machine starts from has a desktop and no application.
// A recipe is a folder for one application: what it is (application.json), a script that installs it (install.sh,
// which runs as root while the image is built, with the network), and its notes for agents (notes/, see the head of
// machine/sf-application). The recipes that come with Shellfiend are in machine/applications. The recipes of the
// user, which include those that a setup agent wrote and the user approved, are in the data folder.
//
// A machine with applications starts from an image that the Demiurge builds: the usual image, then each recipe.
// Docker keeps each step, so the first machine with an application takes minutes and the next ones start at once.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR, emit } from "./store.ts";
import { docker } from "./docker.ts";

const THOSE_OF_SHELLFIEND = join(dirname(fileURLToPath(import.meta.url)), "..", "machine", "applications");
export const RECIPES_OF_THE_USER = join(DATA_DIR, "applications");

export interface Recipe {
  /** The short name: what "app start <name>" takes, and the name of the folder. */
  name: string; title: string; about: string;
  /** The machine gets the graphics processor of this computer, when the computer can give one. */
  uses_a_gpu: boolean;
  /**
   * The application shows what a person who is not the user wrote: a web browser, a program for mail. A workcell
   * that starts it gets the mark of a workcell that read untrusted data. Not set for most applications.
   */
  shows_content_from_outside?: boolean;
  from: "shellfiend" | "user"; folder: string;
}

export const nameOfARecipe = (text: unknown): string => String(text ?? "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

function recipesIn(folder: string, from: Recipe["from"]): Recipe[] {
  if (!existsSync(folder)) return [];
  const found: Recipe[] = [];
  for (const name of readdirSync(folder).sort()) {
    const at = join(folder, name);
    if (name !== nameOfARecipe(name) || !existsSync(join(at, "install.sh")) || !existsSync(join(at, "application.json"))) continue;
    try {
      const says = JSON.parse(readFileSync(join(at, "application.json"), "utf8")) as Record<string, unknown>;
      found.push({ name, title: String(says.title || name).slice(0, 60), about: String(says.about ?? "").slice(0, 300), uses_a_gpu: says.uses_a_gpu === true, ...(says.shows_content_from_outside === true ? { shows_content_from_outside: true } : {}), from, folder: at });
    } catch { /* a recipe that cannot be read is not offered */ }
  }
  return found;
}

/** Each application that a new machine can get. A recipe of the user with the name of one of Shellfiend takes its place. */
export function recipes(): Recipe[] {
  const mine = recipesIn(RECIPES_OF_THE_USER, "user");
  return [...recipesIn(THOSE_OF_SHELLFIEND, "shellfiend").filter((one) => !mine.some((other) => other.name === one.name)), ...mine];
}

/** The recipes for the names or titles that were asked for, in the order of their names. */
export function recipesFor(asked: unknown): Recipe[] {
  const names = (Array.isArray(asked) ? asked : asked ? [asked] : []).map((one) => String(one).trim()).filter(Boolean);
  const all = recipes(), found = new Map<string, Recipe>();
  for (const name of names) {
    const recipe = all.find((one) => one.name === nameOfARecipe(name) || one.title.toLowerCase() === name.toLowerCase());
    if (!recipe) throw new Error(`there is no recipe for the application "${name.slice(0, 60)}". Those that a machine can get: ${all.map((one) => one.name).join(", ") || "none"}. A setup agent can install an application that has no recipe`);
    found.set(recipe.name, recipe);
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function filesOf(folder: string, under = ""): string[] {
  return readdirSync(join(folder, under)).sort().flatMap((name) => statSync(join(folder, under, name)).isDirectory() ? filesOf(folder, join(under, name)) : [join(under, name)]);
}

/** The steps that put one recipe on an image. `from` is where the folder of the recipe is in the build. */
export const stepsFor = (name: string, from: string, hasNotes: boolean): string[] => [
  `COPY ${from}/install.sh /usr/local/share/shellfiend/recipes/${name}/install.sh`,
  `RUN sh /usr/local/share/shellfiend/recipes/${name}/install.sh`,
  ...(hasNotes ? [`COPY ${from}/notes/ /usr/local/share/shellfiend/applications/${name}/`] : []),
];

const builds = new Map<string, Promise<string>>();

/** Build an image from a folder with a Dockerfile. Throws with the last lines of the build when it fails. */
export async function buildAnImage(tag: string, folder: string): Promise<void> {
  const built = await docker(["build", "-t", tag, folder], { timeout_ms: 3_600_000, max_bytes: 4_000_000 });
  if (built.code !== 0) throw new Error(`the build failed. Its last lines:\n${(built.stderr || built.stdout).trim().split("\n").slice(-12).join("\n").slice(-1500)}`);
}

/** The image for a machine with these applications. It is built when it is not there. */
export async function imageWith(base: string, wanted: Recipe[], forWhat = "a new machine"): Promise<string> {
  if (!wanted.length) return base;
  const about = await docker(["image", "inspect", base, "--format", "{{.Id}}"]);
  if (about.code !== 0) throw new Error(`the image ${base} is not on this computer`);
  const hash = createHash("sha256").update(about.stdout.trim());
  for (const recipe of wanted) for (const file of filesOf(recipe.folder)) hash.update(`${recipe.name}/${file}\n`).update(readFileSync(join(recipe.folder, file)));
  const tag = `${base.split(":")[0]}:with-${wanted.map((one) => one.name).join("-").slice(0, 80)}-${hash.digest("hex").slice(0, 10)}`;
  if ((await docker(["image", "inspect", tag, "--format", "{{.Id}}"])).code === 0) return tag;
  const running = builds.get(tag);
  if (running) return running;
  const names = wanted.map((one) => one.title).join(" and ");
  const build = (async () => {
    const folder = join(DATA_DIR, "run", `build-${tag.split(":")[1]}`);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    try {
      for (const recipe of wanted) cpSync(recipe.folder, join(folder, recipe.name), { recursive: true });
      writeFileSync(join(folder, "Dockerfile"), [`FROM ${base}`, ...wanted.flatMap((recipe) => stepsFor(recipe.name, recipe.name, existsSync(join(recipe.folder, "notes"))))].join("\n") + "\n");
      emit("machine.installing_applications", `The Demiurge installs ${names} for ${forWhat}. This can take some minutes`, {}, { image: tag });
      const began = Date.now();
      await buildAnImage(tag, folder);
      emit("machine.installed_applications", `${names} ${wanted.length === 1 ? "is" : "are"} installed for ${forWhat === "a new machine" ? "new machines" : forWhat} (${Math.round((Date.now() - began) / 1000)} s)`, {}, { image: tag });
      return tag;
    } catch (error) {
      emit("machine.could_not_install_applications", `The Demiurge could not install ${names}: ${String((error as Error).message).slice(0, 300)}`, {}, { image: tag });
      throw new Error(`${names} could not be installed: ${(error as Error).message}`);
    } finally { rmSync(folder, { recursive: true, force: true }); builds.delete(tag); }
  })();
  builds.set(tag, build);
  return build;
}
