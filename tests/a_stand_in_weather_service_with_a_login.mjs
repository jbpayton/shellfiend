// A stand-in for an MCP server that wants a login in a browser: a small weather service with a login service of its
// own (OAuth 2.1 with PKCE, a registration for programs, tokens that run out and are renewed). Its weather is invented.
//
// The tests start it with startTheWeatherService(). To try a login by hand in the cockpit, run it by itself:
//
//   node tests/a_stand_in_weather_service_with_a_login.mjs 8697
//
// and add the address that it prints as an MCP server.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";

const TOOLS = [
  { name: "forecast", description: "Give the weather forecast for a city for the next days. The weather is invented: this is a stand-in service.", inputSchema: { type: "object", properties: { city: { type: "string", description: "the name of the city" }, days: { type: "integer", description: "how many days, 1 to 5" } }, required: ["city"] }, annotations: { readOnlyHint: true } },
  { name: "wind", description: "Give the wind in a city now: its speed and where it comes from. The wind is invented.", inputSchema: { type: "object", properties: { city: { type: "string", description: "the name of the city" } }, required: ["city"] }, annotations: { readOnlyHint: true } },
];
const SKIES = ["clear", "some clouds", "rain", "fog", "a storm", "snow"], FROM = ["north", "east", "south", "west"];
const numberOf = (text) => [...createHash("sha256").update(text.toLowerCase()).digest()];

/**
 * @param {{ port?: number, secondsOfAToken?: number, programsCanRegister?: boolean }} [options]
 */
