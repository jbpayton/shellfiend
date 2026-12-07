# Plugins

A plugin is a folder with a file `plugin.json`. It adds to the Demiurge, to the cockpit, or to both.

The Demiurge looks for plugins in two folders, each time that the list is asked for:

- `plugins/` in the code of Shellfiend: the plugins that come with it;
- `<data dir>/plugins/`: the plugins that you put there.

A new plugin needs no build and no restart. Put the folder there, open **Extensions, Plugins** in the cockpit, and turn
it on. Only you turn a plugin on. Its server part runs with the full reach of the Demiurge: it is not in a workcell and
it has no boundary. Turn on only a plugin that you trust. When you change a file of a plugin, turn the plugin off and
on, and the Demiurge reads the file again.

While a plugin is off, nothing of it exists for an agent: no command and no line in its conversation.

## plugin.json

    {
      "id": "work-list",                  small letters, digits and hyphens
      "name": "Work list",
      "description": "One or two sentences for the user.",
      "version": "0.1.0",
      "server": "server.js",              optional: the module of the server part
      "cockpit": "cockpit.js",            optional: the module of the cockpit part
      "rail": { "label": "Work list", "icon": "check" },   optional: an entry in the rail of the cockpit
      "dock": true                        optional: the cockpit part also draws in the dock (see below)
    }

## The server part

One module, JavaScript or TypeScript with types that Node can strip. Its default export gets a host:

    export default function start(host) {
      host.capability({ name: "work.list", description: "…", arguments: { mine: "…" }, answers_in_text: true,
        handle: async (agent, args) => "text that the agent reads" });
      host.route("GET", "lists", ({ query, body }) => ({ … }));     // GET /api/plugins/<id>/x/lists
      host.onEvent((event) => { … });                               // each event of the Demiurge
      host.forAgents({ line: (agent) => "one line in the system prompt",
                       lineAfterShortening: (agent) => "one line after the conversation was made shorter" });
      host.store.put(key, value); host.store.get(key); host.store.all();
      host.settings(defaults); host.saveSettings(settings);
      host.emit("moved", "a sentence for the timeline", agent, details);
      host.agents.get(id); host.agents.all(); host.agents.ownerOfTheFiles(agent); host.agents.helpersOf(agent);
      return () => { /* optional: called when the plugin is turned off */ };
    }

- **A capability is a command for agents.** Each agent has it while the plugin is on (`sf call work.list`), with no
  change to the agent. With `answers_in_text`, the agent reads the text that `handle` returns, not JSON. A thrown
  error is the refusal that the agent reads. Give each command a small answer.
- **Keep the lines for agents short.** `line` is in the context of each agent for all its work. `lineAfterShortening`
  must be a pointer to what the agent can ask for, not the content itself.
- All that a plugin added goes away when it is turned off. Its records stay.

## The cockpit part

One plain JavaScript module. The cockpit gets its text from the Demiurge and loads it into a page of its own
(`#/plugin/<id>`), so it needs no build. Do not import from the code of the cockpit.

    export function mount(element, host) {
      // host.get(path), host.post(path, body): the paths of this plugin
      // host.go("workcell", id): open a page of the cockpit · host.toast("ok" | "bad" | "note", text)
      // host.onChange(f): f is called a short time after an event came from the Demiurge
      return () => { /* optional: called when the page closes */ };
    }

With `"dock": true` in `plugin.json`, the module also has `export function mountInDock(element, host)`. The cockpit
calls it with an element at the top of the conversation with the Demiurge in the dock. The host is the same.

More that the host of the cockpit part has:

    host.file("vendor/lib.js")          // a file in the folder of the plugin, as a Blob
    host.file("+avatar")                // a file that the server part named with host.file("avatar", () => path)
    host.module("vendor/lib.js")        // a JavaScript module in the folder of the plugin, loaded
    host.demiurge.conversation()        // what the user said and what the Demiurge answered, as the dock shows it
    host.demiurge.say(text, "typed" | "voice")
    host.demiurge.agents()  host.demiurge.requestsInLine()  host.demiurge.waitingForTheUser()
    host.watch(f)                       // f is called at each change of the state of the cockpit; returns the stop
    host.speech.speak(text, voice)      // the sound of the text from the speech server, as a Blob; the plugin plays it
    host.speech.transcribe(blob)        // the words in a recording
    host.speech.canSpeak()  host.speech.canListen()
    host.speech.state()                 // which speech servers answer, if the Demiurge can start them, and how far a start is
    host.speech.start()                 // ask the Demiurge to start the speech servers on this computer

A library that the cockpit part needs is a file in the folder of the plugin. A plugin adds no package to Shellfiend.

The page can use the classes of the cockpit: `view`, `view-head`, `panel`, `panel-head`, `pad`, `stack`, `row`,
`button button-primary small`, `input`, `note`, `dim`, `mono`, `empty`.

See `work-list/` for a complete plugin, and `avatar-of-the-demiurge/` for one that draws in the dock and uses the
conversation and the speech.
