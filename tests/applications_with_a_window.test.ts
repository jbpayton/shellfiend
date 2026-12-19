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
const { registerApplicationCapability, applicationFrame, applicationCommand, aboutApplications, attachLiveView, setControls } = await import("../server/applications_with_a_window.ts");
const { questions } = await import("../server/a_workcell_asks_for_the_user.ts");
const { WebSocket, WebSocketServer } = await import("ws");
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
// What the stand-in says. For "app do" it answers as a model that sees the gauge: the horn button is the top of the
// window (600 by 200 points of a display of 1280 by 800), the field is below it, and there is no anchor button.
// A place is a box on a scale from 0 to 1000.
function answerOfTheModel(question: string): string {
  if (/Find this on the screenshot: the horn button/.test(question)) return '{"found": true, "name": "Sound the horn", "box": [100, 50, 300, 200]}';
  if (/Find this on the screenshot/.test(question)) return '{"found": false, "see": "A window with the button Sound the horn and a field"}';
  if (/Is this true on the screenshot/.test(question)) return /the horn sounded/.test(question) ? '{"true": true, "shows": "The button was pushed"}' : '{"true": false, "shows": "There is no anchor"}';
  if (/for one small goal: answer the dialog/.test(question)) return '{"action": "stuck", "why": "A dialog asks: Delete the log?"}';
  if (/for one small goal/.test(question)) {
    const before = /in order: (none|\[.*\])\. Choose/.exec(question)?.[1] ?? "none";
    const did = before === "none" ? 0 : (JSON.parse(before) as string[]).length;
    return ['{"action": "click", "what": "the field", "box": [100, 260, 400, 300]}', '{"action": "type", "text": "Faro"}', '{"action": "key", "keys": "Return"}', '{"action": "done", "shows": "The field has the text"}'][did];
  }
  return 'Yes. The button says "Sound the horn".';
}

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
      response.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: answerOfTheModel(asked.at(-1).messages.map((one: any) => typeof one.content === "string" ? one.content : one.content.map((part: any) => part.text ?? "").join("")).join("\n")) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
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
  assert.match(started.output, /python3: Tide gauge  \(in front\)/);
  const used = await cellShell(keeper, "app click 300 100 && app click 300 225 && app type Lisbon && app key Enter && sleep 0.5 && cat done.txt");
  assert.equal(used.output.trim(), "horn\ntyped Lisbon");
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
  assert.deepEqual([frame.applications, frame.in_front], [["python3"], "python3"]);
  assert.ok(eventsFor({ cell_id: keeper.id, type_prefix: "application.user_action", limit: 5 }).length >= 1, "what the user did is in the timeline");
  await assert.rejects(applicationCommand(keeper, "start", ["xterm"]), /the wall cannot send "start"/);
});

test("a workcell runs several applications: each fills the display, and one is in front", { timeout: 120_000 }, async () => {
  // A second program, with a title of its own. Its button writes a different word.
  await cellShell(keeper, `sed 's/Tide gauge/Signal lamp/; s/"horn"/"lamp"/' gauge.py > lamp.py`);
  const started = await cellShell(keeper, "app start python3 lamp.py && sleep 1 && app windows", { timeout_ms: 60_000 });
  assert.match(started.output, /Its name here is "python3-2", and it is in front\./);
  assert.match(started.output, /python3: Tide gauge\npython3-2: Signal lamp  \(in front\)/);
  const frame = await applicationFrame(keeper);
  assert.deepEqual([frame.applications, frame.in_front, frame.title], [["python3", "python3-2"], "python3-2", "Signal lamp"]);
  assert.equal(frame.command, "python3 gauge.py, python3 lamp.py");
  // A click goes to the one in front, at the same point as before: each fills the display from its top left corner.
  assert.equal((await cellShell(keeper, "app click 300 100 && sleep 0.3 && tail -1 done.txt")).output.trim(), "lamp");
  const back = await cellShell(keeper, "app switch python3 && app click 300 100 && sleep 0.3 && tail -1 done.txt && app switch lantern 2>&1");
  assert.match(back.output, /"python3" is in front: Tide gauge\nhorn\napp: no application "lantern" runs \(those that run: python3 python3-2\)/);
  // The user brings one to the front from the wall.
  assert.match(await applicationCommand(keeper, "switch", ["python3-2"]), /"python3-2" is in front: Signal lamp/);
  assert.equal((await applicationFrame(keeper)).in_front, "python3-2");
  // One is closed, and the other runs on.
  const closed = await cellShell(keeper, "app close python3-2 && app windows && app status");
  assert.match(closed.output, /Closed "python3-2"\.\npython3: Tide gauge  \(in front\)\n"python3" runs: python3 gauge\.py\. It is in front: Tide gauge/);
  await wait(500);
  assert.equal(cells.get(keeper.id)!.application?.command, "python3 gauge.py");
});

