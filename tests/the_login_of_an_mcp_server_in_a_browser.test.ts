// An MCP server that wants a login in a browser (OAuth), against a stand-in: a small weather service with a login
// service of its own, on this computer. No machine and no workcell is made here, and the test is the browser: it gets
// the login page, pushes "Permit" and brings the address that the service sends it to back to the Demiurge.
// What is tested: the server stays in the list until the user logs in, the token is a stored credential and is in no
// record, a login works one time, a token that ran out is renewed with nobody asked, and a login that the service
// forgot is asked for again.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { setMcpServer, removeMcpServer, readTheToolsAgain, mcpServers, mcpServersForTheCockpit, startTheLoginOfAnMcpServer, theLoginOfAnMcpServerCameBack } = await import("../server/tools_of_mcp_servers.ts");
const { credentials } = await import("../server/registry.ts");
const { capability } = await import("../server/broker.ts");
const { eventsFor } = await import("../server/store.ts");
// @ts-ignore The stand-in is plain JavaScript, so that it also runs by itself.
const { startTheWeatherService } = await import("./a_stand_in_weather_service_with_a_login.mjs");
type Cell = import("../server/types.ts").Cell;

const RETURN = "http://127.0.0.1:8666/api/mcp-login-return";
const IDS = ["weather", "weather-by-hand"];
let service: Awaited<ReturnType<typeof startTheWeatherService>>;

