// An application with a window in a workcell, against real Docker: the agent's side (the `app` command), the user's
// side (the wall), the notes that an image can carry for an application, and an application that stops by itself.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellShell, dockerCanGiveAGpu } = await import("../server/machines.ts");
const { machines, cells, models } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { registerApplicationCapability, applicationFrame, applicationCommand, aboutApplications } = await import("../server/applications_with_a_window.ts");
const { registerLookingAtPictures } = await import("../server/an_agent_looks_at_a_picture.ts");
const { eventsFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
type Cell = import("../server/types.ts").Cell;
type Machine = import("../server/types.ts").Machine;

// A small program with a window: a button in the top half, a field for text below it. It writes what was done to it
// in a file, and it takes a new title from a folder, as an application that can be changed while it runs.
const GAUGE = `import glob, os, tkinter as tk
root = tk.Tk(); root.title("Tide gauge"); root.geometry("600x400+0+0")
def say(text): open(os.path.expanduser("~/work/done.txt"), "a").write(text + "\\n")
tk.Button(root, text="Sound the horn", command=lambda: say("horn")).place(x=0, y=0, width=600, height=200)
field = tk.Entry(root); field.place(x=0, y=200, width=600, height=50); field.focus_force()
field.bind("<Return>", lambda event: say("typed " + field.get()))
def take():
    for path in glob.glob(os.environ.get("APPLICATION_STATE", "/none") + "/code/*.txt"):
        root.title(open(path).read().strip()); os.remove(path)
    root.after(100, take)
take(); root.mainloop()
`;
// The notes that an image would carry for the program. Here they are in the home of the workcell.
const NOTES = "SHELLFIEND_APPLICATION_NOTES=$HOME/notes";
let machine: Machine, keeper: Cell, neighbour: Cell;
// A stand-in for a model that takes pictures. It keeps what it was asked.
let model: Server;
const asked: any[] = [];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  registerBuiltInCapabilities();
  registerApplicationCapability();
  registerLookingAtPictures();
  await startChannel();
  model = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      asked.push(JSON.parse(Buffer.concat(chunks).toString() || "{}"));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Yes. The button says \"Sound the horn\"." } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
    });
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  models.save({ id: "sees-the-display", provider: "openai_compatible", base_url: `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`, model: "sees", key_credential: "", context_tokens: 65536, extra_body: {} });
  machine = await createMachine({ name: "application-test", network: { profile: "none" }, cells_have_root: false });
  keeper = await createCell({ machine_id: machine.id, name: "keeper", goal: "test", model: "sees-the-display" });
  neighbour = await createCell({ machine_id: machine.id, name: "neighbour", goal: "test" });
  await cellShell(keeper, `cat > gauge.py <<'PROGRAM'\n${GAUGE}PROGRAM
mkdir -p ~/notes/gauge && cd ~/notes/gauge && printf 'A tide gauge with a horn.\\nStart: app start gauge\\n' > about
printf '#!/bin/sh\\nexec python3 ~/work/gauge.py\\n' > start
printf '#!/bin/sh\\nmkdir -p "$APPLICATION_STATE/code" && cp "$1" "$APPLICATION_STATE/code/new.txt" && sleep 0.5 && echo "The gauge took it."\\n' > run
chmod 755 start run`);
});

