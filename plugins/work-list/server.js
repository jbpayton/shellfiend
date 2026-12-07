// The work list: the server part of the plugin.
//
// One list for one workcell: the agent that owns the files and its helpers use the same list. An item has a number,
// a text, a state, the agent that has it, the items that it waits for, notes, and the record of each move. The states
// are a setting. The first state is where a new item starts, and the last state means that the item is done.
//
// The list refuses no move. How to use it is guidance in text, which the user can change: an agent gets one short
// line at its start, the full guidance when it asks (`sf call work.help`), and one sentence when an item comes into a
// state that has one. Nothing of the list itself is put into the conversation of an agent. Two short messages go to an
// agent that must know of an item: to the agent that gets an item from a different agent, and to the agent that owns
// the workcell when a helper that cannot start a reviewer brings an item into a state that has a sentence.

const DEFAULT_SETTINGS = {
  states: [
    { name: "open" },
    { name: "in work" },
    { name: "to verify", says: "It is not done until an agent that did not do the work verified it. If you can start a helper, you are responsible to start a new one as the reviewer and to give it the number of the item: a new helper has no knowledge of the work, so it sees only what is there. If you cannot start one, the agent that started you does this." },
    { name: "done", says: "Done means that an agent that did not do the work verified it. If you did this work and no other agent examined it, move the item to \"to verify\"." },
  ],
  line: "Work list: your workcell has a list of its work that stays when your conversation gets shorter, and your helpers and the user see it. `sf call work.help` says how to use it. For a small task you do not need it.",
  line_for_a_helper: "Work list: this workcell has a list of its work. The agent that started you and the user see it. Your task is usually one item of it: find it with `sf call work.list`, take it before you start (`sf call work.take item=<n>`), and move it when you complete it (`sf call work.move item=<n>`). `sf call work.help` says more.",
  guidance: `How to use the work list

- Put the parts of a large task on the list, one item for each part. A small task does not need the list.
- Take an item before you start it. Move it when its state changes. Take away (work.drop) an item that is not needed.
- Work is not done until it is verified. This is true for code and for a document. Do not start work that builds on an item that is not verified.
- When you start a helper for an item, write the number of the item in its task, or give it the item: sf call work.give item=<n> to=<its name>.
- When you complete an item, move it to the state for work that must be verified. You are responsible that it gets to a reviewer. The reviewer is an agent that did not do the work. The best reviewer is a new helper, because it does not have your conversation: it sees only what is there. Give it the number of the item. If you cannot start a helper, the agent that started you is told and does this.
- Do not keep the review for the end of the task. Get each item verified when it is complete: a fault that is found late is in all the work that was built on it.
- The reviewer makes sure for itself that the work is right, writes a note on the item that says what it checked, and moves the item to the last state. If the work is not right, it writes what is wrong and moves the item back. The finding then goes to the agent that did the work. If that agent is no longer there, the answer says how to bring it back with what it knew: sf call work.back item=<n>.
- Code is verified with tests that run. A document is verified against its sources and against what it is for.
- If an item cannot start before a different item is done, say so: sf call work.wait item=<n> for=<m>. The list then shows which items can start.
- If an agent that had an item has ended, the item is free: take it.`,
};

