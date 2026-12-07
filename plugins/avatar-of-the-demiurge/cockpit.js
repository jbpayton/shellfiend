// Avatar of the Demiurge: the cockpit part. A VRM figure in a red laser grid.
//
// What the figure does comes from what happens, and from nothing else:
//   - the Demiurge reads a sentence of the user    -> the figure looks down and types;
//   - an answer of the Demiurge comes              -> the figure looks up and says it, and its mouth moves with the sound;
//   - the user holds the microphone of this plugin -> the figure looks at the user and listens;
//   - nothing of these                             -> the figure stands, breathes and looks at the user.
//
// The 3D library (three.js) and the loader for VRM files are one file in vendor/, made from the packages "three" and
// "@pixiv/three-vrm" (both MIT). The cockpit loads them only when this plugin is on.

const STYLE = `
.avatar-stage { position: relative; height: 300px; flex: none; background: #050002; border-bottom: 1px solid var(--line); overflow: hidden; }
.avatar-stage canvas { display: block; width: 100%; height: 100%; }
.avatar-stage::after { content: ""; position: absolute; inset: 0; pointer-events: none; background: repeating-linear-gradient(to bottom, rgba(0,0,0,0) 0 2px, rgba(0,0,0,.22) 2px 3px); mix-blend-mode: multiply; }
.avatar-state { position: absolute; left: 10px; top: 8px; z-index: 2; font: 600 10.5px var(--mono, monospace); letter-spacing: .14em; text-transform: uppercase; color: #ff3b4a; text-shadow: 0 0 8px rgba(255,40,60,.7); }
.avatar-controls { position: absolute; right: 8px; top: 6px; z-index: 2; display: flex; gap: 4px; }
.avatar-controls button, .avatar-talk button, .avatar-leave { border: 1px solid rgba(255,60,75,.55); background: rgba(10,0,3,.72); color: #ff6a76; font: 600 10.5px var(--mono, monospace); letter-spacing: .1em; text-transform: uppercase; padding: 4px 8px; border-radius: 2px; cursor: pointer; }
.avatar-controls button[aria-pressed="false"] { opacity: .55; }
.avatar-says { position: absolute; left: 0; right: 0; bottom: 0; z-index: 2; padding: 22px 12px 10px; color: #ffe9eb; font-size: 13.5px; line-height: 1.4; background: linear-gradient(to top, rgba(5,0,2,.94) 35%, rgba(5,0,2,0)); max-height: 46%; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.avatar-says:empty { display: none; }
.avatar-says .heard { color: #ff8a93; font-size: 12px; margin-bottom: 4px; }
.avatar-says .waits { margin-top: 6px; color: #ffc46a; font-size: 12px; }
.avatar-problem { position: absolute; inset: 0; z-index: 3; display: flex; align-items: center; justify-content: center; padding: 18px; text-align: center; color: #ff8a93; font-size: 13px; line-height: 1.5; }
.avatar-full { height: calc(100dvh - 24px); border: 1px solid var(--line); }
.avatar-full .avatar-says { padding-bottom: 96px; font-size: 16px; max-height: 50%; }
.avatar-talk { position: absolute; left: 0; right: 0; bottom: 12px; z-index: 4; display: flex; gap: 8px; justify-content: center; align-items: center; padding: 0 12px; padding-bottom: env(safe-area-inset-bottom); }
.avatar-talk input { flex: 1; max-width: 520px; min-width: 0; height: 44px; padding: 0 12px; background: rgba(10,0,3,.8); border: 1px solid rgba(255,60,75,.45); color: #ffe9eb; font-size: 15px; border-radius: 2px; }
.avatar-talk button { height: 44px; min-width: 64px; font-size: 12px; touch-action: none; user-select: none; -webkit-user-select: none; }
.avatar-talk button:disabled { opacity: .35; }
.avatar-speech { position: absolute; left: 0; right: 0; bottom: 68px; z-index: 4; display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; align-items: center; padding: 10px 16px; text-align: center; color: #ffd9dc; font-size: 12.5px; line-height: 1.45; background: rgba(10,0,3,.84); border-top: 1px solid rgba(255,60,75,.35); border-bottom: 1px solid rgba(255,60,75,.35); }
.avatar-speech span { max-width: 560px; }
.avatar-speech button { border: 1px solid rgba(255,60,75,.55); background: rgba(10,0,3,.72); color: #ff6a76; font: 600 10.5px var(--mono, monospace); letter-spacing: .1em; text-transform: uppercase; padding: 6px 10px; border-radius: 2px; cursor: pointer; }
.avatar-talk button.hears { background: #ff2b3d; color: #100; box-shadow: 0 0 24px rgba(255,40,60,.8); }
.avatar-leave { display: none; position: absolute; left: 10px; top: 30px; z-index: 4; }
.avatar-settings { padding: 12px var(--pad, 16px); }
.avatar-stage .avatar-settings { display: flex !important; position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 5; width: min(560px, calc(100% - 32px)); padding: 16px; background: #0a0003; border: 1px solid rgba(255,60,75,.45); }
@media (max-width: 760px) {
  .avatar-full { position: fixed; inset: 0; z-index: 60; height: 100dvh; border: 0; }
  .avatar-full .avatar-leave { display: block; }
  .avatar-settings { display: none; }
}
`;

