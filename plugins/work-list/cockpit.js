// The work list: the part for the cockpit. Plain JavaScript, loaded by the cockpit while it runs. No build.
//
// The cockpit calls mount(element, host). `host` gives: get(path) and post(path, body) for the paths of this plugin,
// go(...parts) to open a page of the cockpit, toast(kind, text), and onChange(f), which calls f when something
// occurred in the Demiurge. mount returns a function that the cockpit calls when the page closes.

const element = (tag, attributes = {}, ...children) => {
  const made = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "class") made.className = value;
    else if (name.startsWith("on")) made.addEventListener(name.slice(2), value);
    else if (value !== false && value !== null && value !== undefined) made.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) made.append(child);
  return made;
};
const button = (text, onclick, kind = "plain", title = "") => element("button", { type: "button", class: `button button-${kind} small`, onclick, title }, text);

// The board: one column for each state, side by side. An item that came into a state since the last look shows it for a moment.
const BOARD_STYLE = `
.work-board { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(190px, 1fr); gap: 12px; overflow-x: auto; align-items: start; }
.work-board .panel { margin: 0; min-width: 0; }
.work-board .run-line { flex-wrap: wrap; }
.work-board .run-line > span:last-child { flex-basis: 100%; }
.work-moved { animation: work-moved 2.4s ease-out; }
@keyframes work-moved { from { box-shadow: 0 0 0 2px currentColor; transform: translateY(-6px); opacity: 0.4; } to { box-shadow: 0 0 0 0 transparent; transform: none; opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .work-moved { animation: none; } }
.work-column { min-height: 120px; }
.work-column.work-over { outline: 2px dashed currentColor; outline-offset: -4px; }
.work-cards { display: flex; flex-direction: column; gap: 8px; padding: 10px; }
.work-card { display: flex; flex-direction: column; gap: 6px; width: 100%; text-align: left; padding: 9px 10px; border: 1px solid var(--line, rgba(128,128,128,.35)); border-radius: 6px; background: var(--raised, rgba(128,128,128,.08)); color: inherit; font: inherit; cursor: grab; }
.work-card:hover, .work-card.on { border-color: currentColor; }
.work-card.work-dragged { opacity: 0.4; }
.work-card-text { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.work-card-foot { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 0.85em; opacity: 0.75; }
.work-card-holder { font-weight: 600; opacity: 1; }`;
const kept = (name, value) => { try { if (value === undefined) return localStorage.getItem(name); localStorage.setItem(name, value); } catch { /* no storage: the page works with no memory */ } return null; };