test("a look gives the picture of the display to a model, in one step", { timeout: 60_000 }, async () => {
  const looked = await cellShell(keeper, 'app look "Is the horn button there?" 2>&1');
  assert.match(looked.output, /came from a model \(sees-the-display\) that looked at the picture [^\n]*look\.png[^\n]*\nYes\. The button says "Sound the horn"\./, looked.output.slice(0, 400));
  const sent = JSON.stringify(asked.at(-1));
  assert.match(sent, /This is a screenshot, 1280 by 800 pixels, of an application that I control\. Is the horn button there\?/, "the model is told the size of the display, so that it can give a point");
  assert.match(sent, /data:image\/png;base64,iVBOR/, "and it gets the picture of the display");
});

test("some steps in one command: a model finds each thing on a new screenshot, and the click comes at once", { timeout: 120_000 }, async () => {
  const lines = async () => (await cellShell(keeper, "wc -l < done.txt")).output.trim();
  const before = Number(await lines());
  // A click on a thing by its name, keys with no look, and a check at the end.
  const did = await cellShell(keeper, 'app do "click the horn button" "press Return" expect "the horn sounded" 2>&1; echo code $?; tail -2 done.txt', { timeout_ms: 60_000 });
  assert.match(did.output, /^1\. click the horn button: done, on "Sound the horn" at 256 100\n2\. press Return: done\nexpect "the horn sounded": yes\. The model that looks sees: The button was pushed\n\(2 looks, \d+ seconds\)\ncode 0\nhorn\ntyped Lisbon\n$/, did.output);
  // The question is short, the place is on the scale of the model, and the model is asked not to reason first.
  const sent = asked.at(-2);
  assert.match(JSON.stringify(sent.messages), /Find this on the screenshot: the horn button\..*from 0 to 1000.*Answer with the JSON object only\./);
  assert.match(sent.messages[0].content, /^You look at one picture for a program\./);
  assert.deepEqual(sent.chat_template_kwargs, { enable_thinking: false });
  assert.ok(sent.max_tokens <= 400);
  // A thing that is not on the display: the command stops there, says what the model sees, and does no later step.
  const missed = await cellShell(keeper, 'app do "click the anchor button" "click the horn button" 2>&1; echo code $?', { timeout_ms: 60_000 });
  assert.match(missed.output, /^1\. click the anchor button: NOT DONE\. It is not on the display\. The model that looks sees: A window with the button Sound the horn and a field\nNo later step was done\.\n\(2 looks, \d+ seconds\)\ncode 2\n$/, missed.output);
  assert.equal(Number(await lines()), before + 2, "the step after the one that failed was not done");
  // A step that is a small goal: the model chooses the actions, one for each screenshot.
  const goal = await cellShell(keeper, 'app do "put a second town in the field and send it" 2>&1; tail -1 done.txt', { timeout_ms: 60_000 });
  assert.match(goal.output, /^1\. put a second town in the field and send it: reached\. The model says: The field has the text Actions: click the field; type "Faro"; press Return\n/, goal.output);
  assert.match(goal.output, /typed LisbonFaro\n$/);
  // The model does not answer a dialog that the goal did not name, and a check that is not true is said.
  assert.match((await cellShell(keeper, 'app do "answer the dialog" 2>&1; echo code $?')).output, /NOT DONE\. Actions before it stopped: no action\. The model says: A dialog asks: Delete the log\?\nNo later step was done\.\n\(1 look, \d+ seconds\)\ncode 2\n$/);
  assert.match((await cellShell(keeper, 'app do "press F8" expect "the anchor is down" 2>&1; echo code $?')).output, /expect "the anchor is down": NO\. The model that looks sees: There is no anchor\n\(1 look, \d+ seconds\)\ncode 3\n$/);
  assert.match((await cellShell(keeper, "app do")).output, /^app do: some steps on the display in one command/);
});