const STATE_SAYS = { loads: "loads", idle: "ready", listens: "listens", works: "works", speaks: "speaks" };
const kept = (name, otherwise) => { try { return localStorage.getItem(name) ?? otherwise; } catch { return otherwise; } };
const keep = (name, value) => { try { localStorage.setItem(name, value); } catch { /* no place to keep it */ } };

export function mountInDock(element, host) { return start(element, host, false); }
export function mount(element, host) { return start(element, host, true); }

function start(element, host, full) {
  if (!document.getElementById("avatar-of-the-demiurge-style")) {
    const style = document.createElement("style");
    style.id = "avatar-of-the-demiurge-style";
    style.textContent = STYLE;
    document.head.append(style);
  }
  const make = (tag, className, text) => { const made = document.createElement(tag); if (className) made.className = className; if (text !== undefined) made.textContent = text; return made; };
  const stage = make("div", `avatar-stage ${full ? "avatar-full" : ""}`);
  const stateLine = make("div", "avatar-state", STATE_SAYS.loads);
  let panelOnThePage = null;
  const controls = make("div", "avatar-controls");
  const says = make("div", "avatar-says");
  const voiceButton = make("button", "", "voice");
  voiceButton.type = "button";
  controls.append(voiceButton);
  stage.append(stateLine, controls, says);
  element.append(stage);

  // While the page of the plugin shows the figure on the full screen, the figure in the dock stays away: one figure, one voice.
  const mark = document.documentElement.dataset;
  if (full) mark.avatarOnTheFullScreen = "yes";
  const anotherHasTheScreen = () => !full && mark.avatarOnTheFullScreen === "yes";
  let closed = false, state = "loads", speaks = kept("avatar-of-the-demiurge-speaks", "yes") === "yes", settings = { voice: "" };
  const stops = [];
  const setState = (next) => { if (state === next) return; state = next; stateLine.textContent = STATE_SAYS[next]; };
  const showVoice = () => { voiceButton.setAttribute("aria-pressed", String(speaks)); voiceButton.title = speaks ? "The figure says the answers of the Demiurge aloud. Push to stop that." : "The figure is silent. Push to let it say the answers aloud."; };
  showVoice();
  voiceButton.onclick = () => { speaks = !speaks; keep("avatar-of-the-demiurge-speaks", speaks ? "yes" : "no"); showVoice(); if (!speaks) stopSpeaking(); };
  const problem = (text) => { stage.append(make("div", "avatar-problem", text)); stateLine.textContent = ""; };

  // ---- sound: the answer is played here, so that the mouth can follow it ---------------------------------------------------
  // The sound itself comes out of an audio element. A phone lets an element play after one touch, also after the page used
  // the microphone and also with its ring switch on silent; sound made in an AudioContext is lost in those cases. The
  // AudioContext gets the same sound with no way out to the speaker: it is only looked at, for the mouth.
  let audio = null, analyser = null, source = null, player = null, loudness = new Uint8Array(0), spectrum = new Uint8Array(0), mouthWithNoSound = 0, playerIsFree = false, playerSpeaks = false, silence = null, clock = 0;
  const aMomentOfSilence = () => {
    const bytes = new Uint8Array(44 + 800), view = new DataView(bytes.buffer), text = (at, word) => { for (let n = 0; n < word.length; n++) bytes[at + n] = word.charCodeAt(n); };
    text(0, "RIFF"); view.setUint32(4, 36 + 800, true); text(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true); view.setUint32(28, 8000, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true); text(36, "data"); view.setUint32(40, 800, true);
    bytes.fill(128, 44);
    return URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
  };
  /** Call this when the user touches or types: only then does a phone let the page make sound later. */
  const soundOf = () => {
    // A touch that plays a moment of silence makes the element free to play later. It is done again on each touch until it
    // worked one time, and it is not stopped: a play that is stopped at once does not count for the phone.
    if (!player) { player = new Audio(); player.preload = "auto"; player.setAttribute("playsinline", ""); }
    if (!playerIsFree && !playerSpeaks) { player.src = silence ??= aMomentOfSilence(); void player.play().then(() => { playerIsFree = true; }).catch(() => { /* the next touch tries again */ }); }
    try {
      audio ??= new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state !== "running") void audio.resume().catch(() => { /* the mouth then moves by the clock */ });
      if (!analyser) { analyser = audio.createAnalyser(); analyser.fftSize = 1024; analyser.smoothingTimeConstant = 0.5; loudness = new Uint8Array(analyser.fftSize); spectrum = new Uint8Array(analyser.frequencyBinCount); }
    } catch { /* the mouth then moves by the clock */ }
    return audio;
  };
  function stopSpeaking() {
    try { source?.stop(); } catch { /* it ended already */ }
    source = null; mouthWithNoSound = 0;
    clearTimeout(clock);
    if (player && playerSpeaks) { player.onplaying = player.onended = player.onerror = null; player.pause(); playerSpeaks = false; }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    if (state === "speaks") setState(theDemiurgeWorks() ? "works" : "idle");
  }
  /** Say a text. The server that speaks gives the sound. With no such server the browser speaks, and the mouth moves by the clock. */
  async function say(text) {
    stopSpeaking();
    if (!speaks || !text.trim() || closed || anotherHasTheScreen()) return;
    // A long answer is not read out in full: the first sentences are, and the text is on the screen.
    const short = text.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).slice(0, 4).join(" ").slice(0, 600);
    const end = () => { clearTimeout(clock); try { source?.stop(); } catch { /* it ended already */ } source = null; mouthWithNoSound = 0; playerSpeaks = false; if (state === "speaks") setState(theDemiurgeWorks() ? "works" : "idle"); };
    // With no sound to look at, the mouth moves for as long as the text needs, and then the figure is ready again.
    const byTheClock = () => { const time = Math.min(40_000, 1500 + short.length * 70); mouthWithNoSound = performance.now() + time; clearTimeout(clock); clock = setTimeout(end, time); };
    const theBrowserSpeaks = () => {
      if (!("speechSynthesis" in window) || closed) return;
      const sentence = new SpeechSynthesisUtterance(short);
      sentence.onend = sentence.onerror = end;
      byTheClock();
      setState("speaks");
      window.speechSynthesis.speak(sentence);
    };
    if (!host.speech.canSpeak()) { theBrowserSpeaks(); return; }
    let sound;
    try { sound = await host.speech.speak(short, settings.voice || undefined); } catch { theBrowserSpeaks(); return; }
    if (closed || !speaks) return;
    soundOf();
    // The same sound for the AudioContext: for the mouth, and to play it there when the element does not play.
    let decoded = null;
    try { if (audio && audio.state !== "running") await Promise.race([audio.resume(), new Promise((go) => setTimeout(go, 400))]); if (audio?.state === "running") decoded = await audio.decodeAudioData(await sound.arrayBuffer()); } catch { /* the mouth moves by the clock */ }
    if (closed || !speaks) return;
    const startInTheContext = (heard) => {
      const made = audio.createBufferSource();
      made.buffer = decoded;
      made.connect(analyser);
      if (heard) { made.connect(audio.destination); made.onended = () => { if (source === made) end(); }; }
      source = made;
      made.start();
    };
    setState("speaks");
    try {
      player.onended = end;
      player.onplaying = () => { if (decoded) startInTheContext(false); else byTheClock(); };
      if (player.src && player.src !== silence) URL.revokeObjectURL(player.src);
      player.src = URL.createObjectURL(sound);
      playerSpeaks = true;
      // A phone at times neither plays nor refuses. The page does not wait for it without end.
      await Promise.race([player.play(), new Promise((_, refuse) => setTimeout(() => refuse({ name: "it did not start" }), 3000))]);
    } catch (error) {
      player.pause(); playerSpeaks = false; player.onplaying = player.onended = null;
      if (decoded) { startInTheContext(true); return; }
      end();
      host.toast("bad", `The browser did not play the sound of the answer (${error?.name || error}). Touch the page and ask again.`);
    }
  }
  /** How open the mouth is and which shape it has, from the sound that plays now: 0 to 1 for each of "aa", "ih", "ou". */
  function mouthNow(time) {
    if (source && analyser) {
      analyser.getByteTimeDomainData(loudness);
      let sum = 0;
      for (const value of loudness) sum += (value - 128) * (value - 128);
      const open = Math.min(1, Math.sqrt(sum / loudness.length) / 30);
      analyser.getByteFrequencyData(spectrum);
      // Where the weight of the sound is: low for "o" and "u", high for "i" and "e".
      let weight = 0, all = 0;
      for (let n = 2; n < 140; n++) { weight += spectrum[n] * n; all += spectrum[n]; }
      const centre = all ? weight / all : 40, bright = Math.max(0, Math.min(1, (centre - 28) / 34));
      return { aa: open * (1 - Math.abs(bright - 0.5) * 1.2), ih: open * bright * 0.8, ou: open * (1 - bright) * 0.8 };
    }
    if (mouthWithNoSound) {
      if (performance.now() > mouthWithNoSound) return { aa: 0, ih: 0, ou: 0 };
      const open = Math.max(0, Math.sin(time * 13) * 0.5 + Math.sin(time * 7.3) * 0.35 + 0.25);
      return { aa: open * 0.7, ih: Math.max(0, Math.sin(time * 5.1)) * open * 0.4, ou: Math.max(0, Math.sin(time * 3.7 + 2)) * open * 0.4 };
    }
    return { aa: 0, ih: 0, ou: 0 };
  }

  // ---- the conversation with the Demiurge ------------------------------------------------------------------------------
  const theDemiurgeWorks = () => host.demiurge.conversation().some((entry) => entry.status === "compiling");
  // What was answered before this plugin started is not said again.
  const said = new Set(host.demiurge.conversation().filter((entry) => entry.status !== "compiling").map((entry) => entry.id));
  const ended = new Set(host.demiurge.conversation().filter((entry) => entry.status === "applied" || entry.status === "dismissed").map((entry) => entry.id));
  function showTheLast(entry) {
    says.textContent = "";
    if (!entry) return;
    if (full) says.append(make("div", "heard", entry.heard));
    if (entry.status === "compiling") return;
    says.append(make("div", "", entry.error || entry.reply || (entry.proposals ? "" : "The Demiurge gave no answer.")));
    if (entry.status === "proposed" && entry.proposals) says.append(make("div", "waits", `It proposes ${entry.proposals === 1 ? "one change" : `${entry.proposals} changes`} and waits for you. Say “yes” to apply, or “no”.`));
    if (entry.status === "applied") says.append(make("div", "waits", entry.report || (entry.not_done ? "A part of it was not done. Look at the dock." : "Done.")));
    if (entry.status === "dismissed") says.append(make("div", "waits", "Nothing is changed."));
  }
  function conversationChanged() {
    if (closed) return;
    const all = host.demiurge.conversation(), last = all[all.length - 1];
    if (full || (last && last.status === "compiling")) showTheLast(last); else says.textContent = "";
    if (last && last.status !== "compiling" && !said.has(last.id)) {
      for (const entry of all) if (entry.status !== "compiling") said.add(entry.id);
      void say(last.error ? "Something went wrong." : last.reply);
    }
    // A proposal that the user answered with yes or no: the figure says how it ended, one time.
    // It can be the turn before the last: "yeah, go ahead" is a turn of its own.
    for (const entry of all) {
      if ((entry.status !== "applied" && entry.status !== "dismissed") || ended.has(entry.id)) continue;
      ended.add(entry.id);
      void say(entry.status === "dismissed" ? "Nothing is changed." : entry.report || (entry.not_done ? "A part of it was not done." : "Done."));
    }
    if (state === "listens" || state === "speaks" || state === "loads") return;
    setState(theDemiurgeWorks() ? "works" : "idle");
  }
  stops.push(host.watch(conversationChanged));

  // ---- for the full screen: a microphone and a line to type in, so that a phone needs nothing more ----------------------
  if (full) {
    const leave = make("button", "avatar-leave", "cockpit");
    leave.type = "button";
    leave.onclick = () => host.go("map");
    const talk = make("div", "avatar-talk"), line = make("input"), hold = make("button", "", "talk");
    line.placeholder = "Talk to the Demiurge";
    line.enterKeyHint = "send";
    line.onkeydown = (event) => { if (event.key === "Enter" && line.value.trim()) { soundOf(); void host.demiurge.say(line.value.trim(), "typed"); line.value = ""; line.blur(); } };
    hold.type = "button";
    hold.title = "Hold the button to talk, or push it one time to start and again to stop";
    let recorder = null, startedAt = 0, wanted = false;
    // Safari on a phone has one setting for all sound of the page. While the microphone is in use the sound goes the way of a
    // telephone call, and it can stay quiet for some time after. The page says which use it has now.
    const soundIsFor = (use) => { try { if (navigator.audioSession) navigator.audioSession.type = use; } catch { /* the browser decides */ } };
    // The browser asks the user for the microphone when this page opens, not at the first push of the button: the question
    // then does not come in the middle of the first sentence. The microphone is let go at once.
    if (navigator.mediaDevices?.getUserMedia) void navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => { /* the push of the button tells the user */ }).finally(() => { if (!recorder) soundIsFor("playback"); });
    const stopRecording = () => { wanted = false; if (recorder?.state === "recording") recorder.stop(); };
    const startRecording = async () => {
      soundOf();
      stopSpeaking();
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { host.toast("bad", "This browser cannot record here. Type the text."); return; }
      wanted = true;
      let stream;
      soundIsFor("play-and-record");
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch { soundIsFor("playback"); host.toast("bad", "The browser does not let this page use the microphone. Type the text."); return; }
      const type = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find((one) => MediaRecorder.isTypeSupported(one)) ?? "";
      const made = new MediaRecorder(stream, type ? { mimeType: type } : undefined), chunks = [];
      made.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      made.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        soundIsFor("playback");
        recorder = null;
        hold.classList.remove("hears"); hold.textContent = "talk";
        const recording = new Blob(chunks, { type: made.mimeType || "audio/webm" });
        if (Date.now() - startedAt < 350 || recording.size < 800) { setState(theDemiurgeWorks() ? "works" : "idle"); host.toast("note", "The recording was too short. Hold the button while you speak."); return; }
        setState("works");
        try {
          const heard = await host.speech.transcribe(recording);
          if (heard) void host.demiurge.say(heard, "voice"); else { host.toast("note", "The Demiurge heard no words in the recording."); setState("idle"); }
        } catch (error) { host.toast("bad", String(error?.message || error)); setState("idle"); }
      };
      recorder = made; startedAt = Date.now();
      made.start();
      hold.classList.add("hears"); hold.textContent = "listens";
      setState("listens");
      if (!wanted) stopRecording();
    };
    hold.onpointerdown = (event) => { event.preventDefault(); if (recorder?.state === "recording") stopRecording(); else void startRecording(); };
    hold.onpointerup = hold.onpointerleave = () => { if (recorder?.state === "recording" && Date.now() - startedAt > 600) stopRecording(); };
    hold.oncontextmenu = (event) => event.preventDefault();
    talk.append(line, hold);
    // Speech needs two servers. When one does not answer, the page says so in plain words, and the Demiurge can start them.
    const speech = make("div", "avatar-speech"), speechSays = make("span"), speechStart = make("button", "", "Start the speech servers");
    speechStart.type = "button";
    speechStart.onclick = () => { speechStart.disabled = true; host.speech.start().catch((error) => host.toast("bad", String(error?.message || error))).finally(() => { speechStart.disabled = false; }); };
    speech.append(speechSays, speechStart);
    const showSpeech = () => {
      const now = host.speech.state ? host.speech.state() : null;
      hold.disabled = !!now && now.listens === false;
      hold.title = hold.disabled ? "No speech server answers, so the Demiurge cannot hear you. Type the text." : "Hold the button to talk, or push it one time to start and again to stop";
      const step = now?.start?.step ?? "none";
      if (!now || (now.listens && now.speaks)) { speech.hidden = true; return; }
      speech.hidden = false;
      const missing = !now.listens && !now.speaks ? "No speech server answers. The Demiurge cannot hear you, and it speaks with the voice of the browser."
        : !now.listens ? "The server that turns speech into text does not answer, so the Demiurge cannot hear you."
        : "The server that speaks does not answer, so the Demiurge speaks with the voice of the browser.";
      const working = step === "builds" || step === "starts";
      speechStart.hidden = working || !now.can_start;
      speechStart.textContent = step === "failed" ? "Try again" : "Start the speech servers";
      speechSays.textContent = working ? now.start.says
        : step === "failed" ? now.start.says
        : now.can_start ? `${missing} Shellfiend can start the servers for you: Docker builds them, and they get their models (${now.size_of_the_models || "about 1 GB"}) one time.`
        : `${missing} Their addresses are in "Demiurge settings".`;
    };
    showSpeech();
    stops.push(host.watch(showSpeech));
    stage.append(leave, speech, talk);
    stops.push(() => { wanted = false; try { recorder?.stop(); } catch { /* it stopped already */ } });
    panelOnThePage = settingsPanel(host, make, (changed) => { settings = changed; });
    element.append(panelOnThePage);
  }

  // ---- the figure and its room -----------------------------------------------------------------------------------------
  void (async () => {
    let lib, file;
    try {
      settings = await host.get("settings");
      if (!settings.file_is_there) {
        // On the page of the plugin, the field for the file comes to the middle of the stage: there the user looks.
        if (panelOnThePage) { panelOnThePage.prepend(make("div", "", "No figure is set. Give the path of a .vrm file on the computer that runs Shellfiend.")); stage.append(panelOnThePage); stateLine.textContent = ""; }
        else problem("No figure is set. Push Avatar in the list on the left, and give the path of a .vrm file there.");
        return;
      }
      [lib, file] = await Promise.all([host.module("vendor/three_with_vrm.js"), host.file("+avatar")]);
    } catch (error) { problem(`The figure did not load: ${String(error?.message || error)}`); return; }
    if (closed) return;
    const { THREE, GLTFLoader, VRMLoaderPlugin, VRMUtils } = lib;
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "low-power" }); }
    catch { problem("This browser cannot draw in 3D here (no WebGL)."); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    stage.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050002);
    scene.fog = new THREE.Fog(0x050002, 5, 26);
    const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 60);

    // The room: a floor and a roof of red lines that run to the user, a red glow at the end of it, and beams.
    const lines = (y, strength) => {
      const material = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uTime: { value: 0 }, uStrength: { value: strength } },
        vertexShader: "varying vec3 vAt; void main() { vec4 at = modelMatrix * vec4(position, 1.0); vAt = at.xyz; gl_Position = projectionMatrix * viewMatrix * at; }",
        fragmentShader: `varying vec3 vAt; uniform float uTime; uniform float uStrength;
          float grid(vec2 at, float size) { vec2 cell = at / size; vec2 near = abs(fract(cell - 0.5) - 0.5) / fwidth(cell); return 1.0 - min(min(near.x, near.y), 1.0); }
          void main() {
            vec2 at = vAt.xz; at.y += uTime * 0.55;
            float fine = grid(at, 0.5), wide = grid(at, 2.5);
            float far = exp(-length(vAt.xz - vec2(0.0, 1.5)) * 0.11);
            float pulse = 0.75 + 0.25 * sin(uTime * 1.3 - length(vAt.xz) * 0.9);
            vec3 colour = vec3(1.0, 0.06, 0.11) * (fine * 0.55 + wide * 1.25) * pulse + vec3(0.09, 0.0, 0.015);
            gl_FragColor = vec4(colour * far * uStrength, far);
          }`,
      });
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(70, 70), material);
      plane.rotation.x = -Math.PI / 2; plane.position.y = y;
      scene.add(plane);
      return material;
    };
    const floor = lines(0, 1.5), roof = lines(4.6, 0.6);
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(40, 9), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false,
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: "varying vec2 vUv; void main() { float band = exp(-pow((vUv.y - 0.36) * 6.5, 2.0)); float side = exp(-pow((vUv.x - 0.5) * 2.6, 2.0)); gl_FragColor = vec4(vec3(1.0, 0.05, 0.1) * band * side * 0.85, band * side); }",
    }));
    glow.position.set(0, 2.2, -19);
    scene.add(glow);
    const beams = [];
    for (let n = 0; n < 14; n++) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 4.6, 5), new THREE.MeshBasicMaterial({ color: 0xff1a2e, transparent: true, opacity: 0.5 }));
      beam.position.set((n % 2 ? 1 : -1) * (2.2 + Math.floor(n / 2) * 0.35), 2.3, -1.5 - Math.floor(n / 2) * 2.4);
      scene.add(beam); beams.push(beam);
    }
    // The desk of light at which the figure works.
    const desk = new THREE.Group();
    const top = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.36, 24, 6), new THREE.MeshBasicMaterial({ color: 0xff2a3c, wireframe: true, transparent: true, opacity: 0.55 }));
    top.rotation.x = -Math.PI / 2 + 0.22;
    const edge = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 0.4), new THREE.MeshBasicMaterial({ color: 0xff1a2e, transparent: true, opacity: 0.1, side: THREE.DoubleSide }));
    edge.rotation.x = top.rotation.x;
    desk.add(top, edge);
    desk.position.set(0, 0.98, 0.36);
    scene.add(desk);

    scene.add(new THREE.AmbientLight(0xffd8dc, 0.75));
    const front = new THREE.DirectionalLight(0xfff0f0, 1.35); front.position.set(0.5, 1.9, 2.2); scene.add(front);
    const rimLeft = new THREE.DirectionalLight(0xff1028, 2.6); rimLeft.position.set(-2.2, 1.8, -1.6); scene.add(rimLeft);
    const rimRight = new THREE.DirectionalLight(0xff1028, 2.1); rimRight.position.set(2.2, 1.2, -1.8); scene.add(rimRight);
    const fromTheDesk = new THREE.PointLight(0xff2a3c, 0.9, 1.6); fromTheDesk.position.set(0, 1.02, 0.34); scene.add(fromTheDesk);

    let vrm;
    const address = URL.createObjectURL(file);
    try {
      const loader = new GLTFLoader();
      loader.register((parser) => new VRMLoaderPlugin(parser));
      const loaded = await loader.loadAsync(address);
      vrm = loaded.userData.vrm;
      if (!vrm) throw new Error("the file is not a VRM model");
      VRMUtils.rotateVRM0(vrm);
      vrm.scene.traverse((part) => { part.frustumCulled = false; });
      scene.add(vrm.scene);
    } catch (error) { problem(`The file of the avatar could not be read: ${String(error?.message || error)}`); renderer.dispose(); return; }
    finally { URL.revokeObjectURL(address); }
    if (closed) { renderer.dispose(); return; }

    // A model in the older format (VRM 0) looks the other way, so a turn about the x and z axes has the other sign.
    const flip = vrm.meta?.metaVersion === "0" ? -1 : 1;
    const turn = (node, x, y, z) => node.rotation.set(flip * x, y, flip * z);
    const bone = (name) => vrm.humanoid.getNormalizedBoneNode(name);
    const head = bone("head"), neck = bone("neck"), chest = bone("upperChest") ?? bone("chest"), spine = bone("spine");
    const arms = { leftUpper: bone("leftUpperArm"), rightUpper: bone("rightUpperArm"), leftLower: bone("leftLowerArm"), rightLower: bone("rightLowerArm"), leftHand: bone("leftHand"), rightHand: bone("rightHand") };
    const fingers = ["Thumb", "Index", "Middle", "Ring", "Little"].flatMap((finger) => ["Proximal", "Intermediate"].flatMap((part) => ["left", "right"].map((side) => ({ side, finger, part, node: bone(`${side}${finger}${part}`) })))).filter((one) => one.node);
    // The elbow bends first, and then the forearm turns about its own length, so that the palms are down at the desk.
    for (const lower of [arms.leftLower, arms.rightLower]) if (lower) lower.rotation.order = "YXZ";
    // The eyes follow this point: the camera, or the desk.
    const looksAt = new THREE.Object3D();
    scene.add(looksAt);
    if (vrm.lookAt) vrm.lookAt.target = looksAt;
    const eyeHeight = (head ? head.getWorldPosition(new THREE.Vector3()).y : 1.4) + 0.06;
    const frame = () => {
      const width = stage.clientWidth || 300, height = stage.clientHeight || 300;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      // A tall screen shows more of the figure, a wide panel shows the head and the desk.
      const tall = height / width;
      camera.fov = tall > 1.3 ? 30 : 26;
      camera.position.set(0, eyeHeight - 0.1, tall > 1.3 ? 2.45 : 1.75);
      camera.lookAt(0, eyeHeight - (tall > 1.3 ? 0.3 : 0.2), 0);
      camera.updateProjectionMatrix();
    };
    frame();
    const watcher = new ResizeObserver(frame);
    watcher.observe(stage);

    // How much of each pose is there now, 0 to 1. The poses move to their targets, so nothing jumps.
    const much = { works: 0, speaks: 0, listens: 0 };
    const express = (name, value) => { try { vrm.expressionManager?.setValue(name, value); } catch { /* the model has no such face */ } };
    const clock = new THREE.Clock();
    let nextBlink = 2, blink = 0, mouth = { aa: 0, ih: 0, ou: 0 }, running = true;
    const draw = () => {
      if (closed || !running) return;
      requestAnimationFrame(draw);
      stage.style.display = anotherHasTheScreen() ? "none" : "";
      if (document.hidden || !stage.isConnected || stage.clientWidth === 0) { clock.getDelta(); return; }
      const passed = Math.min(clock.getDelta(), 0.1), time = clock.elapsedTime, toward = (now, target, rate) => now + (target - now) * Math.min(1, passed * rate);
      much.works = toward(much.works, state === "works" ? 1 : 0, 4);
      much.speaks = toward(much.speaks, state === "speaks" ? 1 : 0, 5);
      much.listens = toward(much.listens, state === "listens" ? 1 : 0, 5);
      const works = much.works, breath = Math.sin(time * 1.5);
      // Body: it breathes; at work it leans to the desk.
      if (spine) turn(spine, 0.02 * breath + 0.1 * works, 0.025 * Math.sin(time * 0.4), 0);
      if (chest) turn(chest, 0.018 * breath + 0.07 * works, 0, 0);
      // Head: down at the desk at work, with a look to the side now and then; up to the user when it speaks or listens.
      const reads = Math.sin(time * 0.9) * 0.1 * works, nod = Math.sin(time * 5.2) * 0.022 * much.speaks;
      if (neck) turn(neck, 0.2 * works + nod * 0.5, reads * 0.5, 0);
      if (head) turn(head, 0.24 * works + nod - 0.05 * much.listens + 0.012 * Math.sin(time * 0.7), reads + 0.03 * Math.sin(time * 0.31) * (1 - works), 0.1 * much.listens + 0.012 * Math.sin(time * 0.53));
      looksAt.position.set(camera.position.x * (1 - works) + reads * 1.4, camera.position.y * (1 - works) + 0.95 * works, camera.position.z * (1 - works) + 0.45 * works);
      // Arms: down at the sides, or to the desk with hands that type.
      for (const side of ["left", "right"]) {
        const sign = side === "left" ? 1 : -1, tap = Math.sin(time * (side === "left" ? 11.3 : 9.7) + (side === "left" ? 0 : 1.7));
        const upper = arms[`${side}Upper`], lower = arms[`${side}Lower`], hand = arms[`${side}Hand`];
        if (upper) turn(upper, -0.42 * works, 0.1 * sign * works, sign * (-1.27 + 0.1 * works + 0.012 * breath));
        if (lower) turn(lower, 1.3 * works, sign * (-0.12 - 1.66 * works + 0.03 * tap * works), 0);
        if (hand) turn(hand, 0.05 * tap * works, sign * -0.2 * works, sign * (-0.08 - 0.26 * works + 0.07 * tap * works));
      }
      for (const one of fingers) {
        const sign = one.side === "left" ? 1 : -1, n = ["Thumb", "Index", "Middle", "Ring", "Little"].indexOf(one.finger);
        const tap = Math.max(0, Math.sin(time * (8 + n * 1.9) + n * 2.1 + (one.side === "left" ? 0 : 1.3)));
        const curl = one.finger === "Thumb" ? 0.12 : 0.16 + works * (0.3 + 0.38 * tap);
        if (one.finger === "Thumb") turn(one.node, 0, sign * -curl, 0); else turn(one.node, 0, 0, sign * -curl);
      }
      // Face: it blinks; the mouth follows the sound.
      nextBlink -= passed;
      if (nextBlink < 0) { blink = 1; nextBlink = 2 + Math.random() * 4; }
      blink = Math.max(0, blink - passed * 7);
      express("blink", Math.sin(Math.min(1, blink) * Math.PI));
      const wanted = state === "speaks" ? mouthNow(time) : { aa: 0, ih: 0, ou: 0 };
      for (const shape of ["aa", "ih", "ou"]) { mouth[shape] = toward(mouth[shape], wanted[shape], 22); express(shape, Math.min(1, mouth[shape])); }
      express("happy", 0.22 * much.speaks + 0.12 * much.listens);
      vrm.update(passed);
      // The room.
      floor.uniforms.uTime.value = roof.uniforms.uTime.value = time;
      top.material.opacity = 0.32 + 0.3 * works + 0.06 * Math.sin(time * 9) * works;
      fromTheDesk.intensity = 0.5 + 0.9 * works;
      beams.forEach((beam, n) => { beam.material.opacity = 0.28 + 0.26 * Math.sin(time * 1.1 + n * 0.9); });
      renderer.render(scene, camera);
    };
    stops.push(() => { running = false; watcher.disconnect(); renderer.dispose(); VRMUtils.deepDispose(vrm.scene); renderer.domElement.remove(); });
    setState(theDemiurgeWorks() ? "works" : "idle");
    conversationChanged();
    // For the tests of the cockpit: the state can be set from outside.
    stage.__avatar = { setState, say };
    draw();
  })();

  return () => { closed = true; if (full) delete mark.avatarOnTheFullScreen; stopSpeaking(); for (const stop of stops) { try { stop(); } catch { /* it is gone */ } } try { void audio?.close(); } catch { /* no sound was made */ } stage.remove(); };
}

/** On the page of the plugin: which file is the avatar. */
function settingsPanel(host, make, onChange) {
  const panel = make("div", "avatar-settings stack");
  const row = make("div", "row"), field = make("input", "input mono grow"), save = make("button", "button small", "Use this file"), note = make("div", "dim");
  field.placeholder = "~/my-avatar.vrm";
  field.spellcheck = false;
  const show = (settings) => { field.value = settings.avatar_file ?? ""; note.textContent = settings.file_is_there ? `The figure is the file ${settings.file_in_use}. The Demiurge reads the file from this computer; it does not copy it.` : `There is no file at ${settings.file_in_use}.`; };
  void host.get("settings").then(show).catch(() => {});
  save.type = "button";
  save.onclick = async () => {
    try { const settings = await host.post("settings", { avatar_file: field.value }); show(settings); onChange(settings); host.toast("ok", "The file is set. Open this page again to see the figure."); }
    catch (error) { host.toast("bad", String(error?.message || error)); }
  };
  row.append(field, save);
  panel.append(make("div", "eyebrow", "The file of the avatar (.vrm)"), row, note);
  return panel;
}
