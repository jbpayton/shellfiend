// The engine's visualizer was written for one agent in Hermes: it says "Sophia", and it calls a consolidation pass
// "the night" because Hermes runs one each night. In Shellfiend a store is a thing with tools and a pass starts when the
// user says so. These are the words changed when the visualizer is loaded. Each entry is the exact text in the engine's
// file, with its quotation marks, and the text that replaces it. An entry that is not found does no harm: the engine's
// own words stay, and the page writes one line to the browser console.
export const NAME_OF_THE_STORE = "\u0000the name of the store\u0000";

export const WORDS_CHANGED: [string, string][] = [
  ['h("h1", { className: "sm-title" }, "Sophia")', `h("h1", { className: "sm-title" }, "${NAME_OF_THE_STORE}")`],
  ['"Sophia views"', '"Views of the store"'],
  ['"What Sophia is doing now"', '"What the store does now"'],
  ['"Asleep · "', '"A consolidation pass is running · "'],
  ['"Awake"', '"Ready"'],
  ['" · sleeps at "', '" · the next pass is at "'],
  ['"The night"', '"Consolidation pass"'],
  ['"Next sleep "', '"The next pass is at "'],
  ['"No crontab line runs `hermes sophia sleep`."', '"The Demiurge starts a pass only when you tell it to. Start one on the Maintenance tab."'],
  ['"Waiting for tonight"', '"Lines that wait for a pass"'],
  ['"Last night"', '"The last pass"'],
  ['"No night has run yet. The first one sorts everything captured so far."', '"No consolidation pass has run. The first pass reads all the lines that the store has."'],
  ['"The night judged the newer fact made the older one untrue"', '"The consolidation pass found that the newer fact made the older fact untrue"'],
  ['" and is kept out of recall from now on. Recalls from before the night may have used it; the Recall view shows where."', '" and is kept out of recall from now on. Recalls from before the pass possibly used it. The Recall view shows where."'],
  ['"A web page tried to give the assistant instructions"', '"A web page tried to give instructions to the agent"'],
  ['"A web page tried to instruct the assistant: "', '"A web page tried to give instructions to the agent: "'],
  ['"A night step failed"', '"A step of the pass failed"'],
  ['" Its work is redone next night."', '" The next pass does this work again."'],
  ['"Nothing waiting. Changes the night makes on thin evidence, and plans whose date passes without word, land here."', '"Nothing waits. This list shows changes that a pass made with little evidence, and plans whose date passed with no news."'],
  ['"The night yielded"', '"The pass stopped to let other work run"'],
  ['"Recall, capture, the night and the dashboard\'s graph"', '"Recall, capture, the consolidation pass and the graph"'],
  ['"This Hermes version has no settings API for plugins."', '"The Demiurge could not read the settings of this store."'],
  ['"Saved. New conversations and tonight\'s run use it; this dashboard already does."', '"Saved. This page and the next consolidation pass use the new settings. A workcell uses them from its next message."'],
  ['"The same settings as Plugins → Sophia in Hermes, and `hermes memory setup`. New conversations and the next night pick up a change; this dashboard does at once."', '"These are the settings of this store only. This page uses a change immediately. A workcell uses it from its next message, and a consolidation pass from its next start."'],
  ['"This tab reads Sophia\'s store for the active profile. Set memory.provider to sophia and talk for a while."', '"The store is empty. Attach it to a workcell, or put a note into it on the Search tab."'],
];

/** The views of the engine that are about the Hermes agent and not about the store. They are taken out of the list. */
/** The engine calls its pages of entities "Mindscape". Here the tab says what it has. */
const NAMES_OF_VIEWS: [string, string][] = [
  ['["pages", "Mindscape", "book"]', '["pages", "Pages", "book"]'],
  // The three models of a store, by the work that each one does.
  ['h("span", { className: "sm-model-role" }, m.role)', 'h("span", { className: "sm-model-role" }, ({ embed: "finds lines", decider: "selects lines", sleep: "consolidates" })[m.role] || m.role)'],
];

export const VIEWS_TAKEN_OUT: [string, string][] = [
  [', ["continuity", "Continuity", "pulse"]', ""],
  ['["continuity", "Continuity", "pulse"], ', ""],
];

export interface Prepared { text: string; notFound: string[] }

/** The engine's script with the words changed. `name` is the name of the store as the user wrote it. */
export function prepareTheScript(script: string, name: string): Prepared {
  const notFound: string[] = [];
  let text = script;
  for (const [from, to] of [...WORDS_CHANGED, ...NAMES_OF_VIEWS]) {
    if (!text.includes(from)) { notFound.push(from); continue; }
    text = text.split(from).join(to);
  }
  if (!VIEWS_TAKEN_OUT.some(([from]) => text.includes(from))) notFound.push("the Continuity view");
  for (const [from, to] of VIEWS_TAKEN_OUT) text = text.split(from).join(to);
  // The name goes in as a JavaScript string, so a quotation mark in it cannot end the string.
  text = text.split(`"${NAME_OF_THE_STORE}"`).join(JSON.stringify(name));
  return { text, notFound };
}

/** The engine's stylesheet without the line that loads a font from another computer. */
export function prepareTheStyles(styles: string): string {
  return styles.replace(/@import\s+url\([^)]*\)\s*;?/g, "");
}
