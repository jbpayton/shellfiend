// The boundary proxy container: one for the whole install, attached to every machine's private network.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { userInfo } from "node:os";
import { docker, dockerOk } from "./docker.ts";
import { DATA_DIR, emit } from "./store.ts";

export const PROXY_CONTAINER = process.env.SHELLFIEND_PROXY_NAME || "sf-proxy";
export const PROXY_IMAGE = process.env.SHELLFIEND_PROXY_IMAGE || "shellfiend-proxy:dev";
export const PROXY_URL_HOST = `${PROXY_CONTAINER}:8080`;
const CA_CERT = join(DATA_DIR, "ca", "mitmproxy-ca-cert.pem");

export function caCertificate(): string {
  return readFileSync(CA_CERT, "utf8");
}

export async function ensureProxy(): Promise<void> {
  const wanted = (await dockerOk(["image", "inspect", PROXY_IMAGE, "--format", "{{.Id}}"])).trim();
  const seen = await docker(["inspect", PROXY_CONTAINER, "--format", "{{.Image}} {{.State.Running}}"]);
  if (seen.code === 0) {
    const [image, running] = seen.stdout.trim().split(" ");
    if (image === wanted && running === "true" && existsSync(CA_CERT)) return;
    await docker(["rm", "-f", PROXY_CONTAINER]);
  }
  const { uid, gid } = userInfo();
  await dockerOk([
    "run", "-d", "--name", PROXY_CONTAINER, "--restart", "unless-stopped", "--user", `${uid}:${gid}`,
    "--label", "shellfiend=proxy", "-e", "HOME=/tmp", "--add-host", "host.docker.internal:host-gateway",
    // The resolver that the proxy asks. Without the setting it is the resolver that Docker gives each container.
    ...(process.env.SHELLFIEND_PROXY_DNS ? ["--dns", process.env.SHELLFIEND_PROXY_DNS] : []),
    "-v", `${join(DATA_DIR, "ca")}:/ca`, "-v", `${join(DATA_DIR, "run")}:/run/shellfiend`, PROXY_IMAGE,
  ]);
  for (let i = 0; i < 100 && !existsSync(CA_CERT); i++) await new Promise((r) => setTimeout(r, 100));
  if (!existsSync(CA_CERT)) throw new Error("the proxy started but did not write its certificate authority");
  emit("proxy.started", "The proxy started", {}, { image: wanted.slice(7, 19) });
}

export async function attachProxy(networkName: string): Promise<void> {
  const ran = await docker(["network", "connect", networkName, PROXY_CONTAINER]);
  if (ran.code !== 0 && !/already exists/.test(ran.stderr)) throw new Error(`the Demiurge could not connect the proxy to the network ${networkName}: ${ran.stderr.trim()}`);
}

export async function detachProxy(networkName: string): Promise<void> {
  await docker(["network", "disconnect", "-f", networkName, PROXY_CONTAINER]);
}
