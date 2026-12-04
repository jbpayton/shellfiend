// The user's own terminal into a workcell: an interactive login shell as the workcell's Unix user, over a WebSocket.
// It is the user typing, not the agent, but it runs inside the same boundary: same user, same proxy, same gates.
import Docker from "dockerode";
import type { WebSocket } from "ws";
import { emit } from "./store.ts";
import { machines } from "./registry.ts";
import { workFolderOf } from "./machines.ts";
import type { Cell } from "./types.ts";

const dockerApi = new Docker();

export async function attachTerminal(socket: WebSocket, cell: Cell): Promise<void> {
  const machine = machines.get(cell.machine_id);
  if (!machine || machine.state !== "running") { socket.close(1011, "the machine is not running"); return; }
  // The client sends its window size the moment the socket opens, before the shell exists; keep what arrives early.
  const early: Array<[data: Buffer, isBinary: boolean]> = [];
  const keep = (data: unknown, isBinary: boolean) => { early.push([data as Buffer, isBinary]); };
  socket.on("message", keep);
  const exec = await dockerApi.getContainer(machine.container).exec({
    Cmd: ["bash", "-l"], User: cell.unix_user, Tty: true, AttachStdin: true, AttachStdout: true, AttachStderr: true,
    Env: ["TERM=xterm-256color", "LANG=C.UTF-8"], WorkingDir: workFolderOf(cell),
  });
  const stream = await exec.start({ hijack: true, stdin: true, Tty: true });
  emit("terminal.opened", `The user opened a terminal in ${cell.name}`, { machine_id: cell.machine_id, cell_id: cell.id });
  stream.on("data", (chunk: Buffer) => { if (socket.readyState === socket.OPEN) socket.send(chunk); });
  stream.on("end", () => socket.close(1000, "the shell stopped"));
  stream.on("error", () => socket.close(1011, "the shell stream failed"));
  const take = (data: Buffer, isBinary: boolean) => {
    if (isBinary) { stream.write(data); return; }
    // Text frames are JSON: {"input": "..."} for keystrokes, {"resize": [columns, rows]} when the window changes.
    try {
      const message = JSON.parse(data.toString());
      if (typeof message.input === "string") stream.write(message.input);
      if (Array.isArray(message.resize)) void exec.resize({ w: Math.max(20, Number(message.resize[0]) || 80), h: Math.max(5, Number(message.resize[1]) || 24) }).catch(() => {});
    } catch { /* not ours */ }
  };
  socket.off("message", keep);
  for (const [data, isBinary] of early) take(data, isBinary);
  socket.on("message", (data, isBinary) => take(data as Buffer, isBinary));
  socket.on("close", () => {
    // Closing the stream hangs up the terminal, which ends the shell and what it started in the foreground.
    try { stream.write("\x03\x04"); stream.end(); (stream as unknown as { destroy(): void }).destroy(); } catch { /* already gone */ }
  });
}