export function mount(root, host) {
  let data = null, chosen = null, open = null, editing = false, failed = "";
  let asBoard = kept("work-list-view") !== "list";
  // On the board: the agent whose items show (empty: all), and the item that is in the hand.
  let holderShown = "", dragged = null;
  // The state of each item at the last look, to show which items moved.
  const seen = new Map();
  const act = async (work, done) => {
    try { await work(); if (done) host.toast("ok", done); await load(); } catch (error) { host.toast("bad", String(error.message || error)); }
  };
  async function load() {
    try { data = await host.get("lists"); failed = ""; } catch (error) { failed = String(error.message || error); }
    if (!editing) draw();
  }

  function settingsPanel() {
    const states = data.settings.states.map((state) => ({ ...state }));
    let guidance = data.settings.guidance, line = data.settings.line, lineForAHelper = data.settings.line_for_a_helper;
    const rows = element("div", { class: "stack" });
    const drawRows = () => {
      rows.replaceChildren(...states.map((state, n) => element("div", { class: "row" },
        element("input", { class: "input", style: "max-width:180px", value: state.name, "aria-label": `Name of state ${n + 1}`, oninput: (event) => { state.name = event.target.value; } }),
        element("input", { class: "input", style: "flex:1", value: state.says ?? "", placeholder: n === 0 ? "A new item starts here." : n === states.length - 1 ? "The last state means done." : "Optional: what an agent is told when it brings an item here", "aria-label": `What state ${n + 1} says to an agent`, oninput: (event) => { state.says = event.target.value; } }),
        n > 0 && n < states.length - 1 && button("Up", () => { [states[n - 1], states[n]] = [states[n], states[n - 1]]; drawRows(); }, "ghost"),
        states.length > 2 && button("Remove", () => { states.splice(n, 1); drawRows(); }, "ghost"))));
    };
    drawRows();
    return element("section", { class: "panel" },
      element("header", { class: "panel-head" }, element("h3", {}, "States and guidance"), element("div", { class: "panel-aside" })),
      element("div", { class: "pad stack" },
        element("div", { class: "note" }, "An item starts in the first state. The last state means that the item is done. The list refuses no move: the text below is guidance for the agents. An item in a state that you remove goes back to the first state. An empty text field gets the text that the plugin came with."),
        rows,
        element("div", { class: "row" }, button("Add a state", () => { states.splice(states.length - 1, 0, { name: "new state" }); drawRows(); })),
        element("label", { class: "dim" }, "The one line that an agent gets at its start"),
        element("textarea", { class: "input", rows: "2", "aria-label": "The line for an agent at its start", oninput: (event) => { line = event.target.value; } }, line),
        element("label", { class: "dim" }, "The one line that a helper gets at its start"),
        element("textarea", { class: "input", rows: "2", "aria-label": "The line for a helper at its start", oninput: (event) => { lineForAHelper = event.target.value; } }, lineForAHelper),
        element("label", { class: "dim" }, "Guidance. An agent gets this text when it asks: sf call work.help"),
        element("textarea", { class: "input", rows: "12", "aria-label": "Guidance for the agents", oninput: (event) => { guidance = event.target.value; } }, guidance),
        element("div", { class: "row" },
          button("Save", () => { editing = false; void act(() => host.post("settings", { states, guidance, line, line_for_a_helper: lineForAHelper }), "The states and the guidance are saved"); }, "primary"),
          button("Cancel", () => { editing = false; draw(); }, "ghost"))));
  }

  function itemRow(list, item) {
    const states = data.settings.states.map((state) => state.name);
    const isOpen = open === item.n;
    const others = states.filter((state) => state !== item.state);
    const key = `${list.owner}:${item.n}`, moved = seen.has(key) && seen.get(key) !== item.state;
    seen.set(key, item.state);
    return element("div", { class: `run ${isOpen ? "good" : ""} ${moved ? "work-moved" : ""}` },
      element("button", { type: "button", class: "run-line", style: "display:flex;gap:14px;align-items:baseline;text-align:left", onclick: () => { open = isOpen ? null : item.n; draw(); } },
        element("span", { class: "mono dim", style: "min-width:28px" }, String(item.n)),
        element("span", { style: "flex:1" }, item.text, item.waits_for.length ? element("span", { class: "dim" }, ` · waits for ${item.waits_for.join(", ")}`) : null),
        element("span", { class: "dim" }, item.holder_name ? `${item.holder_name}${["finished", "failed", "killed", "gone"].includes(item.holder_state) ? ` (${item.holder_state === "gone" ? "removed" : item.holder_state === "killed" ? "stopped" : item.holder_state})` : ""}` : "")),
      isOpen && details(list, item));
  }

  function details(list, item) {
    const others = data.settings.states.map((state) => state.name).filter((state) => state !== item.state);
    return element("div", { class: "pad stack" },
        item.notes.length ? element("div", { class: "stack" }, item.notes.map((note) => element("div", {}, element("b", {}, `${note.by_name}: `), note.text))) : null,
        element("div", { class: "dim" }, item.history.map((entry) => `${entry.from ? `"${entry.from}" to ` : "added in "}"${entry.to}" by ${entry.by_name}`).join(" · "), item.came_back ? ` · came back ${item.came_back === 1 ? "one time" : `${item.came_back} times`}` : ""),
        item.back_wanted ? element("div", { class: "row" },
          element("span", {}, `A fault was found. ${item.back_wanted.agent} did the work and is no longer there, and it was not brought back: ${item.back_wanted.reason}.`),
          button(`Bring ${item.back_wanted.agent} back`, () => void act(() => host.post("back", { owner: list.owner, item: item.n }), `${item.back_wanted.agent} comes back for item ${item.n}`), "primary", "A new helper starts with what this agent knew then, and gets the notes of the item as its task")) : null,
        element("div", { class: "row" }, element("span", { class: "dim" }, "Move to:"), others.map((state) => button(state, () => void act(() => host.post("move", { owner: list.owner, item: item.n, to: state }), `Item ${item.n} is in "${state}"`)))));
  }

  const holderOf = (item) => (item.holder_name ? `${item.holder_name}${["finished", "failed", "killed", "gone"].includes(item.holder_state) ? ` (${item.holder_state === "gone" ? "removed" : item.holder_state === "killed" ? "stopped" : item.holder_state})` : ""}` : "");

  // A card of the board. It can be moved to a different column with the mouse; a click shows the item below the board.
  function card(list, item) {
    const key = `${list.owner}:${item.n}`, moved = seen.has(key) && seen.get(key) !== item.state;
    seen.set(key, item.state);
    return element("button", { type: "button", class: `work-card ${open === item.n ? "on" : ""} ${moved ? "work-moved" : ""}`, draggable: "true", title: "Move this card to a different column to change its state. Click it to see its notes.",
      onclick: () => { open = open === item.n ? null : item.n; draw(); },
      ondragstart: (event) => { dragged = { owner: list.owner, n: item.n, state: item.state }; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", String(item.n)); event.currentTarget.classList.add("work-dragged"); },
      ondragend: (event) => { dragged = null; event.currentTarget.classList.remove("work-dragged"); } },
      element("span", { class: "work-card-text" }, element("span", { class: "mono dim" }, `${item.n} `), item.text),
      element("span", { class: "work-card-foot" },
        item.holder_name ? element("span", { class: "work-card-holder" }, holderOf(item)) : element("span", {}, "nobody has it"),
        item.waits_for.length ? element("span", {}, `waits for ${item.waits_for.join(", ")}`) : null,
        item.notes.length ? element("span", {}, item.notes.length === 1 ? "1 note" : `${item.notes.length} notes`) : null,
        item.came_back ? element("span", {}, item.came_back === 1 ? "came back one time" : `came back ${item.came_back} times`) : null));
  }

  function column(list, state, items) {
    const all = list.items.filter((item) => item.state === state.name).length;
    return element("section", { class: "panel work-column",
      ondragover: (event) => { if (dragged && dragged.state !== state.name) { event.preventDefault(); event.currentTarget.classList.add("work-over"); } },
      ondragleave: (event) => event.currentTarget.classList.remove("work-over"),
      ondrop: (event) => {
        event.preventDefault(); event.currentTarget.classList.remove("work-over");
        const moved = dragged; dragged = null;
        if (moved && moved.state !== state.name) void act(() => host.post("move", { owner: moved.owner, item: moved.n, to: state.name }), `Item ${moved.n} is in "${state.name}"`);
      } },
      element("header", { class: "panel-head" }, element("h3", {}, state.name), element("div", { class: "panel-aside" }, items.length === all ? String(all) : `${items.length} of ${all}`)),
      element("div", { class: "work-cards" }, items.length ? items.map((item) => card(list, item)) : element("div", { class: "dim" }, "No item.")));
  }

  function draw() {
    if (!data) { root.replaceChildren(element("div", { class: "view" }, element("div", { class: "panel" }, element("div", { class: "empty" }, element("div", { class: "empty-title" }, failed || "The work lists load."))))); return; }
    const withList = data.lists.filter((list) => list.items.length);
    const list = data.lists.find((one) => one.owner === chosen) ?? withList[0] ?? null;
    if (list) chosen = list.owner;
    const states = data.settings.states;
    const addBox = element("textarea", { class: "input", rows: "2", placeholder: "Work to add. A new line starts a new item.", "aria-label": "Work to add" });
    const target = element("select", { class: "input", "aria-label": "Workcell of the new item" }, data.workcells.map((cell) => element("option", { value: cell.id, selected: cell.id === chosen }, cell.name)));
    root.replaceChildren(element("div", { class: "view" },
      element("div", { class: "view-head" }, element("h1", {}, "Work list"),
        element("div", { class: "row" },
          button(asBoard ? "Show as a list" : "Show as a board", () => { asBoard = !asBoard; kept("work-list-view", asBoard ? "board" : "list"); draw(); }),
          button("States and guidance", () => { editing = true; draw(); }), button("Read again", () => void load(), "ghost"))),
      element("style", {}, BOARD_STYLE),
      editing ? settingsPanel() : null,
      withList.length > 1 ? element("div", { class: "tabs" }, withList.map((one) => element("button", { type: "button", class: one.owner === chosen ? "on" : "", onclick: () => { chosen = one.owner; open = null; draw(); } }, one.owner_name, element("span", { class: "count" }, ` ${one.items.filter((item) => item.state !== states.at(-1).name).length} not done`)))) : null,
      !list
        ? element("section", { class: "panel" }, element("div", { class: "empty" }, element("div", { class: "empty-title" }, "No work list has an item"),
          element("div", { class: "empty-body" }, "An agent adds items with the command sf call work.add. You can add an item for a workcell below. An agent asks for the list and for the guidance when it needs them: nothing of the list is put in its conversation.")))
        : asBoard ? board(list, states)
        : element("div", { class: "stack" }, states.map((state) => {
          const items = list.items.filter((item) => item.state === state.name);
          return element("section", { class: "panel" },
            element("header", { class: "panel-head" }, element("h3", {}, state.name), element("div", { class: "panel-aside" }, String(items.length))),
            items.length ? items.map((item) => itemRow(list, item)) : element("div", { class: "pad dim" }, "No item."));
        })),
      list && list.dropped.length ? element("section", { class: "panel" },
        element("header", { class: "panel-head" }, element("h3", {}, "Taken away"), element("div", { class: "panel-aside" }, String(list.dropped.length))),
        list.dropped.map((item) => element("div", { class: "pad dim" }, `${item.n} ${item.text} · ${item.by_name}${item.why ? `: ${item.why}` : ""}`))) : null,
      data.workcells.length ? element("section", { class: "panel" },
        element("header", { class: "panel-head" }, element("h3", {}, "Add work"), element("div", { class: "panel-aside" })),
        element("div", { class: "pad stack" }, list ? element("div", { class: "row" }, element("a", { href: `#/workcell/${list.owner}` }, `Open the workcell ${list.owner_name}`)) : null,
          element("div", { class: "row" }, target, addBox, button("Add", () => void act(() => host.post("add", { owner: target.value, text: addBox.value }), "Added"), "primary")))) : null));
  }

  function board(list, states) {
    const holders = [...new Set(list.items.map((item) => item.holder_name).filter(Boolean))].sort();
    if (holderShown && !holders.includes(holderShown)) holderShown = "";
    const shown = list.items.filter((item) => !holderShown || item.holder_name === holderShown);
    const openItem = list.items.find((item) => item.n === open);
    return element("div", { class: "stack" },
      holders.length > 1 ? element("div", { class: "row" }, element("label", { class: "dim", for: "work-holder-shown" }, "Show the items of"),
        element("select", { class: "input", id: "work-holder-shown", style: "max-width:260px", onchange: (event) => { holderShown = event.target.value; draw(); } },
          element("option", { value: "", selected: !holderShown }, "all agents"), holders.map((name) => element("option", { value: name, selected: name === holderShown }, name)))) : null,
      element("div", { class: "work-board" }, states.map((state) => column(list, state, shown.filter((item) => item.state === state.name)))),
      openItem ? element("section", { class: "panel" },
        element("header", { class: "panel-head" }, element("h3", {}, `Item ${openItem.n}`), element("div", { class: "panel-aside" }, `${openItem.state}${openItem.holder_name ? ` · ${holderOf(openItem)}` : ""}`)),
        element("div", { class: "pad" }, openItem.text), details(list, openItem)) : null);
  }

  // While a card is in the hand, the board is not drawn again: the card would be lost.
  const stopListening = host.onChange(() => { if (!editing && open === null && !dragged) void load(); });
  void load();
  return () => stopListening();
}
