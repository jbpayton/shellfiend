// The login of an MCP server in a browser (OAuth 2.1 with PKCE, as the MCP specification asks for it).
//
// Some MCP servers at an address want no key that the user copies. They want the user to log in on a page of a login
// service and to say there that this program can use the server. The steps:
//
// 1. The server answers 401. It says, or a known address of it says, which login service it uses.
// 2. The Demiurge registers itself at that service as a program (or the user gives an id that the service gave them).
// 3. The user opens the login page in the browser of this computer and says yes. The service sends the browser back
//    to the Demiurge with a code that works one time.
// 4. The Demiurge changes the code for a token. The token is a stored credential like each other key. When it runs
//    out, the Demiurge gets a new one with the second token that came with it.
//
// This file only speaks with the login service. It keeps no record and stores no secret; tools_of_mcp_servers.ts does that.
// It is written directly, with no library.
import { createHash, randomBytes } from "node:crypto";

/** What the Demiurge knows of the login service of one MCP server. No secret is here. */
export interface LoginService {
  /** The address of the MCP server as the login service knows it: a token is made for this address only. */
  resource: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scope?: string;
}

export interface Tokens { access_token: string; refresh_token?: string; seconds?: number }

const SECONDS_FOR_AN_ANSWER = 20;
const isOnThisComputer = (host: string): boolean => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/** An address of a login service must be https. Plain http is for a service on this computer only: a token in plain text on a network is a lost token. */
function safeAddress(address: unknown, what: string): string {
  let url: URL;
  try { url = new URL(String(address)); } catch { throw new Error(`the login service gave no correct address for ${what}`); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isOnThisComputer(url.hostname))) throw new Error(`the address for ${what} (${url.origin}) is not https, so no login is sent there`);
  return url.toString();
}

async function jsonAt(address: string): Promise<Record<string, any> | null> {
  try {
    const response = await fetch(safeAddress(address, "its description"), { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(SECONDS_FOR_AN_ANSWER * 1000), redirect: "error" });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); return null; }
    const value = await response.json();
    return value && typeof value === "object" ? value as Record<string, any> : null;
  } catch { return null; }
}

