// The two speech servers, started by the Demiurge when the user asks for them.
//
// Speech is optional, and the servers are not started with Shellfiend. Without this file the user must start them
// with Docker Compose or by hand. With it, one push in the cockpit does the same: the Demiurge builds the image from
// the folder `speech/`, and starts one container that turns speech into text (Parakeet) and one that speaks (Kokoro).
// Each server gets its model at its first start, about 1 GB for the two, into one folder that stays.
//
// It starts a server only for an address on this computer, on the port of that address, and only when nothing answers
// there. A server at a different address is the user's own, and this file does not touch it.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR, emit } from "./store.ts";
import { docker } from "./docker.ts";

const IMAGE = "shellfiend-speech:dev";
const PREFIX = process.env.SHELLFIEND_NAME_PREFIX || "sf";
const FOLDER = join(dirname(fileURLToPath(import.meta.url)), "..", "speech");
/** Where the models are kept. The same path in a container of the Demiurge and outside it. */
const MODELS = process.env.SHELLFIEND_SPEECH_MODELS || join(DATA_DIR, "speech-models");
export const SIZE_OF_THE_MODELS = "about 1 GB";

export interface StartOfTheSpeechServers { step: "none" | "builds" | "starts" | "ready" | "failed"; says: string }
let state: StartOfTheSpeechServers = { step: "none", says: "" };
export const startOfTheSpeechServers = (): StartOfTheSpeechServers => ({ ...state });

/** The port of an address on this computer. Null for an address that is somewhere else. */
function portOnThisComputer(url: string): number | null {
  try {
    const { hostname, port, protocol } = new URL(url);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(hostname)) return null;
    return Number(port) || (protocol === "https:" ? 443 : 80);
  } catch { return null; }
}

/** Can the Demiurge start a server for these addresses? */
export const theSpeechServersCanStartHere = (listenUrl: string, speakUrl: string): boolean => portOnThisComputer(listenUrl) !== null && portOnThisComputer(speakUrl) !== null;

const answers = (url: string): Promise<boolean> => fetch(new URL("/health", url), { signal: AbortSignal.timeout(2000) }).then((response) => response.ok, () => false);

/**
 * Start each speech server that does not answer. It comes back at once; `startOfTheSpeechServers` says how far it is,
 * and `changed` is called at each step.
 */
export function startTheSpeechServers(listenUrl: string, speakUrl: string, changed: () => void): StartOfTheSpeechServers {
  if (state.step === "builds" || state.step === "starts") return startOfTheSpeechServers();
  const ports = { listen: portOnThisComputer(listenUrl), speak: portOnThisComputer(speakUrl) };
  if (ports.listen === null || ports.speak === null) throw new Error("the addresses of the speech servers in the settings are not on this computer, so Shellfiend does not start servers for them");
  const now = (step: StartOfTheSpeechServers["step"], says: string) => { state = { step, says }; changed(); };
  now("builds", "Docker builds the speech servers. This takes some minutes the first time.");
  void (async () => {
    try {
      if ((await docker(["image", "inspect", IMAGE], { timeout_ms: 20_000 })).code !== 0) {
        const built = await docker(["build", "-t", IMAGE, FOLDER], { timeout_ms: 30 * 60_000, max_bytes: 4 << 20 });
        if (built.code !== 0) throw new Error(`Docker did not build the speech servers: ${(built.stderr || built.stdout).trim().split("\n").slice(-3).join(" ").slice(0, 300)}`);
      }
      mkdirSync(MODELS, { recursive: true });
      const user = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
      const servers = [
        { name: `${PREFIX}-speech-to-text`, url: listenUrl, port: ports.listen!, script: "speech_to_text_server.py", more: [] as string[] },
        { name: `${PREFIX}-text-to-speech`, url: speakUrl, port: ports.speak!, script: "text_to_speech_server.py", more: ["-e", "VOICE=af_heart"] },
      ];
      const started: typeof servers = [];
      for (const server of servers) {
        if (await answers(server.url)) continue;
        await docker(["rm", "-f", server.name], { timeout_ms: 30_000 });
        const ran = await docker(["run", "-d", "--name", server.name, "--network", "host", "--restart", "unless-stopped", "--user", user,
          "-e", `PORT=${server.port}`, ...server.more, "-v", `${MODELS}:/models`, IMAGE, "python", server.script], { timeout_ms: 60_000 });
        if (ran.code !== 0) throw new Error(`Docker did not start ${server.name}: ${(ran.stderr || ran.stdout).trim().slice(0, 300)}`);
        started.push(server);
      }
      now("starts", `The speech servers start. At the first start they get their models (${SIZE_OF_THE_MODELS}).`);
      for (const until = Date.now() + 30 * 60_000; Date.now() < until;) {
        if ((await Promise.all(servers.map((server) => answers(server.url)))).every(Boolean)) {
          emit("setting.changed", `The Demiurge started the speech servers${started.length ? ` (${started.map((server) => server.name).join(", ")})` : ""}`, {}, { speech_servers: started.map((server) => server.name) });
          now("ready", "The speech servers answer.");
          return;
        }
        for (const server of started) {
          const running = await docker(["inspect", "-f", "{{.State.Running}} {{.RestartCount}}", server.name], { timeout_ms: 20_000 });
          const [isRunning, restarts] = running.stdout.trim().split(" ");
          if (running.code !== 0 || (isRunning !== "true" && Number(restarts) === 0) || Number(restarts) > 3) {
            const log = await docker(["logs", "--tail", "5", server.name], { timeout_ms: 20_000 });
            throw new Error(`${server.name} stopped: ${(log.stderr || log.stdout).trim().split("\n").slice(-2).join(" ").slice(0, 300)}`);
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      throw new Error("the speech servers did not answer in 30 minutes");
    } catch (error) {
      now("failed", `The speech servers did not start: ${String((error as Error)?.message || error)}`);
    }
  })();
  return startOfTheSpeechServers();
}
