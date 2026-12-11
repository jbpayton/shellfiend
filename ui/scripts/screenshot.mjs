// Take a picture of one view of the cockpit as served by a running control plane.
//
//   node scripts/screenshot.mjs <route> <output.png> [--size 1440x900] [--wait ms] [--full] [--do "<steps>"] [--theme <key>] [--repo <path>] [--other-devices] [--no-stream]
//
// --theme sets the theme before the page loads. --other-devices goes in the way a phone would: through the door on the
// local network, with the token for other devices and a touch screen; that door has to be open.
//
// --no-stream makes every stream the page opens fail at once, the way Safari on a phone refuses one to a server whose
// certificate it was only told to put up with; the cockpit then has to ask every few seconds instead.
//
// <route> is what follows "#/", e.g. "workcells" or "workcell/wc_123/boundary".
// Steps, separated by ";":  click=<css or text=...> | type=<css>=<text> | clickinframe=<css or text=...> | typeinframe=<css>=<text> | keys=<text> | press=<key> | wait=<ms> | waitfor=<css> | hover=<css>
//                           scroll=<css>=<px> | wheel=<css>=<px> | drag=<css>=<fx>,<fy>,<dx>,<dy> | clickat=<css>=<fx>,<fy> | select=<css>=<value> | file=<css of a file input>=<path> | go=<route> | shot=<file.png> (a picture in the middle)
// The control plane is found through SHELLFIEND_PORT (default 8666) and SHELLFIEND_DATA_DIR (for the session token).
// Console errors and failed requests of the page are printed, so a run is also a check that the page is clean.
import { chromium } from "playwright-core";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf(`--${name}`); if (at < 0) return fallback; const value = args[at + 1]; args.splice(at, 2); return value; };
const flag = (name) => { const at = args.indexOf(`--${name}`); if (at < 0) return false; args.splice(at, 1); return true; };
const [width, height] = option("size", "1440x900").split("x").map(Number);
const wait = Number(option("wait", "1200"));
const steps = option("do", "");
const full = flag("full");
// A WAV file played into the page's microphone, for the push-to-talk button.
const audio = option("audio", "");
const theme = option("theme", "");
// The repository that the cockpit has open, as the page keeps it.
const repo = option("repo", "");
const otherDevices = flag("other-devices");
const noStream = flag("no-stream");
const [route = "", output = "screenshot.png"] = args;

const port = process.env.SHELLFIEND_PORT || "8666";
const dataDir = process.env.SHELLFIEND_DATA_DIR || join(homedir(), ".local", "share", "shellfiend");
let start = `http://127.0.0.1:${port}/#token=${readFileSync(join(dataDir, "run", "session-token"), "utf8").trim()}`;
if (otherDevices) {
  const asked = await fetch(`http://127.0.0.1:${port}/api/other-devices`, { headers: { authorization: `Bearer ${start.split("#token=")[1]}` } }).then((r) => r.json());
  if (!asked.link) throw new Error("the door for other devices is not open");
  start = asked.link;
}

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const cache = join(homedir(), ".cache", "ms-playwright");
  const found = readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort().reverse()
    .map((name) => join(cache, name, "chrome-linux64", "chrome")).concat(readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).map((name) => join(cache, name, "chrome-linux", "chrome")))
    .find((path) => existsSync(path));
  if (!found) throw new Error(`no Chromium under ${cache}; set CHROMIUM_PATH`);
  return found;
}

