// The cockpit on the user's other devices: the second door of the control plane, on the local network.
// What is checked here: each door takes only its own token, host and origin; the door is opened only from this
// computer; it listens on the one address and no wider; forgetting other devices shuts them out; the token is in
// no state the cockpit reads; and no machine can be pointed at either door, whatever its lists say.
// Without an address on a local network the part that needs the second door is skipped.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request as overHttp } from "node:http";
import { request as overHttps } from "node:https";
import { connect, createServer } from "node:net";
import { existsSync, readdirSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";
delete process.env.SHELLFIEND_OTHER_DEVICES;
const PORT = await new Promise<number>((found) => { const probe = createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => found(port)); }); });
process.env.SHELLFIEND_PORT = String(PORT);
process.env.SHELLFIEND_BIND = "127.0.0.1";

const { put, DATA_DIR } = await import("../server/store.ts");
const { ensureDefaults, machines } = await import("../server/registry.ts");
const { startApi } = await import("../server/api.ts");
const { hostAllowed } = await import("../server/policy.ts");
const { addressOnTheLocalNetwork, addressesOfThisComputer, tokenForOtherDevices, whereTheCockpitIs, isADoorOfTheControlPlane } = await import("../server/the_cockpit_on_other_devices.ts");
type Machine = import("../server/types.ts").Machine;

let tokenOfThisComputer = "";
let lan: string | null = null;
let authority = "";

type Asked = { status: number; body: any; text: string };
function ask(door: "this computer" | "other devices", method: string, path: string, options: { token?: string; host?: string; origin?: string; body?: unknown } = {}): Promise<Asked> {
  return new Promise((done, failed) => {
    const headers: Record<string, string> = {};
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.host) headers.host = options.host;
    if (options.origin) headers.origin = options.origin;
    const sent = options.body === undefined ? "" : JSON.stringify(options.body);
    if (sent) headers["content-type"] = "application/json";
    const heard = (response: import("node:http").IncomingMessage) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => { const text = Buffer.concat(chunks).toString(); let body: any = null; try { body = JSON.parse(text); } catch { /* a page or a certificate */ } done({ status: response.statusCode ?? 0, body, text }); });
    };
    const going = door === "this computer"
      ? overHttp({ host: "127.0.0.1", port: PORT, method, path, headers }, heard)
      : overHttps({ host: lan!, port: PORT, method, path, headers, ca: authority, servername: "" }, heard);
    going.on("error", failed);
    going.end(sent);
  });
}
const refusedToConnect = (address: string) => new Promise<boolean>((done) => {
  const socket = connect({ host: address, port: PORT });
  socket.setTimeout(1500, () => { socket.destroy(); done(true); });
  socket.once("connect", () => { socket.destroy(); done(false); });
  socket.once("error", () => done(true));
});

before(async () => {
  ensureDefaults();
  put("setting", "other_devices", { value: false });
  tokenOfThisComputer = (await startApi()).token;
  lan = await addressOnTheLocalNetwork();
});

