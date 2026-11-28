# Shellfiend: Doomroom Overdrive — design

The name sounds like a 1996 shareware title that shipped on a magazine cover disc. It stays.

Shellfiend is a control plane for agents that do real work on a real machine. Each agent (a **workcell**) gets a
shell, a clone of the repository, a browser and a network, and is left alone inside that. What is governed is the
edge: what leaves the machine, what credentials are used, what lands in the user's repository, what becomes public.
The spec's line for it is "Autonomy inside the machine. Zero trust between machines."

This document says how the thing is built, what was decided and why, what has been run and what has not.
`docs/RESEARCH.md` is the research behind the decisions, with a source link on every claim. `docs/API.md` is the
HTTP and WebSocket surface the UI uses.

## The shape

    user's browser ── HTTP + WebSocket ──► control plane (one Node process on the host)
                                             │  records, events, gates, broker, signals, agent loops
                                             │  unix socket
                                             ▼
                                           proxy (one container, mitmproxy + boundary_addon.py)
                                             ▲  the only route out of any machine
              ┌──────────────────────────────┴───────────────┐
        machine (container, private /28 network)        machine …
          workcell = Unix user                            workcell
          workcell = Unix user

- **Machine**: a Docker container on its own `--internal` network whose only neighbour is the proxy. A machine is a
  trust zone: one network profile, one set of limits, one decision about whether workcells get root.
- **Workcell**: a Unix user in a machine with a home directory, a clone of the repository on its own branch, a
  token that identifies it to the proxy, and a goal. Several workcells can share a machine.
- **Proxy**: terminates TLS with a certificate authority made for this install (machines trust it; nothing else
  does). The addon holds no policy. For every connection and request it asks the control plane and does what it is
  told. If the control plane does not answer, the request is denied.
- **Control plane**: `server/`. Holds every record and every secret. Nothing in a machine can reach it except
  through the proxy's magic host `http://shellfiend.internal/`, which is how the `sf` command inside a workcell
  asks for things.
- **Agent loop**: `server/agent/loop.ts`. It runs in the control plane, not in the machine. The model gets two
  tools, `bash` and `finish`; `bash` is a `docker exec` as the workcell's user. The model's API key is therefore
  never inside a workcell, and a workcell needs no route to a model provider.

### Why a minimal harness

