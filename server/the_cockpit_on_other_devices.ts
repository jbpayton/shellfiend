// The cockpit on the user's other devices: a laptop, a tablet, a phone on the same network.
//
// Off unless the user switches it on. When it is on, the control plane opens a second door:
//   - on this computer's own address on the local network, and only that one, so the networks Docker makes for
//     machines are never listened on;
//   - over HTTPS, because the token would otherwise cross the Wi-Fi in the clear, and because a browser only gives
//     a page the microphone and notifications when the page came over a secure connection;
//   - with its own token, separate from the one this computer's browser holds, that the user can throw away
//     ("forget other devices") without touching the session on this computer.
//
// The certificate is made here with openssl. A small certificate authority signs the server's certificate and its
// private key is deleted straight after, so the authority a user installs on a phone can never sign anything else.
import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { randomBytes, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DATA_DIR } from "./store.ts";

const run = promisify(execFile);
const DIRECTORY = join(DATA_DIR, "run", "other-devices");
const TOKEN_FILE = join(DIRECTORY, "token");
const AUTHORITY_FILE = join(DIRECTORY, "authority.crt"), KEY_FILE = join(DIRECTORY, "server.key"), CERTIFICATE_FILE = join(DIRECTORY, "server.crt");
const MADE_FOR_FILE = join(DIRECTORY, "made-for.json");
const DAYS = 800; // Apple's devices refuse a server certificate that lasts longer than 825 days.

/** Every address this computer answers on, by any interface: its own, and the ones Docker and the like gave it. */
export function addressesOfThisComputer(): string[] {
  return Object.values(networkInterfaces()).flatMap((list) => list ?? []).map((entry) => entry.address);
}

/** The address other devices on the local network use for this computer: the one its traffic to the world leaves from. */
export async function addressOnTheLocalNetwork(): Promise<string | null> {
  const asked = process.env.SHELLFIEND_LAN_ADDRESS;
  if (asked) return addressesOfThisComputer().includes(asked) ? asked : null;
  // Connecting a UDP socket sends nothing; it only makes the system choose the route, and with it the address.
  const chosen = await new Promise<string | null>((done) => {
    const socket = createSocket("udp4");
    socket.once("error", () => { socket.close(); done(null); });
    socket.connect(9, "192.0.2.1", () => { const { address } = socket.address(); socket.close(); done(address); });
  });
  if (!chosen || chosen.startsWith("127.")) return null;
  return chosen;
}

/** The names a browser on another device may use for this computer, besides the address. */
export function namesOfThisComputer(): string[] {
  const name = hostname().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(name)) return [];
  return name.includes(".") ? [name] : [name, `${name}.local`];
}

// ---- the token other devices hold ---------------------------------------------------------------------------------------

export function tokenForOtherDevices(): string {
  mkdirSync(DIRECTORY, { recursive: true, mode: 0o700 });
  if (existsSync(TOKEN_FILE)) { const kept = readFileSync(TOKEN_FILE, "utf8").trim(); if (kept.length >= 32) return kept; }
  const token = randomBytes(24).toString("hex");
  writeFileSync(TOKEN_FILE, token + "\n", { mode: 0o600 });
  return token;
}
/** Throw the token away and make another. Every device that held the old one has to be let in again. */
export function forgetOtherDevices(): string {
  rmSync(TOKEN_FILE, { force: true });
  return tokenForOtherDevices();
}

// ---- the certificate ----------------------------------------------------------------------------------------------------

/** `fingerprint` is the authority's; `shown_by_a_browser` is the server certificate's, the one a browser's warning shows. */
export interface Certificate { key: string; chain: string; authority: string; fingerprint: string; shown_by_a_browser: string; expires: string; made_for: string[] }

function kept(address: string, names: string[]): Certificate | null {
  if (![AUTHORITY_FILE, KEY_FILE, CERTIFICATE_FILE, MADE_FOR_FILE].every(existsSync)) return null;
  try {
    const madeFor: string[] = JSON.parse(readFileSync(MADE_FOR_FILE, "utf8")).made_for;
    if ([address, ...names].some((name) => !madeFor.includes(name))) return null;
    const certificate = readFileSync(CERTIFICATE_FILE, "utf8"), authority = readFileSync(AUTHORITY_FILE, "utf8");
    const read = new X509Certificate(certificate);
    // Made again a month before it runs out, so no device meets an expired one.
    if (new Date(read.validTo).getTime() - Date.now() < 30 * 86400_000) return null;
    return { key: readFileSync(KEY_FILE, "utf8"), chain: certificate + authority, authority, fingerprint: new X509Certificate(authority).fingerprint256, shown_by_a_browser: read.fingerprint256, expires: new Date(read.validTo).toISOString(), made_for: madeFor };
  } catch { return null; }
}