after(async () => {
  await ask("this computer", "POST", "/api/other-devices", { token: tokenOfThisComputer, body: { on: false } }).catch(() => {});
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("until it is switched on there is one door, on this computer only, and it takes its own token, host and origin", async () => {
  assert.equal((await ask("this computer", "GET", "/api/state", { token: tokenOfThisComputer })).status, 200);
  assert.equal((await ask("this computer", "GET", "/api/state")).status, 401);
  assert.equal((await ask("this computer", "GET", "/api/state", { token: "0".repeat(48) })).status, 401);
  const elsewhere = await ask("this computer", "GET", "/api/state", { token: tokenOfThisComputer, host: `shellfiend.example.com:${PORT}` });
  assert.deepEqual([elsewhere.status, elsewhere.body.error], [403, "this address is not an address of the Demiurge"]);
  const fromAPage = await ask("this computer", "GET", "/api/state", { token: tokenOfThisComputer, origin: "https://example.com" });
  assert.deepEqual([fromAPage.status, fromAPage.body.error], [403, "the Demiurge does not accept requests from other sites"]);

  const brief = (await ask("this computer", "GET", "/api/other-devices", { token: tokenOfThisComputer })).body;
  assert.deepEqual([brief.wanted, brief.open, brief.link, brief.asked_from], [false, false, "", "this computer"]);
  if (lan) assert.equal(await refusedToConnect(lan), true, "nothing listens on the local network's address");
  assert.equal(whereTheCockpitIs().for_a_link, `http://127.0.0.1:${PORT}`);
});

test("no machine can be pointed at the control plane, whatever its lists say", async () => {
  const names = ["127.0.0.1", "localhost", "host.docker.internal", hostname(), ...addressesOfThisComputer().filter((address) => !address.includes(":"))];
  for (const name of names) assert.equal(isADoorOfTheControlPlane(name, PORT), true, `${name}:${PORT} is the control plane`);
  assert.equal(isADoorOfTheControlPlane("127.0.0.1", PORT + 1), false, "another port on this computer is not");
  assert.equal(isADoorOfTheControlPlane("example.com", PORT), false);

  // A machine whose private list names it all the same (a record from before, or one written by hand) is still refused.
  const machine = { id: "machine-pointed-at-the-control-plane", name: "pointed-at-the-control-plane", network: { profile: "open_egress_guarded", approved_domains: [], private_allow: names.map((host) => ({ host, port: PORT })) } } as unknown as Machine;
  for (const host of names) {
    const verdict = hostAllowed(machine, { host, port: PORT, outside: false });
    assert.equal(verdict.allowed, false);
    assert.match(verdict.reason, /is the Demiurge\. No machine can reach it\. No setting changes this\./);
  }
  const listed = { host: "127.0.0.1", port: PORT + 1 };
  (machine.network.private_allow as { host: string; port: number }[]).push(listed);
  assert.equal(hostAllowed(machine, { ...listed, outside: false }).allowed, true, "another port the user listed is theirs to allow");

  // And the user cannot write it into a list by the API either.
  machines.save({ ...machine, state: "stopped", cells: [], created_at: new Date().toISOString() } as unknown as Machine);
  try {
    for (const host of ["127.0.0.1", "localhost", ...(lan ? [lan] : [])]) {
      const answer = await ask("this computer", "POST", `/api/machines/${machine.id}/private-destinations`, { token: tokenOfThisComputer, body: { private_allow: [{ host, port: PORT }] } });
      assert.equal(answer.status, 400);
      assert.equal(answer.body.error, `${host}:${PORT} is the Demiurge. No machine can get access to the Demiurge.`);
    }
  } finally { machines.drop(machine.id); }
});

test("switched on from this computer: a second door on the local network's address only, over HTTPS, with a token of its own", async (t) => {
  if (!lan) { t.skip("this computer has no address on a local network"); return; }
  const opened = (await ask("this computer", "POST", "/api/other-devices", { token: tokenOfThisComputer, body: { on: true } })).body;
  assert.deepEqual([opened.wanted, opened.open, opened.problem], [true, true, ""]);
  assert.equal(whereTheCockpitIs().for_a_link, `https://${lan}:${PORT}`);

  // The certificate: signed by an authority made here, whose key is gone.
  const kept = readdirSync(join(DATA_DIR, "run", "other-devices")).filter((name) => name !== "token").sort();
  assert.deepEqual(kept, ["authority.crt", "made-for.json", "server.crt", "server.key"]);
  assert.equal(existsSync(join(DATA_DIR, "run", "other-devices", "authority.key")), false);
  // The authority is handed out without a token (it is public); with it, the connection verifies for the address.
  authority = await new Promise<string>((done, failed) => overHttps({ host: lan!, port: PORT, path: "/shellfiend-certificate-authority.crt", rejectUnauthorized: false }, (response) => {
    const chunks: Buffer[] = []; response.on("data", (chunk: Buffer) => chunks.push(chunk)); response.on("end", () => done(Buffer.concat(chunks).toString()));
  }).on("error", failed).end());
  assert.match(authority, /^-----BEGIN CERTIFICATE-----/);
  const page = await ask("other devices", "GET", "/");
  assert.equal(page.status, 200, "verified against the authority, for the address itself");
  assert.match(page.text, /<div id="root">|<title>/);

  // Its own token, host and origin. Neither door takes the other's token.
  const theirs = tokenForOtherDevices();
  assert.notEqual(theirs, tokenOfThisComputer);
  assert.equal((await ask("other devices", "GET", "/api/state", { token: theirs })).status, 200);
  assert.equal((await ask("other devices", "GET", "/api/state", { token: tokenOfThisComputer })).status, 401);
  assert.equal((await ask("this computer", "GET", "/api/state", { token: theirs })).status, 401);
  assert.equal((await ask("other devices", "GET", "/api/state", { token: theirs, host: `127.0.0.1:${PORT}` })).status, 403);
  assert.equal((await ask("other devices", "GET", "/api/state", { token: theirs, origin: `http://${lan}:${PORT}` })).status, 403, "the same address without HTTPS is another origin");
  assert.equal((await ask("other devices", "GET", "/api/state", { token: theirs, origin: `https://${lan}:${PORT}` })).status, 200);

  // It listens on that one address: not on the addresses Docker and the like gave this computer.
  const others = addressesOfThisComputer().filter((address) => !address.includes(":") && address !== lan && !address.startsWith("127."));
  for (const address of others) assert.equal(await refusedToConnect(address), true, `nothing listens on ${address}`);
  assert.equal(await refusedToConnect(lan), false);

  // The link with the token is handed out on request; the state every cockpit reads does not carry either token.
  const brief = (await ask("other devices", "GET", "/api/other-devices", { token: theirs })).body;
  assert.equal(brief.link, `https://${lan}:${PORT}/#token=${theirs}`);
  assert.equal(brief.asked_from, "other devices");
  const state = (await ask("other devices", "GET", "/api/state", { token: theirs })).text;
  assert.ok(!state.includes(theirs) && !state.includes(tokenOfThisComputer), "no token in the state");

  // Another device may close the door, and may not open it.
  const notFromThere = await ask("other devices", "POST", "/api/other-devices", { token: theirs, body: { on: true } });
  assert.deepEqual([notFromThere.status, notFromThere.body.error], [403, "you can open the cockpit to other devices only from the browser of this computer"]);
});

test("forgetting other devices shuts out every one of them at once, and closing the door stops the listening", async (t) => {
  if (!lan) { t.skip("this computer has no address on a local network"); return; }
  const old = tokenForOtherDevices();
  const stream = new WebSocket(`wss://${lan}:${PORT}/api/stream?token=${old}`, { ca: authority, origin: `https://${lan}:${PORT}` });
  await new Promise<void>((opened, failed) => { stream.once("open", () => opened()); stream.once("error", failed); });
  const closed = new Promise<number>((done) => stream.once("close", (code) => done(code)));

  const forgotten = await ask("this computer", "POST", "/api/other-devices/forget", { token: tokenOfThisComputer, body: {} });
  assert.equal(forgotten.status, 200);
  assert.equal(await closed, 1008, "a device that was watching is dropped");
  const now = tokenForOtherDevices();
  assert.notEqual(now, old);
  assert.equal((await ask("other devices", "GET", "/api/state", { token: old })).status, 401);
  assert.equal((await ask("other devices", "GET", "/api/state", { token: now })).status, 200);
  assert.equal((await ask("this computer", "GET", "/api/state", { token: tokenOfThisComputer })).status, 200, "this computer's own session is untouched");

  // Any device may close the door.
  const shut = await ask("other devices", "POST", "/api/other-devices", { token: now, body: { on: false } }).catch((error) => ({ status: 0, body: { error: String(error) }, text: "" }));
  assert.ok(shut.status === 200 || shut.status === 0, "closing the door may cut the connection that asked for it");
  for (const started = Date.now(); !(await refusedToConnect(lan)) && Date.now() - started < 5000;) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await refusedToConnect(lan), true);
  assert.equal(whereTheCockpitIs().for_a_link, `http://127.0.0.1:${PORT}`, "links go back to this computer's address");
  assert.equal((await ask("this computer", "GET", "/api/other-devices", { token: tokenOfThisComputer })).body.wanted, false);
});