const browser = await chromium.launch({ executablePath: findChromium(), args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", ...(audio ? [`--use-file-for-fake-audio-capture=${audio}`] : [])] });
// The certificate of the door for other devices is signed by an authority this Chromium has never been told about.
const page = await browser.newPage({ viewport: { width, height }, ...(otherDevices ? { ignoreHTTPSErrors: true, hasTouch: true, isMobile: width < 900, deviceScaleFactor: 2 } : {}) });
if (theme) await page.addInitScript((key) => { try { localStorage.setItem("shellfiend-theme", key); } catch { /* no storage yet */ } }, theme);
if (repo) await page.addInitScript((path) => { try { localStorage.setItem("shellfiend-repo", path); } catch { /* no storage yet */ } }, repo);
if (noStream) await page.addInitScript(() => {
  window.WebSocket = class RefusedStream {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 3;
    constructor() { setTimeout(() => { this.onerror?.({}); this.onclose?.({ code: 1006 }); }, 30); }
    send() {} close() {} addEventListener() {} removeEventListener() {}
  };
});
const problems = [];
page.on("console", (message) => { if (message.type() === "error") problems.push(`console: ${message.text()}`); });
page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
page.on("requestfailed", (request) => { if (!/ERR_ABORTED/.test(request.failure()?.errorText ?? "")) problems.push(`request failed: ${request.method()} ${request.url()} ${request.failure()?.errorText}`); });
page.on("response", (response) => { if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.request().method()} ${response.url()}`); });

await page.goto(start);
await page.waitForSelector(".app, .gate-screen", { timeout: 15000 });
if (route) await page.evaluate((to) => { window.location.hash = "/" + to; }, route);
await page.waitForTimeout(wait);
for (const step of steps.split(";").map((s) => s.trim()).filter(Boolean)) {
  const [verb, ...rest] = step.split("=");
  const value = rest.join("=");
  if (verb === "click") await page.locator(value).first().click({ timeout: 8000 });
  // A view in a frame (the visualizer of a memory store): the same two steps, done in the first frame of the page.
  else if (verb === "clickinframe") await page.frameLocator("iframe").first().locator(value).first().click({ timeout: 8000 });
  else if (verb === "typeinframe") { const cut = value.lastIndexOf("="); await page.frameLocator("iframe").first().locator(value.slice(0, cut)).first().fill(value.slice(cut + 1)); }
  else if (verb === "clickat") {
    // clickat=<css>=<x>,<y> with x and y as fractions of the element's box
    const cut = value.lastIndexOf("="); const [fx, fy] = value.slice(cut + 1).split(",").map(Number);
    const box = await page.locator(value.slice(0, cut)).first().boundingBox();
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  }
  else if (verb === "wheel") { const cut = value.lastIndexOf("="); await page.locator(value.slice(0, cut)).first().hover(); await page.mouse.wheel(0, Number(value.slice(cut + 1))); }
  else if (verb === "drag") {
    // drag=<css>=<fx>,<fy>,<dx>,<dy>: the mouse goes down at the fractions fx,fy of the element's box and moves by dx,dy pixels
    const cut = value.lastIndexOf("="); const [fx, fy, dx, dy] = value.slice(cut + 1).split(",").map(Number);
    const box = await page.locator(value.slice(0, cut)).first().boundingBox();
    const x = box.x + box.width * fx, y = box.y + box.height * fy;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 8 }); await page.mouse.up();
  }
  else if (verb === "down") { await page.locator(value).first().hover(); await page.mouse.down(); }
  else if (verb === "up") await page.mouse.up();
  else if (verb === "hover") await page.locator(value).first().hover({ timeout: 8000 });
  else if (verb === "type") { const cut = value.lastIndexOf("="); await page.locator(value.slice(0, cut)).first().fill(value.slice(cut + 1)); }
  else if (verb === "keys") await page.keyboard.type(value, { delay: 15 });
  else if (verb === "press") await page.keyboard.press(value);
  else if (verb === "wait") await page.waitForTimeout(Number(value));
  else if (verb === "go") { await page.evaluate((to) => { window.location.hash = "/" + to; }, value); await page.waitForTimeout(700); }
  else if (verb === "shot") await page.screenshot({ path: value, fullPage: full });
  else if (verb === "file") { const cut = value.lastIndexOf("="); await page.locator(value.slice(0, cut)).first().setInputFiles(value.slice(cut + 1)); }
  else if (verb === "select") { const cut = value.lastIndexOf("="); await page.locator(value.slice(0, cut)).first().selectOption(value.slice(cut + 1)); }
  else if (verb === "scroll") { const cut = value.lastIndexOf("="); const selector = value.slice(0, cut), amount = value.slice(cut + 1); await page.$eval(selector, (element, by) => { element.scrollTop += by; }, Number(amount)); }
  else if (verb === "waitfor") await page.waitForSelector(value, { timeout: 180000 });
  else throw new Error(`unknown step "${verb}"`);
  await page.waitForTimeout(250);
}
await page.screenshot({ path: output, fullPage: full });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
if (overflow) problems.push("the page is wider than the window");
console.log(`${output}  ${width}x${height}  #/${route}`);
for (const problem of problems) console.log(`  ! ${problem}`);
await browser.close();