after(async () => {
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  model?.close();
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("the standard image has the app command, and an agent is told about it", () => {
  assert.deepEqual(machines.get(machine.id)!.applications, [], "the command is there, and the standard image has notes for no application");
  assert.match(aboutApplications(machines.get(machine.id)!)!, /`app start <command>` starts any command that opens a window/);
  assert.match(aboutApplications({ ...machine, applications: ["blender"] })!, /This machine has notes for: blender\. Read `app about <name>`/);
  assert.equal(aboutApplications({ ...machine, applications: undefined }), null, "an image without the command: the agent is told nothing");
});

test("the agent starts a program with a window, clicks in it and types in it", { timeout: 120_000 }, async () => {
  assert.deepEqual(await applicationFrame(keeper), { running: false }, "looking at the wall does not start a display");
  const started = await cellShell(keeper, "app start python3 gauge.py && sleep 1 && app windows", { timeout_ms: 60_000 });
  assert.match(started.output, /Started: python3 gauge\.py \(it draws with the processor\)/);
  assert.match(started.output, /Tide gauge/);
  const used = await cellShell(keeper, "app click 300 100 && app click 300 225 && app type Lisbon && app key Enter && sleep 0.5 && cat done.txt");
  assert.equal(used.output.trim(), "horn\ntyped Lisbon");
  const second = await cellShell(keeper, "app start python3 gauge.py 2>&1");
  assert.match(second.output, /an application runs already: python3 gauge\.py\. A workcell has one at a time/);
});

test("the user sees the same window on the wall and can use it", { timeout: 120_000 }, async () => {
  const frame = await applicationFrame(keeper);
  assert.equal(frame.running, true);
  assert.equal(frame.title, "Tide gauge");
  assert.equal(frame.command, "python3 gauge.py");
  assert.deepEqual([frame.width, frame.height], [1280, 800]);
  assert.ok(frame.jpeg!.startsWith("/9j/") && frame.jpeg!.length > 2000, "a JPEG of the display");
  assert.equal(cells.get(keeper.id)!.application?.command, "python3 gauge.py", "the card of the workcell knows which application it runs");
  assert.ok(eventsFor({ cell_id: keeper.id, type_prefix: "application.started", limit: 5 }).length === 1);

  await applicationCommand(keeper, "click_at", [300, 100]);
  await wait(400);
  assert.match((await cellShell(keeper, "cat done.txt")).output, /horn\ntyped Lisbon\nhorn/);
  assert.ok(eventsFor({ cell_id: keeper.id, type_prefix: "application.user_action", limit: 5 }).length >= 1, "what the user did is in the timeline");
  await assert.rejects(applicationCommand(keeper, "start", ["xterm"]), /the wall cannot send "start"/);
});

test("a look gives the picture of the display to a model, in one step", { timeout: 60_000 }, async () => {
  const looked = await cellShell(keeper, 'app look "Is the horn button there?" 2>&1');
  assert.match(looked.output, /came from a model \(sees-the-display\) that looked at the picture [^\n]*look\.png[^\n]*\nYes\. The button says "Sound the horn"\./, looked.output.slice(0, 400));
  const sent = JSON.stringify(asked.at(-1));
  assert.match(sent, /This is a screenshot, 1280 by 800 pixels, of an application that I control\. Is the horn button there\?/, "the model is told the size of the display, so that it can give a point");
  assert.match(sent, /data:image\/png;base64,iVBOR/, "and it gets the picture of the display");
});

test("each workcell on a machine has its own display", { timeout: 60_000 }, async () => {
  assert.deepEqual(await applicationFrame(neighbour), { running: false });
  assert.match((await cellShell(neighbour, "app click 300 100 2>&1")).output, /no application runs/);
  assert.match((await cellShell(neighbour, `ls /home/${keeper.unix_user}/.shellfiend/ 2>&1`)).output, /Permission denied/);
  assert.equal((await cellShell(keeper, "grep -c horn done.txt")).output.trim(), "2", "the click of the neighbour went nowhere");
});

test("an application that stops by itself is not shown as running", { timeout: 60_000 }, async () => {
  await cellShell(keeper, "kill $(cat ~/.shellfiend/application/application.pid); sleep 0.5");
  const told = await cellShell(keeper, "app click 300 100 2>&1; app status");
  assert.match(told.output, /app: the application stopped\./);
  assert.match(told.output, /The application stopped: python3 gauge\.py/);
  assert.deepEqual(await applicationFrame(keeper), { running: false });
  assert.equal(cells.get(keeper.id)!.application, null);
  assert.equal(eventsFor({ cell_id: keeper.id, type_prefix: "application.stopped", limit: 5 }).length, 1);
  assert.match((await cellShell(keeper, "app close && app status")).output, /Closed\.\nNo application runs\./);
});

test("an image can carry notes for an application: how to start it and how to change it while it runs", { timeout: 120_000 }, async () => {
  const listed = await cellShell(keeper, `${NOTES} app list && ${NOTES} app list --names && ${NOTES} app about gauge && app list`);
  assert.match(listed.output, /^gauge: A tide gauge with a horn\.\nRead the notes of one before you start it: app about <name>\ngauge\nA tide gauge with a horn\.\nStart: app start gauge\nThis machine has no notes for an application/);
  const started = await cellShell(keeper, `${NOTES} app start gauge && sleep 1 && app windows`, { timeout_ms: 60_000 });
  assert.match(started.output, /Started: gauge \(it draws with the processor\)\. Look at it with: app look\. Change it while it runs with: app run <file>\nTide gauge/);
  const changed = await cellShell(keeper, `echo "High tide 14:20" > title.txt && ${NOTES} app run title.txt && app windows`);
  assert.match(changed.output, /The gauge took it\.\nHigh tide 14:20/);
  assert.equal((await applicationFrame(keeper)).title, "High tide 14:20", "the wall shows the change, and the program did not start again");
  await wait(600);
  assert.equal(cells.get(keeper.id)!.application?.command, "gauge");
  assert.equal(await applicationCommand(keeper, "close", []), "Closed.");
  assert.equal(cells.get(keeper.id)!.application, null);
  // A program with no notes cannot take code.
  const plain = await cellShell(keeper, "app start python3 gauge.py > /dev/null && app run title.txt 2>&1; app close");
  assert.match(plain.output, /the application that runs has no way to take code/);
});

test("a machine gets a GPU only when Docker can give one", { timeout: 180_000 }, async (t) => {
  if (!(await dockerCanGiveAGpu())) {
    await assert.rejects(createMachine({ name: "gpu-test", network: { profile: "none" }, gpu: true }), /This computer is not set up to give a GPU to a machine/);
    return t.skip("this computer has no GPU for machines: only the refusal was tested");
  }
  const withGpu = await createMachine({ name: "gpu-test", network: { profile: "none" }, cells_have_root: false, gpu: true });
  const painter = await createCell({ machine_id: withGpu.id, name: "painter", goal: "test" });
  await cellShell(painter, `cat > gauge.py <<'PROGRAM'\n${GAUGE}PROGRAM`);
  const started = await cellShell(painter, "nvidia-smi -L | head -1; app start python3 gauge.py; app close", { timeout_ms: 60_000 });
  assert.match(started.output, /^GPU 0: /);
  assert.match(started.output, /Started: python3 gauge\.py \(it draws with the GPU\)/);
});