/** @param {import("../../server/plugins.ts").PluginHost} host */
export default function start(host) {
  const settings = () => {
    const saved = host.settings(DEFAULT_SETTINGS);
    const states = (Array.isArray(saved.states) ? saved.states : []).filter((state) => state && typeof state.name === "string" && state.name.trim())
      .map((state) => ({ name: state.name.trim().toLowerCase().slice(0, 30), ...(typeof state.says === "string" && state.says.trim() ? { says: state.says.trim().slice(0, 600) } : {}) }));
    const text = (name, most) => (typeof saved[name] === "string" && saved[name].trim() ? saved[name].trim().slice(0, most) : DEFAULT_SETTINGS[name]);
    return { states: states.length >= 2 ? states : DEFAULT_SETTINGS.states, guidance: text("guidance", 6000), line: text("line", 600), line_for_a_helper: text("line_for_a_helper", 600) };
  };
  // An item that was dropped stays in the record (`all`), and is in no list and no count.
  const listOf = (owner) => {
    const kept = host.store.get(owner.id) ?? { owner: owner.id, next: 1, items: [] };
    const all = kept.all ?? kept.items;
    return { owner: kept.owner, next: kept.next, all, items: all.filter((item) => !item.dropped) };
  };
  const save = (list) => host.store.put(list.owner, { owner: list.owner, next: list.next, all: list.all });
  const nameOf = (id) => (id === "user" ? "the user" : host.agents.get(id)?.name ?? "an agent that is gone");

  /** The state of an item as the settings are now: an item whose state was removed is in the first state. */
  const stateOf = (item) => (settings().states.some((state) => state.name === item.state) ? item.state : settings().states[0].name);
  const isDone = (item) => stateOf(item) === settings().states.at(-1).name;
  const holderInWords = (item) => {
    if (!item.holder) return "";
    const holder = host.agents.get(item.holder);
    const ended = holder && ["finished", "failed", "killed"].includes(holder.state) ? `, which ${holder.state === "finished" ? "finished" : holder.state === "failed" ? "failed" : "was stopped"}` : "";
    return `${nameOf(item.holder)}${ended}`;
  };
  /** The items that this item waits for and that are not done. An item that was taken away holds nothing back. */
  const waitsFor = (list, item) => (item.waits_for ?? []).filter((n) => { const other = list.items.find((one) => one.n === n); return other && !isDone(other); });
  const waitsInWords = (list, item) => { const waits = waitsFor(list, item); return waits.length && !isDone(item) ? ` (waits for ${waits.join(", ")})` : ""; };
  const line = (list) => (item) => `${String(item.n).padStart(3)} [${stateOf(item)}${item.holder ? `: ${holderInWords(item)}` : ""}]${waitsInWords(list, item)} ${item.text.replace(/\s+/g, " ").slice(0, 140)}`;
  /** True if `item` waits for item `n`, directly or through other items. */
  const leadsTo = (list, item, n, seen = new Set()) => (item.waits_for ?? []).some((m) => m === n || (!seen.has(m) && seen.add(m) && list.all.some((one) => one.n === m && leadsTo(list, one, n, seen))));
  const numbers = (given) => [...new Set(String(given ?? "").split(/[\s,;]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  function setWaits(list, item, given) {
    const wanted = numbers(given);
    for (const n of wanted) {
      const other = itemOf(list, n);
      if (n === item.n || leadsTo(list, other, item.n)) throw new Error(`item ${item.n} cannot wait for item ${n}: item ${n} waits for item ${item.n}, so no one of them could start`);
    }
    item.waits_for = wanted;
  }
  const counts = (list) => settings().states.map((state) => `${state.name} ${list.items.filter((item) => stateOf(item) === state.name).length}`).join(" · ");

  function itemOf(list, reference) {
    const item = list.items.find((one) => one.n === Number(reference));
    if (!item) throw new Error(`there is no item ${String(reference ?? "")} on this work list. sf call work.list shows the items.`);
    return item;
  }
  function stateNamed(reference, item) {
    const states = settings().states, wanted = String(reference ?? "").trim().toLowerCase();
    if (!wanted || wanted === "next") {
      const at = states.findIndex((state) => state.name === stateOf(item));
      if (at >= states.length - 1) throw new Error(`item ${item.n} is in the last state, "${states.at(-1).name}"`);
      return states[at + 1].name;
    }
    // "to-verify", "to_verify" and "To Verify" are the state "to verify": an agent is not refused for a mark between the words.
    const plain = (name) => name.toLowerCase().replace(/[\s_-]+/g, " ").trim();
    const found = states.find((state) => state.name === wanted) ?? states.find((state) => plain(state.name) === plain(wanted)) ?? states.find((state) => plain(state.name).startsWith(plain(wanted)));
    if (!found) throw new Error(`there is no state "${wanted}". The states are: ${states.map((state) => state.name).join(", ")}.`);
    return found.name;
  }

  const gone = (cell) => !cell || ["finished", "failed", "killed"].includes(cell.state);
  /** The move that says which agent did the work of an item: the last move by an agent out of the work state to a later one. */
  function workOf(item) {
    const names = settings().states.map((state) => state.name), at = (name) => names.indexOf(name);
    return item.history.findLast((entry) => entry.by !== "user" && entry.from && at(entry.to) >= 2 && at(entry.to) > at(entry.from))
      ?? item.history.findLast((entry) => entry.by !== "user" && entry.to === names[1]) ?? null;
  }

  /**
   * Bring back the agent that did the work of an item, with what it knew then and the notes of the item as its task.
   * `by` is the agent that asks, or null for the user. An agent that is still there is told. When the agent that asks
   * cannot do it, or no place is free, the agent of the workcell is told; if that one is gone, the item shows it to the user.
   */
  async function bringBack(list, item, by, note, agentName) {
    const states = settings().states, owner = host.agents.get(list.owner);
    let work = workOf(item);
    if (typeof agentName === "string" && agentName.trim()) {
      const other = host.agents.all().filter((cell) => cell.name === agentName.trim() && host.agents.ownerOfTheFiles(cell).id === list.owner).at(-1);
      if (!other) throw new Error(`there is no agent "${agentName.trim()}" in this workcell`);
      work = item.history.findLast((entry) => entry.by === other.id) ?? { by: other.id, at: other.ended_at ?? host.now(), to: stateOf(item) };
    }
    const doer = work && host.agents.get(work.by);
    if (!doer) throw new Error(`no agent did work on item ${item.n} up to now, so there is no agent to bring back`);
    // One agent at a time works on an item that came back.
    const atWork = item.back_agent && host.agents.get(item.back_agent);
    if (atWork && !gone(atWork)) return `${atWork.name} is at work on item ${item.n} already: it was brought back for it.`;
    if (typeof note === "string" && note.trim()) item.notes.push({ at: host.now(), by: by?.id ?? "user", text: note.trim().slice(0, by ? host.roomForOneMessage(by) : 6000) });
    const since = item.notes.filter((one) => one.at >= work.at && one.by !== doer.id), notes = (since.length ? since : item.notes.slice(-3)).map((one) => `- ${nameOf(one.by)}: ${one.text}`).join("\n");
    if (!gone(doer)) {
      host.tell(doer, `Work list: ${by ? by.name : "The user"} found a fault in item ${item.n}, which is yours: ${item.text.replace(/\s+/g, " ").slice(0, 200)}\n${notes}`);
      item.holder = doer.id;
      save(list);
      return `${doer.name} is still there, so it was told and has item ${item.n}.`;
    }
    // A move that has no save state gets one now, for the moment of the move: the records hold what is necessary.
    if (!work.save) work.save = host.saves.make(doer, `item ${item.n} ${work.to}`, by, work.at > (doer.ended_at ?? work.at) ? undefined : work.at).name;
    const why = [`Item ${item.n} of the work list is yours again: ${item.text}`, "A different agent examined the work and found a fault.", notes ? `The notes of the item:\n${notes}` : "",
      `Correct it. Then move the item, so that it is examined again: sf call work.move item=${item.n}`].filter(Boolean).join("\n").slice(0, host.roomForOneMessage(doer));
    const wanted = (reason) => {
      item.back_wanted = { at: host.now(), by: by?.id ?? "user", agent: doer.name, save: work.save, reason };
      save(list);
      if (owner && !gone(owner) && owner.id !== by?.id) {
        host.tell(owner, `Work list: ${by ? by.name : "The user"} found a fault in item ${item.n}, and ${reason}. ${doer.name} did the work and is no longer there. To bring it back with what it knew then: sf call work.back item=${item.n}\n${notes}`);
        return `You cannot bring ${doer.name} back: ${reason}. ${owner.name} was told, and can do it.`;
      }
      return `${doer.name} was not brought back: ${reason}. The item shows this to the user, who can do it.`;
    };
    if (by && !host.saves.canLoad(by)) return wanted("it does not have the capability for that");
    let back;
    try { back = await host.saves.load(by, work.save, why); } catch (error) { if (error?.no_place) return wanted("no place is free for one more agent now"); throw error; }
    item.holder = back.id;
    item.back_agent = back.id;
    item.came_back = (item.came_back ?? 0) + 1;
    delete item.back_wanted;
    const to = states[1].name, from = stateOf(item);
    if (from !== to && states.findIndex((state) => state.name === from) >= 2) { item.history.push({ at: host.now(), by: by?.id ?? "user", from, to }); item.state = to; item.moved_here_by = by?.id ?? "user"; }
    item.notes.push({ at: host.now(), by: by?.id ?? "user", text: `brought ${doer.name} back as ${back.name}, from the save state ${work.save}` });
    save(list);
    host.emit("came_back", `${by ? by.name : "The user"} brought ${doer.name} back as ${back.name} for item ${item.n} of the work list of ${owner?.name ?? "a workcell"}: ${item.text.slice(0, 100)}`, owner, { item: item.n, by: by?.id ?? "user", save: work.save, first: doer.id, back: back.id, times: item.came_back });
    return `${back.name} continues the work of ${doer.name} from the save state ${work.save}, and has item ${item.n}. Item ${item.n} came back ${item.came_back === 1 ? "one time" : `${item.came_back} times`} now.`;
  }

  /** Move an item. `by` is the id of an agent, or "user". Returns the sentence that says what occurred. */
  function move(list, item, to, by, note) {
    const from = stateOf(item), states = settings().states;
    if (from === to) throw new Error(`item ${item.n} is in the state "${to}" already`);
    const mover = by === "user" ? null : host.agents.get(by);
    // The agent that did the work, as it was before this move.
    const work = workOf(item), index = (name) => states.findIndex((state) => state.name === name);
    const cameBack = index(from) >= 2 && index(to) >= 1 && index(to) < index(from) && work && work.by !== by;
    // This moment of the agent gets a name, so that the agent can be brought back later with what it knew now.
    let saved = null;
    if (mover) try { saved = host.saves.make(mover, `item ${item.n} ${to}`, mover).name; } catch (error) { console.error("work list: no save state was made", error); }
    item.history.push({ at: host.now(), by, from, to, ...(note ? { note } : {}), ...(saved ? { save: saved } : {}) });
    item.state = to;
    item.moved_here_by = by;
    if (to === states[0].name) item.holder = null;
    else if (!item.holder && by !== "user") item.holder = by;
    if (note) item.notes.push({ at: host.now(), by, text: note });
    save(list);
    const owner = host.agents.get(list.owner);
    host.emit("moved", `${nameOf(by)} moved item ${item.n} of the work list of ${owner?.name ?? "a workcell"} from "${from}" to "${to}": ${item.text.slice(0, 100)}`, owner, { item: item.n, from, to, by });
    // What the state says to the agent that brings an item to it, and which items can start now.
    const says = by === "user" ? "" : states.find((state) => state.name === to)?.says ?? "";
    // A helper that cannot start a reviewer: the agent that owns the workcell is told, so that the item is not left there.
    const told = says && mover && owner && mover.id !== owner.id && to !== states.at(-1).name && !host.agents.canStartAgents(mover);
    if (told) host.tell(owner, `Work list: ${mover.name} brought item ${item.n} to the state "${to}" and cannot start a helper. ${says}\nItem ${item.n}: ${item.text.replace(/\s+/g, " ").slice(0, 200)}`);
    const free = to === states.at(-1).name ? list.items.filter((other) => !isDone(other) && (other.waits_for ?? []).includes(item.n) && !waitsFor(list, other).length).map((other) => other.n) : [];
    // An item that comes back from a later state has a fault. The finding goes to the agent that did the work.
    let back = "";
    if (cameBack) {
      const doer = host.agents.get(work.by);
      if (doer && !gone(doer)) {
        host.tell(doer, `Work list: ${nameOf(by)} moved item ${item.n} back to "${to}"${note ? `: ${note}` : ". The notes of the item say why: sf call work.show item=" + item.n}\nItem ${item.n} is yours again: ${item.text.replace(/\s+/g, " ").slice(0, 200)}`);
        item.holder = doer.id;
        save(list);
        back = ` ${doer.name} did this work, was told, and has the item again.`;
      } else if (doer) {
        // The item is marked, so that it is not left there if this agent does not bring the other one back: the user sees it.
        // An agent that cannot do it is not asked to: the agent of the workcell is told.
        const can = !mover || host.saves.canLoad(mover);
        item.back_wanted = { at: host.now(), by, agent: doer.name, reason: can ? "no agent asked for it up to now" : `${nameOf(by)} does not have the capability for that` };
        save(list);
        const tellsOwner = !can && owner && !gone(owner) && owner.id !== by;
        if (tellsOwner) host.tell(owner, `Work list: ${nameOf(by)} found a fault in item ${item.n} and moved it back to "${to}"${note ? `: ${note}` : ""}. ${doer.name} did the work and is no longer there. To bring it back with what it knew then: sf call work.back item=${item.n}`);
        back = can ? ` ${doer.name} did this work and is no longer there. To bring it back with what it knew then, with the notes of this item as its task: sf call work.back item=${item.n}`
          : ` ${doer.name} did this work and is no longer there. ${tellsOwner ? `${owner.name} was told, and can bring it back.` : "The item shows this to the user, who can bring it back."}`;
      }
    }
    return `Item ${item.n} is now in the state "${to}".${back}${says && !back ? ` ${says}` : ""}${told ? ` ${owner.name} was told of this item.` : ""}${free.length ? ` ${free.length === 1 ? `Item ${free[0]} can start now.` : `The items ${free.join(", ")} can start now.`}` : ""}`;
  }

  function add(list, texts, by) {
    const made = [];
    for (const text of texts) {
      const item = { n: list.next++, text: text.slice(0, 600), state: settings().states[0].name, holder: null, moved_here_by: by, notes: [], history: [{ at: host.now(), by, from: null, to: settings().states[0].name }] };
      list.all.push(item);
      list.items.push(item);
      made.push(item);
    }
    save(list);
    const owner = host.agents.get(list.owner);
    host.emit("added", `${nameOf(by)} added ${made.length === 1 ? `item ${made[0].n}` : `${made.length} items`} to the work list of ${owner?.name ?? "a workcell"}: ${made.map((item) => item.text.slice(0, 60)).join("; ").slice(0, 200)}`, owner, { items: made.map((item) => item.n), by });
    return made;
  }

  // ---- commands for agents: each answers with a small text ------------------------------------------------------------

  const ownerOf = (cell) => host.agents.ownerOfTheFiles(cell);
  const command = (name, description, args, handle) => host.capability({ name, description, arguments: args, answers_in_text: true, handle: async (cell, given) => {
    // A name that the command does not have is not ignored: the agent would think that it had an effect.
    const unknown = Object.keys(given ?? {}).filter((key) => !(key in args));
    if (unknown.length) throw new Error(`${name} has no "${unknown[0]}". ${Object.keys(args).length ? `It takes: ${Object.entries(args).map(([key, what]) => `${key} (${what})`).join("; ")}.` : "It takes nothing."}`);
    return handle(cell, given, listOf(ownerOf(cell)));
  } });

  command("work.list", "Show the work list of your workcell: the counts for each state, and the items that are not done, one line each.",
    { mine: "optional, true: only the items that you have", state: "optional: only the items in this state", all: "optional, true: the done items too" },
    (cell, args, list) => {
      const truthy = (value) => value === true || value === "true" || value === "1";
      let items = list.items;
      if (truthy(args.mine)) items = items.filter((item) => item.holder === cell.id);
      if (typeof args.state === "string" && args.state.trim()) { const state = stateNamed(args.state, { n: 0, state: "" }); items = items.filter((item) => stateOf(item) === state); }
      else if (!truthy(args.all)) items = items.filter((item) => !isDone(item));
      if (!list.items.length) return `The work list of ${ownerOf(cell).name} has no items. Add one: sf call work.add text="…"`;
      const shown = items.slice(0, 40);
      const first = settings().states[0].name, canStart = list.items.filter((item) => stateOf(item) === first && !waitsFor(list, item).length).length;
      return `Work list of ${ownerOf(cell).name}: ${list.items.length} items. ${counts(list)}. ${canStart} can start now.\n${shown.map(line(list)).join("\n") || "(no item for this question)"}`
        + (items.length > shown.length ? `\n… and ${items.length - shown.length} more: ask for one state with state=<name>.` : "")
        + "\nOne item with its notes: sf call work.show item=<number>";
    });

  command("work.show", "Show one item of the work list: its text, its state, who has it, its notes and its moves.", { item: "its number" },
    (cell, args, list) => {
      const item = itemOf(list, args.item);
      return [`Item ${item.n} [${stateOf(item)}${item.holder ? `: ${holderInWords(item)}` : ""}]${waitsInWords(list, item)}`, item.text,
        ...(item.notes.length ? ["Notes:", ...item.notes.slice(-12).map((note) => `- ${nameOf(note.by)}: ${note.text}`)] : []),
        `Moves: ${item.history.map((entry) => `${entry.from ? `"${entry.from}" to ` : "added in "}"${entry.to}" by ${nameOf(entry.by)}`).join("; ")}`].join("\n");
    });

  command("work.help", "How to use the work list: when work is done, who verifies it, items that wait for other items.", {},
    () => `${settings().guidance}\n\nThe states are: ${settings().states.map((state) => `"${state.name}"`).join(", ")}. The commands: sf caps | grep work.`);

  command("work.add", "Add work to the list, so that it is not forgotten. Each line of the text becomes one item.", { text: "what must be done; a new line starts a new item", after: "optional: the numbers of the items that must be done before this work can start" },
    (cell, args, list) => {
      const texts = host.requireString(args, "text", 8000).split("\n").map((text) => text.replace(/^\s*[-*\d.)]+\s+/, "").trim()).filter(Boolean).slice(0, 60);
      if (!texts.length) throw new Error("the text is empty");
      for (const n of numbers(args.after)) itemOf(list, n);
      const made = add(list, texts, cell.id);
      if (numbers(args.after).length) { for (const item of made) item.waits_for = numbers(args.after); save(list); }
      return `Added ${made.length === 1 ? `item ${made[0].n}` : `the items ${made[0].n} to ${made.at(-1).n}`}. The list has ${list.items.length} items: ${counts(list)}.`;
    });

  command("work.take", "Take an item: it is yours and goes to the next state after the first.", { item: "its number" },
    (cell, args, list) => {
      const item = itemOf(list, args.item), states = settings().states;
      if (item.holder && item.holder !== cell.id && !isDone(item)) {
        const holder = host.agents.get(item.holder);
        // The holder that brought the item past the work state did its part: the reviewer can take it.
        const passedOn = item.moved_here_by === item.holder && states.findIndex((state) => state.name === stateOf(item)) >= 2;
        if (holder && !passedOn && !["finished", "failed", "killed"].includes(holder.state)) throw new Error(`${holder.name} has item ${item.n}. Take a different item, or ask ${holder.name}.`);
      }
      item.holder = cell.id;
      const waits = waitsFor(list, item), remark = waits.length ? ` It waits for ${waits.length === 1 ? `item ${waits[0]}, which is` : `the items ${waits.join(", ")}, which are`} not done.` : "";
      if (stateOf(item) === states[0].name) return `You have item ${item.n}. ${move(list, item, states[1].name, cell.id)}${remark}`;
      save(list);
      // One that takes an item which a different agent brought past the work state is there to examine it. It is told now, in the answer, what to do with each result.
      const doer = workOf(item), examines = doer && doer.by !== cell.id && states.findIndex((state) => state.name === stateOf(item)) >= 2;
      const forTheReviewer = examines ? ` If the work is correct: sf call work.move item=${item.n} note="<what you checked>". If you found a fault: sf call work.move item=${item.n} to="${states[1].name}" note="<the fault>", and the item goes back to the agent that did the work.` : "";
      return `You have item ${item.n}. It stays in the state "${stateOf(item)}".${forTheReviewer}${remark}`;
    });

  command("work.give", "Give an item to an agent of your workcell (a helper, or the agent that started you).", { item: "its number", to: "the name of the agent" },
    (cell, args, list) => {
      const item = itemOf(list, args.item), name = host.requireString(args, "to", 80).trim();
      const team = [ownerOf(cell), ...host.agents.helpersOf(ownerOf(cell))];
      const other = team.find((one) => one.name === name);
      if (!other) throw new Error(`there is no agent "${name}" in this workcell. The agents are: ${team.map((one) => one.name).join(", ")}.`);
      item.holder = other.id;
      item.notes.push({ at: host.now(), by: cell.id, text: `gave this item to ${other.name}` });
      save(list);
      if (other.id !== cell.id) host.tell(other, `Work list: ${cell.name} gave you item ${item.n}: ${item.text.replace(/\s+/g, " ").slice(0, 200)}\nMove it when its state changes: sf call work.move item=${item.n}`);
      return `${other.name} has item ${item.n} now, and was told.`;
    });

  command("work.move", "Move an item to a state. With no state, it goes to the next state. The last state means done: an item is done when an agent that did not do the work verified it.", { item: "its number", to: "optional: the name of a state, or next", note: "optional: a short note, for example what you checked" },
    (cell, args, list) => {
      const item = itemOf(list, args.item);
      return move(list, item, stateNamed(args.to, item), cell.id, typeof args.note === "string" ? args.note.trim().slice(0, host.roomForOneMessage(cell)) : "");
    });

  command("work.wait", "Say that an item cannot start before other items are done. The list then shows which items can start.", { item: "its number", for: "the numbers of the items that it waits for; empty: it waits for nothing" },
    (cell, args, list) => {
      const item = itemOf(list, args.item);
      setWaits(list, item, args.for);
      save(list);
      const waits = waitsFor(list, item);
      return waits.length ? `Item ${item.n} waits for ${waits.length === 1 ? `item ${waits[0]}` : `the items ${waits.join(", ")}`}.` : `Item ${item.n} waits for nothing: it can start.`;
    });

  command("work.drop", "Take an item away from the list, because it is a duplicate or the plan changed. Do not use it for work that was done: move that item.", { item: "its number", note: "why it is not needed (you can leave it out)" },
    (cell, args, list) => {
      const item = itemOf(list, args.item), why = typeof args.note === "string" ? args.note.trim().slice(0, host.roomForOneMessage(cell)) : "";
      item.dropped = { at: host.now(), by: cell.id, why };
      save(list);
      host.emit("dropped", `${nameOf(cell.id)} took item ${item.n} away from the work list of ${ownerOf(cell).name}${why ? ` (${why.slice(0, 100)})` : ""}: ${item.text.slice(0, 100)}`, ownerOf(cell), { item: item.n, by: cell.id, why });
      return `Item ${item.n} is no longer on the list.`;
    });

  command("work.back", "When the work of an item has a fault and the agent that did it is no longer there: bring that agent back. It starts with what it knew then, and gets the notes of the item as its task. An agent that is still there is told.",
    { item: "its number", note: "optional: what must be corrected, if no note of the item says it", agent: "optional: the name of a different agent that worked on the item" },
    (cell, args, list) => bringBack(list, itemOf(list, args.item), cell, args.note, args.agent));

  command("work.note", "Write a short note on an item: what you found, what is left, where the work is.", { item: "its number", text: "the note" },
    (cell, args, list) => {
      const item = itemOf(list, args.item);
      item.notes.push({ at: host.now(), by: cell.id, text: host.requireString(args, "text", host.roomForOneMessage(cell)).trim() });
      save(list);
      return `The note is on item ${item.n}.`;
    });

  // ---- what an agent is told: one line at its start, and one line after its conversation was made shorter ------------------

  host.forAgents({
    line: (cell) => (ownerOf(cell).id === cell.id ? settings().line : settings().line_for_a_helper),
    lineAfterShortening: (cell) => {
      const list = listOf(ownerOf(cell));
      return list.items.length ? `Your work list has ${list.items.length} items (${counts(list)}): sf call work.list` : "";
    },
  });

  // ---- for the cockpit --------------------------------------------------------------------------------------------------

  const forTheCockpit = (list) => {
    const owner = host.agents.get(list.owner);
    return { owner: list.owner, owner_name: owner?.name ?? "(gone)", owner_state: owner?.state ?? "gone",
      dropped: list.all.filter((item) => item.dropped).map((item) => ({ n: item.n, text: item.text, why: item.dropped.why, by_name: nameOf(item.dropped.by) })),
      items: list.items.map((item) => ({ ...item, state: stateOf(item), waits_for: waitsFor(list, item), holder_name: item.holder ? nameOf(item.holder) : null, holder_state: item.holder ? host.agents.get(item.holder)?.state ?? "gone" : null,
        notes: item.notes.map((note) => ({ ...note, by_name: nameOf(note.by) })), history: item.history.map((entry) => ({ ...entry, by_name: nameOf(entry.by) })) })) };
  };
  host.route("GET", "lists", () => ({ settings: settings(), lists: host.store.all().filter((kept) => host.agents.get(kept.owner)).map((kept) => forTheCockpit(listOf(host.agents.get(kept.owner)))),
    workcells: host.agents.all().filter((cell) => !cell.in_workcell_of).map((cell) => ({ id: cell.id, name: cell.name, state: cell.state })) }));
  host.route("POST", "add", ({ body }) => {
    const owner = host.agents.get(String(body.owner ?? ""));
    if (!owner) throw new Error("there is no such workcell");
    const texts = String(body.text ?? "").split("\n").map((text) => text.trim()).filter(Boolean);
    if (!texts.length) throw new Error("the text is empty");
    return { added: add(listOf(owner), texts, "user").map((item) => item.n) };
  });
  host.route("POST", "move", ({ body }) => {
    const owner = host.agents.get(String(body.owner ?? ""));
    if (!owner) throw new Error("there is no such workcell");
    const list = listOf(owner), item = itemOf(list, body.item);
    return { said: move(list, item, stateNamed(body.to, item), "user", String(body.note ?? "").trim().slice(0, 600)) };
  });
  host.route("POST", "settings", ({ body }) => {
    const given = (Array.isArray(body.states) ? body.states : []).map((state) => ({ name: String(state?.name ?? "").trim().toLowerCase().slice(0, 30), ...(String(state?.says ?? "").trim() ? { says: String(state.says).trim().slice(0, 600) } : {}) })).filter((state) => state.name);
    // With no states given, the list gets the states that the plugin came with.
    if (!Array.isArray(body.states)) given.push(...DEFAULT_SETTINGS.states);
    if (given.length < 2) throw new Error("a work list needs two states or more: one where an item starts, and one that means done");
    if (new Set(given.map((state) => state.name)).size !== given.length) throw new Error("two states have the same name");
    // An empty text gives the text that the plugin came with.
    const text = (name, most) => (typeof body[name] === "string" ? body[name].trim().slice(0, most) : settings()[name]);
    host.saveSettings({ states: given, guidance: text("guidance", 6000), line: text("line", 600), line_for_a_helper: text("line_for_a_helper", 600) });
    return { settings: settings() };
  });
  host.route("POST", "back", async ({ body }) => {
    const owner = host.agents.get(String(body.owner ?? ""));
    if (!owner) throw new Error("there is no such workcell");
    const list = listOf(owner);
    return { said: await bringBack(list, itemOf(list, body.item), null, String(body.note ?? ""), body.agent) };
  });
  host.route("POST", "wait", ({ body }) => {
    const owner = host.agents.get(String(body.owner ?? ""));
    if (!owner) throw new Error("there is no such workcell");
    const list = listOf(owner), item = itemOf(list, body.item);
    setWaits(list, item, body.for);
    save(list);
    return { waits_for: waitsFor(list, item) };
  });
}