export async function startTheWeatherService(options = {}) {
  const secondsOfAToken = options.secondsOfAToken ?? 3600, programsCanRegister = options.programsCanRegister ?? true;
  const clients = new Map(), codes = new Map(), tokens = new Map(), tokensToRenew = new Map();
  // What the tests look at.
  const seen = { registrations: 0, logins: 0, renewals: 0, calls: [], refusedTokens: 0 };
  let origin = "";
  const giveTokens = (client) => {
    const access = `weather-${randomBytes(18).toString("hex")}`, again = `renew-${randomBytes(18).toString("hex")}`;
    tokens.set(access, { client, until: Date.now() + secondsOfAToken * 1000 });
    tokensToRenew.set(again, client);
    return { access_token: access, token_type: "Bearer", expires_in: secondsOfAToken, refresh_token: again, scope: "weather.read" };
  };
  const bodyOf = async (request) => { let text = ""; for await (const part of request) text += part; return text; };
  const json = (response, status, value, headers = {}) => { response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers }); response.end(JSON.stringify(value)); };
  const page = (response, status, html) => { response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); response.end(`<!doctype html><meta charset="utf-8"><title>Stand-in weather service</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:520px;margin:48px auto;padding:0 24px">${html}</body>`); };
  const inHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, origin);
    try {
      // ---- what the server and its login service say about themselves ----
      if (request.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource/mcp") return json(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ["weather.read"] });
      if (request.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") return json(response, 200, {
        issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, ...(programsCanRegister ? { registration_endpoint: `${origin}/register` } : {}),
        response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
      });

      // ---- a program registers itself ----
      if (request.method === "POST" && url.pathname === "/register" && programsCanRegister) {
        const asked = JSON.parse(await bodyOf(request) || "{}");
        if (!Array.isArray(asked.redirect_uris) || !asked.redirect_uris.length) return json(response, 400, { error: "invalid_redirect_uri" });
        const id = `program-${randomBytes(8).toString("hex")}`;
        clients.set(id, { name: String(asked.client_name ?? "a program"), redirect_uris: asked.redirect_uris.map(String) });
        seen.registrations++;
        return json(response, 201, { client_id: id, client_name: asked.client_name, redirect_uris: asked.redirect_uris, token_endpoint_auth_method: "none" });
      }

      // ---- the login page: the user says yes or no ----
      if (request.method === "GET" && url.pathname === "/authorize") {
        const q = url.searchParams, client = clients.get(q.get("client_id") ?? "");
        // With an unknown program or return address, the browser is not sent anywhere.
        if (!client) return page(response, 400, "<h1>Unknown program</h1><p>This program is not registered at the stand-in weather service.</p>");
        if (!client.redirect_uris.includes(q.get("redirect_uri") ?? "")) return page(response, 400, "<h1>Incorrect return address</h1><p>The return address is not the one that the program registered.</p>");
        if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) return page(response, 400, "<h1>Incorrect request</h1><p>A login needs response_type=code and a code_challenge with S256.</p>");
        const hidden = ["client_id", "redirect_uri", "state", "code_challenge", "resource"].map((name) => `<input type="hidden" name="${name}" value="${inHtml(q.get(name) ?? "")}">`).join("");
        return page(response, 200, `<h1>Stand-in weather service</h1><p>The program <b>${inHtml(client.name)}</b> wants to read the weather for you.</p><p>This is a stand-in for the login page of a real service. There is no account and no password here.</p>
          <form method="post" action="/authorize/decide">${hidden}<button name="decision" value="permit" style="font:inherit;padding:8px 20px;margin-right:12px">Permit</button><button name="decision" value="refuse" style="font:inherit;padding:8px 20px">Refuse</button></form>`);
      }
      if (request.method === "POST" && url.pathname === "/authorize/decide") {
        const form = new URLSearchParams(await bodyOf(request)), client = clients.get(form.get("client_id") ?? "");
        if (!client || !client.redirect_uris.includes(form.get("redirect_uri") ?? "")) return page(response, 400, "<h1>Incorrect request</h1>");
        const back = new URL(form.get("redirect_uri"));
        if (form.get("state")) back.searchParams.set("state", form.get("state"));
        if (form.get("decision") !== "permit") { back.searchParams.set("error", "access_denied"); back.searchParams.set("error_description", "The user refused."); }
        else {
          const code = `code-${randomBytes(18).toString("hex")}`;
          codes.set(code, { client: form.get("client_id"), redirect_uri: form.get("redirect_uri"), challenge: form.get("code_challenge"), until: Date.now() + 60_000 });
          back.searchParams.set("code", code);
        }
        response.writeHead(302, { Location: back.toString(), "Cache-Control": "no-store" });
        return response.end();
      }

      // ---- a code or a token to renew becomes tokens ----
      if (request.method === "POST" && url.pathname === "/token") {
        const form = new URLSearchParams(await bodyOf(request));
        if (form.get("grant_type") === "authorization_code") {
          const code = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
          if (!code || code.until < Date.now() || code.client !== form.get("client_id") || code.redirect_uri !== form.get("redirect_uri") || code.challenge !== proof) return json(response, 400, { error: "invalid_grant", error_description: "The code is not known, was used before, or its proof is incorrect." });
          seen.logins++;
          return json(response, 200, giveTokens(code.client));
        }
        if (form.get("grant_type") === "refresh_token") {
          const client = tokensToRenew.get(form.get("refresh_token") ?? "");
          // A token to renew works one time.
          tokensToRenew.delete(form.get("refresh_token") ?? "");
          if (!client || client !== form.get("client_id")) return json(response, 400, { error: "invalid_grant", error_description: "The token to renew is not known or was used before." });
          seen.renewals++;
          return json(response, 200, giveTokens(client));
        }
        return json(response, 400, { error: "unsupported_grant_type" });
      }

      // ---- the MCP server: only with a token that is good ----
      if (request.method === "POST" && url.pathname === "/mcp") {
        const given = String(request.headers.authorization ?? "").replace(/^Bearer /i, ""), token = tokens.get(given);
        if (!token || token.until < Date.now()) {
          if (given) seen.refusedTokens++;
          await bodyOf(request);
          return json(response, 401, { error: "invalid_token" }, { "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="weather.read"` });
        }
        const message = JSON.parse(await bodyOf(request) || "{}");
        if (message.id === undefined) { response.writeHead(202); return response.end(); }
        const answer = (result) => json(response, 200, { jsonrpc: "2.0", id: message.id, result });
        if (message.method === "initialize") return answer({ protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stand-in weather service", version: "1" } });
        if (message.method === "tools/list") return answer({ tools: TOOLS });
        if (message.method === "tools/call") {
          const city = String(message.params?.arguments?.city ?? "").trim(), n = numberOf(city);
          seen.calls.push({ tool: message.params?.name, city });
          if (!city) return answer({ isError: true, content: [{ type: "text", text: "Give the name of a city." }] });
          if (message.params?.name === "wind") return answer({ content: [{ type: "text", text: `Wind in ${city} now: ${5 + (n[0] % 60)} km/h from the ${FROM[n[1] % 4]}. (Invented by the stand-in weather service.)` }] });
          if (message.params?.name === "forecast") {
            const days = Math.max(1, Math.min(5, Number(message.params?.arguments?.days) || 3));
            return answer({ content: [{ type: "text", text: `Forecast for ${city} (invented by the stand-in weather service):\n${Array.from({ length: days }, (_, day) => `day ${day + 1}: ${SKIES[n[day + 2] % SKIES.length]}, ${-5 + (n[day + 8] % 35)} °C`).join("\n")}` }] });
          }
          return json(response, 200, { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: `there is no tool "${message.params?.name}"` } });
        }
        return json(response, 200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "the stand-in weather service does not do that" } });
      }
      json(response, 404, { error: "there is nothing here" });
    } catch (error) { json(response, 500, { error: String(error?.message || error) }); }
  });
  await new Promise((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    address: `${origin}/mcp`, origin, seen,
    /** A client that the user made by hand at the service, for a service where programs cannot register. */
    makeAClientByHand: (returnAddress) => { const id = `by-hand-${randomBytes(6).toString("hex")}`; clients.set(id, { name: "Shellfiend (made by hand)", redirect_uris: [returnAddress] }); return id; },
    /** All tokens run out now. The tokens to renew stay good. */
    letTheTokensRunOut: () => { for (const token of tokens.values()) token.until = 0; },
    /** The service forgets each login: tokens and tokens to renew. */
    forgetEachLogin: () => { tokens.clear(); tokensToRenew.clear(); },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const service = await startTheWeatherService({ port: Number(process.argv[2]) || 8697, secondsOfAToken: Number(process.argv[3]) || 3600 });
  console.log(`The stand-in weather service is an MCP server at ${service.address}\nAdd that address in the cockpit, in "MCP servers". It wants a login.`);
}