/** The live view of a workcell, as the page of the user opens it: a socket, and the first bytes that came through it. */
async function openLiveView(cell: Cell): Promise<{ socket: InstanceType<typeof WebSocket>; first: string; closed: Promise<string> }> {
  const door = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  door.on("connection", (inner) => void attachLiveView(inner, cell));
  await new Promise((resolve) => door.on("listening", resolve));
  const socket = new WebSocket(`ws://127.0.0.1:${(door.address() as { port: number }).port}`);
  const closed = new Promise<string>((resolve) => socket.on("close", (_code, reason) => { door.close(); resolve(reason.toString()); }));
  const first = await Promise.race([new Promise<string>((resolve) => socket.once("message", (data) => resolve(data.toString()))), closed]);
  return { socket, first, closed };
}

test("the user watches the display live and takes the mouse and the keyboard: those of the agent wait", { timeout: 180_000 }, async () => {
  await assert.rejects(setControls(keeper, { who: "user" }), /the live view is not open/, "the user takes them only in a live view");
  const view = await openLiveView(keeper);
  assert.match(view.first, /^RFB 003\.\d+\n$/, "the display comes as a VNC connection");
  assert.deepEqual(await openLiveView(neighbour).then((none) => [none.first]), ["no application runs. Start one with: app start <command>"]);
  assert.equal((await applicationFrame(keeper)).controls, "agent");

  assert.deepEqual(await setControls(keeper, { who: "user" }), { controls: "user", private: false });
  assert.equal(cells.get(keeper.id)!.application?.controls, "user", "the card of the workcell shows who has them");
  assert.equal((await applicationFrame(keeper)).controls, "user");
  // The agent types. Its keys wait, and they are not sent after the wait: it must look first.
  const before = (await cellShell(keeper, "cat done.txt")).output;
  const typing = cellShell(keeper, "app click 300 225 2>&1; echo code $?", { timeout_ms: 60_000 });
  await wait(2500);
  // What the user does on the wall does not wait.
  assert.match(await applicationCommand(keeper, "switch", ["python3"]), /"python3" is in front/);
  // The agent can still look, and its tools are not stopped.
  assert.match((await cellShell(keeper, "app look 2>&1")).output, /Yes\. The button says/);
  await setControls(keeper, { who: "agent" });
  const waited = (await typing).output;
  assert.match(waited, /the user has the mouse and the keyboard of this display now\. This command waits/);
  assert.match(waited, /the user had the mouse and the keyboard of this display for \d+ seconds, and gave them back\. The display can be different now\.\napp: this command was not sent\. Look first: app look\ncode 3/);
  assert.equal((await cellShell(keeper, "cat done.txt")).output, before);
  assert.equal(cells.get(keeper.id)!.application?.controls, undefined);
  // The next one is sent.
  assert.match((await cellShell(keeper, "app click 300 225 && app type Porto && app key Enter && sleep 0.5 && tail -1 done.txt")).output, /^typed \w*Porto/);

  // The agent asks the user to do a step on the display. The user makes the display private, does it, and gives back with a note.
  const asking = cellShell(keeper, 'app ask_user "Log in to the tide service, please." 2>&1', { timeout_ms: 120_000 });
  for (let i = 0; i < 50 && !questions.openOf(keeper.id); i++) await wait(200);
  assert.deepEqual([questions.openOf(keeper.id)?.question, questions.openOf(keeper.id)?.for_the_display], ["Log in to the tide service, please.", true]);
  assert.deepEqual(await setControls(keeper, { who: "user", private: true }), { controls: "user", private: true });
  assert.match((await cellShell(keeper, "app look 2>&1; echo code $?; app screenshot 2>&1; ls screenshot.png 2>&1")).output, /the user made the display private\. You cannot look at it[^\n]*\ncode 3\napp: the user made the display private[^\n]*\nls: cannot access/);
  const hidden = await applicationFrame(keeper);
  assert.deepEqual([hidden.running, hidden.private, hidden.controls, hidden.jpeg], [true, true, "user", undefined], "the wall has no picture of a private display");
  await setControls(keeper, { who: "agent", note: "I am in. Go on." });
  assert.match((await asking).output, /I am in\. Go on\./, "the note is the answer to what the agent asked");
  assert.equal(questions.openOf(keeper.id), null);
  const looked = (await cellShell(keeper, "app look 2>&1")).output;
  assert.match(looked, /^app: the user had the mouse and the keyboard of this display for \d+ seconds, and gave them back\. The user says: I am in\. Go on\. The display can be different now\.\n/);
  assert.match(looked, /Yes\. The button says/, "and the agent can look again");
  assert.ok((await applicationFrame(keeper)).jpeg);

  // A live view that stops gives them back: an agent does not wait for a laptop that went to sleep.
  await setControls(keeper, { who: "user", private: true });
  view.socket.close();
  await view.closed;
  for (let i = 0; i < 50 && cells.get(keeper.id)!.application?.controls; i++) await wait(200);
  assert.equal(cells.get(keeper.id)!.application?.controls, undefined);
  assert.match(eventsFor({ cell_id: keeper.id, type_prefix: "application.user_gave_back", limit: 1 })[0].summary, /because the live view closed/);
  assert.match((await cellShell(keeper, "pgrep -x x11vnc -u $(id -u) | wc -l; app key Tab 2>&1; echo code $?; app key Tab && echo sent")).output, /^0\n[^\n]*gave them back\. The display can be different now\.\n[^\n]*not sent[^\n]*\ncode 3\nsent/);
});

