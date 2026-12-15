// A machine that runs gets an application. A machine has no network of its own (each request goes through the proxy,
// and a machine with the profile "none" has none at all), so the install script of a recipe cannot run in it. It
// runs where it runs for a new machine: while an image is built. The Demiurge stops the machine, keeps it as it is in
// an image, builds the application on that image, and starts the machine again from the result. The files of each
// workcell are in the machine, so they stay. Each program that ran is closed. An agent that was at work stops for
// that time and then continues with its conversation, as it does when the Demiurge itself starts again.
import { docker, dockerOk, execIn } from "./docker.ts";
import { IMAGE_OF_ONE_MACHINE, dockerCanGiveAGpu, prepareMachine, startTheContainerOf } from "./machines.ts";
import { cellsOf, machines, setCellState } from "./registry.ts";
import { emit } from "./store.ts";
import { abandonApprovals } from "./gates.ts";
import { AFTER_ITS_MACHINE_STARTED_AGAIN, startAgent, stopTheLoopOf } from "./agent/loop.ts";
import { imageWith, recipesFor, type Recipe } from "./applications_installed_on_a_machine.ts";
import type { Cell, Machine } from "./types.ts";

const changing = new Set<string>();

/** The recipes of those names that the machine does not have. */
export const notYetOn = (machine: Machine, names: unknown): Recipe[] => recipesFor(names).filter((recipe) => !machine.applications?.includes(recipe.name));

/** The agents of a machine that are at work or wait. They stop while the machine starts again, and then they continue. */
export const agentsThatStopFor = (machine: Machine): Cell[] => cellsOf(machine.id).filter((cell) => ["running", "waiting"].includes(cell.state) && !cell.extension_id);

export async function addApplicationsTo(machine: Machine, names: unknown): Promise<{ machine: string; added: string[]; continued: string[] }> {
  if (machine.state !== "running") throw new Error(`the machine ${machine.name} does not run`);
  if (changing.has(machine.id)) throw new Error(`the machine ${machine.name} gets an application at this moment. Wait until it runs again`);
  const toAdd = notYetOn(machine, names);
  if (!toAdd.length) throw new Error(`the machine ${machine.name} has ${recipesFor(names).map((recipe) => recipe.title).join(" and ")} already`);
  const titles = toAdd.map((recipe) => recipe.title).join(" and ");
  const getsAGpu = !machine.gpu && toAdd.some((recipe) => recipe.uses_a_gpu) && await dockerCanGiveAGpu();
  changing.add(machine.id);
  const atWork = agentsThatStopFor(machine);
  const asItWas = `${IMAGE_OF_ONE_MACHINE}:${machine.id.slice(2)}`, before = machine.image;
  const again = (why: string) => { for (const cell of atWork) { emit("cell.continued", `${cell.name} continues its work: ${why}`, { machine_id: machine.id, cell_id: cell.id }); startAgent(cell.id, AFTER_ITS_MACHINE_STARTED_AGAIN); } };
  try {
    emit("machine.stops_for_an_application", `The machine ${machine.name} stops for a short time: it gets ${titles}`, { machine_id: machine.id }, { agents: atWork.map((cell) => cell.name) });
    for (const cell of atWork) { await stopTheLoopOf(cell.id); abandonApprovals(cell.id, `the machine ${machine.name} started again`); }
    // A paused agent has processes that are stopped in the middle. They do not come back, so it cannot be resumed.
    for (const cell of cellsOf(machine.id)) if (cell.state === "paused") setCellState(cell, "failed", `${cell.name} was paused when its machine started again. Tell it to continue`, { waiting_on: null });
    machine.state = "starting";
    machines.save(machine);
    // In the machine, apt goes through the proxy. The build has the network of Docker and no proxy, so that setting
    // must not be in the image. The machine gets it again when it starts.
    await execIn(machine.container, ["rm", "-f", "/etc/apt/apt.conf.d/90shellfiend"], { user: "root", timeout_ms: 10_000 });
    await dockerOk(["stop", "-t", "5", machine.container], { timeout_ms: 60_000 });
    let image: string;
    try {
      await dockerOk(["commit", machine.container, asItWas], { timeout_ms: 600_000 });
      image = await imageWith(asItWas, toAdd, `the machine ${machine.name}`);
    } catch (error) {
      // Nothing was changed: the machine starts again as it was.
      await dockerOk(["start", machine.container]);
      await prepareMachine(machine);
      machine.state = "running";
      machines.save(machine);
      again("its machine runs again, with no new application");
      throw error;
    } finally { await docker(["rmi", asItWas]); }
    try {
      await dockerOk(["rm", "-f", machine.container]);
      machine.image = image;
      if (getsAGpu) machine.gpu = true;
      await startTheContainerOf(machine);
    } catch (error) {
      machine.state = "failed";
      machine.error = String((error as Error).message || error);
      machines.save(machine);
      emit("machine.failed", `The machine ${machine.name} could not start again: ${machine.error}`, { machine_id: machine.id });
      throw error;
    }
    machine.state = "running";
    machines.save(machine);
    // The image that the machine started from before is of use to nobody now, when it was an image of this machine.
    if (before.startsWith(`${IMAGE_OF_ONE_MACHINE}:`)) await docker(["rmi", before]);
    emit("machine.got_applications", `The machine ${machine.name} runs again, and it has ${titles} now`, { machine_id: machine.id }, { applications: machine.applications, gpu: !!machine.gpu });
    again(`its machine runs again, with ${titles}`);
    return { machine: machine.name, added: toAdd.map((recipe) => recipe.name), continued: atWork.map((cell) => cell.name) };
  } finally { changing.delete(machine.id); }
}
