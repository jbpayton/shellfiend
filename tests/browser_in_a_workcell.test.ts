// A workcell's browser, against real Docker: the agent's side (the `browser` command), the user's side (the
// browser wall), and the boundary, which applies to a browser like to any other program in the machine.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellShell } = await import("../server/machines.ts");
const { machines, cells } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { registerBrowserCapability, browserFrame, browserCommand } = await import("../server/browser.ts");
const { eventsFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
type Cell = import("../server/types.ts").Cell;

const PAGE = `<!doctype html><title>Tide table</title><h1 id="heading">Tide table</h1>
<button id="go" onclick="document.getElementById('out').textContent='high tide 14:20'">Show</button><p id="out"></p>
<input id="port" placeholder="port"><div style="height:3000px"></div><p id="bottom">end of the table</p>`;
let repo = "";
let preview: Cell, neighbour: Cell;

before(async () => {
  repo = mkdtempSync(join(tmpdir(), "sf-test-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "index.html"), PAGE);
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]);
  registerBuiltInCapabilities();
  registerBrowserCapability();
  await startChannel();
  const machine = await createMachine({ name: "browser-test", network: { profile: "localhost_only" }, cells_have_root: false });
  preview = await createCell({ machine_id: machine.id, name: "preview", goal: "test", repo_path: repo });
  neighbour = await createCell({ machine_id: machine.id, name: "neighbour", goal: "test" });
  await cellShell(preview, "nohup python3 -m http.server 8000 >/dev/null 2>&1 & sleep 1");
});

after(async () => {
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  if (repo) rmSync(repo, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("the agent drives a page served inside its own machine", { timeout: 120_000 }, async () => {
  assert.deepEqual(await browserFrame(preview), { running: false }, "looking at the wall does not start a browser");
  const opened = await cellShell(preview, "browser open http://localhost:8000/ && browser click '#go' >/dev/null && browser text '#out'", { timeout_ms: 90_000 });
  assert.match(opened.output, /"title": ?"Tide table"/);
  assert.match(opened.output, /high tide 14:20\s*$/);
  const typed = await cellShell(preview, "browser type '#port' Lisbon >/dev/null && browser eval 'document.getElementById(\"port\").value'");
  assert.match(typed.output, /Lisbon/);
});

test("the user sees the same page on the browser wall and can use it", { timeout: 120_000 }, async () => {
  const frame = await browserFrame(preview);
  assert.equal(frame.running, true);
  assert.equal(frame.url, "http://localhost:8000/");
  assert.equal(frame.title, "Tide table");
  assert.ok(frame.jpeg!.startsWith("/9j/") && frame.jpeg!.length > 2000, "a JPEG of the page");
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(cells.get(preview.id)!.browser?.url, "http://localhost:8000/", "the workcell's card knows which page its browser is on");
  assert.ok(eventsFor({ cell_id: preview.id, type_prefix: "browser.navigated", limit: 5 }).length >= 1);

  await browserCommand(preview, "scroll", [3000]);
  assert.match((await cellShell(preview, "browser eval 'window.scrollY > 1000'")).output, /true/);
  assert.ok(eventsFor({ cell_id: preview.id, type_prefix: "browser.user_action", limit: 5 }).length >= 1, "what the user did is in the timeline too");
  await assert.rejects(browserCommand(preview, "eval", ["1"]), /the browser wall cannot send "eval"/);
});

test("the boundary applies to the browser", { timeout: 120_000 }, async () => {
  const out = await cellShell(preview, "browser open http://example.com/ 2>&1; browser text 2>&1 | head -5", { timeout_ms: 90_000 });
  assert.match(out.output, /Shellfiend boundary: denied|403/, out.output.slice(0, 400));
  assert.ok(eventsFor({ cell_id: preview.id, type_prefix: "network.denied", limit: 5 }).some((e) => e.summary.includes("example.com")), "and the refusal is attributed to this workcell");
});

test("each workcell on a machine has its own browser", { timeout: 120_000 }, async () => {
  assert.deepEqual(await browserFrame(neighbour), { running: false });
  const reach = await cellShell(neighbour, `ls /home/${preview.unix_user}/.shellfiend/ 2>&1`);
  assert.match(reach.output, /Permission denied/, "and cannot reach its neighbour's");
  assert.equal(await browserCommand(preview, "close", []), "closed");
  assert.equal(cells.get(preview.id)!.browser, null);
});
