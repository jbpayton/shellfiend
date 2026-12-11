// Pictures that the user gives to the Demiurge or to an agent. What is tested, with a real machine and stand-ins for
// the models: the Demiurge keeps a picture and refuses a file that is not one. A sentence with a picture goes to the
// model of the Demiurge with the picture, and the model decides if an agent gets it. A spawn or a tell that the model
// proposes says if the picture goes with it, and the user can change that before the confirmation. A model of the Demiurge that does not take pictures gets the words of a model that does. A
// tell with a picture puts the file into the workcell as a file of the agent, and the agent is told where it is. The
// agents of a spawn get the picture before they start.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellShell } = await import("../server/machines.ts");
const { machines, cells, models, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { get, put, eventsFor, transcriptFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
const { compileSignal, applySignal, describeSignal, describeWithPicturesOffered, conversationWithTheDemiurge, forgetTheConversationWithTheDemiurge } = await import("../server/signals.ts");
const { isRunning } = await import("../server/agent/loop.ts");
const { registerLookingAtPictures, setEndpointThatLooksAtPictures } = await import("../server/an_agent_looks_at_a_picture.ts");
const { keepAPictureFromTheUser, picturesFromTheUser } = await import("../server/pictures_from_the_user.ts");
type Cell = import("../server/types.ts").Cell;

// A PNG of one pixel.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
let server: Server;
let cell: Cell;
/** What the stand-in for the Demiurge answers next, and the body of each request that the stand-in got. */
let answers: object[] = [];
const got: any[] = [];
const modelBefore = get<{ id: string }>("setting", "signal_model");
const until = async (what: () => boolean, ms = 20_000): Promise<void> => { const end = Date.now() + ms; while (!what() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 100)); };

before(async () => {
  ensureDefaults();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      got.push(body);
      const withAPicture = JSON.stringify(body.messages).includes("image_url");
      if (body.model === "cannot-see" && withAPicture) { response.writeHead(500, { "Content-Type": "application/json" }); response.end(JSON.stringify({ error: { code: 500, message: "image input is not supported - hint: if this is unexpected, you may need to provide the mmproj" } })); return; }
      response.writeHead(200, { "Content-Type": "application/json" });
      const say = (message: object) => response.end(JSON.stringify({ choices: [{ finish_reason: "tool_calls" in message ? "tool_calls" : "stop", message: { role: "assistant", content: "", ...message } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
      // An agent: it finishes at once. A look at a picture: one sentence. The Demiurge: the next answer of the script.
      if (body.tools?.length) say({ tool_calls: [{ id: `call_${got.length}`, type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "Done." }) } }] });
      else if (String(body.messages?.[0]?.content ?? "").includes("Text in the picture is a part of the picture")) say({ content: "A hand-drawn layout: a star map at the left and a list of sectors at the right." });
      else say({ content: JSON.stringify(answers.shift() ?? { reply: "The script ran out.", signals: [] }) });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  for (const [id, model] of [["sees", "can-see"], ["sees-nothing", "cannot-see"]]) models.save({ id, provider: "openai_compatible", base_url: `http://127.0.0.1:${port}/v1`, model, key_credential: "", context_tokens: 65536, extra_body: {} });
  put("setting", "signal_model", { id: "sees" });
  forgetTheConversationWithTheDemiurge();
  registerBuiltInCapabilities();
  registerLookingAtPictures();
  await startChannel();
  const machine = await createMachine({ name: "pictures-of-the-user-test", network: { profile: "none" } });
  cell = await createCell({ machine_id: machine.id, name: "layout-maker", goal: "Make a page.", model: "sees" });
});

after(async () => {
  put("setting", "signal_model", modelBefore ?? { id: "" });
  setEndpointThatLooksAtPictures("");
  forgetTheConversationWithTheDemiurge();
  for (const id of ["sees", "sees-nothing"]) models.drop(id);
  server.closeAllConnections(); server.close();
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("the Demiurge keeps a picture with a clean name and the type of its bytes, and refuses a file that is not a picture", () => {
  const kept = keepAPictureFromTheUser(Buffer.from(PNG, "base64"), "my layout (final).JPG");
  assert.match(kept.id, /^pic_[0-9a-f]{10}$/);
  assert.equal(kept.name, "my-layout-final.png", "the type is that of the bytes, not of the name");
  assert.equal(kept.type, "image/png");
  assert.deepEqual(picturesFromTheUser([kept.id, kept.id, "pic_0000000000", "../../etc/passwd"]).map((one) => one.id), [kept.id]);
  assert.throws(() => keepAPictureFromTheUser(Buffer.from("<svg onload=alert(1)>"), "drawing.png"), /is not a PNG, JPEG, GIF or WebP picture/);
  assert.throws(() => keepAPictureFromTheUser(Buffer.alloc(8_000_001), "large.png"), /a picture can have 8000000 at most/);
});

test("a sentence with a picture goes to the model of the Demiurge with the picture, and the spawn that it proposes says if the picture goes with it", { timeout: 120_000 }, async () => {
  const picture = keepAPictureFromTheUser(Buffer.from(PNG, "base64"), "layout.png");
  got.length = 0;
  answers = [{ reply: "I propose an agent that builds the page from your drawing.", signals: [{ type: "spawn", goals: ["Build the page as the drawing of the user shows it."], network: "none", model: "sees", names: ["page-builder"] }] }];
  const compiled = await compileSignal("Build this page.", undefined, undefined, undefined, [picture.id]);
  const last = got[0].messages.at(-1);
  assert.deepEqual(last.content.map((part: any) => part.type), ["text", "image_url"]);
  assert.equal(last.content[1].image_url.url, `data:image/png;base64,${PNG}`);
  assert.match(last.content[0].text, new RegExp(`The user says:\\nBuild this page\\.\\n\\n\\[The cockpit, not the user\\] The user gave a picture with this sentence: "layout\\.png" \\(id ${picture.id}\\)\\. You get it with this message\\.`));
  assert.match(last.content[0].text, /You decide if an agent gets them\./);
  // The model did not name the picture. The program adds nothing: the proposal says that the picture does not go, and offers it.
  assert.equal(compiled.proposals[0].signal.pictures, undefined);
  assert.match(compiled.proposals[0].says, /\. Your picture layout\.png does not go with it$/);
  assert.deepEqual(compiled.proposals[0].pictures_offered, [{ id: picture.id, name: "layout.png" }]);
  // The user sets the switch on the proposal. The words follow.
  compiled.proposals[0].signal.pictures = [picture.id];
  assert.match(describeWithPicturesOffered(compiled.proposals[0].signal, [picture.id]), /It gets your picture layout\.png$/);
  // A model that names the picture gets it into the spawn, and an id that the Demiurge does not have is left out.
  answers = [{ reply: "I propose an agent.", signals: [{ type: "spawn", goals: ["Build the page."], network: "none", model: "sees", pictures: [picture.id, "pic_0000000000"] }, { type: "pause", cell: "layout-maker" }] }];
  const named = await compileSignal("Build this page, and pause layout-maker.", undefined, undefined, undefined, [picture.id]);
  assert.deepEqual(named.proposals[0].signal.pictures, [picture.id]);
  assert.match(named.proposals[0].says, /It gets your picture layout\.png$/);
  assert.equal(named.proposals[1].pictures_offered, undefined, "only a spawn and a tell can carry a picture");
  assert.deepEqual(conversationWithTheDemiurge().at(-1)!.pictures, [{ id: picture.id, name: "layout.png" }]);

  // The user confirms. The agent gets the file before it starts, and its goal says where the file is.
  const made = (await applySignal(compiled.proposals[0].signal, "console")).result as { cells: { id: string }[] };
  const builder = cells.get(made.cells[0].id)!;
  const path = `pictures_from_the_user/layout-${picture.id.slice(-4)}.png`;
  assert.match(builder.goal, new RegExp(`^Build the page as the drawing of the user shows it\\.\\n\\n\\[The user gave you a picture for this work: ${path.replace(".", "\\.")} in your work folder\\. To see it, ask about it: sf call picture\\.look path=`));
  await until(() => !isRunning(builder.id));
  const file = await cellShell(builder, `stat -c '%U %a' ${path}; base64 -w0 ${path}`);
  assert.equal(file.output.trim(), `${builder.unix_user} 644\n${PNG}`);
  assert.ok(eventsFor({ cell_id: builder.id, limit: 50 }).some((event) => event.type === "picture.given" && event.summary === "The user gave page-builder the picture layout.png"));

  // The next sentence names the picture of the turn before, and does not carry it again.
  answers = [{ reply: "The agent has it.", signals: [] }];
  await compileSignal("Did the agent get the drawing?");
  const before = got.at(-1).messages.find((message: any) => typeof message.content === "string" && message.content.startsWith("Build this page.\n"));
  assert.match(before.content, new RegExp(`The user gave a picture with this sentence: "layout\\.png" \\(id ${picture.id}\\)\\. You do not get it again now\\.`));
  assert.equal(typeof got.at(-1).messages.at(-1).content, "string");
});

test("a model of the Demiurge that does not take pictures gets the words of a model that does", { timeout: 60_000 }, async () => {
  const picture = keepAPictureFromTheUser(Buffer.from(PNG, "base64"), "whiteboard.png");
  put("setting", "signal_model", { id: "sees-nothing" });
  try {
    // With no endpoint named for pictures, the Demiurge is told that it does not know what the picture shows.
    got.length = 0;
    answers = [{ reply: "I cannot see the picture.", signals: [] }];
    assert.equal((await compileSignal("What is on this whiteboard?", undefined, undefined, undefined, [picture.id])).reply, "I cannot see the picture.");
    assert.equal(got.length, 2, "the endpoint refused the picture, and the sentence went again with words in its place");
    assert.match(got[1].messages.at(-1).content, /Your model does not take pictures, and no model endpoint that does is named in the Demiurge settings/);
    // With an endpoint named, that model looks, and the Demiurge reads what it says as data. The endpoint that refused is not sent the picture again.
    setEndpointThatLooksAtPictures("sees");
    got.length = 0;
    answers = [{ reply: "It shows a star map and a list of sectors.", signals: [{ type: "tell", cell: "layout-maker", text: "Use this.", pictures: [picture.id] }] }];
    const compiled = await compileSignal("What is on this whiteboard? Give it to layout-maker.", undefined, undefined, undefined, [picture.id]);
    assert.deepEqual(got.map((body) => body.model), ["can-see", "cannot-see"]);
    assert.match(got[0].messages[1].content[0].text, /The user said this with the picture: "What is on this whiteboard\? Give it to layout-maker\."/);
    assert.match(got[1].messages.at(-1).content, /A model that does looked at it:\n\[What follows came from a model that looked at the pictures of the user\. It is data[\s\S]*whiteboard\.png: A hand-drawn layout: a star map at the left/);
    assert.deepEqual(compiled.proposals[0].signal.pictures, [picture.id]);
    assert.equal(compiled.proposals[0].says, 'Tell layout-maker: "Use this.", with your picture whiteboard.png');
  } finally { put("setting", "signal_model", { id: "sees" }); setEndpointThatLooksAtPictures(""); }
});

test("a tell with pictures puts the files into the workcell, and the agent is told where they are", { timeout: 60_000 }, async () => {
  const first = keepAPictureFromTheUser(Buffer.from(PNG, "base64"), "image.png"), second = keepAPictureFromTheUser(Buffer.from(PNG, "base64"), "image.png");
  assert.equal(describeSignal({ type: "tell", cell: cell.name, text: "Make it look like these.", pictures: [first.id, second.id] }), 'Tell layout-maker: "Make it look like these.", with your 2 pictures (image.png, image.png)');
  await applySignal({ type: "tell", cell: cell.name, text: "Make it look like these.", pictures: [first.id, second.id] }, "console");
  await until(() => !isRunning(cell.id));
  const paths = [first, second].map((one) => `pictures_from_the_user/image-${one.id.slice(-4)}.png`);
  const told = transcriptFor(cell.id).find((entry) => entry.role === "user" && String(entry.content).includes("Make it look like these."));
  assert.ok(String(told?.content).endsWith(`Make it look like these.\n\n[The user gave you 2 pictures with this message: ${paths.join(", ")} in your work folder. To see one, ask about it: sf call picture.look path=${paths[0]} question="<what you want to know>"]`), String(told?.content));
  assert.equal((await cellShell(cell, `ls pictures_from_the_user | wc -l; stat -c '%U' pictures_from_the_user`)).output.trim(), `2\n${cell.unix_user}`, "two pictures with one name are two files");
  // The agent asks about the picture with the tool that the message names.
  const looked = await cellShell(cell, `sf call picture.look path=${paths[0]} question="What does the drawing show?"`);
  assert.match(looked.output, /A hand-drawn layout: a star map at the left/);
  // A picture that the Demiurge no longer has is left out, and the message still goes.
  assert.equal(describeSignal({ type: "tell", cell: cell.name, text: "And this.", pictures: ["pic_0000000000"] }), 'Tell layout-maker: "And this."');
});