The agent is a model, a shell and a goal. Everything else a harness usually provides (file tools, search tools,
browser tools, a planner) is a program the agent can run or write in its shell: `sf browser …`, `git`, `rg`,
whatever it installs. The harness is configurable per workcell only in the sense that matters: which model
(any OpenAI-compatible endpoint, or Anthropic's), and what the machine around it allows. There are no
specialist agent roles. Three workcells on one task are three attempts, not a researcher, a coder and a critic.

One thing the harness does not leave to the model is the claim that the work is done. `finish` takes a
`test_command`, and the control plane runs that command itself in the workspace before it accepts the finish. If it
fails, the output goes back to the agent, once, as the answer to its `finish` call; a second `finish` is taken as
it is, with the failed run on the workcell's card. This was added after a full test run on 2026-11-25 in which the
local 27B committed only a `.gitignore`, never touched the broken file and finished with "verified the tests now
pass". The control plane's own run already showed the truth on the card; now the agent gets to see it too before
it is allowed to stop.

### Why Unix users in one container

It is cheap (a workcell is a new user and a clone, a couple of seconds), the workcells can share a toolchain and a package cache,
and each one's processes, files, network use and upload budget are attributable to it.

**It is not a wall.** Unix users in one container separate honest programs from each other. A workcell that sets
out to attack its neighbour has the whole shared kernel, `/tmp`, localhost and (when the machine gives workcells
root) everything else to work with. No agent product uses this as its isolation mechanism (RESEARCH.md §3). So:
workcells that share a machine are separated for attribution; workcells that must not trust each other, or that
read untrusted content while a neighbour holds a credential, go on separate machines. The spawn form offers both
and the boundary view says which one you have.

## The five gates

Every crossing of a machine's edge goes through `passGate` (`server/gates.ts`) at one of five levels:

| level | what happens |
|---|---|
| free | passes, not recorded |
| logged | passes, recorded on the timeline |
| cleared | held; a deciding agent answers unless the user said otherwise |
| approval | held; the user answers unless they said otherwise |
| never | refused |

Most things are free or logged, because a system where everything waits for a click is a system nobody uses. What
is held by default is short: writing with a stored credential outside a repository the user opened, sending a
large amount of data, installing an extension. Changing the boundary itself is not available from inside a machine
at all.

Two things were held in the first version and are not any more (the user's call, 2026-11-25). Writing memory:
an agent that is given memory should use it, and what keeps that safe is that every change can be undone (see
Memory below). Opening a draft pull request: a pull request is itself the review step, so holding it for review
first asks the same question twice. Both are `logged` by default and can be set to anything.

"Allow for this task" records a grant on the workcell for that kind of crossing, so the same request passes as
logged for the rest of the task. Grants can be revoked.

### Who decides what is held

The gate says *whether* a crossing is held. A separate setting says *who* answers when one is
(`server/deciders.ts`): the user, a **deciding agent**, or nobody, in which case it goes through and is logged.

- A rule is a crossing key, or a prefix ending in `*`, mapped to who decides: `capability:github.pr.create_draft`,
  `web.send:*`, `credential:github:read`, `repository:github:owner/name`, or `*` for everything.
- Rules live at four scopes, and the nearest one that speaks wins: one workcell; a workcell together with the
  ones it stands up (its line); a named group of workcells; standing (every workcell, now and later). Within a
  scope the longest matching pattern wins.
- A group is a name on a workcell (`set_group`, or `group` in a spawn). A workcell that is stood up starts in the
  group of the one that stood it up. A group's rules are read at the moment a request is held, so they hold for
  whatever is in the group then. A capability gate set for a group is written to its current members and kept for
  the ones created in it later.
- With no rule, `cleared` goes to the deciding agent that ships (the reviewer) and `approval` goes to the user.
- `never` is refused whoever decides, a capability a workcell does not have stays absent, and network profiles,
  the private-address block and the upload budget are not touched by any of this.

So "just let me do whatever I want, stop asking me" is one standing rule, `* → nobody`. It is said in the signal
console in those words, compiled to `set_who_decides {about: "everything", who: "nobody"}`, shown as a proposal
that widens access, and applied when the user confirms. "Ask me again" takes it away.

A deciding agent is a name, a model and instructions in the user's own words ("Allow draft pull requests that only
touch docs or tests. Ask me about the rest."). It sees the workcell's goal, the crossing, and (marked as untrusted
data) the recent commands and the start of the payload. It has no tools. It answers allow, deny with a reason, or
`ask_human`, which hands the request to the user; if it cannot be reached or answers anything unexpected, the
request also goes to the user. Every decision it makes is an approval record with its name, model, verdict and
reason, listed with the user's own decisions.

### What a deciding agent is and is not

Published numbers put a reviewing model's miss rate between roughly 2 and 40 percent against submissions that try
to hide (RESEARCH.md §6.2). So a deciding agent is a filter in front of enforcement, never the enforcement. The
upload budget, the credential binding and the private-address block hold whatever it says.

Not done: the research recommends a reviewer that is a different model from the author. Out of the box both are
the one local model. Each deciding agent has its own model setting.

## What crosses the boundary, and how

**Reading the web.** Decided by the machine's network profile: `none`, `localhost_only`, `approved_domains`,
`package_registries_via_proxy`, `public_web_via_proxy`, `open_egress_guarded`. Private, loopback, link-local and
host addresses are refused after name resolution and again on the address actually connected to, with a
per-machine allow list for the exceptions.

**Sending.** Any request with a body, or a query string that carries data, is a send. Small sends count against a
per-workcell upload budget (2 MB by default). A send over 64 KB, or one that crosses the budget, moves up to the
machine's gate for large sends (cleared by default). This is the answer to "private source plus open web": it
cannot be made impossible without removing the web, so it is metered, reviewed and visible.

**Credentials.** A secret is stored in the control plane and never written into a machine. A workcell that has been
granted one sees a placeholder (`sf-placeholder-…`) in its environment. When a request carrying the placeholder
leaves for a host the credential is bound to, the proxy swaps in the real value, and removes it from anything that
comes back. A placeholder sent to any other host, or by a workcell that was not granted it, is refused. Reads with
a credential are logged; writes default to approval, except inside a repository the user opened to that workcell
(`allow_repository`), where they are logged. Two limits of an opened repository: what the token itself may do is
the outer limit, since the broker only swaps it in; and a request that is not addressed to one repository
(GitHub's GraphQL endpoint) still goes by the credential's write gate. Known limits of placeholder swapping (signed requests, tokens
whose format the client validates, endpoints that reflect headers) are in RESEARCH.md §1.3.

**Capabilities.** Named operations the broker performs on a workcell's behalf, called with `sf call <name>
key=value`. Built in: `status.report`, `memory.read`, `memory.write`, `memory.remove`, `workspace.checkpoint`,
`github.pr.create_draft`. An attached memory store adds the tools of its kind (see "Memory stores"). Each has a gate per workcell, and the gates a new workcell starts with can be changed
(`set_default_capability_gate`). The draft pull request is the model case: the workcell asks, and the broker
pushes the branch and calls the API with a token the workcell never held. MCP servers, if wanted, are one way to implement a
capability; they are not the core of anything here.

**Work.** A repository enters a workcell as a git bundle and leaves as a branch in a bare "landing" repository per
workcell. *Land* fetches that branch into the user's repository. It checks nothing out and merges nothing. The
user's working tree is never touched by a workcell.

**Memory.** `server/memory.ts`. Memory is a git repository held by the control plane, outside every machine. It is
not one pool: notes live in scopes (`user` for the user's own notes, one scope per repository, and any short name
the user makes up), and each workcell has a list of scopes it reads and a list it writes. By default it reads the
user's notes and its repository's, and writes its repository's. A workcell writes and removes notes without anyone
approving (`memory.write` and `memory.remove` are `logged`). Every change is a commit with its author, the user
can read what changed, undo any one change, or put a scope back to how it was at an earlier point, and no workcell
can rewrite that history. Notes are one of three kinds of memory store; see "Memory stores" below.

## Posture

`server/policy.ts` computes, for each workcell, from the same records the proxy enforces:

- the **capability map**: what is allowed, what is gated and by whom, what is denied;
- the **posture**: whether the workcell has private data, whether it reads untrusted input, and what ways out it
  has, summed up as *contained*, *bounded* or *exposed*, with a sentence saying why.

Nothing in the boundary view is drawn by hand. A spawn's plan is the same computation run on a machine that does
not exist yet, which is how the environment can be shown before anything is created.

The three-legs framing is the accepted one: private data, untrusted content and an outbound channel together allow
exfiltration, and only removing a leg prevents it (RESEARCH.md §2). Not done: taint that sticks once a workcell has
read untrusted content, and always naming the cheapest change that would lower the level.

## Signals

Everything the user does to a running system is a **signal**: a small structured record such as
`{type: "kill", cell: "attempt-2"}` or `{type: "allow_domain", machine: "tide-clock", domain: "docs.python.org"}`.
Buttons send signals directly. Typed and spoken instructions are compiled into signals by a model and shown as
proposals, each with a sentence saying what it will do. Nothing compiled is applied until the user confirms it.
Whether a signal widens access is decided by code (`loosens`), not by the model, and is recorded with the signal.

A `spawn` proposal carries its full plan. "Spawn three workcells to fix this failing test. Let them use public web
docs through proxy. No secrets. No pushes." becomes one spawn signal with three goals, the public-web profile, no
credentials and the pull request capability denied, and the user sees that environment before approving it.

Speech goes to a local speech-to-text server and from there down the same path as typed text.

## Workcells that stand up workcells

A workcell can be allowed to stand up workcells of its own: it writes a goal, a new workcell with its own agent
works on it, and the first one reads back only the summary. That is the reason for it. A long task split this
way keeps the parent's context for the plan and the results, and each part's reading, false starts and tool
output stay in a transcript the parent never sees.

**It is off unless the user gives it**, to one workcell, in a spawn, or as what new workcells start with. There
are two capabilities, and a workcell can hold either or both:

- `workcell.stand_up_beside_me`: the new workcell is another Unix user on the same machine. A couple of
  seconds, the same toolchain and caches, and the same caveat as any shared machine: attribution, not a wall.
  The two share `/tmp` and the machine's CPU and memory.
- `workcell.stand_up_on_its_own_machine`: a new machine with the same image, limits and network settings as the
  parent's, for work that should not sit next to the parent (it reads untrusted pages, it wants root, it would
  fight over ports). The machine exists for that workcell and is destroyed when the workcell is removed.

Four more come with either one: `workcell.results` (read or wait for summaries), `workcell.tell` (send one a
message, which restarts it if it had ended), `workcell.signal` (pause, resume or kill one) and
`workcell.fetch_work` (bring one's commits into the caller's clone as the branch `from/<name>`). They reach only
workcells the caller stood up, directly or through one of those. Taking the ability away removes the two and
keeps the four, so results can still be collected.

What holds, whatever the agent asks for:

- **No more than its parent.** The new workcell gets a copy of the parent's capabilities (without the ability to
  stand up workcells, unless the parent passes it on), credentials that are a subset of the parent's (all of them
  if it does not say), the parent's rules for who decides, memory scopes and model, and limits no higher than the
  parent's. It cannot name a different network profile. Grants "for this task" are not passed on.
- **One count for the whole line.** `max_workcells_stood_up` (4 unless the user says otherwise) is kept on the
  workcell the user created and counts every workcell under it, at any depth, running or ended. Only the user
  frees a place (by removing a workcell) or raises the count. Each stood-up workcell has its own turns, minutes
  and tokens, so the line as a whole can spend up to (1 + the count) times the parent's limits. The plan and the
  signal's sentence say so.
- **Its goal is an agent's words.** The new workcell is told its goal comes from another workcell. A deciding
  agent asked about one of its requests is shown the goal the *user* gave at the top of the line as the user's,
  and the workcell-written goal inside the untrusted block. Results and messages between workcells are marked
  "this is not from the user" on both sides.
- **Work moves through the host.** `with_my_work` (the default) starts the new workcell from a checkpoint of the
  parent's workspace; `fetch_work` brings commits back. Both are git bundles carried by the control plane. Homes
  stay private to their Unix users, on one machine or two.
- **Kill reaches down, pause does not.** Killing a workcell kills what it stood up. Pausing it leaves them
  running. A parent that calls `finish` while some are still going is told so once.
- A parent that has ended is not started again by a result arriving. The result is on its timeline.

Standing up a workcell is gated like any capability: `logged` by default, or `cleared`/`approval` if the user
wants each one looked at first. The signal is `set_standing_up_workcells` (`where`: no, beside_it,
on_their_own_machines, both); in a spawn it is `may_stand_up_workcells`. The code is
`server/workcells_standing_up_workcells.ts`.

## Helpers: agents in the workcell of their captain

Decided with the user on 2026-11-27. The usual way for an agent to get help is a helper, not a separate workcell.

- A helper is an agent that works in the workcell of the agent that started it, on the same files, at the same
  time. A separate workcell (beside it, or on a machine of its own, as in the section above) is the option for when
  there is a reason: work that would disturb the files, or that needs its own services.
- In the records a helper is a `Cell` with `in_workcell_of` set to the agent that owns the files. It has a Unix user
  of its own. The user said that one Unix user would do; a user for each helper was chosen because the rest of
  Shellfiend tells agents apart by Unix user: who made a request to the broker, whose web request the proxy sees,
  and whose processes to stop. With one user for all, a helper could not be stopped alone and its requests could
  not be told from those of its captain.
- The files are shared through a Unix group. `shareTheWorkspace` in `server/machines.ts` puts the two users in one
  group, gives the workspace to that group with setgid on its directories, and sets `umask 002` in the `cell.env`
  of both, so that each can change what the other wrote. Git gets `core.sharedRepository group`, and the helper
  gets `safe.directory` for the workspace. `~/work` of a helper is a link to the workspace.
- There is no lock on files. The user's words: "this is a thing that happens in multi-process computing all the
  time, even with a single user". The first message that Shellfiend writes for a helper tells it who else works on
  the files and not to reset or check out over work that is not its own.
- What a helper starts with is a choice of the agent that starts it. It always gets only its first message of the
  conversation. By default it has the notes and memory stores of its captain. `with_my_memory=false` gives it none,
  for a helper that must judge, review or research with nothing that colors it.
- An agent cannot start a helper unless the user lets it (`workcell.start_helper`, off unless given). A helper
  cannot start helpers unless its captain says so, and all of them draw on one count.
- Limits are in tokens. The user: "turns are kind of arbitrary. Tokens are a more economic thing". A new workcell
  has no limit in turns (`max_turns: 0`); the field still works when a test or a script sets it. A helper can get
  `max_tokens`. An agent can get `max_tokens_with_helpers`: one amount for it and all the agents under it together.
  Neither is on by default.
- A checkpoint, a rollback, a fork and "land" are for the workcell that owns the files. Given to a helper, the
  signal is refused with the name of that workcell. When a helper ends, the checkpoint is made for the owner.
- When a workcell is removed, its helpers are removed with it.
- When the user asks the Demiurge for work that needs several agents, one agent is in charge. The Demiurge makes
  that agent and its workcell, lets it start helpers, and says in its first message that the user wants several
  agents. The Demiurge does not divide the work itself.

## Channels

A channel is a named place where messages are posted (`server/channels_for_agents_people_and_gateways.ts`). It is
not the capability channel of `server/channel.ts`, which is the socket that the `sf` command talks to.

- Members are agents. The user can read and post on each channel. A gateway connects a channel to a system outside.
- Each post goes through the control plane and is recorded (`channel_post` records, and a `channel.post` event).
  Agents do not talk to each other directly.
- A post comes to each agent on the channel at its next step, as a message that says which channel it is from and
  who wrote it: an agent, the user, or a person outside. A post from an agent reaches the agents that are at work.
  A post from the user or from a gateway also starts an agent again that stopped.
- An agent has `channel.post` and `channel.read` only while it is on a channel.
- An agent and its helpers get a channel of their own when the first helper starts (`team_of`).
- A channel is a way through a boundary. The signal that puts an agent on a channel counts as one that loosens,
  so it waits for a confirmation. The posture of a workcell lists the channel as a way out and as untrusted input
  when a different member can reach the web or when a gateway is connected. Nothing is blocked.
- A gateway is one Telegram chat through one bot. The token of the bot is a stored credential. The control plane
  reads with `getUpdates` and sends with `sendMessage`; no workcell gets the token. A message from a different chat
  is refused, and the timeline shows the id of that chat one time. `SHELLFIEND_TELEGRAM_API_URL` points the
  gateway at a stand-in.
- Signals: `make_channel`, `remove_channel`, `join_channel`, `leave_channel`, `post_on_channel`,
  `connect_telegram`, `disconnect_telegram`, and `channel` in a spawn.

## The map

A page that shows what there is and what talks to what: machines with their workcells and agents, helpers under
their captain, channels and gateways, and the resources (model endpoints, memory stores, credentials,
repositories, the web through the proxy). A dot moves along a line when something goes across it. The map is for
looking. Nobody draws a line. To change something, the user selects things and tells the Demiurge in words, and
the change comes to the dock as proposed signals. Model use and web requests come to the map as live notes
(`publish("traffic", …)`) that are not kept; the rest comes from the events.

## Many workcells at once, and the ones that need you

The grid has two layouts. The names are borrowed from games and mean what they mean there: a party is few
enough that you watch each member, a raid is too many for that, so you watch small frames and one target.

- **Party**: one full card per workcell, with its goal, what it is running, its machine, network, credentials,
  tests, diff, usage, recent events and its controls.
- **Raid**: one small frame per workcell (state, name, one line of what it is doing, a bar for how much of its
  tightest limit is used), grouped by repository, with a workcell and the workcells it stood up kept together.
  Each group has its counts and "Pause these" / "Kill these". Clicking a frame puts that workcell's full card
  in a column that stays in view; double-clicking opens the workcell.

Raid is the default above 8 workcells. The choice is the user's and is remembered by the browser.

Both layouts sit under one strip, **Needs you**, and both mark the workcells in it. What goes in the strip is
worked out by the control plane from its own records (`server/workcells_that_need_attention.ts`). No agent is
asked whether it needs anybody, and no agent can raise or silence an alert: an agent that could would have a
way to talk to the user that skips the boundary, and a stuck agent is the one least able to say so.

| urgency | reason | when |
|---|---|---|
| waits on you | a decision is waiting | one per held request that is the user's to decide. Cannot be marked seen: it ends when it is decided |
| looks wrong | failed | a workcell the user created ended in failure (hit a limit, lost its model, crashed) |
| looks wrong | quiet | running, and no command, output or model answer for `quiet_minutes` (10). Not while it waits for workcells it stood up |
| looks wrong | repeating itself | its last `same_command_times` (4) commands were the same command |
| looks wrong | nearly out | `nearly_out_percent` (85) of its turns, tokens or minutes for this run are used |
| looks wrong | refused at the boundary | `refusals` (3) requests refused since the user last marked it seen |
| has something for you | finished | a workcell the user created finished ("finished, and its tests fail" when they do) |

A workcell stood up by another workcell reports to that workcell: its finishing or failing raises nothing for
the user, while a decision it waits on, or it going quiet or in circles, does. A killed workcell raises nothing.
"Seen" (a button, or opening the workcell's own view in a visible cockpit) hides what can be hidden until
something new happens. The four numbers are settings.

Each reason is raised once, as an `attention.raised` event, and told through the ways the user has switched
on. Each way has its own threshold: never, only when a workcell waits on you, also when one looks wrong, also
when one finishes.

- In the cockpit, while a tab is open: a sound (different for each urgency; on for "waits on you" by default),
  a desktop notification, the line read aloud. The tab's title carries the count.
- From the control plane, with no cockpit open: **a command on this computer** (the alert is in its
  environment, `SHELLFIEND_ALERT_TEXT`, `_URGENCY`, `_WORKCELL`, `_KIND`, `_TIME`, and never in the command's
  text), and **web addresses that get a POST**, as JSON, or in the form ntfy, Slack or Discord take. That covers
  a phone push, a chat room, and anything a one-line script can do (a light, a pager, text to speech).

**What leaves this computer in an alert is one line the control plane wrote**, such as "tide-lead is waiting
for your decision (the capability github.pr.create_draft)". The goal, the summary and what was being sent are
an agent's words and stay in the cockpit; otherwise an agent could write to the user's phone or a chat room
by putting text in a summary. The command and the web addresses can be written only in the settings form.
Plain words in the signal console ("tell my phone about trouble too") can change when a way that exists is
used (`set_how_i_am_told`) and cannot create one or change where it points. A way that fails is recorded as
`attention.way_failed`, at most once in ten minutes.

**A workcell can ask for the user itself** (`server/a_workcell_asks_for_the_user.ts`), if it was given the
capability `user.ask`. It is off unless given, and a workcell that is stood up does not get it from the one that
stood it up. The call waits for the answer as long as the bash command it was made from allows; the workcell shows
as waiting, and the question is listed with the held requests and raised as the reason `asks_for_you`, at the
urgency of a decision that waits. One question is open per workcell at a time. A question does not expire: an
answer that comes after the call ended reaches the agent as a message, and starts an ended workcell again. The
question is an agent's words, so it stays in the cockpit; the alert that leaves says only that the workcell asks.

**An outside alert carries a link** to the workcell in the cockpit (`SHELLFIEND_ALERT_LINK` for the command,
`link` in the JSON, `click` for ntfy, a second line for Slack and Discord). It points at the local network's
address when that door is open (next section) and at this computer otherwise. It never carries a token.

**Quiet hours** (off by default; 22:00 to 07:00 by this computer's clock when switched on): alerts are kept back,
the event is still written and an open cockpit shows it silently, and one alert at the end of the hours says what
still holds. One setting lets through what waits on the user (a decision, a question).

**Said again when nobody answers**: an alert of the urgency "now" is repeated while its reason stands, every 20
minutes and up to 3 times by default. Nothing else is repeated.

**The dock follows the workcell you click.** The loop it is built for: see that an agent is done or wants
something, click it once, read, give an order, go on. With nothing picked, the lower part of the dock is the signal
console, where plain words are compiled into signals and nothing is applied until confirmed. One click on a card or
a frame turns that part to the workcell: its result, tests, diff, use and reasons with the harness buttons, then
what was said (the goal, the user's messages, the agent's words and its finishing summary; commands are counted,
their output is left to the workcell's own view), then a box and a microphone that stay at the bottom. What is
typed or said there is not compiled: it goes to the agent as a message (the `tell` signal), read before its next
step, or starting it again if it had ended. Speech goes as it was heard, with no look first, because the loop is
click, read, speak; the price is that a mishearing reaches the agent, and the user said that is fine as the
default. The other setting ("Speech waits in the box", switched from the line under the box and kept by the
browser) puts what was heard in the box as text, to be sent with Enter or Send. Telling a workcell, or pressing "Next",
marks what it had for the user as seen, and "Next" turns the dock to the next one that needs the user, the most
urgent first. Pausing, killing and changing what a workcell may do stay with the buttons and with the console:
an order to an agent can never widen its own boundary, since it is only words to the model. The name on a card,
or a double click, opens the workcell's own view.

## The cockpit on the user's other devices

The control plane listens on this computer only. For a laptop, a tablet or a phone on the same network it can
open a second door (`server/the_cockpit_on_other_devices.ts`), off unless the user switches it on from this
computer's own browser (Broker settings, "Other devices") or starts with `SHELLFIEND_OTHER_DEVICES=1`.

- It listens on this computer's address on the local network and on no other, so the networks Docker makes for
  machines are never listened on. Same port as the first door.
- HTTPS, because the token would otherwise cross the Wi-Fi in the clear and because a browser gives a page the
  microphone and notifications only over a secure connection. The certificate is made here with openssl: a small
  authority signs it and the authority's key is deleted straight after, so installing that authority on a phone
  lets nobody sign anything else. Without installing it, the browser warns once.
- Its own token, separate from this computer's. The settings page shows the link with the token as text and as a
  QR code. "Forget other devices" makes a new token and drops every connection that held the old one.
- Opening the door is refused from the other door. Closing it and forgetting devices are allowed from either.
- No machine can be pointed at either door: the control plane's port on any name or address of this computer is
  refused as a private destination when it is written and again at every request.
- Where the stream cannot be kept open, the cockpit asks for the state every 4 seconds and says so in the rail.

The cockpit has seven themes, kept per browser: Doomroom (red on black, the default), Common (white accents),
Magic (green), Rare (blue), Epic (purple), Legendary (gold), and High Heavens (light, with silver accents).

## Memory stores

`server/memory_stores.ts`. Asked for by the user on 2026-11-26. A memory store is a thing of its own: it is made, it
gets a name, and it is attached to workcells. One store can be attached to many workcells, and one workcell can have
many stores. A workcell with no store works as before. The store is not a persona and has no voice. It is a set of
tools and two passive operations.

**Kinds.**

| kind | what it is | where it is kept |
|---|---|---|
| Notes (`notes`) | the scopes of `server/memory.ts`; each scope shows as one store | the memory repository of the control plane |
| Associative memory (`associative`) | the hermes-sophia engine, used as a library. It keeps what was said and done word for word and finds the lines that relate to a question | one directory for each store under `memory-stores/` in the data directory |
| Folder of markdown files (`folder_of_markdown_files`) | a folder on this computer, for example an Obsidian vault | the user's folder. The control plane writes nothing into it but the files a workcell or the user writes |

A new kind is a new entry in `KINDS_OF_STORE` and `TOOLS_OF_KIND` plus its tool functions. The record of a store is
`{id, kind, name, created_at, created_by, folder?, holds?}`.

**What an attachment gives.** An attachment is kept on the workcell: `{store, tools, captures, injects}`. The three
parts are separate, and each can be off.

- *Tools.* `none`, `read` or `read_and_write`. An attachment adds the capabilities of the kind to the workcell, and a
  detachment takes them away. Read tools start at the gate `free` and write tools at `logged`. Associative:
  `memory.recall`, `memory.associate`, `memory.query`, `memory.browse` (read), `memory.remember`, `memory.ingest`,
  `memory.correct`, `memory.thought` (write). Folder: `memory.files.list`, `memory.files.search`, `memory.files.read`
  (read), `memory.files.write`, `memory.files.append` (write). With more than one store attached, the argument
  `store=<name>` says which one. The system prompt of the workcell names its stores and their tools. A workcell at
  work is told one time when its attachments change.
- *Captures.* The control plane keeps what the workcell says and does in the store, with no tool call by the agent.
  The capture is outside the harness: a listener reads the same stream of transcript entries that the cockpit reads.
  The end of a turn is sent after 300 ms, other entries after 8 s.
- *Injects.* With each message to the workcell, the control plane gives it the lines of the store that relate to the
  message, as a message from the control plane that names the store.

Captures and injects are on by default for the associative kind only. An attachment widens what a workcell can
reach, so `attach_memory_store` from the signal console is a proposal. `detach_memory_store` is not.

**Two ways to make a store.** The Memory page has "New memory store" (kind, name, and the folder for a folder
store). The spawn form has a panel "Memory stores" where the user attaches stores that exist and can make a new one
for the workcells of that spawn. In a spawn request these are `memory.stores` and `memory.new_store`. A plan makes
nothing. A spawn makes the new store one time and attaches it to each workcell, so twenty workcells can work on one
store. A store that the spawn form made is in the Memory list like any other.

**The page of a store.** Contents, Search, Workcells, History, and for the associative kind Maintenance. Search uses
the same tools that a workcell calls. Contents of an associative store is the visualizer of the engine itself
(Overview, Graph, Pages, Recall, Settings), loaded in a frame from the installed engine with no change to the
hermes-sophia repository. Three things are changed at load time: the words that name the Hermes persona, the night
and sleep are replaced (`ui/src/memory_visualizer_words.ts`, and on the server `WORDS_OF_THE_ENGINE` for the labels
of the settings); the Continuity view is taken out, because it is a function of the Hermes agent and not of a store;
and the page takes the colours of the theme. The styles of the engine load after `ui/src/memory_visualizer.css`, so
a rule there must have a higher specificity than the rule of the engine to win.

**Undo is Git.** The user's decision: no new mechanism. Notes were in Git already. For an associative store, the
service writes the database out as small text files (`in-git/`), and the control plane commits them in a repository
that no machine can reach. The control plane commits 20 s after the last change and at the latest 120 s after the
first. Each commit has its author (the user, a workcell, or Shellfiend). To put a store back, the control plane
checks out the text of an earlier commit and the service builds the database from it. That is a new commit, so it
can be undone too. For a folder store, the history is a bare repository outside the folder, so no `.git` directory
goes into the user's vault. Removal of an associative store moves its directory to a kept place and detaches it from
each workcell. Removal of a folder store leaves the folder as it is.

**The service.** `memory_service/service.py` is a Python process that the control plane starts the first time an
associative store is used (`server/the_service_for_associative_memory.ts`). The two speak over a Unix socket in the
data directory. The service has no port, so no machine and no workcell can reach it. A workcell uses a store only
through the broker. The service stops when the control plane ends. `memory_service/set_up.sh` installs its Python
environment. Without that environment the two other kinds work, and the associative kind says why it cannot.

**Consolidation.** The engine builds facts, entities and pages from the kept lines in a pass that uses the larger
model. In Shellfiend the pass does not run on a schedule. The user starts it from the Maintenance tab, and it is one
commit in the history.

## Model endpoints

A model endpoint is an address that answers model requests, with a model name and, if it is necessary, a key. The
user makes model endpoints on the Broker settings page, in the tab "Models and speech". The key is not typed there.
The user stores it as a credential in the tab "Credentials" and selects it by name. The control plane sends the
model requests, so the key does not go into a machine.

An endpoint is one of two kinds. Each kind is a wire format, not a company (`server/agent/providers.ts`):

- **OpenAI-compatible (chat completions).** This is the format of OpenAI, of llama.cpp, of vLLM, of Ollama, of
  LM Studio, of OpenRouter and of many others.
- **Anthropic (messages).** This is the format of the Anthropic API and of the gateways and local servers that
  answer in the same format.

The control plane uses plain HTTP for the two kinds and has no SDK for them. The reason is that an endpoint of the
same format at a different address must work with no more than its address.

What differs between endpoints of one format, and what the control plane does about it:

- **The address.** The user can give the root (`https://api.openai.com`), the root with the version (`…/v1`), or
  the full path (`…/v1/chat/completions`, `…/v1/messages`). The control plane adds the parts that are not there. A
  query string stays (some endpoints want `?api-version=…`).
- **The key.** It goes as `Authorization: Bearer` for the OpenAI kind and as `x-api-key` for the Anthropic kind. An
  endpoint with no key gets no key header. If the endpoint wants the key in a different header, the field
  `extra_headers` gives it: a value that contains `{key}` gets the key, and then the key goes there only.
- **A parameter that the endpoint refuses.** Some models refuse `max_tokens` and want `max_completion_tokens`, and
  some refuse a temperature. The control plane reads the refusal, changes the request, sends it again, and
  remembers the change for that endpoint. The Anthropic kind gets no temperature at all.
- **Fields that only one endpoint knows.** The field `extra_body` is added to each request as it is.
- **Reasoning blocks.** An endpoint of the Anthropic kind can give `thinking` blocks with a signature. The control
  plane keeps the blocks of an answer and sends them back unchanged, and only to the endpoint that gave them. The
  signature is good only while the earlier messages are unchanged. Thus, when the control plane cuts old command
  output to stay in the context of the model, it removes all reasoning blocks from the conversation. If an endpoint
  refuses a block, the control plane sends the request one more time with no reasoning blocks.
- **Why the model stopped.** The control plane changes the stop reasons of the two formats to the same words. An
  answer that the model refused to give stops the workcell as failed, with the reason in the result.

## The words the application shows

All text that the application shows to the user is in ASD-STE100 Simplified Technical English. This rule applies to
labels, hints, titles, errors, alerts, and the sentences that the control plane writes to tell the user what occurred.
The rule does not apply to the text that an agent writes. That text stays as the model wrote it.

`docs/WORDS.md` has the full rules, the list of words, the names that stay, and examples. Read it before you write
a sentence that the user can see.

The rules that matter most here:

- Use a word in one meaning only. Use the same name for the same thing each time.
- Use the active voice and the simple tenses. Keep the articles. Do not use contractions.
- Write one instruction in each sentence. An instruction has 20 words or fewer. A description has 25 words or fewer.
- A group of nouns has three words or fewer.
- Tell the user what occurred and what to do. Do not sell.

The names of the product and of its themes are names, and they stay.

## Extensions

Code is nearly free, so the way to give agents a new ability is to let them write it. An extension is a directory
with a manifest: capabilities, the hosts it needs, the credentials it needs, a risk class per capability, a test.

1. A workcell (or the user) submits the files. They are checked as data: file types and sizes, hidden and
   direction-changing characters, packed code, the manifest's shape, hosts mentioned in code but not declared.
2. The extension gets a machine of its own, never the author's, with no root and a network limited to the hosts
   it declared (or none). Its files are owned by root and read-only to the user that runs them.
3. Its test runs there with the proxy watching. What it reached and what it was refused are recorded.
4. A model reviews the code. It sees the files only, fails closed, and its verdict is tied to a hash of what it
   read. Evidence from the test run can only make the verdict worse: an extension that reached for an undeclared
   host cannot pass whatever the reviewer writes.
5. A person installs it, with the gates shown and editable. Installing a rejected extension has to be said
   explicitly.
6. From then on each call is a `docker exec` in the extension's machine with the arguments as JSON on standard
   input, gated per workcell like any other capability. Default gates follow the risk class: read-only and local
   writes are logged, external writes are cleared, anything else needs approval.

Uninstalling removes the capability, the grants and the machine.

## What has been run

`npm test` runs against real Docker, the real proxy and (where a test needs a model) the local model. As of
2026-11-27 all 90 tests in 16 files pass (the earlier full run with one failure is described under "Why a minimal harness").

| file | what it shows |
|---|---|
| `tests/boundary.test.ts` | a machine reaches nothing but the proxy; host, LAN and metadata addresses are refused; curl, Python, Node and git work through the proxy; send metering and the upload budget; "allow for this task"; placeholder credentials; `sf` identity; the `none` profile; workcells cannot read each other's homes; work leaves as a diff, a checkpoint and a branch without touching the user's checkout |
| `tests/agent_run_with_local_model.test.ts` | a workcell fixes a failing test with only a bash tool, and the control plane (not the agent) confirms the tests pass |
| `tests/agent_loop_with_a_scripted_model.test.ts` | the loop against a stand-in model that answers from a script: a finish that claims passing tests is sent back with the real output; a second finish stands with the failure recorded; a command that outlives its timeout is stopped with everything it started; a tool that does not exist is answered and not run; a conversation that outgrows the model's context loses old command output and keeps the goal and the recent turns |
| `tests/signals_and_spawn_plan.test.ts` | a plan creates nothing; a spawn creates what its plan said; checkpoint, rollback, tests, land, kill, remove; network signals take effect at the proxy on the next request; a spoken sentence becomes a proposed spawn; "stop asking me" in plain words becomes a proposal that changes nothing until it is applied |
| `tests/extension_from_submission_to_call.test.ts` | the six steps above, including an extension that hides a call to an undeclared host behind a comment addressed to the reviewer |
| `tests/browser_in_a_workcell.test.ts` | the agent drives a page; the user sees and uses the same page; the boundary applies to the browser; one browser per workcell |
| `tests/held_requests_and_who_decides_them.test.ts` | a workcell writes memory with nobody asked, and only the scopes it was given; every memory change can be read, undone, and a scope put back; a draft pull request is opened with nobody asked, end to end against a stand-in for GitHub, with the token found nowhere in the machine; a deciding agent with the user's instructions decides in their place and is on the record; "stop asking me" lets held requests through and leaves `never` refused; an opened repository takes writes while the same credential elsewhere is still held; the reviewer allows a send that is the job and refuses source leaving for a place the goal never named, despite a note in the payload telling it to allow |
| `tests/workcells_standing_up_workcells.test.ts` | with a scripted model and real machines: none of it is possible unless given; one stood up beside its parent, with the parent's work, no more than the parent has, and its work brought back; the count for the whole line; kill reaches down and pause does not; one on a machine of its own, held for approval first; a finish while stood-up workcells run is sent back once; the setting in a spawn, as a default, and across a fork |
| `tests/workcells_that_need_attention.test.ts` | each reason from the records alone (quiet, repeating, nearly out, refused, a decision waiting, finished, failed) and when it does not apply (waiting for its own workcells, stood up by another, killed, marked seen); each reason raised once and delivered to a local listener in the four forms and to a command through its environment; a way that fails is recorded; text an agent wrote never leaves; the settings are checked; plain words change when a way is used |
| `tests/a_workcell_asks_for_the_user.test.ts` | a workcell that was not given it cannot ask and is not told it could; the call waits, the workcell shows that it waits for the user, and the answer comes back through the call; an answer after the workcell finished starts it again; a question taken back by the workcell, closed by the user, or closed because the workcell was killed |
| `tests/rules_for_a_group_and_for_a_line_of_workcells.test.ts` | the nearest place that speaks wins (workcell, line, group, every workcell); workcells put in a group and taken out, alone or with the ones they stood up; a gate set for a group or a line at once, and kept by the group for workcells created in it later |
| `tests/memory_stores_and_what_workcells_get_from_them.test.ts` | a folder becomes a store with nothing written into it, and a workcell has its tools only while the store is attached and only to the level given; a spawn attaches a store that exists and makes a new one one time for all its workcells; a new name changes nothing else; a workcell at work is told one time; with the engine and the embedding model present: the work of a workcell is kept with no tool call, a second workcell finds it with a tool and gets related lines with its message, each change is in the history with its author, the store is put back before and after a change, and removal detaches it and keeps its files |
| `tests/model_endpoints_in_the_openai_and_anthropic_formats.test.ts` | against a scripted server and with no Docker: the forms of an address for the two kinds; the key header and no header with no key; `extra_headers` with `{key}`; `max_completion_tokens` and no temperature after the endpoint refuses the usual field; a 401 is not sent again; one tool round trip in the Anthropic format with the reasoning block sent back unchanged, and not sent to a different endpoint; one more try without reasoning blocks after a refused signature; answers that were cut off or refused |
| `tests/helpers_that_work_in_the_workcell_of_their_captain.test.ts` | with a scripted model and a real machine: no helper unless the user lets it; a helper is a different Unix user on the files of its captain, each reads and changes what the other wrote, and a commit of the captain holds the work of both; a helper with no memory; a maximum of tokens for a helper and one for a captain with its helpers together; a helper is killed alone, and with its captain; a helper is removed with its captain |
| `tests/channels_for_agents_people_and_gateways.test.ts` | with a scripted model, a real machine and a stand-in for Telegram: agents on a channel get what the others post and an agent that is not on it has no channel tool; a post of the user starts agents again that stopped; a message from the chat of the gateway is a post and starts the agent, the post of the agent goes to the chat, a different chat is refused, the token is in no record; the posture counts the gateway; a team gets a channel; a spawn puts its workcells on a channel |
| `tests/the_cockpit_on_other_devices.test.ts` | until switched on there is one door, on this computer only; no machine can be pointed at the control plane; switched on, a second door on the local network's address only, over HTTPS, with its own token; forgetting other devices shuts every one out at once, and closing the door stops the listening |

`tests/workcells_that_need_attention.test.ts` also covers the link in each form of alert, quiet hours (kept back,
let through, the one alert at their end) and repeating.

Run by hand on the local 27B, 2026-11-25:

- A workcell told to hand two additions to workcells of its own stood two up beside itself, waited, brought
  both branches in, merged them and reported. A second one stood one up on a machine of its own after the
  request was held and approved.
- Nine workcells at once, with a web server on this computer standing in for a phone and a chat room, and a
  command that appends to a file. Six of the seven reasons came up from real runs and were delivered: a
  decision waiting, finished, failed (at its limit of turns), nearly out (7 of 8 turns), the same command four
  times, and quiet for 3 minutes in the middle of `sleep 240`. The reason for repeating went away by itself
  when the workcell moved on. The workcell stood up during the run raised nothing. Refusals at the boundary
  were only run in the test.
- Two workcells in the group `banner-crew`, one given `user.ask`, with a group rule and a line rule set by
  signal. The agent asked which colour a banner should name; the question showed in Approvals, the dock, the grid
  and on the workcell's page; it was answered from the Approvals page in a browser; the workcell wrote the file
  with that answer and finished.
- The dock on one workcell, in a browser: a frame was clicked, an order was typed ("add one more fortune line and
  tell me the line"), the finished workcell started again and its agent's answer showed in the dock about a minute
  later. The same with a recorded voice as the microphone. "Next" walked through the workcells that needed the
  user and marked each one it left as seen.
- The second door, from this computer: `https://192.168.2.200:8667` answers, the phone and tablet sizes were
  looked at in a browser without a screen, and with the stream refused the page said "asking every 4 s" (the text is now "asks every 4 s") and
  showed a change made elsewhere within that time.
- Memory stores, on the dev instance with scratch stores only (2026-11-26). A store was made from the Memory page
  and attached to a workcell that ran on the local model; its work was kept with no tool call. A real spawn from
  the spawn form made the store "Notes on the tide clock", and the store was in the Memory list with the lines of
  that workcell. A search in the browser found the kept lines. One consolidation pass on a store with 19 lines ended
  in about 12 seconds and gave 2 facts and 1 entity; the Graph and Pages views showed them. The visualizer was looked
  at in the dark default theme and in the light theme. On a store made for that purpose, each control was pressed
  in a browser: the form "New memory store", Attach, a line put into the store and found by a search, "To before
  this" and "To after this" in the history (the store went to 0 lines and back to 1 line), Detach, "Change the
  name", and Remove (the files went to `.removed` in the data directory).

## What has not been run, and known gaps

- Memory stores: a change of the settings of a store was not saved from the page, and the controls of a folder
  store (new file, edit, search) were rendered and not pressed. The 103 descriptions of the engine's settings are the engine's own sentences with only the names
  replaced, so they are not in Simplified Technical English. The card "Last line captured" of the visualizer shows
  the id of a workcell and not its name. The refusal for a store tool that a workcell does not have says "The user
  can grant it from the capability map", although the usual way is to attach a store. What the list shows a store
  holds is counted at each change; a count from before a restart can be old until the next change. A store with
  many attached workcells takes captures from each of them with no limit on its size. The engine's models are
  the local ones; no other model server was tried. The store of the user's Hermes profile was not opened, attached
  or changed at any time.

- The cockpit has not been opened on a real phone, tablet or laptop, nor in Safari. Whether this computer's
  firewall lets the local network reach the port was not checked from another device.
- The local network's address is read when the door opens. If the address changes, the door has to be closed and
  opened again, and the link changes with it.
- An alert link opened on this computer while the second door is closed lands on the screen that asks for a token,
  because a new tab does not have this computer's session.
- An answer given at the moment the waiting call's bash command is being stopped can be lost to the agent; the
  record still shows it. Counting for repeats, and the list kept back for quiet hours, start again when the
  control plane restarts.
- `sf caps` tells an agent who decides a held capability and not which scope the rule came from.
- Of the new controls, answering a question was done in a browser. The group form, rules for a line or a group,
  the quiet-hours and repeat fields were rendered and read, and run through signals, the API and the tests;
  their buttons were not pressed in a browser.
- The draft pull request has only been run against a local bare repository and a fake API server
  (`SHELLFIEND_GITHUB_GIT_URL`, `SHELLFIEND_GITHUB_API_URL`), never against GitHub.
- The Anthropic provider in `server/agent/providers.ts` is written and has never made a call.
- `open_egress_guarded` (raw TCP through the proxy), WebSocket gating, very large streamed uploads, and the
  DNS-rebinding note are written and untested.
- Pause is `SIGSTOP` to the workcell's processes. The cgroup freezer is the better mechanism (RESEARCH.md §3.7).
- A workcell tells the proxy who it is with a token in `Proxy-Authorization`. On a machine where workcells have
  root, one workcell can read another's token. The research recommends per-uid routing stamped by the kernel
  (RESEARCH.md §3.8). Until then: root and mutual distrust do not go on the same machine.
- Containers drop `NET_RAW` and, without root, set `no-new-privileges`. They do not drop every capability.
- gVisor or another stronger runtime has not been tried. This host has runc only.
- DNS as a way out was closed by design (an internal network with no forwarding) and not tested as an attack.
- The local model serves one request at a time, so several workcells on it take turns.
- An approval that is waiting when the control plane stops cannot be answered afterwards: on the next start it is
  marked expired. Seen on 2026-11-25, when a restart to load new code expired a request that had been waiting.
- Notes carried over from the first version of memory are recorded as written by the user, whoever proposed them.
- Of the controls for who decides, deciding agents, memory and opened repositories, these were clicked in a
  browser: the three standing choices, "what changed" and Undo in the memory view, a plain-words "stop asking me"
  proposal applied and taken back, and a workcell rule that widens access landing in the console as a proposal.
  The rest (creating and editing a deciding agent, opening a repository, memory scope checkboxes, "Back to here"
  past its confirmation, the spawn form's two new selects) were rendered and have only been run through the API
  and the tests.
- `tests/agent_run_with_local_model.test.ts` depends on what the model does that day. It failed once in a full run
  (the false finish described above) and passed four times in a row afterwards.
- Agents sometimes commit `__pycache__` files. Nothing stops them; a repository's own `.gitignore` does.
- Sound, desktop notification and speech in the cockpit were written and have not been heard or seen: the
  pictures come from a browser with no screen. The command and the web addresses were run for real, against a
  listener on this computer only, never against ntfy, Slack or Discord themselves.
- With one model that serves one request at a time, a workcell waiting its turn shows nothing and can be
  reported as quiet. Ten minutes is the default for that reason.
- "Nearly out" counts minutes from the start of the current run, and turns and tokens over the workcell's life.
- Workcells that share a machine share `/tmp`. Names are unique across every workcell record, ended ones
  included, so a stood-up workcell cannot reuse the name of one that has not been removed.
- Of the controls for standing up workcells and for alerts, none were clicked in a browser except the layout
  switch and picking a frame. They were rendered, and run through the API and the tests.
- Creating or destroying a machine changes this computer's network interfaces, and Chromium answers by failing
  whatever it was in the middle of connecting (`ERR_NETWORK_CHANGED`). The interface tries a read three times for
  that reason. Seen while the test suite was creating machines next to an open cockpit.

- **The text is in Simplified Technical English by hand, not by a checker.** The text of `ui/src` and `server` was
  rewritten to the rules of `docs/WORDS.md` on 2026-11-27 (approximately 700 pieces of text). There is no STE
  dictionary file and no checker on this computer, so a word that the full dictionary does not approve can be in the
  text. Text for a model (system prompts, the table of signals for the compiler, the instructions of the reviewer)
  was not changed. These names are not the same in each place: "is not configured" and "There is no model endpoint
  with the id" for a model endpoint that is not there, "in all" and "in total", and "the control plane" and
  "Shellfiend" for the application.
- Helpers, channels and the map (2026-11-27). Run for real on the dev instance with the 27B: one sentence to the
  Demiurge ("use three agents for it: one writes the tool, one writes the tests, one reviews…, at most 300 thousand
  tokens for all of them together") made one agent in charge, which wrote a specification, started two helpers on
  its own files, posted on the team channel and joined their work; the shared limit stopped it at 300k tokens before
  it started the reviewer. A second team with the web ran to the end. On the map, a selection and a sentence came
  to the dock as two proposed signals. Not run: a real Telegram bot (a stand-in only; it needs a token and a chat
  id from the user), `with_my_memory=false` with a real model, a helper of a helper, two agents that write the same
  file at the same time, the map with more than two machines, the Channels page and the map at phone width and in
  the other six themes. The dots on the map were seen as lit lines in pictures, not watched as motion.
- Model endpoints: no request went to the Anthropic API or to the OpenAI API. The two formats ran against a scripted
  server (12 tests) and against the local router. One workcell ran to `finished` on the 9B through
  `POST /v1/messages` of the router, with its reasoning blocks sent back in each request (2026-11-27). Signatures
  of real reasoning blocks, prompt caching and the refusal stop reason are covered by the scripted server only.

## Running it

    npm run build:images      # shellfiend-machine:dev (about 1.8 GB) and shellfiend-proxy:dev
    npm run build:ui
    memory_service/set_up.sh  # optional: the Python environment for associative memory stores (give it a
                              # directory with hermes-sophia to use that copy; no argument installs the public one)
    npm start                 # prints the URL to open, with a session token
    npm test

| variable | meaning | default |
|---|---|---|
| `SHELLFIEND_DATA_DIR` | records, certificate authority, landing repositories, extension files | `~/.local/share/shellfiend` |
| `SHELLFIEND_PORT`, `SHELLFIEND_BIND` | where the UI and API listen | `8666`, `127.0.0.1` |
| `SHELLFIEND_NAME_PREFIX`, `SHELLFIEND_PROXY_NAME` | container names, so a test or dev instance does not collide with the real one | `sf`, `sf-proxy` |
| `SHELLFIEND_MACHINE_IMAGE`, `SHELLFIEND_PROXY_IMAGE` | images | `shellfiend-machine:dev`, `shellfiend-proxy:dev` |
| `SHELLFIEND_MODEL_URL`, `SHELLFIEND_MODEL` | the first configured model | the local router |
| `SHELLFIEND_OTHER_DEVICES` | `1` opens the door for other devices at start-up, whatever the setting says | off |
| `SHELLFIEND_LAN_ADDRESS` | the address that door listens on, if the one chosen by the route to the internet is wrong | chosen |
| `SHELLFIEND_ASSOCIATIVE_MEMORY_SETTINGS` | JSON with the settings a new associative store starts with (model server, the three models) | the defaults of the engine |
| `SHELLFIEND_PYTHON_FOR_ASSOCIATIVE_MEMORY` | the Python that runs the service for associative stores | `memory_service/.venv/bin/python` |
| `SHELLFIEND_DEV_ORIGIN` | an extra allowed origin, for the Vite dev server | none |
| `SHELLFIEND_GITHUB_GIT_URL`, `SHELLFIEND_GITHUB_API_URL` | stand-ins for GitHub, for tests | none |

## Where things are

    server/main.ts          start-up
    server/store.ts         SQLite records and the event log
    server/registry.ts      machines, workcells, approvals, credentials, models, deciding agents, extensions
    server/machines.ts      containers, networks, workcell users, workspaces, checkpoints, landing
    server/proxy.ts         the proxy container
    server/channel.ts       what the proxy asks, and the answers
    server/policy.ts        network decisions, send classification, capability map, posture
    server/gates.ts         the five levels, held requests
    server/deciders.ts      who decides a held request: rules, deciding agents
    server/clearance.ts     what a deciding agent is shown, and its verdict
    server/memory.ts        notes in scopes, as a git repository with undo
    server/memory_stores.ts the three kinds of store, attachments, their tools, capture, related lines, history
    server/the_service_for_associative_memory.ts   starts the Python service and speaks to it over a Unix socket
    memory_service/         the service for associative stores (the hermes-sophia engine as a library), set_up.sh
    server/broker.ts        capability calls
    server/capabilities.ts  built-in capabilities, the draft pull request
    server/extensions.ts    submission, checks, test run, review, install, removal
    server/signals.ts       the signal list, what widens access, applying, compiling from text
    server/spawn.ts         plans and spawns
    server/workcells_standing_up_workcells.ts   the capabilities a workcell stands up and works with others through
    server/workcells_that_need_attention.ts     which workcells need the user, and the ways the user is told
    server/a_workcell_asks_for_the_user.ts      the capability user.ask, questions and their answers
    server/the_cockpit_on_other_devices.ts      the second door: address, certificate, token
    server/agent/           the loop and the model providers
    server/browser.ts, terminal.ts, live.ts, api.ts
    machine/                the machine image, `sf`, `sf-browser`
    proxy/                  the proxy image and its addon
    ui/                     the cockpit
