// The runtime of a machine. Docker starts a container with a runtime. The standard one (runc) shares the kernel of
// this computer with the machine. A stronger runtime puts something between them: gVisor answers the system calls of
// the machine with a kernel of its own in user space, and Kata Containers puts the machine in a small virtual machine
// with a kernel of its own. The user installs such a runtime in Docker. Shellfiend does not install one.
//
// Shellfiend offers a runtime only after it saw a machine work with it: a machine is made, a workcell in it speaks
// with the Demiurge through the proxy, and the kernel is looked at. A runtime that fails the check cannot be chosen,
// so nothing is said about a machine that was not seen to be true.
import { hostname } from "node:os";
import { dockerOk } from "./docker.ts";
import { createCell, createMachine, destroyMachine, cellShell } from "./machines.ts";
import { get, put, emit } from "./store.ts";
import { execFileSync } from "node:child_process";

export interface CheckedRuntime { runtime: string; kernel_in_the_machine: string; kernel_of_this_computer: string; its_own_kernel: boolean; checked_at: string }

/** The runtimes that Docker has, and the one that it uses when none is named. */
export async function runtimesOfDocker(): Promise<{ names: string[]; standard: string }> {
  const info = JSON.parse(await dockerOk(["info", "--format", "{{json .}}"], { timeout_ms: 20_000 }));
  // The two "io.containerd.runc.v2" and "runc" are the same thing under two names.
  const names = Object.keys(info.Runtimes ?? {}).filter((name) => name !== "io.containerd.runc.v2").sort();
  return { names, standard: String(info.DefaultRuntime || "runc") };
}

/** The runtime for new machines that the user chose. Empty: the standard runtime of Docker. */
export const runtimeOfNewMachines = (): string => get<{ value: CheckedRuntime | null }>("setting", "machine_runtime")?.value?.runtime ?? "";
export const checkedRuntime = (): CheckedRuntime | null => get<{ value: CheckedRuntime | null }>("setting", "machine_runtime")?.value ?? null;

/** Make a machine with this runtime and see that a workcell in it works. The machine is removed after the check. */
export async function checkARuntime(runtime: string): Promise<CheckedRuntime> {
  const { names } = await runtimesOfDocker();
  if (!names.includes(runtime)) throw new Error(`Docker has no runtime "${runtime}". It has: ${names.join(", ")}. Install the runtime in Docker first`);
  const kernelHere = execFileSync("uname", ["-r"]).toString().trim();
  let machine;
  try { machine = await createMachine({ name: `check-of-${runtime}`, runtime }); }
  catch (error) { throw new Error(`a machine with the runtime ${runtime} did not start: ${String((error as Error).message || error).slice(0, 400)}`); }
  try {
    const used = (await dockerOk(["inspect", "-f", "{{.HostConfig.Runtime}}", machine.container])).trim();
    if (used !== runtime) throw new Error(`Docker started the machine with the runtime ${used}, not ${runtime}`);
    const cell = await createCell({ machine_id: machine.id, name: `check-of-${runtime}`, goal: "A check of the runtime. No agent starts." });
    const kernel = (await cellShell(cell, "uname -r", { timeout_ms: 60_000 })).output.trim().split("\n")[0];
    // The workcell asks the Demiurge who it is. The question goes through the proxy, so this shows the network of the machine and the proxy.
    const answer = (await cellShell(cell, "sf whoami", { timeout_ms: 60_000 })).output;
    if (!answer.includes(`"machine": "${machine.name}"`)) throw new Error(`a workcell in a machine with the runtime ${runtime} cannot speak with the Demiurge through the proxy: ${answer.trim().slice(0, 300)}`);
    const wrote = (await cellShell(cell, "echo kept > ~/a-file && cat ~/a-file", { timeout_ms: 60_000 })).output.trim();
    if (!wrote.startsWith("kept")) throw new Error(`a workcell in a machine with the runtime ${runtime} cannot write a file: ${wrote.slice(0, 200)}`);
    return { runtime, kernel_in_the_machine: kernel, kernel_of_this_computer: kernelHere, its_own_kernel: kernel !== kernelHere, checked_at: new Date().toISOString() };
  } finally { await destroyMachine(machine).catch(() => {}); }
}

/** Choose the runtime for new machines. "" goes back to the standard runtime of Docker. Machines that are there keep theirs. */
export async function setRuntimeOfNewMachines(runtime: string): Promise<CheckedRuntime | null> {
  if (!runtime) { put("setting", "machine_runtime", { value: null }); emit("control.runtime", "New machines get the standard runtime of Docker", {}, {}); return null; }
  const checked = await checkARuntime(runtime);
  put("setting", "machine_runtime", { value: checked });
  emit("control.runtime", `New machines get the runtime ${runtime}. A check machine worked with it${checked.its_own_kernel ? `, and its kernel (${checked.kernel_in_the_machine}) is not the kernel of this computer (${checked.kernel_of_this_computer})` : ". It has the same kernel as this computer"}`, {}, { ...checked, host: hostname() });
  return checked;
}
