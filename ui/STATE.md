# State of the interface

True as of 2026-11-26, with all five stages and the memory stores built: every route in `src/App.tsx` has its view, and none shows
"Not built yet" any more.

## Built and seen in a browser (loaded from the control plane on 8667, screenshot read)

- Frame: rail with counts, main area, the dock on every view (pending approvals on top; below them the signal console, or the workcell you clicked), the
  folded dock with its count, the amber bar across the top when an approval waits and the dock is folded, the
  "control plane unreachable" bar, toasts, the screen for a missing or refused token.
- Workcell grid (`src/views/Grid.tsx`): real cards for the two finished workcells with seal, state, result, machine and
  sharing, network profile, credentials, posture, tests, diff, usage, last three events, boundary alerts, signals.
- Approvals (`src/views/Approvals.tsx`): a pending approval was created (at the time with `sf call memory.propose`,
  which no longer exists: memory is written without asking now; any held request shows the same way),
  shown in the dock, on the card and on the Approvals view, and decided with "Allow once" and a note from the page;
  the waiting call returned and the decision is listed under recent decisions.
- Signal console (`src/views/Dock.tsx`): a typed sentence compiled to two proposals, the one that widens access
  marked with the seal; not yet confirmed from the page (that is exercised in stage 3).

- Workcell detail (`src/views/Workcell.tsx`, `Terminal.tsx`, `Timeline.tsx`), all seven tabs on a finished workcell:
  activity (the transcript, commands with output and exit code, the agent's closing report as a labelled block),
  terminal (xterm over the WebSocket; a command was typed from the page and its output came back), diff, tests (last
  result, earlier runs), checkpoints, boundary (posture, the capability map in three columns, machine facts with the
  shared-machine statement, network panel, credentials, capability gates, limits), and the workcell's own timeline
  with family filters and text search.

- Open a repository (`src/views/OpenRepository.tsx`, route `repository`): a typed path opened from the page; the
  directory browser of this computer with repositories marked and openable; the recent list; the facts of the open
  repository (branch, head, uncommitted files with the note that clones take what is committed, remotes, branches).
- Spawn (`src/views/Spawn.tsx`, `Plan.tsx`, route `spawn`): the form on the left (work, boundary, capability gates,
  model and limits) and on the right what would be created, recomputed from `POST /api/spawn/plan` on every change:
  posture with the seal, the facts, the capability map. Seen with three workcells on tide-clock. Creating from the
  button was not pressed yet (it is part of the end-to-end exercise).
- The console's compiled spawn proposal: the spec's demo sentence compiled with tide-clock open and showed the folded
  plan (posture, workcells, repository, machines, root, network, credentials, the allowed / gated / denied counts)
  above "Apply it", with the link that hands it to the spawn form.
- Voice: the Talk button held with Chromium's fake microphone playing a recorded "Gear up"; the button showed
  "Listening", the recording went to `/api/voice/transcribe`, the text came back and was compiled like typed text.

- End to end from the page (stage 3 and 4 together): tide-clock opened; the spec's demo sentence compiled and applied
  with "Apply it"; three cards appeared running on one new shared machine; one was opened while its agent ran (live
  transcript, "the model is thinking", the tell form); a command typed in its terminal; its diff read; "kill attempt-2
  and attempt-3" typed in the console, applied, both cards show killed; "Pause all" / "Kill all" present while running.
- Repository cockpit (`src/views/Repository.tsx`, route `repository`; `repository/open` is the open view): the facts
  of the repository, its branches with workcell branches marked, the three attempts side by side (goal, state, tests
  with the command, diff stats, branch, posture, cost, top files, result, marks); two picked and their diffs shown
  next to each other with the table of which files each touched; "Land" pressed for attempt-2 from the page, the
  branch appeared under Branches and the card got "branch landed in your repository".
- Browser wall (`src/views/Browsers.tsx`, route `browsers`): tiles for workcells with a browser, "All workcells" for
  the rest; a browser opened from a tile on https://example.org/ (labelled untrusted public web) and on
  http://localhost:8000/ served inside the machine (labelled local preview); driving one tile: open a URL, click at a
  point, type, Enter, wheel scroll, back. Each arrived as `browser.user_action` in the timeline.
- An approval raised in a workcell while the repository view was open: it showed in the dock and the rail count,
  and was allowed with a note from the dock; the waiting call in the workcell returned.

- Extensions (`src/views/Extensions.tsx`, route `extensions/<id>`): the list in three groups (waiting for a
  decision, installed, rejected); one extension's page with what it may reach, the checks on the files, its own test
  run with the hosts it reached and was refused, the reviewing model's verdict and findings, its files, and the gates
  to choose before installing. From the page: a review started again and watched while it ran, an extension
  installed, one rejected by the user, one the reviewer rejected installed anyway (only after ticking the box that
  says so), one uninstalled.
- Broker settings (`src/views/Broker.tsx`, route `broker/<tab>`): a credential stored, changed and removed (removal
  asks twice); a model added and removed; the model that compiles signals switched and switched back; the "Who decides" tab
  (the three standing choices clicked; a rule, a deciding agent and the starting gates rendered); the "Memory" tab
  (scopes, notes, history, "what changed" and Undo clicked; "Back to here" only as far as its confirmation).
- Workcell boundary tab: the panels for memory scopes, repositories it may change freely, and who decides what is
  held. Setting "nobody" for the workcell was clicked and arrived in the signal console as a proposal that widens
  access; the other two panels were only rendered.
- Spawn: the selects "When a gate holds a request" and "Its repository" were rendered, not used for a spawn.
- Machines (`src/views/Machines.tsx`, route `machines/<id>`): the list, one machine's facts, load, its workcells as
  Unix users, the network panel (profile, approved domains, gates, upload budget) and private destinations. From the
  page: a domain allowed, a private destination added, a throwaway machine destroyed (asks twice). A change that
  widens access is not applied by the control itself: it lands in the signal console as a proposal marked "widens
  access" and waits for "Apply it" there.
- Global timeline (`TimelineView`, route `timeline`): family filters, workcell and machine selects, text search, follow.
- Grid cards: paused and killed from the card's own buttons; spawned from the form's create button; "A goal each"
  with two goals onto a machine that was already running.

- Party and raid layouts of the grid (`src/views/Grid.tsx`), with nine workcells running on the local model: the
  switch clicked both ways; raid frames grouped by repository with a line kept together; a frame picked and its
  card shown in the column beside; the "Needs you" strip with a decision waiting, then with one failed line and
  eight finished ones folded into a single line; the marks on cards and frames; "n need you" in the rail.
- "How you are told" (`src/views/Broker.tsx`, route `broker/alerts`): the three ways in the cockpit, the command
  and two web addresses (set through the API, shown in the form), the four numbers, the test alert button.
- Workcell boundary tab: the panel for standing up workcells, and the table of the workcells one stood up.

- A workcell's question (`QuestionCard` in `src/views/Approvals.tsx`): in Approvals, in the dock, as a chip on the
  grid's "Needs you" strip and on the workcell's page; answered from the Approvals page, after which the workcell
  went on and finished.
- Groups and rules by scope: the group form and the rules "set for…" on a workcell's boundary tab, with the rules
  from its line and its group shown read-only and linked to where they were set; "Groups" under Broker settings →
  Who decides, with members, rules and gates; the group field in the spawn form and the group fact in the plan.
- "Quiet hours, and saying it again" under "How you are told".
- Broker settings → Other devices: the switch, the link as text and as a QR code, the certificate's fingerprints,
  "Forget other devices". The cockpit loaded through `https://192.168.2.200:8667` at phone size (390 wide: grid,
  rail drawer, console, approvals, spawn) and tablet size (820 wide: raid layout with the picked frame's card).
- With the stream refused (`--no-stream`): the rail says "asks every 4 s" (it was "asking every 4 s" at the time), and a change made from outside
  showed on the page within that time.
- The seven themes (`:root[data-theme]` in `src/styles.css`, picked from the swatches at the foot of the rail, kept
  in local storage as `shellfiend-theme`): `doomroom` (red on black, the default), `common`, `magic`, `rare`,
  `epic`, `legendary`, `high-heavens` (light). The sigil in the head takes the theme's accent.

- The dock follows the workcell you click (`src/views/DockForOneWorkcell.tsx`, `src/what_was_said.ts`,
  `src/views/Talk.tsx`; `selectedCell` in `src/store.ts`). Pressed in a browser against real workcells on the local
  model: one click on a frame (raid) and on a card (party) turned the dock to that workcell, with its result,
  tests, diff, turns, reasons and harness buttons on top, what was said in the middle, the box at the bottom. An
  order typed there and sent with Enter started a finished workcell again, and the agent's reply showed in the dock
  (it appended a line to a file and said which). "Speak" was held with a recorded "Gear up" as the microphone: it
  went to the agent as it was heard, and the reply showed. With "Speech waits in the box" switched on (the line
  under the box; `shellfiend-heard-for-an-agent` in local storage), the same recording landed in the box and went
  only when Enter was pressed. "Next" and the console's "N need you" were pressed: the
  dock moved to the next workcell that needs you, the one it left was marked seen, and the card was scrolled onto
  the screen. A killed workcell showed a shut box that says to fork it. A workcell's own view turned the dock to it.
  At phone width a tap on a frame opened the sheet on that workcell. The folded strip and the phone's top bar show
  their microphone (rendered; not pressed).

- Memory stores (2026-11-26; `src/views/Memory.tsx`, `src/memory_visualizer.ts`, `src/memory_visualizer_words.ts`,
  `src/memory_visualizer.css`; route `memory`, `memory/<store id>`, `memory/<store id>/<tab>`). Seen with scratch
  stores only:
  - The list: each store with its kind, what it holds, the workcells it is attached to, and what it does with no
    tool call ("keeps the work of 1", "gives related lines to 1"). "New memory store" opens a form with the three
    kinds; an associative store was made from it.
  - The page of an associative store: Contents is the view of the store in a frame, from `memory_service/visualizer` since 2026-12-10 (Overview,
    Graph, Pages, Recall, Settings were each opened; the Graph and Pages views were looked at again after a
    consolidation pass gave 2 facts and 1 entity). Search ("Find related lines" and "Follow connections", and a
    box to keep a line), Workcells (attach, the level of the tools, the two switches), History (each change with
    its author) and Maintenance (start a consolidation pass) were opened. On 2026-12-10, after the engine moved into Shellfiend, each view was opened again in a test browser on a store with 88 facts, a page was opened, and a search was run. The switch and the time of the daily pass on Maintenance were looked at and not clicked. Pressed on a store made for that
    purpose: Attach, "Put it in the store", "Find related lines", "To before this" and "To after this" with their
    confirmation (0 lines, then 1 line again), Detach, "Change the name", and Remove with its confirmation. The
    same page was looked at in the light theme.
  - The page of a folder store (file list, read, search, new file) and of a notes store (the notes view that was a
    tab of Broker settings before; `broker/memory` still opens it).
  - The spawn form: the panel "Memory stores" with the stores that exist and "Make a new memory store for this
    workcell". One real spawn was done with a new store; the plan showed the row "Memory stores" with the chip
    "new", and the new store was in the list afterwards with the lines of that workcell.
  - The workcell page: the block that shows the stores of the workcell.
  - The words of the engine's visualizer that name the Hermes persona, the night and sleep are replaced when the
    frame loads; the Continuity view is taken out. The engine's styles load after `memory_visualizer.css`, so a rule
    there needs a higher specificity to win (for example `.sm-model-role.sm-model-role`).

Pictures of all of this are in the session scratchpad under `ui_screenshots/` (`stage1_` to `stage5_`, `e2e_`,
`exercise_`, and one per view as `view_NN_`).

## Added on 2026-11-28 (seen in pictures unless said)

- The words: each card is an "agent", the place is a "workcell"; the page is "Agents" (route `#/workcells`).
- Dock: the strip "Model" with the line of requests; the conversation with the Demiurge (replies, earlier turns,
  where the sentence is while it waits).
- Personas page (route `personas`), with the persona of the Demiurge. The select for the Demiurge was not clicked.
- Extensions page with the tabs Skills and Tools (`extensions/skills[/<id>]`, `extensions/tools[/<id>]`); a skill that
  an agent offers at `extensions/skills/offer/<offer id>`. "Put it in the library" and "Reject" were not clicked in a
  browser; the routes behind them are tested.
- Agent page, Boundary tab: the panel "Persona and skills". Spawn form: persona and skills.
- Browser wall: a click is placed from the drawn picture, not from the frame. Not tested with a real click.

## Added late on 2026-11-28

- Seen in pictures with real data: the group "Persistent agents" on the Agents page; the panels "When its work is done"
  and "Time signals" on the agent page; the persistent choice in the spawn form; time signals on the map (left side);
  the Demiurge on a channel with a real conversation; map pan and zoom; the panel "Speech" in Demiurge settings.
- Not clicked: the controls of those panels (the signals behind them are tested), the disabled "Talk" button, the row
  "No memory store of its own" in the plan. Audio from the speaking server was never heard: a headless browser has no
  sound. The route that gives the audio was checked by turning its output back into text.

## Test command of a repository, checkpoints of each repository (2026-11-29, clicked)

- Repository page: the panel "Test command of this repository" (set with the Enter key, seen in the snapshot).
- The mark of the tests says "command of the repository" or "command of the agent" (not in the tab label). The
  Tests tab shows each repository when more than one ran.
- Checkpoints tab: the commit of each repository. The list is read again after a checkpoint (before, it was not).
- Clicked with a real browser: the tabs of the repositories in Diff, "Land" for one repository, "Give one more
  repository", "Save a checkpoint", "Land all", "Roll back", "Add a repository" in the spawn form and "Make and
  start 1 agent". "Fork" was opened and not sent (the suite tests a fork with three repositories).
- Not clicked: the switches of a time signal, "Talk" with a microphone.

## The map: agents use machines (2026-11-28, seen in pictures)

- A machine is not a box around its agents any more. The agents are the middle column, each in the frame of its
  workcell. Each machine is a chip in the group "Machines" at the right, with a line from each agent that uses it
  (a helper has no line of its own). Web traffic and refusals go from the agent to the web.
- Seen in pictures with three agents on three machines, and with a machine selected. Not seen: a helper, the "made"
  line between a captain and a workcell on a different machine, many agents.

## Several repositories in one workcell (2026-11-28, type check only)

Built to the types of the server (`Cell.more_workspaces`, `SpawnPlan.more_repos`, the `repository` query of the diff,
the signals `land` with `repository` and `add_repository`). Nothing here was seen in a browser and nothing was
clicked. A workcell with one repository must look as before.

- `api.ts`: `repositoriesOf(cell)`, `workspaceFor(cell, repoPath)`, `repositoryQuery(cell, workspace)`.
- `store.ts`: `diffs` keeps the first repository. `diffsOfMore` keeps each other repository by `diffKey(cell id,
  repo_path)`, and `refreshDiff` reads them after the first. `diffOfRepository` and `changedFilesOf` read both maps.
- Agent page: the Diff tab has a row of the repositories (name and count of changed files) and "Land" for the one that
  is selected, with the chip "branch landed" from `workspace.landed` and its `details.repo`. The row of signals has
  "Land <name>" for each repository and "Land all". The Boundary tab lists each repository in the Machine panel and
  has "Give one more repository" (not for a helper or an extension). The Checkpoints tab and the memory scopes use
  all the repositories.
- Spawn form: "Add a repository" under the repository, sent as `more_repo_paths`. The plan shows "More repositories".
- Agents page, dock, map and Repository page count the other repositories. A card shows "Repository: first +N" only
  when there is more than one. The Repository page shows the branch and the diff of the repository of the page.

## Built and not seen in a browser

- Cards for waiting workcells; the inline tell / fork / checkpoint input; pressing "Pause all" / "Kill all".
- Workcell detail: rolling back to a checkpoint, changing a capability gate or a limit from the boundary tab.
- Spawn: capability gate changes in the form.
- Repository cockpit: the draft pull request mark (it reads `capability.*` events and approvals for
  `github.pr.create_draft`; no draft was opened from the page, since that needs a real GitHub repository), a compare
  where one side has no diff.
- Browser wall: closing a browser from a tile, tiles refreshing while an agent browses (no agent was browsing).
- Voice: the messages for no microphone, a refused microphone and an unreachable speech-to-text server; speaking
  pending approvals aloud (the toggle in the dock head).

- The dock on one workcell: an order that does not go (the "did not go" entry and "Put it back in the box"), an
  order waiting on a paused workcell ("not read yet"), the microphone on the folded strip and on the phone's top
  bar, the microphone beside Tell in a workcell's own view, and a long message unfolding when pressed. No real
  microphone has been used: the voice was a recording fed to a browser without a screen.

- Alerts: nothing in "How you are told" was clicked (its settings were written through the API). The sound, the
  desktop notification and the spoken line were never heard or seen: the pictures come from a browser without a
  screen or speakers. "Seen" and "Seen all" on the strip, "Pause these" / "Kill these" on a raid group, and
  opening a workcell by double-clicking its frame were not pressed.
- Standing up workcells: the selects in the spawn form and on the boundary tab were rendered and not used.
- Groups, rules by scope, quiet hours and repeating: rendered and read; none of their buttons was pressed (the
  same changes were made by signal and through the API). "Close without answering" on a question was not pressed.
- Other devices: the switch and "Forget other devices" were not pressed in a browser (both run in the tests). No
  real phone, tablet or Safari has opened the cockpit; the sizes were set in headless Chromium.

- Memory stores: a change of the settings of a store was not saved from the page. The controls of a folder store
  (new file, Edit, Search) and the switches of an attachment were not pressed; the consolidation pass was started
  through the API and not with its button. The message for a computer with no Python environment for the
  associative kind was not seen.

## Known rough edges

- The settings page of an associative store shows the engine's own descriptions (103 of them) with only the names
  replaced. The card "Last line captured" shows the id of a workcell and not its name. A search result shows a
  kept line as the engine keeps it, so a line with many commands is a long block of text.

- The layout choice is kept in the browser's local storage (`shellfiend-grid-mode`), like the other three below.
- A browser stays silent until the page has been clicked once, so the first alert after opening a tab makes no
  sound. Desktop notifications need the browser's permission, asked for from "How you are told".

- Agents commit `__pycache__/*.pyc` now and then, and the diff views show them as files like any other.
- Creating or destroying a machine changes this computer's network interfaces, and Chromium then drops connections
  it is in the middle of opening (`ERR_NETWORK_CHANGED`). `call()` in `src/api.ts` tries a read three times for that
  reason. A write is not repeated; one that fails this way shows "The control plane did not answer."
- The open repository, whether the signal console is open and whether approvals are spoken are kept in the browser's
  local storage, so they belong to the browser and not to the control plane: another browser starts on "Open a
  repository".
- One JavaScript bundle of about 600 kB; nothing is split or loaded late.

## Backend changes made for the interface

- `server/signals.ts`: `applySignal` computes `widens = loosens(signal)` before applying, so the result of a signal
  that changed the record it compares against is still marked correctly.
- `server/api.ts`: `GET /api/cells/:id/diff?summary=1` returns `{stat, files, commits, truncated}` without the patch
  text; a workcell without a repository gets `{diff: "", stat: "no repository", files: [], commits: [], truncated: false}`.
- `server/spawn.ts`: `publicCell` adds `posture_legs: {private_data, untrusted_input, ways_out}` (booleans) next to
  `posture_level`, so a card can draw the seal without a request per workcell.

## How to build and look

    cd ui && npm run build            # tsc --noEmit, then vite build into ui/dist, which the control plane serves
    . <scratchpad>/dev_env.sh && node scripts/screenshot.mjs <route> <file.png> [--size 1440x900] [--do "<steps>"]
                                      # steps: click= hover= type=<sel>=<text> keys= press= wait= waitfor= scroll=<sel>=<px>
                                      #        select=<sel>=<value> go=<route> shot=<file.png> down=<sel> up=
                                      #        clickat=<sel>=<fx>,<fy> wheel=<sel>=<dy>
                                      #        clickinframe=<sel> typeinframe=<sel>=<text> (inside the frame of
                                      #        the visualizer; a store page needs --wait 5000 or more)
                                      # "text=" finds the first text that holds the words, in any element and any
                                      # case. For a button, write click=button:has-text('Attach').
                                      # --audio <file.wav> plays a recording into the page's microphone
                                      # --theme <key> sets the theme; --other-devices loads through the door on
                                      # the local network; --no-stream makes the WebSocket fail at once

- Channels page, panel "Telegram": "Connect with a code" starts a sign-up; while it waits, the panel shows the code to
  scan (`QrCode` from `Broker.tsx`), the link, the code and the minutes left, with "Stop". The form for the id of a
  chat is under "Connect with the id of a chat". Seen in one picture with a stand-in for Telegram; not clicked.

- Tests of a workcell: when the test command failed and the Demiurge ran it on the start state also, `TestsMark`
  (not the short one) adds " · failed before the agent also", and the Tests tab has a note and the output on the
  start state (`Cell.tests.failed_at_the_start`, `summary_at_the_start`). When the command passed on the start
  state, the tab says that the changes of the agent caused the failure. Built from the types; seen in the pictures
  instance with a real model (see the report of 2026-11-29), not clicked more than that.