const record = (id: string) => mcpServers().find((server) => server.id === id)!;
const use = (name: string, args: Record<string, unknown>) => capability(name)!.handle({} as Cell, args) as Promise<string>;
/** What the user does in the browser: open the login page, push a button. The answer is what the service sends the browser back with. */
async function inTheBrowser(addressOfTheLoginPage: string, decision: "permit" | "refuse"): Promise<URLSearchParams> {
  const page = await fetch(addressOfTheLoginPage);
  assert.equal(page.status, 200, await page.clone().text());
  const html = await page.text();
  assert.match(html, /The program <b>Shellfiend/);
  const form = new URLSearchParams([...html.matchAll(/name="(\w+)" value="([^"]*)"/g)].map((found) => [found[1], found[2].replace(/&#(\d+);/g, (_all, code) => String.fromCharCode(Number(code)))]));
  form.set("decision", decision);
  const sent = await fetch(`${service.origin}/authorize/decide`, { method: "POST", body: form, redirect: "manual" });
  assert.equal(sent.status, 302);
  const back = new URL(sent.headers.get("location")!);
  assert.equal(`${back.origin}${back.pathname}`, RETURN, "the service sends the browser back to the Demiurge on this computer");
  return back.searchParams;
}

before(async () => {
  for (const id of IDS) removeMcpServer(id);
  service = await startTheWeatherService();
});
after(async () => {
  for (const id of IDS) removeMcpServer(id);
  await service.close();
});

test("a server that wants a login stays in the list with no tools, and after the login in a browser its tools wait at the gate, with the token in a stored credential and in no record", async () => {
  const added = await setMcpServer({ id: "weather", url: service.address });
  assert.equal(added.login?.wanted, true);
  assert.match(String(added.fault), /wants a login/);
  assert.deepEqual(added.tools, []);
  assert.equal(added.key_credential, undefined);
  assert.equal(capability("mcp.weather.forecast"), undefined, "no agent has a tool of a server that nobody logged in to");

  const login = await startTheLoginOfAnMcpServer("weather", RETURN);
  assert.equal(login.host, new URL(service.origin).host);
  const page = new URL(login.address);
  assert.equal(page.searchParams.get("code_challenge_method"), "S256");
  assert.equal(page.searchParams.get("resource"), service.address, "the token is asked for this server and no other");
  assert.equal(page.searchParams.get("redirect_uri"), RETURN);
  assert.equal(service.seen.registrations, 1);

  const came = await theLoginOfAnMcpServerCameBack(await inTheBrowser(login.address, "permit"));
  assert.equal(came.done, true, came.says);
  const after = record("weather");
  assert.equal(after.login?.wanted, false);
  assert.equal(after.fault, "");
  assert.deepEqual(after.tools.map((tool) => [tool.name, tool.gate]), [["forecast", "approval"], ["wind", "approval"]]);
  const key = credentials.get(after.key_credential!)!, again = credentials.get(after.login!.again_credential!)!;
  assert.match(key.secret, /^weather-/);
  assert.deepEqual(key.hosts, ["127.0.0.1"]);
  const shown = JSON.stringify([mcpServersForTheCockpit(), credentials.public(), eventsFor({ type_prefix: "mcp.", limit: 20 })]);
  assert.ok(!shown.includes(key.secret) && !shown.includes(again.secret), "no token is in a record, in the state for the cockpit or in an event");

  assert.match(await use("mcp.weather.forecast", { city: "Carcosa", days: 2 }), /Forecast for Carcosa[\s\S]*day 2:/);
  assert.deepEqual(service.seen.calls, [{ tool: "forecast", city: "Carcosa" }]);
  // A second login makes no second registration: the id of the program is kept.
  await startTheLoginOfAnMcpServer("weather", RETURN);
  assert.equal(service.seen.registrations, 1);
});

test("the address that the browser comes back with works one time, and an address that the Demiurge did not make does nothing", async () => {
  const unknown = await theLoginOfAnMcpServerCameBack(new URLSearchParams({ state: "f".repeat(48), code: "code-from-nowhere" }));
  assert.equal(unknown.done, false);
  assert.match(unknown.says, /not known/);
  const loginsBefore = service.seen.logins;

  const refused = await theLoginOfAnMcpServerCameBack(await inTheBrowser((await startTheLoginOfAnMcpServer("weather", RETURN)).address, "refuse"));
  assert.equal(refused.done, false);
  assert.match(refused.says, /did not permit it: The user refused/);

  const login = await startTheLoginOfAnMcpServer("weather", RETURN), back = await inTheBrowser(login.address, "permit");
  // A code that goes with the state of a different login: the state is not known, so the code is never sent to the service.
  assert.equal((await theLoginOfAnMcpServerCameBack(new URLSearchParams({ state: "0".repeat(48), code: back.get("code")! }))).done, false);
  assert.equal((await theLoginOfAnMcpServerCameBack(back)).done, true);
  const second = await theLoginOfAnMcpServerCameBack(back);
  assert.equal(second.done, false, "the same address a second time");
  assert.match(second.says, /used before/);
  assert.equal(service.seen.logins, loginsBefore + 1);

  // A newer login of the same server ends the older one that waits.
  const older = await startTheLoginOfAnMcpServer("weather", RETURN);
  await startTheLoginOfAnMcpServer("weather", RETURN);
  assert.equal((await theLoginOfAnMcpServerCameBack(await inTheBrowser(older.address, "permit"))).done, false);
});

test("a token that ran out is renewed with nobody asked, and when the service forgot the login the server wants a login again", async () => {
  const before = credentials.get(record("weather").key_credential!)!.secret, renewals = service.seen.renewals;
  service.letTheTokensRunOut();
  assert.match(await use("mcp.weather.wind", { city: "Leng" }), /Wind in Leng now/);
  assert.equal(service.seen.renewals, renewals + 1);
  const renewed = credentials.get(record("weather").key_credential!)!.secret;
  assert.notEqual(renewed, before);
  assert.equal(record("weather").login?.wanted, false);

  // Two calls at the same time with a token that ran out: one request for a new token, because a token to renew works one time.
  service.letTheTokensRunOut();
  await Promise.all([use("mcp.weather.wind", { city: "Leng" }), use("mcp.weather.wind", { city: "Kadath" })]);
  assert.equal(service.seen.renewals, renewals + 2);

  service.forgetEachLogin();
  await assert.rejects(use("mcp.weather.wind", { city: "Leng" }), /wants a login in a browser/);
  assert.equal(record("weather").login?.wanted, true);
  assert.match(String(record("weather").fault), /wants a login/);
  assert.ok(eventsFor({ type_prefix: "mcp.login_ended", limit: 5 }).length > 0);
  assert.equal(record("weather").tools.length, 2, "the tools and their gates stay as the user accepted them");

  const came = await theLoginOfAnMcpServerCameBack(await inTheBrowser((await startTheLoginOfAnMcpServer("weather", RETURN)).address, "permit"));
  assert.equal(came.done, true, came.says);
  assert.match(await use("mcp.weather.wind", { city: "Leng" }), /Wind in Leng now/);
});

test("at a service where a program cannot register itself, the user gives a client id, and when the server is removed its tokens are removed", async () => {
  const strict = await startTheWeatherService({ programsCanRegister: false });
  try {
    assert.equal((await setMcpServer({ id: "weather-by-hand", url: strict.address })).login?.wanted, true);
    await assert.rejects(startTheLoginOfAnMcpServer("weather-by-hand", RETURN), new RegExp(`does not let a program register itself[\\s\\S]*${RETURN.replace(/[.]/g, "\\.")}`));
    const login = await startTheLoginOfAnMcpServer("weather-by-hand", RETURN, strict.makeAClientByHand(RETURN));
    const page = await fetch(login.address), html = await page.text();
    assert.match(html, /Shellfiend \(made by hand\)/);
    const form = new URLSearchParams([...html.matchAll(/name="(\w+)" value="([^"]*)"/g)].map((found) => [found[1], found[2].replace(/&#(\d+);/g, (_all, code) => String.fromCharCode(Number(code)))]));
    form.set("decision", "permit");
    const back = new URL((await fetch(`${strict.origin}/authorize/decide`, { method: "POST", body: form, redirect: "manual" })).headers.get("location")!);
    assert.equal((await theLoginOfAnMcpServerCameBack(back.searchParams)).done, true);
    assert.equal(record("weather-by-hand").tools.length, 2);
    const names = [record("weather-by-hand").key_credential!, record("weather-by-hand").login!.again_credential!];
    assert.ok(names.every((name) => credentials.get(name)));
    removeMcpServer("weather-by-hand");
    assert.ok(names.every((name) => !credentials.get(name)), "the tokens of a server that is removed are removed");
  } finally { await strict.close(); }
});