/** One value of a "WWW-Authenticate: Bearer name="value", …" header. */
const valueIn = (header: string, name: string): string => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|([^\\s,]+))`, "i").exec(header)?.slice(1).find((value) => value !== undefined) ?? "";

/**
 * Find the login service of an MCP server that answered 401. The answer is null when the server names none: such a
 * server wants a key that the user stores, not a login.
 */
export async function findTheLoginService(addressOfTheServer: string, wwwAuthenticate: string): Promise<LoginService | null> {
  const server = new URL(addressOfTheServer), path = server.pathname.replace(/\/+$/, "");
  // What the server says about itself (RFC 9728): the address in its 401, or one of two known addresses.
  const named = valueIn(wwwAuthenticate, "resource_metadata");
  let aboutTheServer: Record<string, any> | null = null;
  for (const address of [named, path ? `${server.origin}/.well-known/oauth-protected-resource${path}` : "", `${server.origin}/.well-known/oauth-protected-resource`]) {
    if (address) aboutTheServer = await jsonAt(address);
    if (aboutTheServer) break;
  }
  // An older server names no login service: then the service is at the address of the server itself.
  const service = new URL(String((Array.isArray(aboutTheServer?.authorization_servers) ? aboutTheServer.authorization_servers[0] : "") || server.origin));
  const below = service.pathname.replace(/\/+$/, "");
  let aboutTheService: Record<string, any> | null = null;
  for (const address of below
    ? [`${service.origin}/.well-known/oauth-authorization-server${below}`, `${service.origin}/.well-known/openid-configuration${below}`, `${service.origin}${below}/.well-known/openid-configuration`]
    : [`${service.origin}/.well-known/oauth-authorization-server`, `${service.origin}/.well-known/openid-configuration`]) {
    aboutTheService = await jsonAt(address);
    if (aboutTheService) break;
  }
  if (!aboutTheServer && !aboutTheService) return null;
  const methods = aboutTheService?.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) throw new Error("the login service of this MCP server does not protect the code of a login (PKCE with S256), so the Demiurge does not log in there");
  const scopes = valueIn(wwwAuthenticate, "scope") || (Array.isArray(aboutTheServer?.scopes_supported) ? aboutTheServer.scopes_supported.join(" ") : "");
  const base = `${service.origin}${below}`;
  return {
    resource: typeof aboutTheServer?.resource === "string" && aboutTheServer.resource ? aboutTheServer.resource : `${server.origin}${server.pathname === "/" ? "" : server.pathname}`,
    authorization_endpoint: safeAddress(aboutTheService?.authorization_endpoint ?? `${base}/authorize`, "the login page"),
    token_endpoint: safeAddress(aboutTheService?.token_endpoint ?? `${base}/token`, "the tokens"),
    ...(aboutTheService?.registration_endpoint || !aboutTheService ? { registration_endpoint: safeAddress(aboutTheService?.registration_endpoint ?? `${base}/register`, "the registration") } : {}),
    ...(scopes ? { scope: scopes } : {}),
  };
}

/** Register the Demiurge at the login service as a program with no secret of its own (RFC 7591). The service gives an id. */
export async function registerAtTheLoginService(service: LoginService, returnAddress: string): Promise<{ client_id: string; client_secret?: string }> {
  if (!service.registration_endpoint) throw new Error(`the login service does not let a program register itself. Make a client for Shellfiend at the service, with the return address ${returnAddress}, and give its client id here`);
  let response: Response;
  try {
    response = await fetch(service.registration_endpoint, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, signal: AbortSignal.timeout(SECONDS_FOR_AN_ANSWER * 1000),
      body: JSON.stringify({ client_name: "Shellfiend", redirect_uris: [returnAddress], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", ...(service.scope ? { scope: service.scope } : {}) }),
    });
  } catch (error) { throw new Error(`the login service did not answer the registration (${String((error as Error).message || error).slice(0, 120)})`); }
  const answer: any = await response.json().catch(() => null);
  if (!response.ok || typeof answer?.client_id !== "string" || !answer.client_id) throw new Error(`the login service refused the registration of Shellfiend (${response.status}${answer?.error_description || answer?.error ? `: ${String(answer.error_description || answer.error).slice(0, 200)}` : ""}). Make a client for Shellfiend at the service, with the return address ${returnAddress}, and give its client id here`);
  return { client_id: answer.client_id, ...(typeof answer.client_secret === "string" && answer.client_secret ? { client_secret: answer.client_secret } : {}) };
}

/** The two values that protect one login: the service gets the hash now, and the value itself only with the code. */
export function protectionOfOneLogin(): { state: string; verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { state: randomBytes(24).toString("hex"), verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** The address of the login page, for the browser of the user. */
export function addressOfTheLoginPage(service: LoginService, clientId: string, returnAddress: string, state: string, challenge: string): string {
  const page = new URL(service.authorization_endpoint);
  for (const [name, value] of Object.entries({ response_type: "code", client_id: clientId, redirect_uri: returnAddress, state, code_challenge: challenge, code_challenge_method: "S256", resource: service.resource, ...(service.scope ? { scope: service.scope } : {}) })) page.searchParams.set(name, value);
  return page.toString();
}

async function askForTokens(service: LoginService, client: { client_id: string; client_secret?: string }, fields: Record<string, string>): Promise<Tokens> {
  let response: Response;
  try {
    response = await fetch(service.token_endpoint, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, signal: AbortSignal.timeout(SECONDS_FOR_AN_ANSWER * 1000), redirect: "error",
      body: new URLSearchParams({ ...fields, client_id: client.client_id, ...(client.client_secret ? { client_secret: client.client_secret } : {}), resource: service.resource }).toString(),
    });
  } catch (error) { throw new Error(`the login service did not answer (${String((error as Error).message || error).slice(0, 120)})`); }
  const answer: any = await response.json().catch(() => null);
  if (!response.ok || typeof answer?.access_token !== "string" || !answer.access_token) throw new Error(`the login service gave no token (${response.status}${answer?.error_description || answer?.error ? `: ${String(answer.error_description || answer.error).slice(0, 200)}` : ""})`);
  if (answer.token_type && String(answer.token_type).toLowerCase() !== "bearer") throw new Error(`the login service gave a token of the type "${String(answer.token_type).slice(0, 40)}", which the Demiurge cannot use`);
  const seconds = Number(answer.expires_in);
  return { access_token: answer.access_token, ...(typeof answer.refresh_token === "string" && answer.refresh_token ? { refresh_token: answer.refresh_token } : {}), ...(Number.isFinite(seconds) && seconds > 0 ? { seconds } : {}) };
}

/** Change the code that came back with the browser for tokens. */
export const tokensForTheCode = (service: LoginService, client: { client_id: string; client_secret?: string }, code: string, verifier: string, returnAddress: string): Promise<Tokens> =>
  askForTokens(service, client, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: returnAddress });

/** Get a new token with the second token, when the first one ran out. */
export const tokensAgain = (service: LoginService, client: { client_id: string; client_secret?: string }, refreshToken: string): Promise<Tokens> =>
  askForTokens(service, client, { grant_type: "refresh_token", refresh_token: refreshToken });
