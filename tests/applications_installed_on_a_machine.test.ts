// Applications that a machine gets from recipes, against real Docker: the recipes that come with Shellfiend, a
// machine that starts from an image with an application, and a recipe that a setup agent wrote and offered.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellShell } = await import("../server/machines.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { callCapability } = await import("../server/broker.ts");
const { docker } = await import("../server/docker.ts");
const { eventsFor } = await import("../server/store.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
const { recipes, recipesFor, RECIPES_OF_THE_USER } = await import("../server/applications_installed_on_a_machine.ts");
const { registerRecipesFromSetupAgents, OFFER_A_RECIPE, SAVE_A_RECIPE } = await import("../server/a_setup_agent_installs_an_application.ts");
const { describeSignal } = await import("../server/signals.ts");
const { addApplicationsTo } = await import("../server/a_running_machine_gets_an_application.ts");
const { machines, cells } = await import("../server/registry.ts");
const { registerApplicationCapability } = await import("../server/applications_with_a_window.ts");
type Cell = import("../server/types.ts").Cell;
type Machine = import("../server/types.ts").Machine;

// A recipe of the user for a very small application: its install script writes one program, with no download.
const LAMP = join(RECIPES_OF_THE_USER, "signal-lamp");
const made: Machine[] = [];
let agent: Cell;
const images = async () => (await docker(["images", "--format", "{{.Repository}}:{{.Tag}}"])).stdout.split("\n").filter((tag) => /:with-(signal-lamp|tide-bell)-/.test(tag));

before(async () => {
  registerBuiltInCapabilities();
  registerRecipesFromSetupAgents();
  registerApplicationCapability();
  await startChannel();
  rmSync(RECIPES_OF_THE_USER, { recursive: true, force: true });
  mkdirSync(join(LAMP, "notes"), { recursive: true });
  writeFileSync(join(LAMP, "application.json"), JSON.stringify({ name: "signal-lamp", title: "Signal Lamp", about: "A lamp with one button.", uses_a_gpu: false, shows_content_from_outside: true }));
  writeFileSync(join(LAMP, "install.sh"), "#!/bin/sh\nset -eu\nprintf '#!/bin/sh\\necho lamp\\n' > /usr/local/bin/signal-lamp\nchmod 755 /usr/local/bin/signal-lamp\n");
  writeFileSync(join(LAMP, "notes", "about"), "Signal Lamp, a lamp with one button.\n");
});

after(async () => {
  for (const machine of made) await destroyMachine(machine);
  for (const tag of await images()) await docker(["rmi", "-f", tag]);
  rmSync(RECIPES_OF_THE_USER, { recursive: true, force: true });
  await docker(["rm", "-f", PROXY_CONTAINER]);
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("the recipes that come with Shellfiend are whole, and an application is found by its name or its title", () => {
  const all = recipes();
  for (const name of ["blender", "photocraft"]) {
    const recipe = all.find((one) => one.name === name);
    assert.ok(recipe && recipe.from === "shellfiend" && recipe.about && recipe.uses_a_gpu, `${name} has a recipe`);
    assert.match(readFileSync(join(recipe.folder, "install.sh"), "utf8"), /sha256sum -c/, "its download is checked");
    assert.ok(existsSync(join(recipe.folder, "notes", "about")));
  }
  assert.deepEqual(recipesFor(["Signal Lamp", "blender", "BLENDER"]).map((one) => one.name), ["blender", "signal-lamp"]);
  assert.throws(() => recipesFor(["texturecraft"]), /no recipe for the application "texturecraft".*A setup agent can install/s);
  assert.match(describeSignal({ type: "spawn", goals: ["Paint a lamp"], applications: ["signal-lamp"], network: "none" }), /The new machine gets Signal Lamp$/);
  assert.match(describeSignal({ type: "make_machine", applications: ["blender"] }), /no agent on it\. It gets Blender, with the graphics processor/);
  assert.throws(() => describeSignal({ type: "spawn", goals: ["x"], applications: ["texturecraft"] }), /no recipe/);
});

test("a machine with an application starts from an image that the Demiurge builds one time", { timeout: 600_000 }, async () => {
  const first = await createMachine({ network: { profile: "none" }, applications: ["signal-lamp"] });
  made.push(first);
  assert.match(first.image, /:with-signal-lamp-[0-9a-f]{10}$/);
  assert.deepEqual(first.applications, ["signal-lamp"], "the machine says what it has");
  assert.ok(!first.gpu, "an application that uses no graphics processor brings none");
  agent = await createCell({ machine_id: first.id, goal: "Install the tide bell", capabilities: { [OFFER_A_RECIPE]: "free", [SAVE_A_RECIPE]: "free" } });
  assert.equal((await cellShell(agent, "signal-lamp && app about signal-lamp")).output.trim(), "lamp\nSignal Lamp, a lamp with one button.");
  // The newest build of this image. A count would change when old events leave the list.
  const builds = () => eventsFor({ limit: 400 }).filter((event) => event.type === "machine.installed_applications" && (event.details as { image?: string }).image === first.image).map((event) => event.time).sort().at(-1);
  const before = builds();
  const second = await createMachine({ network: { profile: "none" }, applications: ["Signal Lamp"] });
  made.push(second);
  assert.equal(second.image, first.image);
  assert.equal(builds(), before, "the second machine did not build it again");
  await assert.rejects(createMachine({ applications: ["no-such-application"] }), /no recipe/);
});

test("a setup agent offers a recipe: one that does not build is not kept, and one that builds is there for new machines", { timeout: 600_000 }, async () => {
  const offer = () => callCapability(agent, OFFER_A_RECIPE, { folder: "recipe" });
  const write = (install: string) => cellShell(agent, `mkdir -p ~/recipe/notes && cd ~/recipe && printf '%s' '{"name": "tide-bell", "title": "Tide Bell", "about": "A bell for the tide.", "uses_a_gpu": false}' > application.json && cat > install.sh <<'SF_EOF'\n${install}\nSF_EOF\necho 'Tide Bell, a bell for the tide.' > notes/about`);
  assert.match((await callCapability(agent, OFFER_A_RECIPE, { folder: "nothing-here" })).reason ?? "", /no such folder/);
  await write("set -eu\ntide-bell-is-not-a-command");
  const failed = await offer();
  assert.equal(failed.status, "error");
  assert.match(failed.reason ?? "", /Tide Bell could not be installed.*not kept.*offer the recipe again/s);
  assert.ok(!existsSync(join(RECIPES_OF_THE_USER, "tide-bell")), "a recipe that does not build is not kept");
  // A file that is too large for a recipe, and a link out of the folder: the first is refused, the second does not come.
  await cellShell(agent, "cd ~/recipe && head -c 300000 /dev/zero > notes/large && ln -s /etc/passwd notes/passwd");
  assert.match((await offer()).reason ?? "", /notes\/large has 300000 bytes/);
  await cellShell(agent, "rm ~/recipe/notes/large");
  await write("set -eu\nprintf '#!/bin/sh\\necho bell\\n' > /usr/local/bin/tide-bell\nchmod 755 /usr/local/bin/tide-bell");
  const kept = await offer();
  assert.equal(kept.status, "ok", kept.reason);
  assert.match(String(kept.result), /The recipe for Tide Bell is kept/);
  assert.ok(existsSync(join(RECIPES_OF_THE_USER, "tide-bell", "install.sh")) && !existsSync(join(RECIPES_OF_THE_USER, "tide-bell", "notes", "passwd")));
  assert.ok(recipes().some((one) => one.name === "tide-bell" && one.from === "user"));
  const machine = await createMachine({ network: { profile: "none" }, applications: ["tide-bell", "signal-lamp"] });
  made.push(machine);
  assert.deepEqual(machine.applications, ["signal-lamp", "tide-bell"]);
  const cell = await createCell({ machine_id: machine.id, goal: "Ring the bell" });
  assert.equal((await cellShell(cell, "tide-bell && signal-lamp")).output.trim(), "bell\nlamp");
  // Only an application whose recipe says that it shows content from outside marks the workcell that starts it.
  assert.equal((await callCapability(cell, "application.report", { command: "tide-bell --loud", title: "Tide Bell" })).status, "ok");
  assert.ok(!cells.get(cell.id)!.read_untrusted_data, "an application does not mark a workcell");
  await callCapability(cell, "application.report", { command: "tide-bell --loud, signal-lamp", title: "Signal Lamp" });
  assert.deepEqual(cells.get(cell.id)!.read_untrusted_data?.from, ["the application Signal Lamp"]);
});

test("a machine that runs gets an application: it starts again from itself with the application, and its files stay", { timeout: 600_000 }, async () => {
  const machine = machines.get(agent.machine_id)!, address = machine.address;
  await cellShell(agent, "echo 'the tide is high' > ~/kept.txt");
  assert.match(describeSignal({ type: "install_application", name: "Tide Bell", machine: machine.name }), /^Install Tide Bell on the machine .* stops for some minutes and starts again\. Its files stay/);
  assert.throws(() => describeSignal({ type: "install_application", name: "signal-lamp", machine: machine.name }), /has Signal Lamp already/);
  const did = await addApplicationsTo(machine, ["tide-bell", "signal-lamp"]);
  assert.deepEqual(did.added, ["tide-bell"], "only what it did not have");
  assert.equal(machine.state, "running");
  assert.equal(machine.address, address, "the machine kept its address");
  assert.deepEqual(machine.applications, ["signal-lamp", "tide-bell"]);
  assert.equal((await cellShell(agent, "cat ~/kept.txt && tide-bell && signal-lamp && app about tide-bell")).output.trim(), "the tide is high\nbell\nlamp\nTide Bell, a bell for the tide.");
  assert.equal((await cellShell(agent, "test -f /etc/apt/apt.conf.d/90shellfiend && echo there")).output.trim(), "there", "apt goes through the proxy again");
  const image = machine.image;
  assert.match(image, /^shellfiend-machine-as-it-was:with-tide-bell-/);
  await assert.rejects(addApplicationsTo(machine, ["tide-bell"]), /has Tide Bell already/);
  await destroyMachine(machine);
  assert.notEqual((await docker(["image", "inspect", image])).code, 0, "the image of one machine goes with the machine");
});