test("each workcell on a machine has its own display", { timeout: 60_000 }, async () => {
  assert.deepEqual(await applicationFrame(neighbour), { running: false });
  assert.match((await cellShell(neighbour, "app click 300 100 2>&1")).output, /no application runs/);
  assert.match((await cellShell(neighbour, `ls /home/${keeper.unix_user}/.shellfiend/ 2>&1`)).output, /Permission denied/);
  assert.equal((await cellShell(keeper, "grep -c horn done.txt")).output.trim(), "4", "the click of the neighbour went nowhere");
});

test("an application that stops by itself is not shown as running", { timeout: 60_000 }, async () => {
  await cellShell(keeper, "kill $(cat ~/.shellfiend/application/applications/python3/pid); sleep 0.5");
  const told = await cellShell(keeper, "app click 300 100 2>&1; app click 300 100 2>&1; app status");
  assert.equal(told.output.match(/app: the application "python3" stopped \(python3 gauge\.py\)\. The end of its output:/g)?.length, 1, "it is said one time");
  assert.match(told.output, /app: no application runs now\./);
  assert.match(told.output, /"python3" stopped: python3 gauge\.py/);
  assert.deepEqual(await applicationFrame(keeper), { running: false });
  assert.equal(cells.get(keeper.id)!.application, null);
  assert.equal(eventsFor({ cell_id: keeper.id, type_prefix: "application.stopped", limit: 5 }).length, 1);
  assert.match((await cellShell(keeper, "app close && app status")).output, /Closed\.\nNo application runs\./);
});

test("an image can carry notes for an application: how to start it and how to change it while it runs", { timeout: 120_000 }, async () => {
  const listed = await cellShell(keeper, `${NOTES} app list && ${NOTES} app list --names && ${NOTES} app about gauge && app list`);
  assert.match(listed.output, /^gauge: A tide gauge with a horn\.\nRead the notes of one before you start it: app about <name>\ngauge\nA tide gauge with a horn\.\nStart: app start gauge\nThis machine has no notes for an application/);
  const started = await cellShell(keeper, `${NOTES} app start gauge && sleep 1 && app windows`, { timeout_ms: 60_000 });
  assert.match(started.output, /Started: gauge \(it draws with the processor\)\. Its name here is "gauge", and it is in front\. Look at it with: app look\. Change it while it runs with: app run <file>\ngauge: Tide gauge  \(in front\)/);
  const changed = await cellShell(keeper, `echo "High tide 14:20" > title.txt && ${NOTES} app run title.txt && app windows`);
  assert.match(changed.output, /The gauge took it\.\ngauge: High tide 14:20/);
  assert.equal((await applicationFrame(keeper)).title, "High tide 14:20", "the wall shows the change, and the program did not start again");
  await wait(600);
  assert.equal(cells.get(keeper.id)!.application?.command, "gauge");
  assert.equal(await applicationCommand(keeper, "close", []), "Closed.");
  assert.equal(cells.get(keeper.id)!.application, null);
  // A program with no notes cannot take code.
  const plain = await cellShell(keeper, "app start python3 gauge.py > /dev/null && app run title.txt 2>&1; app close");
  assert.match(plain.output, /no application that runs has a way to take code/);
});

