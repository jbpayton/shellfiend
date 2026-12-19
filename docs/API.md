# The control plane's API

Two different things are described here, and they face opposite ways.

- **The interface's API** (`server/api.ts`): what the cockpit in the browser talks to. It listens on this computer
  only, unless the user opens the door for their other devices (below), and is the user's side of the boundary.
- **The workcell's channel** (`server/channel.ts`, used through `sf` inside a machine): the only thing a workcell can
  ask of the control plane. It is the other side of the boundary and can do far less.

Nothing a workcell can reach is in the first list.

## The interface's API

Everything is under `/api/` on `http://127.0.0.1:8666` (`SHELLFIEND_PORT`, `SHELLFIEND_BIND`). Requests and answers
are JSON. A request is admitted only if all three are true:

- its `Host` is the control plane's own address,
- its `Origin`, when there is one, is that same address (or `SHELLFIEND_DEV_ORIGIN`),
- it carries the session token: `Authorization: Bearer <token>`, or `?token=<token>` where a header cannot be set
  (WebSockets). The token is written to `<data dir>/run/session-token` at start-up and printed in the start URL.

A refusal is `{"error": "…"}` with status 400 (the request is wrong), 401 (token), 403 (host or origin), 404, 413
(too large) or 502 (something the control plane asked did not answer).

**The door for other devices.** When it is open the same API is also served over HTTPS on this computer's address
on the local network, same port, with a token of its own (`<data dir>/run/other-devices/token`). `Host` and
`Origin` must be that address or one of this computer's names. The certificate's authority can be fetched from the
address given in `GET /other-devices`.

| request | body | what it does |
|---|---|---|
| `GET /other-devices` | | `{wanted, open, problem, address, also_as, certificate {fingerprint, shown_by_a_browser, expires, authority}, asked_from, link}`. `link` carries the token and is given only here, never in `/state` |
| `POST /other-devices` | `{on}` | opens or closes the door. Opening is refused (403) unless asked from this computer's own door |
| `POST /other-devices/forget` | | makes a new token and drops every connection that used the old one |

### Reading

