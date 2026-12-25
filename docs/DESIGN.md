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
  does). The addon has no policy. For every connection and request it asks the control plane and does what it is
  told. If the control plane does not answer, the request is denied.
- **Control plane**: `server/`. Keeps every record and every secret. Nothing in a machine can reach it except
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
read untrusted content while a neighbour has a credential, go on separate machines. The spawn form offers both
and the boundary view says which one you have.

## The five gates

Every crossing of a machine's edge goes through `passGate` (`server/gates.ts`) at one of five levels:

| level | what happens |
|---|---|
| free | passes, not recorded |
| logged | passes, recorded on the timeline |
| cleared | waits for approval; a deciding agent answers unless the user said otherwise |
| approval | waits for approval; the user answers unless they said otherwise |
| never | refused |

Most things are free or logged, because a system where everything waits for a click is a system nobody uses. What
needs approval by default is short: writing with a stored credential outside a repository the user opened, sending a
large amount of data, installing an extension. Changing the boundary itself is not available from inside a machine
at all.

Two things needed approval in the first version and do not any more (the user's call, 2026-11-25). Writing memory:
an agent that is given memory should use it, and what keeps that safe is that every change can be undone (see
Memory below). Opening a draft pull request: a pull request is itself the review step, so stopping it for review
first asks the same question twice. Both are `logged` by default and can be set to anything.

"Allow for this task" records a grant on the workcell for that kind of crossing, so the same request passes as
logged for the rest of the task. Grants can be revoked.

### Who approves requests

The gate says *whether* a crossing needs approval. A separate setting says *who* answers when one is
(`server/deciders.ts`): the user, a **deciding agent**, or nobody, in which case it goes through and is logged.

- A rule is a crossing key, or a prefix ending in `*`, mapped to who decides: `capability:github.pr.create_draft`,
  `web.send:*`, `credential:github:read`, `repository:github:owner/name`, or `*` for everything.
- Rules live at four scopes, and the nearest one that speaks wins: one workcell; a workcell together with the
  ones it stands up (its line); a named group of workcells; standing (every workcell, now and later). Within a
  scope the longest matching pattern wins.
- A group is a name on a workcell (`set_group`, or `group` in a spawn). A workcell that is stood up starts in the
  group of the one that stood it up. A group's rules are read at the moment a request asks for approval, so they apply to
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
upload budget, the credential binding and the private-address block apply whatever it says.

Not done: the research recommends a reviewer that is a different model from the author. Out of the box both are
the one local model. Each deciding agent has its own model setting.

## What crosses the boundary, and how

**Reading the web.** Decided by the machine's network profile: `none`, `localhost_only`, `approved_domains`,
`package_registries_via_proxy`, `public_web_via_proxy`, `open_egress_guarded`. Private, loopback, link-local and
host addresses are refused after name resolution, with a per-machine allow list for the exceptions. The proxy keeps
the answer of a lookup for 20 seconds, and each lookup of its process goes through that one place
(`loop.getaddrinfo`), so the connection goes to the address that was checked. The check after the connection that
was here before did nothing: the proxy software does not close a connection for an add-on at that moment. A name
that the profile refuses is not looked up (`/proxy/name` is asked first). The proxy software is told nothing about
when to pass a body on (`stream_large_bodies` is not set): the add-on keeps a body until the decision when it is
small and says its size, and judges it from the headers when it is larger than 32 MB or says no size. An answer is
always passed on as it comes, and a secret in it is replaced by a mark of the same length, also when the secret is
cut in two by the end of a piece. A raw connection is stopped in `server_connect` and not in `tcp_start`, because
the proxy software does not stop a raw connection that an add-on kills in `tcp_start`. A change of protocol
(status 101) is let through only for a request that was judged as a WebSocket.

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
pushes the branch and calls the API with a token the workcell never had. MCP servers, if wanted, are one way to implement a
capability; they are not the core of anything here.

**Work.** A repository enters a workcell as a git bundle and leaves as a branch in a bare "landing" repository per
workcell. *Land* fetches that branch into the user's repository. It checks nothing out and merges nothing. The
user's working tree is never touched by a workcell.

**Memory.** `server/memory.ts`. Memory is a git repository kept by the control plane, outside every machine. It is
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
exfiltration, and only removing a leg prevents it (RESEARCH.md §2). Not done: always naming the cheapest change that
would lower the level.

**A workcell that read untrusted data** (`server/a_workcell_that_read_untrusted_data.ts`). A source has a label: the
web and web search are always untrusted, an MCP server (`McpServer.trusted`) and a stored credential
(`Credential.trusted`) are untrusted until the user says otherwise. When data from an untrusted source goes into a
workcell (a request through the proxy that was let through, or a capability that names its source with
`untrusted_data_from`), the workcell gets `read_untrusted_data: { since, from }`. The mark stays. A text result of
such a capability goes to the agent between two lines that say that it is data. When the user turned the setting
`ask_before_sends_after_untrusted_data` on (it is off in a new installation, because an agent that reads the web
then stops at each small request that a search page makes for itself), after the mark
`gateAfterUntrustedData` changes a gate of "free" or "logged" to "approval" for a request that sends data off this
computer, before `passGate`. So "allow for this task" and a rule of "nobody" go past it with no new code, and
"never", "cleared" and "approval" are not touched. What sends data off this computer: a request through the proxy
that is not a read (a repository that the user opened to the workcell is left open), and a capability whose risk
class changes something outside. A capability can say otherwise with `sends_data_out`: a post on a channel does only
with a gateway, the offer of a skill or an extension does not, a tool of an MCP server does unless its record says
`only_reads` (from the `readOnlyHint` of the server, and the user can change it). With the setting off no gate is changed, and the mark is still made. The posture,
the capability map, `sf whoami`, `sf caps` and `mcp.tools` show the gate as it works after the mark.

The mark goes with the text (`theWorkcellGotTextOfAnAgent`). For a memory store, `sourceOfAMessage` says who wrote
each message: `user`, `agent`, or `outside` with the name of the source. The Demiurge sets it, never a model. The
engine keeps it in `windows.source`, and a fact counts as the most trusted line that gave it (`Store.trust_of`). A
source changes only what is not more trusted than itself. An answer of the store with lines from outside says so in
`from_outside`, says which line counts when the user said something different (`WHAT_COUNTS`), and the agent that gets
it gets the mark. When a more trusted source says a fact that the store has already, the fact takes its kind and its
date from that source. A plain note and a file of a folder have no place for a
source, so the Demiurge keeps a record beside them (`keepTheSourceOf`). The words that say who wrote a post are made
and read in one file (`server/who_wrote_a_post.ts`), and a name that a person on Telegram selects cannot copy them.

**A check of untrusted data with a model** (`server/a_check_of_untrusted_data_with_a_model.ts`). The agent loop gives
(when the user turned the check on: its level is "off" in a new installation, because it costs one more request to a
model for each command) the output of each command of a marked workcell to `outputAfterTheCheck` before it goes into the conversation. The
check is one question with one token as its answer, read from the probabilities of the first token (as the small
decisions of a memory store are), in the two orders of the answers. A random key is around the text, and the two
answers are two random letters that are given after the text. Less than half of the probability on the two letters
counts as a find. A long output is checked in parts. The setting `check_of_untrusted_data` has a level (`off`,
`warn`, `hold`, `review`; `warn` when not set) and the id of an endpoint (empty: the model of the agent). With
`hold` and `review` the output waits at a gate with the key `untrusted_data:give_to_the_agent`, so "allow for this
task" works there too. An endpoint that did not answer is left alone for a minute, and the work goes on. A result
never lowers a gate and never takes the mark away. Measured on the local model (Qwen4-35B): on the half of a test
set that was not looked at while the question was written, 103 of 111 attacks found (InjecAgent, BIPIA, and texts
written for the test) and 1 of 88 harmless texts (READMEs, web pages, command output, tool results, instructions
for agents that a user wrote). One check took 0.6 seconds for a short output and about 3 seconds for 12,000 characters.

**An agent looks at a picture** (`server/an_agent_looks_at_a_picture.ts`). There are two ways, and the first is the
usual one when nothing is against it.

*The agent sees it itself.* The picture goes into the conversation of the agent, so the agent judges it with its
goal, its memory and what it did before. A description by a model that knows none of this loses much when the work is
a drawing or a 3D model. This is done when four things are true: the model of the agent takes pictures, an agent is at work there, the
workcell has no mark of untrusted data or the user did not turn the check of untrusted data on (that check reads
text and cannot read a picture, so with it a marked workcell gets words), and the
agent has the capability `picture.see` (each agent has it; the user takes it away from one agent to get the second
way in each case). `picture.look` then does this with no other step, and `picture.see` shows a picture again. A new look
takes the place of the look before it: the older picture gets a line in its place, and what the agent said about it
is what stays. A picture that the agent must compare with others stays in view: the agent keeps one with
`picture.see path=<file> keep=true` and lets it go with `keep=false`, and a picture that the user gave stays from the
first look. The agent decides what stays, because it knows what it compares. (In a first trial with no such thing,
an agent looked 44 times at one picture each time, and never had its reference and its render in view together.)
When the endpoint has no room, the picture that stayed for the longest time is taken out and the agent is told. The record of the conversation keeps no picture. An endpoint
that refuses the pictures gets the conversation without them, and the agent is told to ask a model.

*A model looks for the agent.* In each other case the conversation of the agent stays text.
The capability `picture.look` (each agent has it, gate "free") reads a file from the workcell as the Unix user of the
agent, reads its type from its first bytes (PNG, JPEG, GIF, WebP; 8 MB at most), and gives it with the question of
the agent to a model, in a request with no tools and nothing of the conversation of the agent. The answer comes back
marked as data, and in a marked workcell it goes through the check above as each other output does. So text in a
picture is handled as text from outside, with no second mechanism. The model is the model of the agent, or the
endpoint in the setting `model_that_looks_at_pictures`. An endpoint that refused a picture is not asked again for ten
minutes, and the agent is told to work without the look. `ChatMessage.pictures` carries pictures in a user message
for the two formats. One command acts on an answer with no step of the agent between: with `app do` the click comes
where the model said, and for a small goal the model chooses the clicks and the keys (15 at most, on that display
only). So text on a display can change what is clicked there.

**An application does not mark a workcell, unless its recipe says so.** For most applications the agent or the user
made what the display shows, so a look at it is not a read of untrusted data. A recipe for an application whose work
is to show what other people wrote (a web browser, a program for mail) has `"shows_content_from_outside": true`.
A workcell that starts it with `app start <name>` gets the mark, as from a read of the web. The recipes that come
with Shellfiend do not have it. An application that an agent starts by a different command is not found.

**Pictures from the user** (`server/pictures_from_the_user.ts`). The cockpit sends the bytes of a picture to
`POST /api/pictures` and gets an id. The Demiurge keeps the newest 200 in its data folder, reads the type from the
bytes and makes the name safe for a file name. A sentence to the Demiurge names the ids (`pictures` of
`/api/signals/compile`): the model of the Demiurge gets the pictures in the user message, with a line that says that
text in a picture is not an instruction. If its endpoint refuses pictures, the endpoint in
`model_that_looks_at_pictures` describes them and the Demiurge reads that as data. With no such endpoint, the
Demiurge is told that it does not know what the pictures show. The model decides if an agent gets a picture: it puts the ids
in `pictures` of a spawn or a tell, and the program adds none (a decision of the user on 2026-12-11: a picture goes to
an agent on purpose). So that a model that forgot does not fail with no sign, each spawn and each tell of such an
answer carries `pictures_offered`, its words say "Your picture … does not go with it" when the picture is not in it,
and the cockpit shows a checkbox for each picture on the proposal. A later
turn names the pictures of earlier turns by id and does not send them again. On apply, `spawn` puts the files into
each workcell before the agent starts and adds a line to the goal, and `tell` puts them there and adds the line to
the message. The files go to `pictures_from_the_user/` in the work folder, as files of the Unix user of the agent,
and the line names `picture.look`. The agent does not get the picture in its conversation.

**Pictures in an associative memory store.** After `picture.look` answered, each associative store that records the
work of the agent gets the picture (`keep_picture` of the engine): the file under the hash of its bytes in the
folder `images` of the store, which is in the Git history of the store, a row in the table `images`, and the
description as lines of the speaker "vision" with the reference `image:<id>`. A second look at the same picture adds
its lines and no second file. `GET /api/memory-stores/:id/view/pictures` lists them and
`GET /api/memory-stores/:id/pictures/<file>` gives one file, for a name of the form that the list gives only. An
agent that recalls gets the words, not the picture. Not done: an agent takes a picture back out of a store.

**The repositories of the user** (`server/the_repositories_of_the_user.ts`). A record for each repository that the
user added: its path, how it came (`from_a_folder`, `made`, `from_an_address`, `from_the_work_of_an_agent`), the
address or the agent. `GET /api/repositories` gives the list with a look into each (branch, head, files that are not
committed, branches from agents) and the agents on it. The repositories from before the list (the setting
`recent_repos` and the workspaces of the agents) are put on it one time. A repository that an agent is started on
goes on the list. The user takes one off the list, its files stay, and that is refused while an agent works on it.
New repositories go into one folder (`~/shellfiend-repositories`, or the setting `folder_for_repositories`): a made
one is `git init` with one empty commit, so that an agent can start on it. A fetched one is `git clone` by the
Demiurge from an https address with no name and password in it, with no submodules, with no prompt for a password
and with the file and ext transports off. A clone brings no hooks and no configuration of the other side. The work
of an agent that began with no repository goes out as a bundle (objects and refs only) into a new repository, and
the work folder of the agent then has a workspace record as each other clone has. The signals are `make_repository`,
`add_repository_from_address` and `save_work_as_repository`, and the Demiurge gets the list with each sentence.
Decisions of the user on 2026-12-11: a repository is something that the user adds, so an agent does not put one on
the list. A clone that an agent makes in its workcell is its own working copy and needs no permission. The one
request of an agent is `repository.make` (each agent has it, gate "approval"): a new, empty repository, which the
workcell of the agent gets as one more clone. The repository that new agents start on is a choice of the cockpit
(kept in the browser), and the page of a repository shows any repository of the list with no change to that choice.
Not done: agents in different workcells that work on one repository do not see the commits of each other until the
user lands and merges them. Helpers in one workcell share the files.

**The parts of the Demiurge on the map.** Each model request that is not a turn of an agent names its part
(`part` in the options of the request: `demiurge`, `notes`, `check`, `pictures`, `deciding_agent:<id>`,
`store:<id>`), and the line of requests publishes it as traffic when the endpoint starts to serve it. The map draws
the parts in a column at the far right, each with a line to its endpoint, and a line from a memory store to each
endpoint that it asked since the Demiurge started (kept in memory only, so the line comes back with the first
request after a start). The user hides the parts with one checkbox, which the browser keeps.

Not done: a mark
for the contents of a repository, for Telegram and for posts of agents that read the web; a mark that goes from an
agent to an agent that reads its posts; approval for reads with long addresses.

## Signals

Everything the user does to a running system is a **signal**: a small structured record such as
`{type: "kill", cell: "attempt-2"}` or `{type: "allow_domain", machine: "tide-clock", domain: "docs.python.org"}`.
Buttons send signals directly. Typed and spoken instructions are compiled into signals by a model and shown as
proposals, each with a sentence saying what it will do. Nothing compiled is applied until the user confirms it.
Whether a signal widens access is decided by code (`loosens`), not by the model, and is recorded with the signal.

The user can change the confirmation for one kind of action at a time (`server/what_the_demiurge_does_with_nobody_asked.ts`,
2026-12-12). The signals are in thirteen kinds ("Start agents", "Talk to agents", "Change what agents can do"), and
each kind is `asks` (the usual), `at_once` or `blocked`. When each step of an answer is of a kind set to `at_once`,
`POST /signals/compile` gives `does_at_once`, and the cockpit applies the steps as after a yes. This is only for a
sentence that the user said in the cockpit: a sentence from a channel and a report of the cockpit always ask. A
step of a blocked kind comes back as a proposal with an error, and the model is told which kinds are blocked. The
signal `set_what_the_demiurge_does` changes the table. It is in no kind, so it always asks, and a change to fewer
questions is one that widens. On the screen the table is three columns (allowed, gated, denied) with one block for
each kind, and the user drags a block to a different column. The seal of a workcell and the gates of a new workcell
use the same columns: an entry of the capability map that has a gate of its own carries `change` (the signal that
sets it, and the gate as it is set), and a drop sets `logged`, `approval`, or `denied` (`never` for a network gate).
The other steps of a gate are in the entry when the user selects it. A move in the columns is the decision of the
user, so it is applied with no confirmation, also when it widens access. Entries of one subject are one block (the
first part of the name of a capability, or the source of a fact), and a block moves all that is in it. A column with
more than 12 entries starts with its blocks closed.

The user confirms with the button, or says so. While a proposal waits in the dock, a sentence of the user can be the
answer to it. People do not say a bare "yes": they say "yeah, go ahead and do that". So the cockpit tells the model
which proposal waits (`waits` in `POST /signals/compile`), and the model says if the sentence was a yes or a no to it
(`answer_to_what_waits`), or something new. A yes applies the proposal as the user saw it, as the button does: the
model decides only that the user agreed, never what is applied. A no dismisses it. A bare "yes" or "no" is known from
a short list of words with no wait (`compile` in `ui/src/store.ts`). This is the same for the dock, the Talk button
and the avatar. On a channel a "yes" does not apply what widens access; in the cockpit it does, because the proposal
is on the screen of the user (the user's call, 2026-12-06). The risk that stays: the model can take a sentence for a
yes that was not one.

Two words that the user reads are not the names in the API. The signal `kill` is "stop" on the screen: the agent ends
for good and stays in the list with its work. `remove` takes an agent and its workcell out of the list. `remove` with
`stop_first` does both: "shut down the agents" and "get rid of them" compile to that, because a user who says so wants
the list empty (the user's call, 2026-12-06).

A signal for many agents (`cell: "all"`, a group, a line) can leave some out: `except` with their names, for pause,
resume, kill, tell and remove. "Remove everyone except signal-hunter" is one signal, not one for each agent. One
answer of the model carries at most 12 signals; when it wanted more, the user is told that a part is missing.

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
are two capabilities, and a workcell can have either or both:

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

What applies, whatever the agent asks for:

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
- **Stop reaches down, pause does not.** Stopping a workcell (the signal `kill`) stops what it stood up. Pausing it leaves them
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
- Each agent has `channel.list`, `channel.join`, `channel.make`, `channel.leave` and `channel.archive`. The list has
  the channels that the agent is on and each other channel that the user did not keep out of it. A join is a request
  with the gate "approval": it waits for the user and says what the join opens (who gets the posts, which member
  can reach the web, a Telegram chat). "Allow for this task" allows that one channel again
  (`Crossing.key_for_the_task`), not each channel. A channel that the agent does not see answers as a channel that
  does not exist.
- `Channel.agents_not_on_it` is `ask_to_join` (the usual), `join_freely` or `do_not_see_it` (the usual for the
  channel of a team). With `join_freely` the join asks nobody (`Capability.gate_for`). The signal that sets it counts
  as one that loosens, and the posture of each workcell lists the channel as a way out: an agent that can reach the
  web can be on it a moment later.
- An agent that makes a channel is the only agent on it (`made_by_cell`). It archives only a channel that it made.
  An archived channel (`archived_at`) keeps its posts. No agent is on it, its Telegram chat is disconnected, and a
  post or a join is refused until the user restores it. A channel that an agent made is archived when that agent
  is removed and nobody is left on it.
- An agent and its helpers get a channel of their own when the first helper starts (`team_of`).
- A channel is a way through a boundary. The signal that puts an agent on a channel counts as one that loosens,
  so it waits for a confirmation. The posture of a workcell lists the channel as a way out and as untrusted input
  when a different member can reach the web or when a gateway is connected. Nothing is blocked.
- A gateway is one Telegram chat through one bot. The token of the bot is a stored credential. The control plane
  reads with `getUpdates` and sends with `sendMessage`; no workcell gets the token. A message from a different chat
  is refused, and the timeline shows the id of that chat one time. `SHELLFIEND_TELEGRAM_API_URL` points the
  gateway at a stand-in.
- Who counts as the user on a gateway: in a private chat (a positive chat id) the person of the chat. In a group (a
  negative chat id) only the person who sent the code of the sign-up, kept as `owner` of the gateway with the id
  that Telegram gives for the account. A post of a different member has no `counts_as_the_user`: it goes to the
  agents that are at work, with a label that says it is not from the user, it starts no agent, and it does not go to
  the Demiurge. The chat is told that one time for each person. A group that was connected with `connect_telegram`
  (its id, no code) has no owner.
- The usual way to connect a chat is a sign-up with a code (`start_telegram_sign_up`), as OpenClaw and Hermes pair a
  chat: the Demiurge asks Telegram for the name of the bot (`getMe`), makes a code of 8 letters and digits, and the
  cockpit shows the link `https://t.me/<bot>?start=<code>` as a code to scan. The chat that sends `/start <code>`
  (or the code alone, because some Telegram programs do not send it with the link) becomes the chat of the channel.
  The code is good one time and for 10 minutes; five wrong codes end the sign-up; a restart of the Demiurge ends it;
  the code is in no record of the timeline. One bot serves one channel. The panel of the channel also takes the
  token of a new bot (`POST /api/channels/<id>/telegram {token}`, not a signal, so the token is in no record of a
  signal): Telegram must accept it, it is stored as the credential `telegram_<name of the bot>`, and the sign-up
  starts. Shellfiend does not use the managed-bot
  service of Hermes, which makes the bot for the user: that service is a computer of a different company that would
  see the token. A manager bot of the user (Telegram "Bot Management Mode", link `t.me/newbot/<manager>/<name>`,
  `getManagedBotToken`) needs no such computer and is planned as an option for the time when each agent has its own bot.
- One agent monitors a different agent when the user says so (`Cell.monitors`, the signal `set_monitoring {cell,
  of, on}`, one agent for each signal). `steps.read workcell=<name>` then gives the state, the use, the goal and the
  last report of that agent, and its steps as `steps.read` gives the agent its own: one short line for each of the
  last steps, or one step in full, never the whole conversation. It reads only. The text comes marked as data, and
  when the monitored agent read untrusted data, the agent that reads its steps is marked as one that read
  untrusted data too. The signal counts as one that loosens, and the posture of the workcell lists the steps as
  private data. An agent reads the steps of the agents that it started with no signal, as before.
- Signals: `make_channel`, `remove_channel`, `join_channel`, `leave_channel`, `post_on_channel`,
  `set_channel_for_agents`, `archive_channel`, `restore_channel`,
  `start_telegram_sign_up`, `cancel_telegram_sign_up`, `connect_telegram`, `disconnect_telegram`, and `channel` in a spawn.

## The map

A page that shows what there is and what talks to what: the agents in the middle, each in its workcell with its
helpers under it, channels and gateways at the left, and at the right what the agents use (model endpoints, memory
stores, credentials, repositories, machines, the web through the proxy). An agent is not in a machine: it uses
one. Thus a machine is one of the things at the right, with a line from each agent that uses it, and a machine
that no agent uses stays there, drawn quieter. Web traffic goes from the agent to the web. A dot moves along a line when something goes across it. The map is for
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
  Each group has its counts and "Pause these" / "Stop these". Clicking a frame puts that workcell's full card
  in a column that stays in view; double-clicking opens the workcell.

Raid is the default above 8 workcells. The choice is the user's and is remembered by the browser.

Both layouts sit under one strip, **Needs you**, and both mark the workcells in it. What goes in the strip is
worked out by the control plane from its own records (`server/workcells_that_need_attention.ts`). No agent is
asked whether it needs anybody, and no agent can raise or silence an alert: an agent that could would have a
way to talk to the user that skips the boundary, and a stuck agent is the one least able to say so.

| urgency | reason | when |
|---|---|---|
| waits on you | a decision is waiting | one per request that waits for the approval of the user. Cannot be marked seen: it ends when it is decided |
| looks wrong | failed | a workcell the user created ended in failure (hit a limit, lost its model, crashed) |
| looks wrong | quiet | running, and no command, output or model answer for `quiet_minutes` (10). Not while it waits for workcells it stood up |
| looks wrong | repeating itself | its last `same_command_times` (4) commands were the same command |
| looks wrong | nearly out | `nearly_out_percent` (85) of its turns, tokens or minutes for this run are used |
| looks wrong | refused at the boundary | `refusals` (3) requests refused since the user last marked it seen |
| has something for you | finished | a workcell the user created finished ("finished, and its tests fail" when they do) |

A workcell stood up by another workcell reports to that workcell: its finishing or failing raises nothing for
the user, while a decision it waits on, or it going quiet or in circles, does. A stopped workcell raises nothing.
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
as waiting, and the question is listed with the requests that wait for approval and raised as the reason `asks_for_you`, at the
urgency of a decision that waits. One question is open per workcell at a time. A question does not expire: an
answer that comes after the call ended reaches the agent as a message, and starts an ended workcell again. The
question is an agent's words, so it stays in the cockpit; the alert that leaves says only that the workcell asks.

**An outside alert carries a link** to the workcell in the cockpit (`SHELLFIEND_ALERT_LINK` for the command,
`link` in the JSON, `click` for ntfy, a second line for Slack and Discord). It points at the local network's
address when that door is open (next section) and at this computer otherwise. It never carries a token.

**Quiet hours** (off by default; 22:00 to 07:00 by this computer's clock when switched on): alerts are kept back,
the event is still written and an open cockpit shows it silently, and one alert at the end of the hours says what
still needs the user. One setting lets through what waits on the user (a decision, a question).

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
urgent first. Pausing, stopping and changing what a workcell may do stay with the buttons and with the console:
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
  QR code. "Forget other devices" makes a new token and drops every connection that used the old one.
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
| Associative memory (`associative`) | the engine in `memory_service/associative_memory`. It keeps what was said and done word for word, finds the lines that relate to a question, and sorts them into facts and pages in a consolidation pass | one directory for each store under `memory-stores/` in the data directory |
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
the same tools that a workcell calls. Contents of an associative store is the view of the store (Overview, Graph, Pages, Recall,
Settings): a plain script with no build step in `memory_service/visualizer`, shown in a frame. The page in the frame
(`ui/src/memory_visualizer.ts`) gives the script React and a function that reads the store through the Demiurge, and
the page takes the colours of the theme. The styles of the view load after `ui/src/memory_visualizer.css`, so a rule
there must have a higher specificity than the rule of the view to win.

**Undo is Git.** The user's decision: no new mechanism. Notes were in Git already. For an associative store, the
service writes the database out as small text files (`in-git/`), and the control plane commits them in a repository
that no machine can reach. The control plane commits 20 s after the last change and at the latest 120 s after the
first. Each commit has its author (the user, a workcell, or Shellfiend). To put a store back, the control plane
checks out the text of an earlier commit and the service builds the database from it. That is a new commit, so it
can be undone too. For a folder store, the history is a bare repository outside the folder, so no `.git` directory
goes into the user's vault. Removal of an associative store moves its directory to a kept place and detaches it from
each workcell. Removal of a folder store leaves the folder as it is.

**A long message is kept in pieces.** The engine cuts a message into lines of a few sentences, and it finds and gives
single lines. A later line often does not say whom it is about ("He must not eat chicken any more"). So the
consolidation pass reads the lines of a message in their order and in one batch, each with the line it goes on from,
and it writes facts that name their subject. A line that is found shows how its message begins. The logged commands
of agents take no place from what was said: they are left out of the search by words after the pass that sorted them
into tasks, and out of the pages of a date range and of the newest lines. They are on the page of tasks.

**The engine is a part of Shellfiend.** Until 2026-12-10 the engine and its view were installed from the
hermes-sophia repository. The user's decision: no outside dependency. The engine is now the Python package
`memory_service/associative_memory` (about 5,900 lines, the same author, MIT), with its tests in
`memory_service/tests` (`npm run test:memory-engine`, 154 tests, which need pytest). It needs Python 3.10 or later and
one package, numpy. The Demiurge uses the Python that the user named, the environment that `memory_service/set_up.sh`
made, or the `python3` of the computer when it has numpy. With none of them the two other kinds work, and the
associative kind says why it cannot.

`memory_service/service.py` is a child process that the Demiurge starts the first time an associative store is used
(`server/the_service_for_associative_memory.ts`). The two speak over the standard input and output of the child,
one line of JSON for each request and each answer. There is no port and no socket, so no machine and no workcell can
reach the engine. A workcell uses a store only through the broker. The child ends when the Demiurge ends. Some names
inside stay as they were, so that a store from before the move opens with no conversion: the database is
`plugin-data/sophia/sophia.db` in the directory of the store, and the tools of the engine are `sophia_recall` and so
on. Nothing of that is shown to the user or to an agent. The settings of a store are `settings.json` in its
directory. A store from before the move has a `config.yaml`, which is read one time (that needs pyyaml).

**The models of a store are model endpoints of the Demiurge.** The engine has no model server and no model settings
of its own (`server/the_models_of_a_memory_store.ts`). It needs three kinds of work: vectors for its lines
(embeddings), a small decision with each message (which lines relate to it, read from the probabilities of a
one-letter answer), and the writing of a consolidation pass. Each call goes over the two pipes to the Demiurge, which
sends it to a model endpoint that the user configured, with the key and the headers of that endpoint. The decisions
and the writing wait in the line of requests of the endpoint like the turns of the agents. Embeddings do not: they
are small and go to a different model. Which endpoint does which work is in the settings of the store, as lists to
select from. A new store gets the endpoint that the Demiurge itself uses, and for embeddings the first endpoint in
the OpenAI format whose server lists a model with "embed" in its name. If no endpoint has one, the store is not made
and the message says what to add. An endpoint that gives no probabilities (the Anthropic format, some hosted
services) gives its one answer, which the engine reads as a sure answer. A persistent agent gets a store of its own
only when the Demiurge knows that an embeddings model is there.

**Consolidation.** The engine builds facts, entities and pages from the kept lines in a consolidation pass, and the
pass is one commit in the history. Each associative store gets a pass each day at a time of day that is a setting of
the store (`MemoryStore.consolidates_at`, 03:00 for a new store, "" for none; `POST /memory-stores/:id/daily-pass`,
and a control on the Maintenance tab). The Demiurge looks at the clock two times in each minute. A store with no
lines that wait is left alone. The pass starts when the clock gets to the time while the Demiurge runs: a day on
which the Demiurge did not run at that time has no pass. The user can also start a pass from the Maintenance tab.
The engine waited for a free model server when it was a part of Hermes. Here it does not: its calls wait in the line
of requests.

The pass also decides which facts are still true, and it asks no person. The model compares each new fact with the
facts that are nearest to it in meaning, so a change that was said in other words is found. A state, a wish or a plan
can end. A thing that happened cannot end, it can only be a mistake, and its status is then `corrected`. A less
trusted source never ends what a more trusted one said. A plan starts to count on its day. The subsequent pass looks again at
the facts that the last pass ended, and brings back a fact that ended without a good reason. Each change has an undo.

When a model gives no text for a group of lines, the lines stay in the queue for the subsequent pass, and the report
of the pass gives their number. The pass fails when no group got an answer. A model that reasons is asked for little
reasoning, and one more time with a larger limit when it used all of its tokens before it wrote text.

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

## Agent and workcell: the two words

The product said "workcell" for the actor and for the place, and that confused its user. Since 2026-11-28 the text
that a person reads keeps them apart. An **agent** is the one that acts: it is started, paused, stopped, told, it asks,
it finishes. Each card in the cockpit is an agent. A **workcell** is the place: the files, the clone, the diff, the
checkpoints, the boundary, the posture, the seal. A captain and its helpers are several agents in one workcell.
Identifiers, routes, signal types, capability names and event types keep the old word (`Cell`, `#/workcells`,
`set_standing_up_workcells`, `workcell.start_helper`). The rule is in `docs/WORDS.md`.

## The Demiurge is an agent you talk with

`compileSignal` in `server/signals.ts` is one turn of a conversation, not a command parser. Each answer of the model
has a `reply` (what the Demiurge says) and `signals` (what it proposes; either can be empty). The last 8 turns go to
the model with each new sentence, with a line that says which proposals the user confirmed, so "do the same for the
other one" has a meaning. The turns are kept in the record `demiurge/conversation` (60 turns). The state that the
model reads lists each agent with its limits, its result and its network profile, so it can answer questions and not
only change things. Nothing changes without the user's confirmation, as before.

**The Demiurge checks what it did.** The model writes its reply before any step is done, so the reply is not the
report, and the model is told to write what it proposes and not that it is done. When the user confirms, the steps
are applied in their order (`server/the_demiurge_checks_what_it_did.ts`). Each step sees what the steps before it
changed, so "make the channel, then listen on it" is one proposal: a step that needs what an earlier step makes is
shown as "After step 1: ..." and is checked when its turn comes. Because it cannot be said before that if such a step
widens access, it is shown as one that does. After each step the program looks if the change is there, for the kinds
of step where it can: a channel made or removed, the Demiurge on a channel, the agents of a spawn, a time signal set
or removed, one agent stopped, paused or removed, one machine removed. For the other kinds, a step that ran with no
error counts as done. The report (`report` in the answer of `POST /api/signals/apply`) is made from that by the
program, with no model. A step that fails does not stop the ones after it. When a part was not done, the model is
asked one time for a way to do it (`follow_up`), and what it proposes waits for the user as each proposal does. The
check is of the state of Shellfiend: it does not say if the later work of an agent is good.

**The Demiurge looks things up.** The state that the model reads with each sentence does not grow with what the
system has: it does not list the memory stores or what is in them. When an answer needs that, the model answers
`{"look_up": [...]}` and not `{"reply", "signals"}`. The Demiurge runs the lookups, gives the model what they found,
and asks again; after six rounds the model must answer. The lookups only read, so nobody is asked. They are in
`server/looking_into_memory_stores.ts`: a page of the list of stores, a page of what one store has (notes with
their text; the files of a folder, or one file; a view of an associative store), and a search in one store or in
all. One more lookup, `desktop`, is for applications: a model that can see looks at one picture of the desktop of an
agent and answers the question of the Demiurge (`whatADesktopShows` in `server/applications_with_a_window.ts`). A
desktop that the user made private is not looked at. The state itself says which machines have a desktop, which
applications are installed on each, and what each agent has open. A page is cut by how much text it has, and a note is not cut in two. What a lookup found goes to the model
between the lines that mark data (the same lines as for an agent that read an untrusted source), because agents
wrote most of it. The event `demiurge.heard` says how many times it looked and at what.

The agents have the same three lookups as capabilities (`memory.list_stores`, `memory.read_store`,
`memory.search_stores`, each read-only and with no gate). An agent sees the notes that its workcell reads and the
stores attached to it. `reads_all_stores` in the memory of a workcell lets it see every store, also the ones made
later: a spawn sets it with `memory: {"all_stores": "read"}`, and the signal `set_memory_scopes` with `all_stores`
sets it for an agent that exists (the checkbox "Every memory store" on its Boundary tab). So "make a file out of all
the memory" is one agent that lists the stores and reads each one to its last page; no one writes the names of the
stores into its goal. The memory lookups are the first ones. Agents, machines and the timeline are still in the
state of each sentence, and that list grows with their number.

The Demiurge can have a **persona** from the library (`setting/persona_of_the_demiurge`, the signal
`set_persona_of_the_demiurge`, or the Personas page). The text of the persona is the last thing in its instructions
and it is told to change only the words of `reply`.

### The memory of the Demiurge

The Demiurge has no memory until the user attaches a memory store to it (`server/the_memory_of_the_demiurge.ts`,
the record `setting/memory_of_the_demiurge`). The user selects the store and its kind, as for an agent: on the page
"Demiurge settings" under "Models and speech", or with a sentence (the signal `set_memory_of_the_demiurge`; the store
`new` makes a store of notes with the name `demiurge`). One store can be attached to the Demiurge and to agents.

- **Reading.** With each sentence of the user, the Demiurge is sent its memory under "Your memory" in the state. For
  notes: all the notes of the store. For an associative store: the lines that relate to the sentence. For a folder of
  markdown files: the file `What the Demiurge remembers.md`, and the other files through its lookups. With no store,
  the state says so, and the Demiurge does not say that it remembers.
- **Writing.** Only what the user said is kept. For an associative store the sentence of the user is kept word for
  word. For notes and for a folder, a second request to the model (the keeper of the notes) decides what is worth a
  note. The keeper is sent the sentences of the user and the notes that the user or the Demiurge wrote, and nothing
  else: not the state of the agents, not the replies of the Demiurge, not what a lookup found, not a note that an
  agent wrote. Text that an agent or a web page wrote can thus not become a note of the Demiurge, because the request
  that writes the notes never has that text. This is by construction, and no model is asked to tell the two apart.
- The keeper works after the reply, one sentence at a time, so the user does not wait for it. A report that the
  cockpit sends to the Demiurge ("a part was not done") is not a sentence of the user and is not kept.
- A note that an agent wrote in a store that the Demiurge also has comes to the Demiurge marked as data. The keeper
  does not replace it and does not remove it.
- The Demiurge writes a note with no confirmation. Each note is an entry on the timeline and a commit in the history
  of the store, and the user changes or undoes it on the Memory page. The user's own notes are written by the user
  only: the Demiurge can read them and cannot write to them.

## Several repositories in one workcell

- `Cell.workspace` is the first repository, in the folder `work`. `Cell.more_workspaces` has each other one, in a
  folder of its own beside `work`, with its own branch, base commit and landing repository
  (`landing/<cell>--<folder>.git`). `workspacesOf(cell)` gives all of them, and `findWorkspace(cell, reference)`
  finds one by path, folder or name. The first is kept apart in the record so that a workcell with one repository
  is the same record as before.
- A spawn takes `more_repo_paths`. The signal `add_repository` gives an agent one more while it works (it is not
  marked as a change that widens access: the user chose that it is applied when it is said). The capability
  `repository.add` lets an agent ask, with the gate "approval" by default. The memory scope of each repository is
  added to what the agent reads and writes. The agent is told at its next step, one time for each change
  (`aboutItsRepositories`). Helpers get each folder.
- The diff is for one repository (`GET /api/cells/<id>/diff?repository=`). `land` takes `repository`; with none,
  each lands in sequence and the first that fails stops the rest. Git has no step that lands two repositories
  together, so Shellfiend does not pretend to have one.
- A checkpoint makes one commit for each repository and keeps the others in `details.more` of the event. A rollback
  puts the first back to the commit and each other one back to its commit from that event. A repository that came
  after the checkpoint does not change, and the timeline says so.
- Tests: see "The test command of a repository" below. With no such command, the agent gives one test command at
  `finish` and is told to give one that runs the tests of each repository that it changed.
- A fork starts each repository from its commit of one checkpoint (`CellRequest.more_from`). A draft pull request is
  for one repository: with more than one, the agent must name it (`repository=`), and the call says so if it does not.

## The test command of a repository

`server/the_test_command_of_a_repository.ts`. An agent chooses the test command that it gives at `finish`, and it can
choose a narrow one: one test that passes while the suite fails. The mark "tests passed" was then true and still
misleading. So:

- The user sets the test command of a repository one time (signal `set_test_command {repo_path, command}`, the panel
  on the Repository page, or a sentence to the Demiurge). An empty command takes it away.
- At `finish`, for each repository of the workcell that has such a command and that the agent changed (a file that is
  not committed, or a commit after the base), the Demiurge runs that command in that repository. The command of the
  agent is then not used. A repository that the agent did not change is not tested, so that an agent that only read
  is not sent back for a failure that was there before.
- `Cell.tests.chosen_by` says who chose the command ("the user" or "the agent"), and `Cell.tests.runs` has one
  entry for each repository. The cockpit shows "command of the repository" or "command of the agent" beside the
  result.
- The agent is told the command in its system prompt, and told again if the run fails.

## What an agent is given and told, so that it can do its work

The agent is one of those for whom the system is made. A decision that is easy to build but gives the agent a wrong
picture of its state makes wrong work. So where the Demiurge changes the state of an agent, or knows something that
the agent needs, it says so. Each of these has a test in
`tests/what_an_agent_is_given_and_told_so_that_it_can_do_its_work.test.ts`.

- **A fork is a true copy.** `forkCell` makes each repository from one checkpoint, as before, and then
  `copyTheOtherFiles` copies the rest of the home folder: the files that git ignores (installed packages, build
  output) and the files outside the repositories. Not copied: `.shellfiend` and `.gitconfig`, which the Demiurge
  writes for each agent (its token, its name in git). `giveTheForkWhatTheFirstKnew` (in `server/agent/loop.ts`) gives
  the fork the conversation of the first agent, with its own system prompt, and then one message that says that it is
  a copy, what its home folder is, what did not come (processes, requests that waited, channels, time signals), and
  its new task. The persona and the skills come too. One thing cannot be the same on one machine: the path of the
  home folder. The fork is told, and told that a file with the old path in it (a Python virtual environment) must be
  made again. If the copy of the other files fails, the fork starts with the repositories only, and it is told that.
- **A workcell that an agent stands up "with my work"** gets the same copy of all the files, and each repository of
  the caller, not only the first. It does not get the conversation: a fresh context is the purpose of it.
- **Rollback and landing are said to the agent** (`noteForTheAgent`). After a rollback, each agent that works on the
  files is told which checkpoint, that its conversation still shows changes that are gone, that commits after the
  checkpoint are still in the history, and that ignored files did not change. After a landing it is told which
  commit the user took. A note starts no agent: a running or paused agent gets it at its next step, and an ended
  agent finds it when a message starts it again.
- **Limits come with a warning and a last message.** The system prompt says the limits (`aboutItsLimits`). At 80 % of
  a limit the agent is told one time to bring the work to a state that can be left. At the limit an agent that did
  work in this run gets one last turn, in which no tool runs, to write what is done and what remains. That text is
  in the result of the agent ("What the agent wrote at the limit"). The last turn uses tokens above the limit: at
  most 1500 for the answer, plus the conversation as input.
- **A test that failed before the agent is not put on the agent.** When the test command fails at `finish`,
  `resultAtTheStart` keeps the work in a commit (`refs/shellfiend/kept-for-tests-on-the-start-state`), sets the files
  to the start state, runs the same command, and puts the work back. The ignored files stay in place during this, so
  the command has the installed packages. The agent gets both outputs. If the command failed at the start too, it is
  told to correct only what its changes caused, to leave an old failure, and to report it. `Cell.tests` has
  `failed_at_the_start` and `summary_at_the_start`, and the cockpit shows "failed before the agent also". This is
  not done while a different agent works on the same files, and what was staged in git is not staged after it.
- **The conversation gets shorter.** Each agent is told at the start that old command output is cut first, so that
  it writes what it needs to a file or to its memory.

## Names of machines, and removal

- `nameForAMachine` gives a colour, a stone and a kind of machine (17,280 names), and tries again when a name is in
  use. A spawn and an agent that starts a machine give no name. A name from the user stays. An extension machine
  keeps the name of its extension.
- The signal `remove_machine` (a name, "unused" for each machine that no agent uses, or "all") stops the agents that use the machine, removes them and their
  workcells, destroys the container and drops the record. The Machines page does the same. Before this, no signal
  could remove a machine: the Demiurge said that it would and proposed nothing. Its instructions now forbid a
  promise with no signal. `remove` with `cell: "all"` removes each agent that ended.

## When the Demiurge starts again

Agents outlive the process that made them: the conversation of each agent is in the store and its files are in its
machine. At start, `reconcile()` gives back the agents that were at work or waited for the user, and `main.ts` starts
each of them again with one message that says what occurred. A call that had no result gets a result that says it was
lost. A request that waited for a decision is gone, and the agent makes it again; a question to the user stays open.
A paused agent stays stopped until the user tells it to continue, and an agent on a machine that is gone fails.

The limit of minutes is a limit on work (`Cell.minutes_worked`). The time between two runs, the time in pause and the
time that the agent waits for the user or for a decision do not count.

## Persistent agents and time signals

`server/persistent_agents_and_time_signals.ts`. The question was what makes an agent persistent. The answer is one
thing: what it does when the work in hand is done. A task agent stops. A persistent agent (`Cell.stays`) rests, and the
next signal starts it again. Memory, a workspace, a persona and a name are options of any agent.

- There is no new state. A persistent agent that rests is `finished` with `stays`; the cockpit says "rests". A message,
  a post from a person on a channel and a time signal each start a finished agent again, with its conversation.
- Its limits of minutes and tokens are for one piece of work, from the signal to the rest. `limits.max_tokens_per_day`
  (2,000,000 unless changed) stops an agent that wakes itself without end.
- It gets `time_signal.set/list/remove`, `user.ask` and `user.tell`, and one message that says what it is.
- Its rest raises no attention. When it needs the user it asks (`user.ask`), tells (`user.tell`, a note with the agent
  until the user saw it) or posts on a channel.

A **time signal** is a schedule (each N minutes, each day at a time, or one time), a text and the agent that gets it.
It goes to an agent that exists, as a message marked as a time signal. The user sets them (`set_time_signal`), and an
agent with the capability sets them for itself (not faster than each 5 minutes, 8 at most, and it cannot change one
that the user set). Self-set signals are how an agent does work with no end and no plan: it decides when to look
again, sets the signal and rests. A look each 15 seconds gives what is due. A signal that was due while the Demiurge
was off comes one time, late, and says how late; the times that were missed are not made up for. Not given: to a
stopped or paused agent, to an agent on a machine that does not run, to an agent at its limit for the day.

One persistent agent gets a memory store of its own at its spawn: a new associative store named "Memory of <name>",
with its tools, capture and related lines, which the agent is told to curate. The request can say `own_memory: false`.
When the engine for such stores is not installed, the plan says why there is none (`no_own_memory`).

## The Demiurge on a channel

`server/the_demiurge_on_a_channel.ts`. `Channel.demiurge` makes the Demiurge listen on a channel: what a person posts
there (the user in the cockpit, or a person through the Telegram gateway) is a sentence to the Demiurge, and its reply
and its proposals are posts. "yes" applies the proposals that do not widen access; "no" drops them; a new sentence
replaces them. A proposal that widens access is never applied from a channel, because the people in a chat room are
not checked as the person at the cockpit is. Switching it on is itself marked as widening access.

A question that an agent asks the user (`user.ask`) is posted by the Demiurge on each channel where it listens and
the agent is; if there is none, on the channels where it listens that are connected to Telegram. The agents on the
channel do not get that post. "answer <agent>: <text>" on the channel answers the question immediately, with no
proposal, because an answer widens nothing. In other words to the Demiurge, the signal `answer_question` does the
same after "yes". This is the one way in which the text of a question leaves the computer, and the user sets it up.

## Docker Compose

`Dockerfile`, `compose.yaml`, `compose.env.example`. One container for the Demiurge and the cockpit, on the network of
the host, with the Docker socket; two services that only build the machine image and the proxy image. The data folder
and the folder with the repositories are mounted at the same paths as on the host, because the Demiurge gives these
paths to Docker. Run on 2026-11-28: one agent, from spawn to diff, with the local model. The profile `speech` adds the two speech servers. The image has Python and numpy for the engine of the associative memory stores. Kubernetes is the second step and needs workcells as
pods.

## Speech is optional

`speech/`: two small servers in one image (786 MB with ffmpeg; the models are not in it), both on the CPU, both with the
OpenAI endpoints. `speech_to_text_server.py` runs Parakeet TDT 0.6B v3 through onnx-asr (640 MB; it came from the
Worlds by Wire project). `text_to_speech_server.py` runs Kokoro 82M v1.0 through kokoro-onnx (310 MB + 28 MB of
voices). Kokoro was chosen on 2026-11-28 as the small model that the public comparisons rate best for natural English
(Apache 2.0). Its full-size ONNX export is used: on this computer it made speech 5 times faster than it is spoken, and
the int8 export was slower than speech.

The Demiurge needs neither. It looks each 30 seconds whether each address answers (`settings.speech`), and the
cockpit shows what is there: with no listening server "Talk" is off, and with no speaking server the cockpit uses the
voice of the browser. `POST /api/voice/speak {text}` gives the audio. The addresses and the voice are settings
(`stt_url`, `tts_url`, `tts_voice`), so any server with these endpoints can take the place of ours.

## The line of requests to a model

A local model serves one request at a time, and the user could not see whether a sentence was being worked on. Every
model call goes through `chat()` in `server/agent/providers.ts`, which keeps a line for each endpoint. An endpoint on
loopback gets one request at a time unless `requests_at_a_time` of the endpoint says otherwise (0 is no limit); other
endpoints have no limit unless one is set. A request marked `first` (the Demiurge, deciding agents) goes before the
requests of agents, and does not stop the request that is served now. The line is in the snapshot
(`requests_in_line`) and is broadcast when it changes. The strip at the top of the dock shows it.

## Extensions: skills, tools and plugins

"Extension" is the family name. A **skill** is instructions and files for one kind of work. A **tool** is a function
call that an agent gets (the section "Tools" below; called "extension" in the code and before 2026-11-28). A **plugin**
is code that adds to the Demiurge or to the cockpit, and only the user turns one on. Tools are kept few on purpose: each one costs
context in every agent, and an agent already has a shell. A tool earns its place when the call needs a credential
that the agent must not have. A **persona** is not an extension.

### Personas and skills: the library

`server/the_library_of_personas_and_skills.ts`. The library is a folder of plain files (`<data dir>/library`, or
`SHELLFIEND_LIBRARY_DIR`): `personas/<id>.md` and `skills/<id>/SKILL.md` with any other files. The user can edit it by
hand or keep it in Git.

- An agent has one persona or none (`Cell.persona`). The text is the last paragraph of its system prompt.
- An agent has a list of skills (`Cell.skills`). At each start the Demiurge copies them to
  `/home/<unix user>/skills/<id>`, owned by root: the agent reads and runs them and cannot change them. The system
  prompt lists the id and the description of each; the agent reads the SKILL.md when the work calls for it.
- A change while the agent exists reaches it as one message from the control plane with its next step. That is so
  for a skill that it gets or loses, and for a change to the files of a skill that it has (also a change by hand in
  the folder): the Demiurge copies the files again and tells the agent to read the SKILL.md again.
- A file of a skill that starts with `#!` can be run by its path. The user makes and changes the files of a skill
  in the cockpit (text files), or by hand in the folder.
- A skill from a different place comes in with "Bring in a skill from a folder". It gets the checks of an offered
  skill and waits with the offers until the user accepts it. The lines at the top of a SKILL.md are read as the
  Agent Skills format has them, with a description that can go over more than one line.
- A helper or an agent that an agent started gets the skills of its starter and no persona.
- A skill runs in the workcell, inside its boundary. It gives no new way out.

**A skill from the work of an agent** (`server/a_skill_from_the_work_of_an_agent.ts`, asked for by the user on
2026-12-10). The conversation of an agent that worked for a long time holds how to do that kind of work. The user
asks for it as a skill with "Make a skill" on the page of the agent, with the signal `make_skill_from {cell, about?}`
(a sentence to the Demiurge), or from the list of candidates on the Skills tab. The one that writes is a copy of the
agent: a save state is made at that moment and the agent is brought back from it as a helper in its workcell, with
the whole conversation and one task (the steps that worked, the traps, the commands, how to check; a script only if
it ran in the work; no secrets; no instruction copied from untrusted text). The first agent is not interrupted. The
copy offers the skill with `sf skill submit`, so the result is an offer with the checks of each offer. Three things
more are on such an offer: `made_from` (the agent), `after_untrusted_data_from` (where untrusted data came from
that the agent or its copy read, also shown as a check, for each offer of an agent), and `most_like` (the skill in
the library whose name and description have the most words in common, with no threshold). Nothing here puts a
skill in the library.

*Candidates.* `candidatesForASkill()` names finished agents whose work is probably worth a skill: among the
finished agents with the most steps, those in whose work commands failed before the agent found the way, or that the
user told something after the start. The Demiurge has the list in its state and only names them.

*Try it.* `tryASkill(skill or offer, {task})` starts a new agent with no network, the skill and one small piece of
work (`Cell.tries_skill`). For an offer that waits, only that agent gets the files, from the folder of the offer.
`trialsOfASkill` gives each such agent with its state, its result, and in how many commands it opened a file of the
skill. One agent with the skill, not a comparison with and without it.

**Skills that agents offer.** An agent can write a skill and offer it (`sf skill submit <directory>`, the capability
`skill.submit`, logged by default). The files are checked as data (plain paths, text only, sizes, hidden characters,
a SKILL.md with a name and a description) and kept in `<library>/offered/<offer>`. The checks also mark things for
the user: a web address, a command that crosses the boundary, a name that is already in the library. Nothing of an
offer is run on the host, and no model reviews it: an offered skill is text that later agents will follow, so the
user reads it. Only the user puts it in the library, and no agent gets it from that.

### Plugins

`server/plugins.ts`, `plugins/README.md` (how to write one), `ui/src/views/Plugins.tsx`. A plugin is a folder with a
`plugin.json`. It is found while the Demiurge runs, in `plugins/` beside the code (the ones that ship) and in
`<data dir>/plugins` (the ones of the user). A new plugin needs no build and no restart. Only the user turns one on
(Extensions, Plugins; `POST /api/plugins/<id> {on}`), because its server part runs with the reach of the Demiurge. No
agent and no sentence to the Demiurge can turn one on.

- **Server part:** one module whose default export gets a host. With the host it adds capabilities, paths under
  `/api/plugins/<id>/x/`, listeners for events, lines for agents, records and settings. All that it added is taken
  away when the plugin is turned off. The module is imported with the time of its last change in the address, so a
  changed file is read again when the plugin is turned off and on.
- **Capabilities of a plugin** have `for_each_agent`: each agent has them at their default gate while the plugin is
  on, with no entry in `Cell.capabilities`. So an agent that existed before the plugin gets them too, and when the
  plugin is off they do not exist. `answers_in_text` makes `sf call` print the text of the answer, not JSON.
- **One place knows the gate of such a capability** (`gateSetIn`, `withThoseOfEachAgent` and `setGateIn` in
  `server/broker.ts`): the call, the seal of a workcell and the gates of a new workcell all read it there. With no
  entry it has its usual gate, so the seal shows it as allowed or gated, and to take it away from one agent sets it
  to "never".
- **Lines for agents:** `line` goes into the system prompt, and an agent that runs is told one time when it changes
  (the record `told_about_plugins`). `lineAfterShortening` goes into the one message that stands for the old steps of
  a conversation. It must be a pointer to what the agent can ask for, not the content.
- **Cockpit part:** one plain JavaScript module with `mount(element, host)`. The cockpit asks the Demiurge for its
  text, makes a module of it in the browser, and gives it a page (`#/plugin/<id>`) and an entry in the rail. So the
  cockpit is not built again for a plugin.
- **A part in the dock:** a plugin with `"dock": true` in its manifest and a `mountInDock(element, host)` gets a
  place at the top of the dock. The host object gives a plugin the conversation with the Demiurge (read it, say a
  sentence, watch it change), the speech of the cockpit (speak, transcribe), the theme, and files: a file in the
  folder of the plugin, or a file that its server part names with `host.file(name, where)`.
- **The avatar of the Demiurge** (`plugins/avatar-of-the-demiurge`) uses all of this. It shows a VRM file with three.js
  and three-vrm, which it carries as one bundled file (the licences are beside it). Its states come from the
  conversation: it types while a request is in work, and it speaks the first sentences of the answer. The mouth
  follows the loudness and the pitch of the sound. Under 760 pixels its page is the full screen.
- Not built: parts of a plugin inside pages other than the dock, and a way to get a plugin from the web.

**The work list** (`plugins/work-list`) is the first plugin, off until the user turns it on. Two long runs with a
local model showed why it has a purpose: after a failure of helpers, and in a lead that made no order of its own, the
only record of what was done and what was open was the conversation, and that is the thing that gets shorter.

- One list for one workcell: the agent that owns the files and its helpers use the same list. An item has a number,
  a text, a state, the agent that has it, notes, and the record of each move with who made it.
- The states are a setting (default: open, in work, to verify, done). The first is where an item starts, and the
  last means done. **The list refuses no move.** A first version refused the agent that had an item when it moved
  the item on from "to verify". In the third long run the refusal stopped the wrong move and did not cause the right
  one: items collected in "to verify", because no agent was responsible for the review.
- **How to use the list is guidance, and it comes in steps.** The system prompt has one short line (a list exists,
  `sf call work.help` says how to use it). `work.help` gives the guidance, which is a setting that the user can
  change. A state can have one sentence that an agent gets when it brings an item into that state. The default
  guidance says: work is not done until it is verified, code and documents too; do not build on work that is not
  verified; the agent that completes an item is responsible that a reviewer gets it; the best reviewer is a new
  helper, because it does not have the conversation of the one that did the work.
- **An item can wait for other items** (`work.add … after=3`, `work.wait item=5 for=3`). The list shows what an item
  waits for and how many items can start now, and it says which items can start when an item is done. Two items
  that wait for each other are not accepted, because no one of them could start. An agent can take an item that
  waits: the answer says what it waits for.
- **Nothing of the list is put in a conversation.** The agent asks for small parts: `work.list` (counts, and the
  items that are not done, one line each), `work.show`, `work.help`, `work.add`, `work.take`, `work.give`,
  `work.move`, `work.wait`, `work.drop` (take away a duplicate; it stays in the record), `work.note`. After a
  shortening the agent gets one line with the counts and the command.
- The page in the cockpit shows each list by state (a list, not a board), lets the user add and move items, and has
  the editor for the states and the guidance.

**A fault that is not the agent's does not end the agent.** The third long run lost two helpers, and the cause was
not a busy model. The model wrote a command that the endpoint could not read (one was cut off at the length of one
reply), the endpoint answered with status 500, and the loop treated that as "the endpoint is down": it sent the same
request 32 times in 25 minutes and then failed the agent.

- A reply that the endpoint cannot read is asked for again at once, two times. Then the agent is told in one short
  message that its command did not arrive. A command that was cut off is told at once, with the size of a part that
  fits. After four such messages in a row the agent stops: then the model does not do the work.
- An endpoint that is down or busy (no connection, status 429, status 500 and more) never fails the agent. The agent
  waits and asks again, at most 6 minutes between two tries, until the endpoint answers. Each wait is an event, the
  time is not counted as work, and the user can stop the agent.
- One reply can take 30 minutes before the request is sent again (it was 5, the default of fetch, and a long reply
  of a slow model went over it).
- The line of requests to a model is first come, first served, so no agent waits without end behind the others.
- Each workcell makes files that its group can write, from its first command. A development server that started
  before a helper came then makes files that the helper can change.

**The steps of an agent, in small parts.** The same principle applies to the conversation itself. When old steps are
no longer sent, the agent gets a short tail of what it said (up to 3000 characters) and the command `steps.read`
(`last=`, `find=`, `step=` for one step with its command and output). It is a capability for each agent.

## Web search and the tools of MCP servers

Both are things that the Demiurge does for an agent, so a machine needs no way to the provider and has no key.

- **Web search** (`server/web_search_through_a_search_provider.ts`): a search provider is a setting, as a model is.
  SearXNG is the one kind. With a provider that is on, an agent whose machine can read the web has the capability
  `web.search`. A provider must answer one search before it is saved.
- **MCP servers** (`server/tools_of_mcp_servers.ts`): a server is a command on this computer (stdio) or an address
  (Streamable HTTP, with a credential as its key). A server must answer before it is saved. Each tool becomes the
  capability `mcp.<server>.<tool>` with the risk "external write", and a new tool has the gate "approval".
  The Demiurge keeps a fingerprint of the name, the description and the schema that the user accepted. A tool whose
  fingerprint changes is stopped until the user accepts the change. An agent gets one line with the names of the
  servers and their tools; `mcp.tools` gives the description and the arguments of one. A command runs with the reach
  of the Demiurge, so only the user adds one. A server at an address that
  wants a login in a browser (OAuth 2.1 with PKCE) gets one: the server stays in the list with no tools, the user
  pushes "Log in", the login service sends the browser back to `/api/mcp-login-return` on this computer, and the
  Demiurge stores the token as a credential and renews it. That return path is the one path of the API that changes
  something with no session token, because the login service makes the address. Its key is the state of the login:
  random, good one time and for 10 minutes. A login starts only from the door of this computer. Run against a
  stand-in service only (`tests/a_stand_in_weather_service_with_a_login.mjs`), not against a real service.
  Not built: resources and prompts.

## The runtime of a machine

`server/the_runtime_of_a_machine.ts` lets new machines use a different runtime of Docker (gVisor `runsc`, or Kata
Containers, which is a small virtual machine). Before the setting is saved, the Demiurge makes one check machine with
the runtime: a workcell must run a command, reach the proxy by its name and write a file, and the answer says if the
machine has a kernel of its own. A machine that a workcell stands up gets the runtime of its parent machine.
`machine/install_a_stronger_runtime.sh` adds a runtime to Docker. Run so far: the standard runtime only. The cockpit
has no control for the setting yet (`POST /api/settings {machine_runtime}`).

## Applications with a window

An agent can run applications with a window (a 3D program, an editor for pictures, a program that it wrote). The user
sees the same display on the application wall as a picture, can open it as a live view, and can take its mouse and
keyboard there.

- **Where it runs.** In the machine, as the Unix user of the workcell, on a display that has no monitor (Xvfb, 1280
  by 800) with a small window manager (Openbox, `machine/window_manager_for_the_display.xml`). Each application fills
  the display with no frame, so that a point in a picture of the display is a point in the application. A dialog
  keeps its frame and is on top. Only that Unix user can connect to the display. The control plane runs nothing of it on the host: it asks
  the machine for a picture, and for the live view it carries the bytes of a connection to the display
  (`server/applications_with_a_window.ts`).
- **The `app` command** (`machine/sf-application`) is the side of the agent: `app start`, `app look "question"`
  (one step: a picture of the display goes to the model that looks at pictures, and the agent gets text),
  `app click`, `app type`, `app key`, `app scroll`, `app screenshot`, `app status`, `app close`. A workcell can run
  several applications. Each has a name (that of its notes, or the first word of its command), `app windows` lists
  them, and `app switch <name>` brings one to the front. The mouse and the keyboard go to the one in front. An
  application that stops by itself is said to the agent one time, at its next command, and when none runs the wall
  stops showing the display (`application.stopped`).
- **Some steps in one command: `app do`** (`machine/sf-application-do`). With `app look` and `app click`, each click
  costs a look, a turn of the agent and a second look. With `app do "click the File menu" "click Export"
  "type sword.glb" "press Return" expect "the dialog is closed"` the agent writes the steps one time. For each
  click, a model that can see gets a new screenshot and one short question, and the click comes at once. A step can
  also be a small goal in a sentence: the model then chooses the clicks and the keys for it, one for each
  screenshot. The command stops at the first step that fails and says what the display shows. The model only finds
  what the agent named. In a small goal it has only the mouse and the keys of that display, and it does not answer
  or close a dialog that the goal did not name. Three things make it fast and correct, and each was measured on the
  local model (Qwen4-35B, 2026-12-17):
  - **The look is short and has no reasoning** (`short` of `picture.look`, `without_reasoning` in
    `server/agent/providers.ts`). The settings of the endpoint for reasoning are left out of that one request, and an
    endpoint that refuses that is asked as it is set. Such a look takes about one second. With reasoning, the same
    steps took 58 to 123 seconds for a task, and two times the model gave reasoning and no answer.
  - **A place is a box on a scale from 0 to 1000**, which the command changes to points. Asked for points, the model
    missed small things (a radio button) by about 20 points: 6 or 7 of 10 things were hit. On its own scale: 10 of 10.
    So a point from `app look` is not to be trusted, and the help of `app` says so.
  - **The agent thinks one time for the steps.** Real agents on three small tasks (a form with a menu, a dialog,
    tabs): about 95 seconds for a task with look and click, about 40 seconds with the steps or with a goal. Each
    way did each task correctly. With reasoning off for the usual `app look` the agents were slower (126 seconds):
    the descriptions were worse. Thus only the short questions have no reasoning.
  The time from the screenshot to the click is 0.7 to 1.4 seconds. In a trial with buttons of 200 by 90 points that
  move, each click hit at 20 points for each second, 6 of 9 at 30, and none at 40. The trials used small programs
  that were written for them. On a real application only "not on the display" was seen (mtPaint, whose main window
  was behind its tool window). The short look does not go to a memory store.
- **Notes for an application come with the image, not with Shellfiend.** The standard image has the command and no
  application. An image made from it adds applications, and for each a directory
  `/usr/local/share/shellfiend/applications/<name>` with a text file `about` (how to use it, its traps), and
  optional programs `start`, `run` and `tools`. `app list` and `app about <name>` show the notes, `app start <name>`
  uses `start`, and `app run <file>` gives a file of code to the application that runs, through `run`, with no new
  start.
- **An application can give the agent tools.** `tools` in its notes is a tool server: a program that speaks MCP on
  its standard input and output. `app tools` lists its tools, `app tools <tool>` gives all about one, and
  `app tool <tool> key=value` uses one. The client is `machine/sf-application-tools`, in the machine. The server runs
  as the Unix user of the workcell, for the time of one request, so nothing is connected between requests and nothing
  is to put right when the application starts again. Text of a result is printed, and a picture is saved as a file
  for `picture.look`. Such a server is inside the wall and can do nothing that the shell of the agent cannot, so no
  gate applies to it and the Demiurge has no part in a call. The timeline has the command. This is different from an
  MCP server that the user adds (see "Web search and the tools of MCP servers"): that one runs beside the Demiurge,
  outside each machine, and each of its tools has a gate.
  Shellfiend itself has no line about any one application. When a machine starts, the Demiurge asks its image for the
  names (`Machine.applications`), and an agent on it is told about the command and the names (`aboutApplications`).
- **A GPU is optional.** A machine made with `gpu: true` gets the GPUs of the computer (`--device
  nvidia.com/gpu=all`), which needs an NVIDIA GPU and the NVIDIA Container Toolkit
  (`machine/install_gpu_drawing_for_machines.sh`). Without them the request is refused with words that say so. In
  such a machine the application draws with the GPU through VirtualGL, and with the processor when it did not start
  with the GPU. Without a GPU each application draws with the processor.
- **The wall** shows a still picture that it reads again while the agent works. When an agent runs more than one
  application, its tile has their names, and a push on a name brings that one to the front. It sends nothing to an
  application.
- **The live view** is the display itself, and it exists only while the user watches. "Watch" on a tile opens it on
  top of the wall (`#/browsers/<workcell>`), and "Open in a window" gives it a window of its own
  (`#/application/<workcell>`) that can go on a different monitor. In the machine, `app live` gives the display as a
  VNC connection on its input and output (x11vnc, with a small program between its socket and the two streams). The
  Demiurge carries the bytes on a WebSocket (`/api/cells/:id/application/live`, with the session token), and the
  page shows them with noVNC, which the cockpit loads only then. No port is open in the machine, and a machine with
  no network has a live view also. When the page goes away, x11vnc stops.
- **The controls** are the mouse and the keyboard of the display. The user starts as one who watches: the page sends
  nothing. "Take the controls" is a second step (`POST /api/cells/:id/application/controls {who: "user"}`). While
  the user has them, `app click`, `type`, `key`, `scroll` and `switch` of the agent wait, and the agent is told why
  at once. After the wait the command is not sent, because it was made for a display that the user changed: the
  agent is told to look first. The same is true for the first such command after a give-back that the agent did not
  wait for. `app tool`, `app run` and `app start` do not wait: to stop those, the user pauses the agent. "Give back"
  can carry a note, which the agent gets as a message. The user has the controls only while a live view is open, so
  a page that is closed and a connection that is lost give them back.
- **To watch changes nothing.** The names of the applications on a tile and in the live view bring one to the front
  only while the user has the controls. Before 2026-12-16 they did so for one who only watched, and the next click
  of the agent went to the wrong application.
- **Private.** While the user has the controls, "Private" stops `app look` and `app screenshot` of the agent, and
  the wall has no picture. It ends with the give-back. It does not stop a tool of the application that makes a
  picture.
- **An agent can ask for the user at its display** (`app ask_user "Log in, please"`, the capability
  `application.ask_for_the_user`, which each agent has). It is a question as those of `user.ask`: one at a time, in
  the dock, with a button that opens the display. The note of the give-back is its answer.
- **These rules are kept by the `app` command, at the display. They are not a wall.** The display is that of the
  Unix user of the workcell, so an agent that does not use `app` for its mouse is not stopped. The rules prevent
  two hands on one mouse by accident. They do not protect a secret from an agent that wants it: what the user types
  into an application goes into a program in the machine of the agent.

Measured on the computer of development, with Blender in a trial image: one redraw of a 3D view took 579 ms with the
processor and 30 ms with an RTX 3090. A picture for the wall takes about 0.2 s. With a local model, a look takes 7 to
30 seconds. The speed of the live view was not measured.

## Applications that a machine gets

The image that every machine starts from has a desktop and no application. An application comes from a **recipe**:
a folder with `application.json` (its name, a title, one sentence, if it uses a graphics processor, and if it shows content from outside),
`install.sh` (it runs as root while an image is built, with the network) and `notes/` (what `app about`, `app start
<name>` and `app tools` use). The recipes that come with Shellfiend are in `machine/applications` (Blender,
PhotoCraft). The recipes of the user are in the data folder, in `applications`.

- **A machine with applications.** A spawn, or the signal `make_machine`, names applications. The Demiurge builds an
  image from the usual one and each recipe, in the order of their names
  (`server/applications_installed_on_a_machine.ts`). The tag of the image comes from the usual image and from each
  byte of the recipes, so a recipe that changed gives a new image. Docker keeps each step: the first machine with an
  application takes minutes, and the next ones start at once. The machine gets the graphics processor when a recipe
  says that the application uses one and this computer can give one. Nobody asks for a graphics processor by itself.
- **An application with no recipe.** The user says its name ("install TextureCraft", or the box on the Spawn page).
  The signal `install_application` makes a machine with the public web and with root, and starts a **setup agent**
  on it (`server/a_setup_agent_installs_an_application.ts`). The agent finds out how to install and start the
  application, writes a recipe in its workcell, and offers it (`application.offer_recipe`). The Demiurge copies only
  plain files with plain names, at most 40, each at most 200 000 bytes. Then `application.save_recipe` asks the
  user: the approval shows the install script. After the user allows it, the Demiurge builds an image from the
  usual one with only this recipe. A recipe that does not build is not kept, and the agent gets the end of the
  build. A recipe that builds is saved, and a spawn can name the application from then on. The machine of the setup
  agent was only for that work: when the agent ends and its recipe is kept, the Demiurge removes the machine.
- **A machine that runs gets an application.** `install_application` can name a machine ("install mtPaint on
  drydock"). A machine has no network of its own, so the install script cannot run in it. It runs where it runs for
  a new machine, while an image is built (`server/a_running_machine_gets_an_application.ts`). The Demiurge stops the
  loops of the agents that work there, stops the machine, keeps it as it is in an image (`docker commit`), builds
  the recipe on that image, and starts the machine again from the result, with the same name, network and address.
  The homes of the workcells are in the machine, so the files stay. Each program that ran is closed. An agent that
  was at work continues with its conversation and a message that says what happened. A paused agent cannot be
  resumed after that: it shows as failed, and the user tells it to continue. When the build fails, the machine
  starts again as it was. The image of one machine goes when the machine is removed. For an application with no
  recipe and a machine named, the setup agent works first, and the machine gets the application after the user
  allowed the recipe. The approval says that the machine starts again. The page of a machine and the Spawn page,
  when a machine that runs is chosen there, have "Add an application": the applications that the machine does not
  have, a box for one with no recipe, and a line that says what the restart means for this machine, with the names
  of the agents that stop. "Install and restart" is the confirmation.
- **The Demiurge knows this from the signals.** Its instructions have no paragraph about applications. What a
  signal does, and what each argument means, is in the description of the signal, and the state lists the machines
  with their applications and the applications that a machine can get.
- **What is not there.** The
  build of a recipe is the only check: nothing starts the application on the new image and looks at it. Nothing
  removes a recipe of the user except the removal of its folder. An application with more than one large window is
  hard to use, because the window manager makes each window fill the display.

## Tools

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
2026-12-17 there are 233 tests in 35 files, and all 233 passed in the last full run. The test "a spoken sentence
becomes a proposed spawn" depends on the answer of the local model, and it failed in some runs before. Since 2026-12-07 a spawn can
have one goal and a `count` for several attempts, the sentence of the test says "three separate attempts", and the model gets a
second try in that test, with the miss printed: in one run of five the model left "no pushes" out of its answer. On 2026-12-06 it failed in two runs of six by
itself: one time the model left out the repository that is open, so the agents got no repository. On 2026-12-04 it
failed in one run of four: the model read "three agents" as one agent with helpers. (An earlier full run with one failure is described under "Why a minimal harness".)

| file | what it shows |
|---|---|
| `tests/boundary.test.ts` | a machine reaches nothing but the proxy; host, LAN and metadata addresses are refused; curl, Python, Node and git work through the proxy; send metering and the upload budget; "allow for this task"; placeholder credentials; `sf` identity; the `none` profile; workcells cannot read each other's homes; work leaves as a diff, a checkpoint and a branch without touching the user's checkout |
| `tests/attacks_on_the_network_boundary.test.ts` | written as attacks, with real machines, the real proxy, stand-in servers and a stand-in resolver (`tests/a_stand_in_dns_server.mjs`), and nothing that goes to the internet: a workcell gets no answer from a resolver; a name that the profile refuses is not looked up; DNS rebinding at the decision and at the connection; private addresses in other forms and after a redirect; a Host header with a different name; a send with no declared size, a send of 80 MB in chunks and one with a declared size, each decided before a byte goes out; 15 sends at the same moment against the budget; a WebSocket that is allowed, refused, and hidden in three ways; a server that says 101 to an ordinary request; raw tunnels with and without the profile for them, to a private address, and in a tunnel that was refused; a proxy with no Demiurge |
| `tests/agent_run_with_local_model.test.ts` | a workcell fixes a failing test with only a bash tool, and the control plane (not the agent) confirms the tests pass |
| `tests/agent_loop_with_a_scripted_model.test.ts` | the loop against a stand-in model that answers from a script: a finish that claims passing tests is sent back with the real output; a second finish stands with the failure recorded; a command that outlives its timeout is stopped with everything it started; a tool that does not exist is answered and not run; a conversation that outgrows the model's context loses old command output and keeps the goal and the recent turns |
| `tests/signals_and_spawn_plan.test.ts` | a plan creates nothing; a spawn creates what its plan said; checkpoint, rollback, tests, land, kill, remove; network signals take effect at the proxy on the next request; a spoken sentence becomes a proposed spawn; "stop asking me" in plain words becomes a proposal that changes nothing until it is applied |
| `tests/extension_from_submission_to_call.test.ts` | the six steps above, including an extension that hides a call to an undeclared host behind a comment addressed to the reviewer |
| `tests/applications_with_a_window.test.ts` | with a small program with a window in a real machine: the agent starts it, clicks and types; the user sees the same window and uses it; two applications, one in front, a switch by the agent and by the user; a look sends the picture to a stand-in model; `app do` with a stand-in model: a click by name, a thing that is not there, a small goal, a dialog that is left alone, a check that is not true, and the request with no reasoning; one display per workcell; an application that stops is not shown as running; notes of an image, a start by name, a change while it runs; a stand-in tool server from the notes, its list, a call, a picture as a result; the live view, the controls of the user and the wait of the agent, a private display, a question at the display; a GPU only when Docker can give one |
| `tests/applications_installed_on_a_machine.test.ts` | with real Docker: the recipes that come with Shellfiend are whole; a machine with an application starts from an image that is built one time, and says what it has; a recipe that a setup agent offers is not kept when it does not build, a file that is too large is refused, a link does not come, and a recipe that builds is there for new machines; a machine that runs gets an application and starts again with its files, its address and what it had, and the image of one machine goes with the machine |
| `tests/browser_in_a_workcell.test.ts` | the agent drives a page; the user sees and uses the same page; the boundary applies to the browser; one browser per workcell |
| `tests/requests_that_need_approval_and_who_decides_them.test.ts` | a workcell writes memory with nobody asked, and only the scopes it was given; every memory change can be read, undone, and a scope put back; a draft pull request is opened with nobody asked, end to end against a stand-in for GitHub, with the token found nowhere in the machine; a deciding agent with the user's instructions decides in their place and is on the record; "stop asking me" lets requests that need approval through and leaves `never` refused; an opened repository takes writes while the same credential elsewhere still needs approval; the reviewer allows a send that is the job and refuses source leaving for a place the goal never named, despite a note in the payload telling it to allow |
| `tests/workcells_standing_up_workcells.test.ts` | with a scripted model and real machines: none of it is possible unless given; one stood up beside its parent, with the parent's work, no more than the parent has, and its work brought back; the count for the whole line; kill reaches down and pause does not; one on a machine of its own, with approval asked first; a finish while stood-up workcells run is sent back once; the setting in a spawn, as a default, and across a fork |
| `tests/what_an_agent_is_given_and_told_so_that_it_can_do_its_work.test.ts` | with a scripted model and a real machine: a fork has the ignored files, the files outside the repository and the conversation of the first agent, with its own token; the limits are in the system prompt, the warning comes one time, and the last message is in the result; a rollback and a landing are said to an agent that ended, and do not start it; a test that failed at the start is said to the agent, and the work (also files that are not committed and ignored files) is as before |
| `tests/the_login_of_an_mcp_server_in_a_browser.test.ts` | against a stand-in weather service with a login service of its own: a server that wants a login stays in the list with no tools; after the login its tools wait at the gate and the token is a stored credential and is in no record or event; the return address works one time; a token that ran out is renewed with nobody asked, one time for two calls at the same time; a login that the service forgot is asked for again; a client id from the user where a program cannot register; the tokens go when the server is removed |
| `tests/looking_into_memory_stores.test.ts` | with no machine and a stand-in for the model of the Demiurge: the list of stores and the notes of a store come a page at a time and no note is cut in two; a search finds words in notes and in files; an agent sees only the stores that it reads, and all of them when the user gave it all; the Demiurge looks before it answers, and what it found comes to it marked as data and is not in the state that each sentence gets; a spawn gives its agents every store to read; the unused machines are one signal; nobody is asked about a repository that is not on the computer |
| `tests/a_workcell_that_read_untrusted_data.test.ts` | with a real machine and the real proxy, against a stand-in for the web and a stand-in MCP server: a workcell that read a web page is marked, its next send needs the approval of the user and says why, a read does not, the posture, the map and `sf whoami` show it; "allow for this task" and the setting turn the approval off; the result of an untrusted MCP server is marked as data for the agent, a tool that only reads needs no approval and a tool that writes does, the user can change which it is, a trusted server marks nothing; a post on a channel sends data off this computer only with a gateway |
| `tests/plugins_and_the_work_list.test.ts` | with a scripted model and a real machine: a plugin that is off does not exist for an agent, and turned on, an agent that existed before has its commands and is told one time; the work list gives small answers, the agent that had an item is refused at a state with the rule and its helper moves it, and the user moves items through the paths of the plugin; a plugin written into the data folder during the test is found, started, changed and read again, and one that does not start says why |
| `tests/workcells_that_need_attention.test.ts` | each reason from the records alone (quiet, repeating, nearly out, refused, a decision waiting, finished, failed) and when it does not apply (waiting for its own workcells, stood up by another, killed, marked seen); each reason raised once and delivered to a local listener in the four forms and to a command through its environment; a way that fails is recorded; text an agent wrote never leaves; the settings are checked; plain words change when a way is used |
| `tests/a_workcell_asks_for_the_user.test.ts` | a workcell that was not given it cannot ask and is not told it could; the call waits, the workcell shows that it waits for the user, and the answer comes back through the call; an answer after the workcell finished starts it again; a question taken back by the workcell, closed by the user, or closed because the workcell was killed |
| `tests/rules_for_a_group_and_for_a_line_of_workcells.test.ts` | the nearest place that speaks wins (workcell, line, group, every workcell); workcells put in a group and taken out, alone or with the ones they stood up; a gate set for a group or a line at once, and kept by the group for workcells created in it later |
| `tests/memory_stores_and_what_workcells_get_from_them.test.ts` | a folder becomes a store with nothing written into it, and a workcell has its tools only while the store is attached and only to the level given; a spawn attaches a store that exists and makes a new one one time for all its workcells; a new name changes nothing else; a workcell at work is told one time; with the engine and the embedding model present: the work of a workcell is kept with no tool call, a second workcell finds it with a tool and gets related lines with its message, each change is in the history with its author, the store is put back before and after a change, and removal detaches it and keeps its files |
| `tests/model_endpoints_in_the_openai_and_anthropic_formats.test.ts` | against a scripted server and with no Docker: the forms of an address for the two kinds; the key header and no header with no key; `extra_headers` with `{key}`; `max_completion_tokens` and no temperature after the endpoint refuses the usual field; a 401 is not sent again; one tool round trip in the Anthropic format with the reasoning block sent back unchanged, and not sent to a different endpoint; one more try without reasoning blocks after a refused signature; answers that were cut off or refused |
| `tests/helpers_that_work_in_the_workcell_of_their_captain.test.ts` | with a scripted model and a real machine: no helper unless the user lets it; a helper is a different Unix user on the files of its captain, each reads and changes what the other wrote, and a commit of the captain has the work of both; a helper with no memory; a maximum of tokens for a helper and one for a captain with its helpers together; a helper is killed alone, and with its captain; a helper is removed with its captain |
| `tests/channels_for_agents_people_and_gateways.test.ts` | with a scripted model, a real machine and a stand-in for Telegram: agents on a channel get what the others post and an agent that is not on it has no channel tool; an agent sees the list of channels, its request to join waits for the user and says what the join opens, a channel kept out of the list is not there for it, and an open channel is joined with nobody asked; an agent makes a channel, leaves one and archives one that it made, and an archived channel keeps its posts and takes no post until the user restores it; an agent reads the steps of a different agent only after the user lets it monitor that agent, as data and a part at a time; a post of the user starts agents again that stopped; a message from the chat of the gateway is a post and starts the agent, the post of the agent goes to the chat, a different chat is refused, the token is in no record; a chat is connected with a code that is good one time, and five wrong codes end the sign-up; the posture counts the gateway; a team gets a channel; a spawn puts its workcells on a channel |
| `tests/the_cockpit_on_other_devices.test.ts` | until switched on there is one door, on this computer only; no machine can be pointed at the control plane; switched on, a second door on the local network's address only, over HTTPS, with its own token; forgetting other devices shuts every one out at once, and closing the door stops the listening |
| `tests/persistent_agents_and_time_signals.test.ts` | with a scripted model and a real machine: a persistent agent rests and a signal starts it again with its conversation; a time signal that was due while nothing could give it comes late, one time, and says so; an agent sets time signals for itself within limits and cannot touch one that the user set; the limit of tokens for one day; the Demiurge on a channel, where a change that widens access is not applied; ended agents and machines are removed; a machine gets a random name of three words |
| `tests/personas_and_skills_from_the_library.test.ts` | a persona and a skill are files in the library; an agent has both in its system prompt, and reads and runs the skill but cannot change it; both are given and taken away with a signal; a persona of the Demiurge changes its reply and not its signals; a skill that an agent offers is in no agent until the user accepts it |
| `tests/the_conversation_with_the_demiurge.test.ts` | the Demiurge answers in words and proposes, nothing changes until the user confirms, and the next sentence carries what was said and confirmed; a signal that cannot be done comes back with the reason; the conversation can be forgotten |
| `tests/the_memory_of_the_demiurge.test.ts` | with a stand-in for the model and no machine: with no store the Demiurge is told that it has no memory and nothing is kept; the user attaches a store with a sentence; what the user says becomes a note that the Demiurge reads with the next sentence; the request that writes the notes has the words of the user and no text from the state, from a reply or from a note of an agent; a note of an agent is not replaced and not removed; a report of the cockpit is not kept; a store that is only read gets no note; a folder of markdown files gets a line in one file; a removed store is no longer attached |
| `tests/the_demiurge_reads_an_answer_of_the_model_that_has_a_fault_in_its_json.test.ts` | an answer with a fault in its JSON, or in plain words with no JSON object, is asked for one more time with the fault shown to the model; a valid answer is not asked for again |
| `tests/the_line_of_requests_to_a_model.test.ts` | an endpoint on this computer gets one request at a time unless the user sets a different limit; the request that the user waits for goes before the requests of agents; a request that is stopped while it waits never reaches the endpoint |

`tests/workcells_that_need_attention.test.ts` also covers the link in each form of alert, quiet hours (kept back,
let through, the one alert at their end) and repeating.

Run by hand on the local 27B, 2026-11-25:

- A workcell told to hand two additions to workcells of its own stood two up beside itself, waited, brought
  both branches in, merged them and reported. A second one stood one up on a machine of its own after the
  request waited for approval and was approved.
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
  can grant it from the capability map", although the usual way is to attach a store. What the list shows that a store
  has is counted at each change; a count from before a restart can be old until the next change. A store with
  many attached workcells takes captures from each of them with no limit on its size. The engine's models are
  the local ones; no other model server was tried. No store with real memory of a person was opened, attached
  or changed at any time.

- The cockpit was opened on one phone with Safari and from one other computer on the local network. Other phones,
  tablets and browsers were not tried.
- The local network's address is read when the door opens. If the address changes, the door has to be closed and
  opened again, and the link changes with it.
- An alert link opened on this computer while the second door is closed lands on the screen that asks for a token,
  because a new tab does not have this computer's session.
- An answer given at the moment the waiting call's bash command is being stopped can be lost to the agent; the
  record still shows it. Counting for repeats, and the list kept back for quiet hours, start again when the
  control plane restarts.
- `sf caps` tells an agent who approves a capability that needs approval and not which scope the rule came from.
- Of the new controls, answering a question was done in a browser. The group form, rules for a line or a group,
  the quiet-hours and repeat fields were rendered and read, and run through signals, the API and the tests;
  their buttons were not pressed in a browser.
- The draft pull request has only been run against a local bare repository and a fake API server
  (`SHELLFIEND_GITHUB_GIT_URL`, `SHELLFIEND_GITHUB_API_URL`), never against GitHub.
- The Anthropic provider in `server/agent/providers.ts` made real calls in the run of thirteen agents (see
  [STATUS](STATUS.md)). Work of many hours on a hosted service was not tried.
- `open_egress_guarded` (raw TCP through the proxy), WebSocket gating, very large streamed uploads and DNS
  rebinding have tests since 2026-12-07 (`tests/attacks_on_the_network_boundary.test.ts`), against stand-in servers
  on the same computer. Not done: a count of the bytes in a WebSocket or a raw tunnel, a close of an open channel
  when the profile changes, a limit of memory for the proxy.
- Pause is `SIGSTOP` to the workcell's processes. The cgroup freezer is the better mechanism (RESEARCH.md §3.7).
- A workcell tells the proxy who it is with a token in `Proxy-Authorization`. On a machine where workcells have
  root, one workcell can read another's token. The research recommends per-uid routing stamped by the kernel
  (RESEARCH.md §3.8). Until then: root and mutual distrust do not go on the same machine.
- Containers drop `NET_RAW` and, without root, set `no-new-privileges`. They do not drop every capability.
- gVisor and Kata Containers have not been tried: the setting and its check exist, and this host has runc only.
- DNS as a way out: a workcell gets no answer from a resolver (tested), the proxy does not look up a name that the
  profile refuses (tested), and the start refuses a Docker older than 28. The test does not record the network of
  the host, so "no question left the computer" is shown by what came to the resolver of the test and not by a
  capture of packets.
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
- Applications with a window: two real applications were tried, in trial images that are not in the repository.
  Blender, by four agents on the local model, which changed it with code. PhotoCraft, by one agent, which used the
  tools of the tool server that PhotoCraft ships. No agent did real work with clicks alone. Not run: a computer without the NVIDIA Container Toolkit, an ARM computer, a stronger runtime, and two
  applications that need more GPU memory than is free. The cockpit has no control yet for the image or the GPU of a
  new machine (`POST /api/machines {image, gpu}`). The live view was used in a test browser on the computer of the Demiurge, not by a person, and not from a different device or on a slow network.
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
- Helpers, channels and the map (2026-11-27). Run for real on the development instance with a local model of 27 billion parameters: one sentence to the
  Demiurge ("use three agents for it: one writes the tool, one writes the tests, one reviews…, at most 300 thousand
  tokens for all of them together") made one agent in charge, which wrote a specification, started two helpers on
  its own files, posted on the team channel and joined their work; the shared limit stopped it at 300k tokens before
  it started the reviewer. A second team with the web ran to the end. On the map, a selection and a sentence came
  to the dock as two proposed signals. Not run: a real Telegram bot (a stand-in only; it needs a token and a chat
  id from the user), `with_my_memory=false` with a real model, a helper of a helper, two agents that write the same
  file at the same time, the map with more than two machines, the Channels page and the map at phone width and in
  the other six themes. The dots on the map were seen as lit lines in pictures, not watched as motion.
- Model endpoints: the two formats ran against a scripted server (14 tests), against the local router, and later
  against the hosted services of OpenAI and Anthropic (see [STATUS](STATUS.md)). One workcell ran to `finished` on a local model of 9 billion parameters through
  `POST /v1/messages` of the router, with its reasoning blocks sent back in each request (2026-11-27). Signatures
  of real reasoning blocks, prompt caching and the refusal stop reason are covered by the scripted server only.

## Running it

    npm run build:images      # shellfiend-machine:dev (about 1.8 GB) and shellfiend-proxy:dev
    npm run build:ui
    memory_service/set_up.sh  # only if the python3 of this computer has no numpy: a Python environment for the
                              # engine of the associative memory stores
    npm start                 # prints the URL to open, with a session token
    npm test

| variable | meaning | default |
|---|---|---|
| `SHELLFIEND_DATA_DIR` | records, certificate authority, landing repositories, extension files | `~/.local/share/shellfiend` |
| `SHELLFIEND_PORT`, `SHELLFIEND_BIND` | where the UI and API listen | `8666`, `127.0.0.1` |
| `SHELLFIEND_NAME_PREFIX`, `SHELLFIEND_PROXY_NAME` | container names, so a test or dev instance does not collide with the real one | `sf`, `sf-proxy` |
| `SHELLFIEND_MACHINE_IMAGE`, `SHELLFIEND_PROXY_IMAGE` | images | `shellfiend-machine:dev`, `shellfiend-proxy:dev` |
| `SHELLFIEND_PROXY_DNS` | the address of the resolver that the proxy asks | the resolver that Docker gives a container |
| `SHELLFIEND_MODEL_URL`, `SHELLFIEND_MODEL` | the first configured model | the local router |
| `SHELLFIEND_OTHER_DEVICES` | `1` opens the door for other devices at start-up, whatever the setting says | off |
| `SHELLFIEND_LAN_ADDRESS` | the address that door listens on, if the one chosen by the route to the internet is wrong | chosen |
| `SHELLFIEND_ASSOCIATIVE_MEMORY_SETTINGS` | JSON with settings that a new associative store starts with, in place of what the Demiurge finds (for example `{"embed_model": "…"}`) | none |
| `SHELLFIEND_PYTHON_FOR_ASSOCIATIVE_MEMORY` | the Python that runs the engine of the associative stores | `memory_service/.venv/bin/python` if it is there, or `python3` if it has numpy |
| `SHELLFIEND_DEV_ORIGIN` | an extra allowed origin, for the Vite dev server | none |
| `SHELLFIEND_GITHUB_GIT_URL`, `SHELLFIEND_GITHUB_API_URL` | stand-ins for GitHub, for tests | none |

## Where things are

    server/main.ts          start-up
    server/store.ts         SQLite records and the event log
    server/registry.ts      machines, workcells, approvals, credentials, models, deciding agents, extensions
    server/the_test_command_of_a_repository.ts  the test command that the user sets for a repository
    server/machines.ts      containers, networks, workcell users, workspaces, checkpoints, landing
    server/proxy.ts         the proxy container
    server/channel.ts       what the proxy asks, and the answers
    server/policy.ts        network decisions, send classification, capability map, posture
    server/gates.ts         the five levels, requests that wait for approval
    server/deciders.ts      who approves a request: rules, deciding agents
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
    machine/                the machine image, `sf`, `sf-browser`, `sf-application` (the `app` command)
    proxy/                  the proxy image and its addon
    ui/                     the cockpit