// A tool server as the notes of an image would carry it: it speaks MCP on its standard input and output.
const TOOL_SERVER = `#!/usr/bin/env python3
import json, os, sys
TOOLS = [
  {"name": "set_title", "description": "Give the window of the gauge a new title.", "inputSchema": {"type": "object", "properties": {"text": {"type": "string", "description": "the new title"}, "times": {"type": "integer"}}, "required": ["text"]}},
  {"name": "chart", "description": "A picture of the tide of today.", "inputSchema": {"type": "object", "properties": {}}},
]
for line in sys.stdin:
    asked = json.loads(line)
    if "id" not in asked: continue
    if asked["method"] == "initialize": result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "gauge", "version": "1"}}
    elif asked["method"] == "tools/list": result = {"tools": TOOLS}
    else:
        name, given = asked["params"]["name"], asked["params"]["arguments"]
        if name == "set_title":
            os.makedirs(os.environ["APPLICATION_STATE"] + "/code", exist_ok=True)
            open(os.environ["APPLICATION_STATE"] + "/code/title.txt", "w").write(given["text"])
            result = {"content": [{"type": "text", "text": "The title is set. times is " + type(given.get("times")).__name__ + "."}]}
        elif name == "chart": result = {"content": [{"type": "image", "mimeType": "image/png", "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="}]}
        else: result = {"content": [{"type": "text", "text": "Unknown tool: " + name}], "isError": True}
    print(json.dumps({"jsonrpc": "2.0", "id": asked["id"], "result": result}), flush=True)
`;

test("an application can give the agent tools: a tool server from its notes, used with one command", { timeout: 120_000 }, async () => {
  assert.match((await cellShell(keeper, `${NOTES} app start gauge > /dev/null && ${NOTES} app tools`, { timeout_ms: 60_000 })).output, /No application that runs gives tools/);
  await cellShell(keeper, `cat > ~/notes/gauge/tools <<'SERVER'\n${TOOL_SERVER}SERVER\nchmod 755 ~/notes/gauge/tools`);
  const listed = await cellShell(keeper, `${NOTES} app tools && ${NOTES} app tools set_title`);
  assert.match(listed.output, /gauge:\n  set_title: Give the window of the gauge a new title\.\n  chart: A picture of the tide of today\.\nAll about one tool: app tools <tool>/);
  assert.match(listed.output, /gauge:\n  set_title: Give the window of the gauge a new title\.\n      text \(string\): the new title\n      times\? \(integer\)\n$/);
  // The tool acts on the application that runs, and a value is text unless it is JSON.
  const used = await cellShell(keeper, `${NOTES} app tool set_title text="Spring tide" times=3 && sleep 0.4 && app windows`);
  assert.match(used.output, /The title is set\. times is int\.\ngauge: Spring tide  \(in front\)/);
  const named = await cellShell(keeper, `${NOTES} app tool gauge.set_title '{"text": "Neap tide"}' && sleep 0.4 && app windows`);
  assert.match(named.output, /times is NoneType\.\ngauge: Neap tide/);
  // A picture from a tool is saved as a file, because the agent cannot see it in its conversation.
  const picture = await cellShell(keeper, `${NOTES} app tool chart && file chart_1.png`);
  assert.match(picture.output, /\[The tool gave a picture\. It is saved as \S+\/chart_1\.png\. To know what is in it: sf call picture\.look path=chart_1\.png/);
  assert.match(picture.output, /chart_1\.png: PNG image data, 1 x 1/);
  const wrong = await cellShell(keeper, `${NOTES} app tool no_such_tool; echo "exit $?"; ${NOTES} app tool set_title text 2>&1; app close`);
  assert.match(wrong.output, /Unknown tool: no_such_tool\nexit 1\napp: "text" is not key=value/);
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