/** The certificate for this address, made now if there is none, if it names another address, or if it is about to run out. */
export async function certificateFor(address: string): Promise<Certificate> {
  const names = namesOfThisComputer();
  const have = kept(address, names);
  if (have) return have;
  mkdirSync(DIRECTORY, { recursive: true, mode: 0o700 });
  const at = (name: string) => join(DIRECTORY, name);
  const openssl = (args: string[]) => run("openssl", args, { cwd: DIRECTORY, timeout: 30_000 });
  const curve = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  try {
    await openssl(["req", "-x509", ...curve, "-keyout", at("authority.key"), "-out", AUTHORITY_FILE, "-days", String(DAYS), "-sha256",
      "-subj", `/O=Shellfiend/CN=Shellfiend on ${hostname().replace(/[^\w .-]/g, "") || "this computer"}`,
      "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0", "-addext", "keyUsage=critical,keyCertSign"]);
    await openssl(["req", "-new", ...curve, "-keyout", KEY_FILE, "-out", at("server.csr"), "-subj", `/O=Shellfiend/CN=${address}`]);
    writeFileSync(at("server.ext"), [
      "basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature", "extendedKeyUsage=serverAuth",
      `subjectAltName=${[`IP:${address}`, ...names.map((name) => `DNS:${name}`)].join(",")}`,
    ].join("\n") + "\n");
    await openssl(["x509", "-req", "-in", at("server.csr"), "-CA", AUTHORITY_FILE, "-CAkey", at("authority.key"), "-CAcreateserial",
      "-out", CERTIFICATE_FILE, "-days", String(DAYS), "-sha256", "-extfile", at("server.ext")]);
  } catch (error) {
    const said = String((error as any)?.stderr || (error as Error).message || error).trim().split("\n").pop();
    throw new Error((error as any)?.code === "ENOENT" ? "The program openssl is not on this computer. The Demiurge must have it to make the certificate." : `openssl could not make the certificate: ${said}`);
  } finally {
    // The authority's key is gone before anything is served: what it signed stays valid, and it can sign nothing more.
    for (const name of ["authority.key", "server.csr", "server.ext", "authority.srl"]) rmSync(at(name), { force: true });
  }
  writeFileSync(MADE_FOR_FILE, JSON.stringify({ made_for: [address, ...names], made_at: new Date().toISOString() }) + "\n");
  const made = kept(address, names);
  if (!made) throw new Error("openssl made the certificate, but the Demiurge could not read it");
  return made;
}

// ---- no workcell may be pointed at the control plane ----------------------------------------------------------------------

const doors = new Set<number>();
/** The API's port. From here on no machine may list this computer on that port as a private destination. */
export function thisPortIsTheControlPlanes(port: number): void { doors.add(port); }

const NAMES_FOR_THE_HOST = ["localhost", "host.docker.internal", "gateway.docker.internal"];
/** Whether host and port, written as given, are a door of the control plane. Used at every request, so it asks no one. */
export function isADoorOfTheControlPlane(host: string, port: number): boolean {
  if (!doors.has(Number(port))) return false;
  const name = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return name.startsWith("127.") || name === "::1" || name === "0.0.0.0" || NAMES_FOR_THE_HOST.includes(name)
    || namesOfThisComputer().includes(name) || name === hostname().toLowerCase() || addressesOfThisComputer().includes(name);
}
/** The same question with the name looked up, for the moment a destination is written into a machine's allow list. */
export async function resolvesToADoorOfTheControlPlane(host: string, port: number): Promise<boolean> {
  if (isADoorOfTheControlPlane(host, port)) return true;
  if (!doors.has(Number(port))) return false;
  try {
    const found = await lookup(host, { all: true });
    const mine = addressesOfThisComputer();
    return found.some((entry) => entry.address.startsWith("127.") || entry.address === "::1" || mine.includes(entry.address));
  } catch { return false; }
}

// ---- where the cockpit is, for anything that writes a link to it ---------------------------------------------------------

const places = { on_this_computer: "", on_the_local_network: "" };
export function theCockpitIsAt(where: Partial<typeof places>): void { Object.assign(places, where); }
/** The address to put in a link the user will open somewhere else: the local network's when that door is open. */
export function whereTheCockpitIs(): { on_this_computer: string; on_the_local_network: string; for_a_link: string } {
  return { ...places, for_a_link: places.on_the_local_network || places.on_this_computer };
}
