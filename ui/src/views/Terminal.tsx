// A real shell in the workcell, as the workcell's own Unix user, over the control plane's WebSocket.
import { useEffect, useRef, useState } from "react";
import { Terminal as Xterm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { socketUrl } from "../api.ts";
import { Button } from "../bits.tsx";
import { useStore } from "../store.ts";

/** The terminal's colours, read from the theme on the page. */
function coloursOfTheTheme() {
  const style = getComputedStyle(document.documentElement);
  const colour = (name: string) => style.getPropertyValue(name).trim();
  return {
    background: colour("--ground"), foreground: colour("--text"), cursor: colour("--accent"), selectionBackground: colour("--line-2"),
    blue: colour("--run"), green: colour("--done"), red: colour("--bad"), yellow: colour("--wait"), magenta: colour("--model"), brightBlack: colour("--faint"),
  };
}

export function Terminal({ cellId, user, available }: { cellId: string; user: string; available: boolean }) {
  const holder = useRef<HTMLDivElement>(null);
  const [link, setLink] = useState<"connecting" | "open" | "closed">("connecting");
  const [why, setWhy] = useState("");
  const [attempt, setAttempt] = useState(0);
  const theme = useStore((s) => s.theme);
  const terminal = useRef<Xterm | null>(null);
  // A change of theme recolours the terminal that is open; it does not start the shell again.
  useEffect(() => { if (terminal.current) terminal.current.options.theme = coloursOfTheTheme(); }, [theme]);

  useEffect(() => {
    if (!holder.current || !available) return;
    const term = new Xterm({
      fontFamily: '"IBM Plex Mono", ui-monospace, monospace', fontSize: 13, lineHeight: 1.25, cursorBlink: true, scrollback: 5000, theme: coloursOfTheTheme(),
    });
    terminal.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(holder.current);
    setLink("connecting");
    const socket = new WebSocket(socketUrl(`/api/cells/${cellId}/terminal`));
    socket.binaryType = "arraybuffer";
    const sendSize = () => { try { fit.fit(); } catch { return; } if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ resize: [term.cols, term.rows] })); };
    socket.onopen = () => { setLink("open"); sendSize(); term.focus(); };
    socket.onmessage = (message) => { term.write(typeof message.data === "string" ? message.data : new Uint8Array(message.data as ArrayBuffer)); };
    socket.onclose = (event) => { setLink("closed"); setWhy(event.reason || (event.code === 1006 ? "the connection stopped" : `closed (${event.code})`)); };
    const typing = term.onData((data) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ input: data })); });
    const watcher = new ResizeObserver(() => sendSize());
    watcher.observe(holder.current);
    return () => { watcher.disconnect(); typing.dispose(); socket.close(); term.dispose(); terminal.current = null; };
  }, [cellId, available, attempt]);

  return (
    <div className="terminal">
      <div className="terminal-bar">
        <span className={`link link-${link === "open" ? "live" : link === "closed" ? "down" : "connecting"}`}><i />{link === "open" ? "connected" : link === "connecting" ? "connecting" : why}</span>
        <span className="mono dim">{user}</span>
        <span className="grow" />
        <span className="dim">You type as the user of the workcell. The boundary of the workcell, not yours, applies to what you run.</span>
        {link === "closed" && available && <Button small icon="refresh" onClick={() => setAttempt(attempt + 1)}>Reconnect</Button>}
      </div>
      {available ? <div className="terminal-screen" ref={holder} /> : <div className="empty"><div className="empty-title">No shell to open</div><div className="empty-body">The machine of this workcell is not running.</div></div>}
    </div>
  );
}
