// The microphone button, wherever something can be said instead of typed.
import { useEffect, useRef, useState } from "react";
import { call } from "../api.ts";
import { say, toast, useStore } from "../store.ts";
import { Icon } from "../bits.tsx";

/**
 * Push to talk. Hold the button (or press it once to start and again to stop); the recording goes to the control plane,
 * which hands it to the speech-to-text server on this computer, and the text comes back to whoever asked: the signal
 * console compiles it like anything typed, a selected workcell gets it as a message.
 */
export function Talk({ onHeard, label = "Talk", bare, title }: { onHeard: (text: string) => void; label?: string; /** Only the microphone, no word beside it. */ bare?: boolean; title?: string }) {
  const [phase, setPhase] = useState<"idle" | "asking" | "recording" | "sending">("idle");
  const [problem, setProblem] = useState("");
  const recorder = useRef<MediaRecorder | null>(null);
  const startedAt = useRef(0);
  const wanted = useRef(false);
  // An older Demiurge does not say if the server answers: then the button is as before.
  const deaf = useStore((s) => s.snapshot?.settings.speech?.listens) === false && phase === "idle";
  useEffect(() => () => { recorder.current?.stream.getTracks().forEach((track) => track.stop()); }, []);
  // Alone, the button has no room beside it for what went wrong.
  useEffect(() => { if (bare && problem) toast("bad", problem); }, [bare, problem]);

  const start = async () => {
    if (phase !== "idle") return;
    setProblem("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { setProblem("This browser cannot record here. Type the text."); return; }
    wanted.current = true;
    setPhase("asking");
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (error) {
      setPhase("idle");
      const name = (error as DOMException)?.name;
      setProblem(name === "NotAllowedError" ? "The browser does not let this page use the microphone. Type the text." : name === "NotFoundError" ? "The browser found no microphone. Type the text." : `The microphone did not start (${say(error)}).`);
      return;
    }
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
    const made = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    made.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    made.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      recorder.current = null;
      const audio = new Blob(chunks, { type: made.mimeType || "audio/webm" });
      if (Date.now() - startedAt.current < 350 || audio.size < 800) { setPhase("idle"); setProblem("The recording was too short. Hold the button while you speak."); return; }
      setPhase("sending");
      try {
        const { text } = await call<{ text: string }>("POST", "/api/voice/transcribe", undefined, { type: audio.type.split(";")[0], data: audio });
        if (text) onHeard(text); else setProblem("The Demiurge heard no words in the recording.");
      } catch (error) { setProblem(say(error)); }
      setPhase("idle");
    };
    recorder.current = made;
    startedAt.current = Date.now();
    made.start();
    setPhase("recording");
    if (!wanted.current) stop();
  };
  const stop = () => {
    wanted.current = false;
    if (recorder.current && recorder.current.state === "recording") recorder.current.stop();
  };
  // Held: released after more than a moment stops it. A short press leaves it recording until the next press.
  const release = () => { if (phase === "recording" && Date.now() - startedAt.current > 600) stop(); };
  return (
    <>
      <button type="button" className={`button talk talk-${phase} ${bare ? "icon-only" : ""}`} disabled={deaf}
        title={deaf ? "The speech-to-text server does not answer. Set its address in Demiurge settings, in Models and speech." : `${title ? `${title}. ` : ""}Hold the button to talk, or push it one time to start and again to stop`}
        onPointerDown={(e) => { e.preventDefault(); if (phase === "recording") stop(); else void start(); }} onPointerUp={release} onPointerLeave={release}
        onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); if (phase === "recording") stop(); else void start(); } }}>
        <Icon name="mic" size={13} />{bare ? "" : phase === "recording" ? "Listening" : phase === "sending" ? "Hearing it" : phase === "asking" ? "Microphone…" : label}
      </button>
      {problem && !bare && <span className="talk-problem">{problem}</span>}
    </>
  );
}