| request | answer |
|---|---|
| `GET /state` | the whole picture: `machines`, `cells`, `approvals {pending, recent}`, `credentials` (never the secrets), `models`, `memory {scopes, head}` (`head` changes whenever a note does), `deciding_agents`, `standing {who_decides, capability_gates}` (what applies to every workcell), `new_workcell_capabilities` (the gates a workcell created now would start with), `who_decides_in_words` (a sentence for every rule key in use), `extensions`, `capabilities`, `settings {clearance_model, signal_model, stt_url, recent_repos}`, and `vocabulary {gate_levels, network_profiles, signals}` so the interface does not keep its own copy of the lists |
| `GET /state` → `attention` | `by_workcell` (workcell id to its reasons, most urgent first: `{key, kind, urgency, since, says, detail, can_be_marked_seen}`; `says` is the control plane's line, `detail` may quote an agent and is for the cockpit only), `ways` (the settings below), `quiet_hours_now`, and the words for urgencies and thresholds. `kind` is one of `waiting_for_your_decision`, `asks_for_you`, `failed`, `finished`, `quiet`, `repeating_itself`, `nearly_out`, `refused_at_the_boundary` |
| `GET /state` → `groups`, `questions` | `groups`: `[{name, workcells, who_decides, capability_gates}]`. `questions`: the open ones, `[{id, cell_id, machine_id, question, asked_at, status, answer, ended_at, the_workcell_waits}]`; `the_workcell_waits` is whether its call is still waiting to read the answer |
| `GET /events?cell=&machine=&type=&after=&limit=&search=` | events from the log, oldest first. `type` is a prefix (`net.`, `capability.`), `after` an event number, `limit` at most 1000 |
| `GET /repo?path=` | facts about a repository on this computer: `path`, `name`, `branch`, `head`, `uncommitted` (a count), `remotes` (any credentials in them cut out), `branches` (each marked `from_workcell` if a workcell landed it), `cells` (workcells working on it) |
| `GET /directories?path=` | the directories under a path, each marked if it is a repository (for the view that adds a repository from a folder) |
| `GET /repositories` | the repositories of the user: `{folder, repositories: [{id, path, name, how, address?, agent?, missing?, branch, head, uncommitted, branches, branches_from_agents, agents, in_the_folder_for_repositories}]}`. `folder` is where new repositories go |
| `GET /machines/:id/stats` | load of a running machine, with processor, memory and process count per Unix user, so per workcell |
| `GET /cells/:id` | one workcell: `cell`, `machine`, `posture`, `capability_map`, `approvals`, `checkpoints`, `siblings`, `standing_up` (whether it may stand up workcells and where, the count and the workcell the count is kept on, who stood it up, and the workcells under it) |
| `GET /cells/:id/diff` | `diff`, `stat`, `files`, `commits`, `truncated`. With `?summary=1` the patch text is left out |
| `GET /cells/:id/transcript` | what the model was sent and what it answered, as messages |
| `GET /cells/:id/browser` | `{running: false}`, or `{running: true, jpeg, url, title, width, height}`: the page as the workcell's browser shows it now |
| `GET /cells/:id/application` | `{running: false}`, or `{running: true, controls, jpeg, title, command, applications, in_front, width, height}`: the display of the workcell, with the names of the applications that run on it, the one that is in front, and who has the mouse and the keyboard (`"agent"` or `"user"`). A display that the user made private has `private: true` and no `jpeg` |
| `WS /cells/:id/application/live?token=…` | the live view: the display as a VNC (RFB) connection, in binary messages. It exists while the socket is open |
| `GET /memory?scope=&limit=` | `scopes` (each with `in_words` and a note count), `notes` (of one scope, or of all), `history` (changes, newest first: commit, time, author, workcell, the notes changed) |
| `GET /memory/changes/:commit` | one change with its patch |
| `GET /extensions/:id` | an extension with its files (`source`) and the name of the workcell that wrote it (`submitted_by`) |

### Changing things

Nearly every change is a **signal**, and all signals go through `applySignal` whichever door they come in by. That is
what puts every change in the event log with who made it (`source`: `button`, `console`, `voice`).

| request | body | what it does |
|---|---|---|
| `POST /spawn/plan` | a spawn request | says what a spawn would create, and creates nothing |
| `POST /repositories` | `{path}`, `{name}` or `{address, name?}` | adds a repository: one that is on this computer, a new empty one, or one that the Demiurge fetches from an https address. `POST /repositories/:id/take-off-the-list` takes one off the list and leaves its files. `POST /settings` with `{folder_for_repositories}` names the folder for new ones |
| `POST /pictures?name=<file name>` | the bytes of a PNG, JPEG, GIF or WebP picture, 8 MB at most | keeps a picture that the user gives: `{id, name, type, bytes, at}`. A sentence or a signal then names the `id` |
| `POST /signals/compile` | `{text, repo_path?, waits?, pictures?}` | one turn with the Demiurge: `{heard, turn, reply, proposals, seconds, answer_to_what_waits?, looked_at?, does_at_once?}`; changes nothing. `does_at_once` is true when the user set each kind of action in the answer to "at once": the cockpit then applies the proposals with no question. A proposal with `after_step` needs what that earlier step makes, and is checked when it is applied. `looked_at` says what the Demiurge looked up in the memory stores before it answered. `waits` is the id of the turn whose proposal the user did not answer yet; then `answer_to_what_waits` is `yes` or `no` when the sentence was the answer of the user to it, and the caller applies or dismisses that proposal |
| `POST /signals/apply` | `{signals, turn?}` | applies confirmed signals; with `turn`, the Demiurge reads what was applied with the next sentence |
| `GET /demiurge/conversation`, `DELETE /demiurge/conversation` | | the turns with the Demiurge; forget them |
| `POST /library/personas`, `DELETE /library/personas/<id>` | `{id?, name, description, text}` | make, change or remove a persona |
| `POST /library/persona-of-the-demiurge` | `{persona}` (an id or `"none"`) | the persona of the Demiurge |
| `GET /demiurge/memory` | | `{stores}`: the memory stores attached to the Demiurge, each with `store`, `name`, `kind`, `writes`, `can_write`, `agents_that_write` and `in_words` |
| `POST /demiurge/memory` | `{store, writes?}` | attaches a store to the Demiurge, or changes if the Demiurge writes to it. `store` is an id, a name, or `"new"` for a new store of notes with the name `demiurge` |
| `POST /demiurge/memory/detach` | `{store}` | takes the store away from the Demiurge. The store stays |
| `GET /library/skills/<id>`, `POST /library/skills`, `DELETE /library/skills/<id>` | `{id?, name, description, text}` | read, make, change or remove a skill (its SKILL.md) |
| `GET /library/skills/<id>/file?path=`, `POST /library/skills/<id>/file`, `DELETE /library/skills/<id>/file?path=` | `{path, text}` | read, make, change or remove one other file of a skill (text) |
| `POST /cells/<id>/make-a-skill` | `{about?}` | a copy of the agent writes a skill from its work and offers it; answers `{workcell, id}` of the copy |
| `GET /library/skill-candidates` | | finished agents whose work is probably worth a skill, each with `why` |
| `POST /library/skills/<id>/try`, `POST /library/offered-skills/<id>/try` | `{task, model?}` | a new agent gets the skill and the task. `GET …/trials` lists these agents with `times_it_opened_the_skill` and `result` |
| `POST /library/skills-from-a-folder` | `{folder}` | read a skill from a folder on the computer. It waits with the offered skills |
| `POST /library/skills-for-new-agents` | `{skills}` | the skills that each new agent starts with |
| `GET /library/offered-skills/<id>` | | a skill that an agent offers, with the text of its files in `source` |
| `POST /library/offered-skills/<id>/accept`, `.../reject` | | put it in the library, or remove the offer |
| `POST /spawn` | a spawn request | the `spawn` signal |
| `POST /cells/:id/signal` | `{type, …arguments}` | one signal for that workcell |
| `POST /signals/apply` | `{signals: […], source}` | one to twenty signals in order; answers `{results: [{ok, signal, did, result} or {ok: false, signal, error}], report: {done, not_done, says}, follow_up?}`. After each step the program looks if the change is there, and `report` says what it saw. With `turn`, and when a part was not done, `follow_up` is one more turn of the Demiurge with a way to do it, to confirm as each proposal |
| `POST /signals/describe` | `{signal}` | `{says, loosens}`: the sentence for a signal and whether it widens access, without applying it |
| `POST /signals/compile` | `{text, repo_path?}` | turns a typed or spoken sentence into proposals: `{heard, proposals: [{signal, says, loosens, error?, plan?}], unclear}`. Nothing is applied |
| `POST /approvals/:id` | `{decision, note?}` | the `decide` signal. `decision` is `allow_once`, `allow_for_task` or `deny` |
| `POST /attention/seen` | `{cell}` (an id, or `all`) | marks what a workcell is listed for as seen: `{marked_seen}`. Decisions that wait stay listed |
| `POST /attention/ways` | any of `sound`, `desktop_notification`, `spoken` (each `off`, `now`, `soon` or `when_you_can`: from which urgency on), `command {tell, command}`, `web_addresses [{name, url, format, tell}]` (`format`: `json`, `ntfy`, `slack`, `discord`), `quiet_minutes`, `nearly_out_percent`, `same_command_times`, `refusals`, `quiet_hours {on, from, until, lets_through_what_waits_on_you}` (times of day such as `22:00`), `repeat_unanswered {every_minutes, times}` | sets how the user is told and what counts. The only way to write the command and the web addresses. Not a signal: it is recorded as `settings.changed` |
| `POST /questions/:id/answer` | `{text}` | answers a workcell's question. A call that still waits returns the answer; otherwise it goes to the agent as a message, which starts an ended workcell again |
| `POST /questions/:id/close` | | closes a question without an answer, and tells the workcell so |
| `POST /attention/test` | `{urgency?}` | sends a test alert through every way that is switched on: `{ways_out_of_the_cockpit: [{way, ok, said}]}`, and an `attention.raised` event of kind `test` for the cockpit's ways |
| `POST /speech/start` | | the Demiurge starts each speech server that does not answer, with Docker: it builds the image from `speech/` and starts one container for each. Only for addresses on this computer. `{step, says}` comes back at once; `settings.speech.start` in `GET /state` says how far it is (`builds`, `starts`, `ready`, `failed`) |
| `POST /voice/transcribe` | the audio itself (wav, webm or ogg; up to 30 MB) | `{text}` from the speech-to-text server in the settings. The audio is not kept. The text is then compiled like anything typed |

A spawn request: `repo_path?`, `goal?` with `count?`, or `goals?` (one per workcell), `names?`, `model?`,
`placement?` (`shared_machine`, `machine_each`, or the name of a running machine), `network?` (a profile name or a
partial network shape), `approved_domains?`, `cells_have_root?`, `credentials?`, `capabilities?` (name to gate
level, or `denied`), `limits?` (`max_turns`, `max_minutes`, `max_tokens`, `max_workcells_stood_up`), `machine_limits?`, `start?`,
`may_stand_up_workcells?` (`beside_it`, `on_their_own_machines`, `both` or `no`; left out, the standing settings say),
`who_decides?` (rule to who, e.g. `{"everything": "nobody"}`), `open_repositories?` (`[{repository, credential}]`,
where `repository` is `owner/name` or `origin`), `memory?` (`{reads, writes}`, lists of scopes; `stores?`, a list
of store names or ids, or of `{store, tools?, captures?, injects?}`; `new_store?`, `{kind?, name, folder?, tools?,
captures?, injects?}`, made one time and attached to each workcell of the spawn). The plan answers with
`memory_stores`: `{name, kind, kind_name, is_new, tools, captures, injects}` for each.

The signals (`SIGNALS` in `server/signals.ts`; `GET /state` carries the same list):

| signal | aimed at | arguments |
|---|---|---|
| `spawn` | nothing yet | a spawn request |
| `start`, `pause`, `resume`, `kill` (shown to the user as "stop"), `land` | a workcell | none |
| `remove` | a workcell | `stop_first` (optional, true: an agent at work is stopped and then removed) |
| `pause`, `resume`, `kill`, `tell`, `remove` with `cell: "all"`, a group, or `with_those_it_stood_up` | many workcells | `except` (optional: the names of the agents that are left out) |
| `tell` | a workcell | `text` |
| `checkpoint` | a workcell | `label` |
| `rollback` | a workcell | `commit` |
| `run_tests` | a workcell | `command` |
| `fork` | a workcell | `goal`, `name?` |
| `set_capability_gate` | a workcell, or a group (`group`) | `capability`, `gate` (a gate level, or `denied`). For a group: its members now, and those created in it later |
| `set_group` | a workcell | `name` (or `none` to take it out), `with_those_it_stood_up?` |
| `grant_credential`, `revoke_credential` | a workcell | `credential` |
| `set_limits` | a workcell | `max_turns`, `max_minutes`, `max_tokens`, `max_workcells_stood_up` (kept on the workcell at the top of the line, whichever one is named) |
| `revoke_task_grant` | a workcell | `key` |
| `set_network_profile` | a machine | `profile` |
| `allow_domain`, `remove_domain` | a machine | `domain` |
| `set_network_gate` | a machine | `which` (`web_read`, `web_send_small`, `web_send_large`), `gate` |
| `set_upload_budget` | a machine | `bytes` |
| `decide` | an approval | `approval`, `decision`, `note?` |
| `allow_repository` | a workcell | `repository` (`owner/name`, or `origin` for the one it works on), `credential?` |
| `revoke_repository` | a workcell | `repository` |
| `set_memory_scopes` | a workcell | `reads`, `writes` (lists of `user`, `repo` or a short name); `all_stores` (`read`: the agent reads every memory store, also the ones made later; `none` takes that away) |
| `set_who_decides` | a workcell, a workcell and those it stands up (`with_those_it_stood_up: true`), a group (`group`), or everything | `about` (`everything`, `web`, a capability, a credential, or a crossing key), `who` (`me`, `nobody`, a deciding agent, or `default` to take the rule away) |
| `set_standing_up_workcells` | a workcell, or everything | `where` (`no`, `beside_it`, `on_their_own_machines`, `both`), `gate?` (default `logged`), `at_most?` (for one workcell: how many its whole line may stand up) |
| `set_how_i_am_told` | everything | `way` (`sound`, `desktop_notification`, `spoken`, `command`, or the name of a web address that exists), `about` (`nothing`, `waiting_on_me`, `trouble`, `everything`). Changes when a way is used, never where it points |
| `set_default_capability_gate` | everything | `capability`, `gate` (a gate level, or `denied`) |
| `set_what_the_demiurge_does` | everything | `kind` (the id of a kind of action, from `what_the_demiurge_does` in the snapshot), `how` (`at_once`, `asks`, `blocked`). It always waits for the confirmation of the user |
| `define_deciding_agent` | everything | `name`, `instructions`, `model?` |
| `remove_deciding_agent` | everything | `name` |
| `undo_memory_change` | everything | `commit` |
| `attach_memory_store` | a workcell | `store` (a name or an id; not notes), `tools?` (`none`, `read`, `read_and_write`), `captures?`, `injects?`. It widens access, so it is a proposal |
| `detach_memory_store` | a workcell | `store` |

A signal names its target with `cell` or `machine` (an id or a name) or `approval`; the ones aimed at everything
name none, and `set_who_decides` with no `cell` applies to every workcell, now and later; `set_standing_up_workcells`
with no `cell` sets what workcells created from now on start with. A spawn request takes `group`. Who approves a request that needs approval is looked up nearest first: the workcell's own rule,
the rule of its line, its group's, the standing one. Gate levels are `free`,
`logged`, `cleared`, `approval`, `never`. Whether a signal widens access (`loosens`) is worked out by code from the
signal and the current state, never by a model.

The rest are the broker's own records, changed directly and written to the event log:

| request | body | notes |
|---|---|---|
| `POST /machines` | `{name, network, cells_have_root?, limits?, image?, gpu?}` | an empty machine. `image` is a Docker image made from the standard one. `gpu: true` gives it the GPUs of this computer, and is refused when Docker cannot give one |
| `POST /machines/:id/private-destinations` | `{private_allow: [{host, port}]}` | what on this computer or the local network the machine may reach. Recorded as widening access |
| `DELETE /machines/:id` | | kills its workcells and destroys it. Refused for a machine that runs an installed extension |
| `GET /applications` | | the applications that a new machine can get: `{applications: [{name, title, about, uses_a_gpu, shows_content_from_outside, from}]}`. A spawn names them in `applications` |
| `POST /machines/:id/applications` | `{names?, another?}` | a machine that runs gets applications. `names` have recipes: the machine stops, gets them and starts again. `another` has no recipe: a setup agent starts, and the machine gets the application after the user allowed the recipe. `{added, setup_agent?}` |
| `POST /applications/install` | `{name, machine?, how?, model?}` | the signal `install_application`. With a machine and an application that has a recipe: the machine stops, gets the application and starts again, `{machine, added, continued}`. Else it starts a setup agent, which offers a recipe, and the user decides about it as about each approval: `{machine, agent}`. With a machine, that machine gets the application after the recipe is kept |
| `POST /cells/:id/application/controls` | `{who: "user", private?}` or `{who: "agent", note?}` | the user takes the mouse and the keyboard of the display (a live view must be open), makes the display private, or gives them back with a note for the agent |
| `POST /cells/:id/application` | `{command, args}` | the user acting on the display of a workcell: `click_at`, `keys`, `press`, `scroll`, `switch` (a name: bring that application to the front), `close` (all, or the one that is named) |
| `POST /cells/:id/browser` | `{command, args}` | the user acting in a workcell's browser: `open`, `click_at`, `keys`, `press`, `scroll`, `back`, `close` |
| `POST /credentials` | `{name, hosts, secret, description?, gates?, rules?}` | stores or changes a credential. `secret` may be left out when changing. The answer never contains it |
| `DELETE /credentials/:name` | | removes it and takes it from every workcell that had it |
| `POST /models` | `{id, provider, base_url, model, key_credential?, context_tokens?, extra_body?, extra_headers?}` | `provider` is the wire format: `openai_compatible` or `anthropic`. `base_url` can be the root, the root with `/v1`, or the full path. The key is the name of a stored credential, and is not given here. `extra_body` is added to each request. `extra_headers` is added to the headers, and a value that contains `{key}` gets the key. An existing `id` replaces that endpoint |
| `DELETE /models/:id` | | refused for the last model |
| `POST /settings` | `{clearance_model?, signal_model?, stt_url?}` | `clearance_model` is the model of the deciding agent that ships, the reviewer |
| `POST /settings` | `{check_of_untrusted_data: {level?, model?}}` | how the output of a workcell that read untrusted data is checked before its agent gets it. `level`: `off`, `warn` (a model checks, and the agent gets a warning with a find), `hold` (a find waits for the user) or `review` (the output of each command that read from outside waits for the user). `model`: the id of the endpoint that checks, or `""` for the model of the agent. `GET /state` gives it as `check_of_untrusted_data` |
| `POST /settings` | `{model_that_looks_at_pictures}` | the id of the endpoint that looks at pictures for the agents (`picture.look`), or `""` for the model of each agent. `GET /state` gives it under the same name |
| `POST /memory/notes` | `{text, scope?, name?}` | the user writes or rewrites a note. `scope` is `user` (the default), `repo:<path>` or a short name |
| `POST /memory/notes/remove` | `{scope, name}` | |
| `POST /memory/undo` | `{commit}` | undoes one change, as a new change. Refused if later changes to the same note are in the way |
| `POST /memory/restore` | `{scope, commit, after?}` | puts one scope back to how it was before that change, or with `after: true` just after it, as a new change |
| `GET /memory-stores` | | `kinds` (each with `name`, `in_words`, and whether it is available) and `stores` (each with `kind`, `holds`, and the workcells it is attached to). `GET /state` carries the same as `memory_stores` |
| `POST /memory-stores` | `{kind?, name, folder?}` | makes a store. `kind` is `associative` (the default), `folder_of_markdown_files` (needs `folder`) or `notes` |
| `GET /memory-stores/:id` | | the store, its attachments, its history (newest first), and for an associative store its status |
| `POST /memory-stores/:id/rename` | `{name}` | |
| `POST /memory-stores/:id/remove` | | detaches it from each workcell. The files of an associative store are moved to `kept_at`; a folder stays as it is |
| `POST /memory-stores/:id/attach` | `{cell, tools?, captures?, injects?}` | |
| `POST /memory-stores/:id/detach` | `{cell}` | |
| `POST /memory-stores/:id/tool` | `{tool, arguments}` | the user calls a tool of the store by its short name (`recall`, `associate`, `query`, `browse`, `remember`, …); answers `{result}` |
| `GET /memory-stores/:id/changes/:commit` | | one change with its patch |
| `POST /memory-stores/:id/put-back` | `{commit, after?}` | puts the store back to how it was before that change, or with `after: true` immediately after it, as a new change |
| `POST /memory-stores/:id/consolidate` | | associative only: starts one consolidation pass; answers at once |
| `POST /memory-stores/:id/daily-pass` | `{at}` | associative only: the time of day of the daily consolidation pass (`"03:00"`), or `""` for none. A store in `GET /memory-stores` has it as `consolidates_at` |
| `GET`, `POST /memory-stores/:id/settings` | `{values}` for the change | associative only: the settings of this store. A setting that names a model has the model endpoints as `options` |
| `GET /memory-stores/:id/files/read?file=`, `…/files/search?text=`, `POST …/files/write` | `{file, text}` | folder only |
| `GET /memory-stores/:id/view/pictures` | | associative only: `{pictures: [{id, file, name, bytes, kept_at, session_id, description, described_by, looks: [{at, text}]}]}`, the pictures that agents looked at. `GET /memory-stores/:id/pictures/<file>` gives the bytes of one |
| `GET`, `POST /memory-stores/:id/view/<path>` | | associative only: the data of the view of the store. `GET /memory-stores-visualizer/index.js` and `style.css` give the files of the view |
| `POST /extensions/:id/review` | | starts the test run and review again; answers at once, progress arrives as events |
| `POST /extensions/:id/install` | `{gates?, grant_to_existing_cells?, despite_rejection?, note?}` | refused if not reviewed, if the files changed since the review, or if the reviewer rejected it and `despite_rejection` is not `true` |
| `POST /extensions/:id/reject` | `{note?}` | |
| `POST /extensions/:id/uninstall` | | takes the capabilities away and destroys the extension's machine |
| `DELETE /extensions/:id` | | forgets the record |

### The stream

`GET /api/stream?token=…` as a WebSocket. The control plane only sends; each message is JSON with a `kind`:

- `{"kind": "event", "event": {…}}`: a line that was just written to the event log.
- `{"kind": "live", "channel", "cell_id", "data"}`: things worth seeing as they happen and not worth keeping:
  `shell.started` (a command the agent began), `shell.output` (its output in pieces), `transcript` (a message added
  to the conversation with the model).
- `{"kind": "change", "what": ["cell", "machine", …]}`: records of those kinds changed; whoever shows them should
  read `GET /state` again. Bursts are gathered into one message.

### A terminal in a workcell

`GET /api/cells/:id/terminal?token=…` as a WebSocket opens a shell as the workcell's own user in its workspace: the
user's hands in the same box, behind the same boundary as the agent.

- Binary frames, either way, are the terminal's raw bytes.
- Text frames to the control plane are JSON: `{"input": "ls\n"}` or `{"resize": [columns, rows]}`.

## The workcell's channel

A workcell reaches the control plane one way: an HTTP request to `http://shellfiend.internal/`, a name that exists
only at the machine's proxy. The proxy knows which machine is asking from the source address and which workcell from
the proxy credentials in that user's environment, and passes the request to the control plane over a Unix socket.
There is no route from a machine to the interface's API.

| request | answer |
|---|---|
| `GET /caps` | the capabilities this workcell has, each with its gate, arguments and description, and `decided_by` when the gate asks for approval |
| `GET /whoami` | this workcell's boundary: network profile, approved domains, credentials (as placeholders), gates and who approves what they stop, memory scopes, the repositories opened to it, limits, `goal_from` (the user, or the workcell that stood this one up) and, for a workcell that may stand up workcells, how many of the count are used |
| `POST /call/<capability>` with `{"arguments": {…}}` | `{status: "ok", capability, result, gate, decided_by}` (200), `{status: "denied", capability, reason, gate?, decided_by?}` (403) or `{status: "error", capability, reason}` (500). A call that needs approval takes as long as whoever decides takes. `decided_by` is `user`, `nobody` or a deciding agent's id |

`sf` in the machine image wraps these: `sf caps`, `sf whoami`, `sf call <capability> key=value …` (also `--json`,
`--file key=path`), `sf status "…"`, `sf extension new <name>`, `sf extension submit <directory>`.

Built-in capabilities: `status.report`, `memory.read`, `memory.write`, `memory.remove`, `memory.list_stores`,
`memory.read_store`, `memory.search_stores` (the three read the stores that the workcell can read, a page at a time), `workspace.checkpoint`,
`github.pr.create_draft`, `browser.report`, `application.report`, `application.ask_for_the_user`, `extension.submit`. An installed extension adds `<extension>.<name>`.
An attached memory store adds the tools of its kind (`memory.recall` and the others for an associative store,
`memory.files.*` for a folder), to the level of the attachment; `store=<name>` says which store when there is more
than one.

Only a workcell the user gave it to has it, and not passed on to the workcells that one stands up:

| capability | arguments | answer |
|---|---|---|
| `user.ask` | `question`, `wait_seconds?` (at most 1700; left out, as long as the calling bash command allows; `0` returns at once) | `{answer, from: "the user"}`, or `{closed_without_an_answer: true, note}`, or `{question_id, answered: false, note}` when the wait ended first: the answer then arrives as a message. One question is open per workcell; calling again with the same question keeps waiting for it |

Only a workcell the user allowed to stand up workcells has these (DESIGN.md, "Workcells that stand up workcells"):

| capability | arguments | answer |
|---|---|---|
| `workcell.stand_up_beside_me`, `workcell.stand_up_on_its_own_machine` | `goal`, `name?`, `with_my_work?` (default true), `credentials?` (names separated by commas, or `none`; a subset of the caller's), `max_turns?`, `max_minutes?` (no higher than the caller's), `it_may_stand_up_workcells?` (default false) | `{workcell, machine, unix_user, state, started_from, stood_up_so_far, next}`; the new workcell is already running |
| `workcell.results` | `workcell?`, `wait_seconds?` (at most 1700; ends a few seconds before the calling command's own timeout) | `{workcells: [{workcell, state, result?, tests?, doing?, waiting_on?, machine, turns}], still_going, waited_seconds?, note?}`; `result` is the workcell's finish summary |
| `workcell.tell` | `workcell`, `text` | the message is delivered to a running workcell, or starts an ended one again with its transcript; refused for a killed one |
| `workcell.signal` | `workcell`, `signal` (`pause`, `resume`, `kill`) | `{workcell, state}` |
| `workcell.fetch_work` | `workcell` | `{branch: "from/<name>", commit, includes, next}`; the caller's checked-out branch is not changed |

Every one of these refuses a workcell the caller did not stand up, directly or through one it stood up. A workcell
that ends sends its summary to the one that stood it up as a message beginning `[from workcell <name>, which you
stood up; this is not from the user]`, unless that one is waiting in `workcell.results` at that moment.

The proxy's own questions to the control plane (`/proxy/connect`, `/proxy/request`, `/proxy/flow`, `/proxy/note`,
`/proxy/tcp`, on the same Unix socket) are answered in `server/channel.ts`; no workcell can ask them.

Added on 2026-12-08: the signal `set_memory_of_the_demiurge` (no target; `store`, `attached?`, `writes?`), and
`memory_of_the_demiurge` in the snapshot.

Signals added on 2026-11-28: `set_persona`, `attach_skill`, `detach_skill` (one agent), `set_persona_of_the_demiurge`
(no target); `spawn` takes `persona` and `skills`. The snapshot has `requests_in_line` (who the model serves and who
waits) and `library` (personas, skills, `skills_for_new_agents`, `persona_of_the_demiurge`, `offered_skills`). A model
endpoint takes `requests_at_a_time`. On the workcell's channel, `skill.submit` takes `{files}` and is what
`sf skill submit <directory>` sends.

Added later on 2026-11-28. Signals: `set_stays {cell, stays}`, `set_time_signal {cell, text, name?, one of
every_minutes | daily_at | in_minutes | at, signal?, on?}`, `remove_time_signal {cell, signal}`,
`set_demiurge_on_channel {channel, on}`, `set_channel_for_agents {channel, agents: ask_to_join | join_freely |
do_not_see_it}`, `archive_channel {channel}`, `restore_channel {channel}`, `set_monitoring {cell, of, on}`; `spawn` takes `stays`; `set_limits` takes `max_tokens_per_day`. The snapshot
has `time_signals`; a cell has `stays`, `minutes_worked`, `tokens_of_the_day`; a cell has `monitors`; a channel has `demiurge`, `agents_not_on_it`, `made_by_cell` and `archived_at`; a post can be
from `{kind: "demiurge"}`. On the workcell's channel: `time_signal.set`, `time_signal.list`, `time_signal.remove`,
`user.tell {text}`, all off unless given (a persistent agent gets them). Each agent has `channel.list`,
`channel.join {channel, why?}`, `channel.make {name}`, `channel.leave {channel?}` and `channel.archive {channel}`.
