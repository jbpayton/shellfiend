<h1><img src="docs/pictures/shellfiend_header_with_the_sigil.svg" alt="Shellfiend: Doomroom Overdrive" width="100%"></h1>

**Unleash the agents. Hold the gates.**

Your agents get a shell, a goal and a cell to rage in, across as many repositories as you throw at them. Nothing
crosses the wall unless the Demiurge lets it through. The Demiurge answers to you.

Yes, that is the name. The software is more serious than the name. Mostly.

![The map fills: thirteen agents on three models start their work, one asks a question, and the Demiurge says what each one does.](docs/pictures/thirteen_agents_on_three_models_fill_the_map.gif)

*A real run, at about sixteen times the speed. Thirteen agents build a roguelike, a browser synth, a star map and
a dossier of unexplained signals from space, on Claude, GPT and a model on this computer, all at once. One of them
stops to ask you a question. The Demiurge tells you what everyone is doing.*

## The idea

Most agent tools try to make the agent behave. They scan its commands, nag you at each step, or hand it a short list
of approved toys. Shellfiend does none of that. It builds a wall and lets the agent loose behind it.

- **The agent acts.** A model, a shell and a goal. No job titles. You start it, talk to it, pause it, kill it.
- **The workcell is where it acts.** Its own Unix user in a container, its own clones of your repositories on its own
  branches, and a boundary. Inside, the agent does what it wants. That is the point.
- **The Demiurge stands outside.** It makes the workcells and holds the credentials. Everything that crosses a
  boundary goes through it, and it writes every crossing down.
- **You own the boundary.** Each workcell shows what it can reach, what can leave, and what stops first. Flip a
  switch or say a sentence to change it.

![The agents. One of them waits for an answer from you.](docs/pictures/the_grid_with_a_request_that_waits_for_you.png)

*The same run as cards. `ashfall-crawler` and `voidchoir` each lead four helpers. `deadreckoner` does nothing until
you answer it. `signal-hunter` stays on and rests until someone calls.*

Nothing an agent writes is trusted because an agent wrote it. The network, the proxy and Unix permissions do the
work. Not a regex with opinions about `rm`.

## What you get

### A Demiurge you can talk to

The Demiurge is an agent too, and it is the one you talk to. Type or speak. Ask what the agents are doing, why one
stopped, who can reach the web. Tell it what you want and it comes back with a plan: the signals, the workcells, the
posture of what it is about to make. Then it waits. Nothing happens until you confirm. It remembers the conversation,
so "do the same for the other one" works.

<img src="docs/pictures/one_sentence_to_the_demiurge.png" width="371" alt="A sentence to the Demiurge, its reply, and the plan that it proposes.">

*The sentence was: "Write a changelog for tide-clock from the git history. Use two agents, one writes it and one checks
it against the commits. No network. At most 400 thousand tokens for both together."*

### The map: see the whole operation

Twelve agents, four models, six repositories, and you want to know who touches what. Look at the map.

Agents and their helpers in the middle. On the right, what they use: models, memory stores, credentials,
repositories, machines, the web. On the left, you and the channels. An agent is not inside a machine. It uses one,
and a line shows which. A line lights up when something crosses it. Pan it, zoom it. It is not a flow editor and you
cannot drag a line.

![The map, with thirteen agents, three models, four repositories and five machines.](docs/pictures/the_map.png)

*Two minutes into the run. The model is serving eight requests. The lit line is `cryptverb` talking to GPT.*

What you can do is select things on the map and tell the Demiurge what to change. The proposal comes back to the
dock for you to confirm.

![One agent selected on the map, and a change told in words.](docs/pictures/the_map_with_a_change_told_in_words.png)

### One repository, or all of them

A workcell holds as many repositories as the work needs. Say "spawn an agent that works in ashfall-crawler
and in deadreckoner" and one workcell gets a clone of each, on branches of its own. Hand an agent one more
repository while it works. An agent can ask for one too, and you approve it or you do not.

Git cannot land two repositories as one step, so each repository has its own diff and lands by itself. "Land all"
lands them in order and stops at the first that fails. Checkpoints, rollbacks and forks cover the whole workcell.

![One agent with three repositories. Each has its own diff and its own "land" button.](docs/pictures/several_repositories_in_one_workcell.png)

*`loremaster` got three repositories and one goal. It wrote the lore in two of them, was told to leave the third
alone, and did. Each change waits to be landed on its own.*

### The Demiurge, with a face

Turn on the **avatar** plugin, give it a VRM file, and the Demiurge stands at the top of the dock in a red laser
grid. While it works, it looks down and types. When the answer comes, it looks up and says it out loud, and its mouth
follows the sound. Normal productivity software.

<img src="docs/pictures/the_avatar_of_the_demiurge_at_work_in_the_dock.png" width="371" alt="The figure at the top of the dock, with its hands on a desk of light. The label says that it works.">

On a phone the avatar takes the whole screen: the figure, a line to type in, and a button to hold while you talk.
The cockpit is one push away.

<img src="docs/pictures/the_avatar_on_a_phone_at_work_and_speaking.png" width="560" alt="Two phone screens. Left: the figure types while the Demiurge works. Right: the figure speaks the answer.">

*A typed question, and the answer the figure spoke. The figure is "Demiurge Sophia" by SeraphiusNoctis
(CC BY). It is not in the repository. Bring your own VRM.*

The voice is whatever speech server you point it at. A small one for
[tiny-voca](https://huggingface.co/n4ze3m/tiny-voca) is in `speech/`: 21 MB, runs on the CPU, and made 6.6 seconds
of speech in 0.13 seconds here.

### Plug in anything

Shellfiend has no favourite model. It does not care whose logo is on the model, or where the model lives.

- **Any model service.** A hosted service, a gateway in front of many models, or a server under your desk. An
  endpoint speaks the OpenAI format or the Anthropic format. Add as many as you want.
- **The key stays with the Demiurge.** It is a stored credential like any other. No agent ever sees it.
- **Different models for different work.** The agents on one endpoint, the Demiurge on a faster one, the deciding
  agents on a third.
- **The same goes for the rest.** Tools come from any MCP server. The voice is any speech server. Channels reach
  Telegram. Plugins add what is not here yet.

### See who has the model

No model service answers everyone at once, and a swarm wants more. The strip at the top of the dock shows who is
being served and who waits. The Demiurge cuts the line, so your sentence never sits behind twelve agents.

<img src="docs/pictures/the_line_of_requests_to_the_model.png" width="371" alt="The line of requests to the models: five agents are served on three models, and three wait for the local model.">

### A posture you can read, a seal you can check

Every workcell is contained, bounded or exposed. The page says in plain words what private data is inside, what
untrusted input can reach the agent, and which ways out exist. Below that is the seal: each thing the workcell can
do, marked allowed, gated or denied.

![The boundary page of one workcell, with its posture and its seal.](docs/pictures/the_boundary_and_the_seal_of_one_workcell.png)

### Credentials the agent never holds

A workcell gets a placeholder, never the secret. The proxy swaps in the real thing only for the hosts you named and
only past the gate you set. Here an agent tries a POST with a stored credential. It is held. You see where it is
going and what it carries, and then you decide.

![A request with a credential, held at the boundary until the user decides.](docs/pictures/a_request_held_at_the_boundary.png)

A gate has five levels: free, logged, cleared by a deciding agent that follows your instructions, held for you, or
never.

### Agents that raise their own helpers

One agent is always in charge of a piece of work. If you allow it, that agent starts helpers in its own workcell.
They share the files, each as its own Unix user, so you can stop one helper and still see who did what. A helper can
start with no memory of the work so far, which is what you want from a reviewer.

Limits are in tokens and minutes, not turns. One limit can cover an agent and all of its helpers together.

### Channels, and Telegram

Agents on a channel read what the others post. So do you, and you can post too. A post from you wakes an agent that
had stopped. Every team gets a channel. A channel can connect to a Telegram chat, so one agent or a whole room of
them fits in your pocket.

![A team channel. The tester tells the coder what is wrong.](docs/pictures/a_team_channel.png)

*A real exchange. The tester found that the coder's function gave the time to the next high tide, not the next low
tide, and said so on the channel.*

### Agents that stay

A task agent does one piece of work and stops. A persistent agent stays. When its work is done it rests, and the next
signal wakes it with its conversation, files and memory intact. A signal is a message from you, a post on a channel,
or a time signal.

![A persistent agent that rests, above the task agents.](docs/pictures/a_persistent_agent_and_task_agents.png)

A time signal is a schedule, a text and the agent that gets it. You set them. A persistent agent sets them for
itself too, which is how it comes back to work that has no end and no fixed plan. A signal that was due while the
Demiurge was off arrives late and says so. A persistent agent has a token limit for the day and a memory store of
its own, and it does not bother you to say that it is resting.

![A time signal on the map, with its line to the agent that gets it.](docs/pictures/a_time_signal_on_the_map.png)

*This agent is real. It read the repository, set itself a time signal for the next day, and went to rest. The second
signal came from one sentence to the Demiurge.*

### The Demiurge on a channel, or on your phone

The Demiurge can listen on a channel. It answers what you post, and "yes" confirms what it proposes. Connect that
channel to Telegram and the Demiurge is on your phone. One hard rule: a change that widens access is never applied
from a channel. You confirm those in the cockpit.

When an agent has a question for you, the Demiurge posts it on the channel. Answer with "answer coder: use the blue
one" and the agent has it.

You never type a chat id. The steps are in the "Telegram" panel of the channel:

1. Scan the first code with your phone. It opens BotFather. Send `/newbot` and BotFather gives you a token.
2. Put the token in the panel. The Demiurge checks it with Telegram and stores it as a credential.
3. Scan the second code and push **Start**. The chat that sends the code becomes the chat of the channel.

The second code works once, for 10 minutes. Five wrong codes end the sign-up, and the Demiurge refuses every other
chat. If a bot is stored already, "connect this channel to my Telegram" does it.

![The panel shows a code that opens BotFather and a box for the token.](docs/pictures/connect_a_new_telegram_bot.png)

![The page of a channel shows a code to scan with the phone that has Telegram.](docs/pictures/connect_telegram_with_a_code.png)

![The Demiurge on a channel: a question, a proposal, and "yes".](docs/pictures/the_demiurge_on_a_channel.png)

### Personas and skills

A persona is who an agent is: text that goes into its system prompt. A skill is how to do one kind of work: a folder
with a `SKILL.md` and the files it uses. Both are plain files in a library folder on your computer. Hand them to an
agent at spawn, on its page, or with a sentence. The Demiurge can wear a persona too.

![The personas in the library, and the persona of the Demiurge.](docs/pictures/the_personas.png)

An agent can read and run its skills and cannot change them. An agent can also write a skill and offer it. An offered
skill is text that an agent wrote and that later agents will obey, so it goes into no agent until you have read it
and put it in the library yourself.

![A skill that an agent wrote and offers, with its files and the checks on them.](docs/pictures/a_skill_that_an_agent_offers.png)

### Work comes back as a diff, not a surprise

An agent works on a clone. Your checkout does not move until you land the branch. You get the diff, the test result
(the Demiurge runs the tests again and does not take the agent's word for it), checkpoints, rollback and fork.

A fork is a true copy: every repository as it stands, the files git ignores (installed packages, build output), the
rest of the home folder, and the first agent's conversation. Then it gets its new task. Only the path of its home
folder differs, and it is told so.

![The diff of one workcell.](docs/pictures/the_diff_of_one_workcell.png)

### The agent is told the truth

The agent is one of the parties this is built for, so it is never left with a wrong picture of its own work:

- Roll its files back and it is told which checkpoint, and that the later changes are gone.
- Land its branch and it is told which commit you took.
- It knows its limits from the start, gets a warning when little is left, and at the limit gets one last message to
  write down what is done and what remains. You see that text in its result.
- When a test fails at the finish, the Demiurge runs the same command on the files as they were before the agent
  started. If it failed there too, the agent is told to leave it and report it, and the cockpit shows "failed before
  the agent also".

An agent picks its own test command, and it can pick a narrow one. So you can set the test command of a repository
once, on the Repository page or with a sentence ("test tide-clock with python3 -m unittest"). The Demiurge runs
yours when an agent that changed the repository finishes, and the cockpit shows whose command ran.

### Plugins, and the work list

A plugin is a folder of plain files that adds to the Demiurge, the cockpit, or both. Drop it in `<data dir>/plugins`,
open Extensions, Plugins, and turn it on. No build. No restart. Only you can turn one on, because it runs with the
reach of the Demiurge, and while it is off the agents have nothing of it. `plugins/README.md` says how to write one.

The **work list** is the first. An agent and its helpers put the parts of a big task on the list, take them, and
move them through states that you set (open, in work, to verify, done). Items can wait on other items. The list
refuses no move. It gives guidance instead, in text that you can change: work is not done until it is verified, and
whoever completes an item sees to it that an agent who did not do the work reviews it. The list lives outside the
agents' conversations. They ask for the small part they need (`sf call work.list`, `sf call work.show item=3`). You
see every list in the cockpit and can add and move items there.

The avatar above is the second.

### MCP servers, behind a gate

Add MCP servers: a command on your computer, or an address. The Demiurge talks to the server. The machine does not,
so a workcell needs no route to it and holds none of its keys. Each tool is a capability with a gate, like every
other way out:

- A new tool starts at "approval". You see each call before it goes, until you pick a different gate.
- An agent sees only the description you accepted. If the server changes that description later, the tool stops
  until you have looked. A description is text that a model obeys, so a silent change is an attack.
- An agent gets one line naming the servers and their tools, and asks for the arguments when it needs them. Twenty
  tools do not eat its context.

![The tools of one MCP server. Two have the gate "logged", the others wait for approval.](docs/pictures/the_tools_of_an_mcp_server_with_their_gates.png)

*The public reference server "everything". The agent used `get-sum` and `echo`, and its call of `get-tiny-image`
waited for approval.*

### Agents that forge their own tools

An agent can write a tool: a new capability that reaches a host and uses a credential. The Demiurge checks the
files, runs the tool's test in a machine of its own, and gets a review from a model. Then a person decides. A tool
that reaches for a host it did not declare cannot pass, whatever the reviewer says. Tools are few on purpose. An
agent already has a shell, and every tool costs room in its context. A tool is for the calls that need a credential
the agent must not hold.

![A tool that an agent wrote, with its checks, its test and its review.](docs/pictures/a_tool_that_an_agent_wrote.png)

### Everything is on the record

Each command, each request at the boundary, each signal and each decision is an event on the timeline.

![The timeline.](docs/pictures/the_timeline.png)

### And more

- **A plan before each spawn.** The spawn page shows the posture and the seal of what you are about to make.
  ([picture](docs/pictures/the_spawn_plan.png))
- **Memory stores.** Notes that Git keeps, a folder of markdown files, or an associative memory. Attach a store to
  one agent or to many, read only or read and write.
- **Deciding agents.** A model with your instructions decides the requests you do not want to see. Every decision is
  on the record.
- **A browser for each agent,** which you can watch and drive on the browser wall.
- **Prompt caching** where the model service has it, with no library added.
- **Web search.** Set a search provider (SearXNG for now) and every agent whose machine can read the web gets one
  tool, `web.search`. The Demiurge makes the request, so the provider can sit on your private network.
- **The files of a workcell.** A file manager and a shell for each workcell, from its card, its machine or the map.
  Markdown and HTML files show as pages.
- **Machines with names.** Three random words, such as `grey-beryl-astrolabe`. "Remove the machine
  grey-beryl-astrolabe" does what it says.
- **Alerts** when an agent needs you, with quiet hours.
- **Speech, if you want it.** Hold the button and talk to the Demiurge, and the cockpit reads approvals and alerts
  to you. Small servers do this on the CPU: Parakeet listens, Kokoro or tiny-voca speaks. Shellfiend runs fine with
  none of them, and any server with the OpenAI speech endpoints can take their place.
- **Other devices.** A second door on your local network, over HTTPS, with a token of its own.

![The cockpit on a phone.](docs/pictures/the_cockpit_on_a_phone.png)

- **Seven themes,** because the default is red on black and not everyone lives in the Doomroom.

![Six of the seven themes.](docs/pictures/the_themes.png)

## Does it do what the switches say?

Do not take our word for it. The tests start real containers, put real processes inside them, and try to break out.

```sh
npm test
```

146 tests in 23 files. Some of the claims they prove:

| The claim | Where it is tested |
| --- | --- |
| A machine has no route to anything but the proxy | `tests/boundary.test.ts` |
| The proxy refuses the host, the local network and cloud metadata addresses | `tests/boundary.test.ts` |
| A machine with the profile "none" reaches nothing | `tests/boundary.test.ts` |
| A credential is a placeholder inside the workcell, and the real secret exists only past the proxy | `tests/boundary.test.ts` |
| A large send waits for a decision, and small sends are counted against a budget | `tests/boundary.test.ts` |
| Workcells on one machine cannot read the home directories of each other | `tests/boundary.test.ts` |
| Your checkout is not touched until you land the work | `tests/boundary.test.ts` |
| No machine can be pointed at the Demiurge, whatever its lists say | `tests/the_cockpit_on_other_devices.test.ts` |
| The boundary applies to the browser in a workcell too | `tests/browser_in_a_workcell.test.ts` |
| A signal that widens access is marked by the code, not by the model | `tests/signals_and_spawn_plan.test.ts` |
| A sentence makes a proposal, and nothing is created until you apply it | `tests/signals_and_spawn_plan.test.ts` |
| An agent cannot start a helper or a different agent unless you permit it | `tests/helpers_that_work_in_the_workcell_of_their_captain.test.ts`, `tests/workcells_standing_up_workcells.test.ts` |
| An agent that an agent started has no more than that agent has | `tests/workcells_standing_up_workcells.test.ts` |
| When you kill a captain, its helpers stop | `tests/helpers_that_work_in_the_workcell_of_their_captain.test.ts` |
| An agent that is not on a channel has no channel tool | `tests/channels_for_agents_people_and_gateways.test.ts` |
| A tool that reaches for a host it did not declare cannot pass, whatever the reviewer says | `tests/extension_from_submission_to_call.test.ts` |
| A deciding agent does not let source leave for a place that the goal did not name | `tests/held_requests_and_who_decides_them.test.ts` |
| A finish that claims passing tests is checked | `tests/agent_loop_with_a_scripted_model.test.ts` |
| An alert that leaves the cockpit carries no token and nothing that an agent wrote | `tests/workcells_that_need_attention.test.ts` |
| An agent can read and run its skills and cannot change them | `tests/personas_and_skills_from_the_library.test.ts` |
| A skill that an agent offers is in no agent until you accept it | `tests/personas_and_skills_from_the_library.test.ts` |
| A persona of the Demiurge changes its words and not its signals | `tests/personas_and_skills_from_the_library.test.ts` |
| A request that you wait for goes before the requests of agents | `tests/the_line_of_requests_to_a_model.test.ts` |
| The Demiurge proposes, and nothing changes until you confirm | `tests/the_conversation_with_the_demiurge.test.ts` |
| An agent that was at work when the Demiurge stopped continues when it starts again | `tests/agent_loop_with_a_scripted_model.test.ts` |
| The limit of minutes counts work, not the time that an agent waits or is paused | `tests/agent_loop_with_a_scripted_model.test.ts` |
| A time signal that was due while the Demiurge was off comes late, one time, and says so | `tests/persistent_agents_and_time_signals.test.ts` |
| An agent cannot change a time signal that you set, or set one that repeats faster than each 5 minutes | `tests/persistent_agents_and_time_signals.test.ts` |
| A persistent agent stops at its limit of tokens for one day | `tests/persistent_agents_and_time_signals.test.ts` |
| A change that widens access is not applied from a channel | `tests/persistent_agents_and_time_signals.test.ts` |
| A new tool of an MCP server waits for your approval, and a tool whose description changed stops | `tests/what_an_agent_is_given_and_told_so_that_it_can_do_its_work.test.ts` |
| An agent has nothing of a plugin that is off | `tests/plugins_and_the_work_list.test.ts` |

To run one file:

```sh
node --disable-warning=ExperimentalWarning --test tests/boundary.test.ts
```

Most tests use a scripted model, so the result does not depend on a model's mood. Some use a real model endpoint.

## Start it

You need Linux with Docker, Node 24 or later, and a model endpoint.

```sh
npm install
npm run build:images
(cd ui && npm install)
npm run build:ui
npm start
```

Or with Docker Compose. Copy `compose.env.example` to `.env` first and set your user id and the id of the `docker`
group there:

```sh
docker compose up --build
docker compose logs demiurge
```

`docker compose --profile speech up --build` starts the two speech servers too.

The Demiurge makes the agents' machines with the Docker of your computer, so its container gets the Docker socket.
The data folder and the folder with your repositories have the same paths inside the container as outside.

Shellfiend prints an address with a token. Open it in a browser. Then give it a model: add an endpoint in
"Demiurge settings" (the address, the format, the name of the model and the key), or set `SHELLFIEND_MODEL_URL` and
`SHELLFIEND_MODEL` before you start. With nothing set, it looks for a server in the OpenAI format at
`http://127.0.0.1:8090/v1`.

## What this is not

- Not a chat window with a terminal bolted on.
- Not a canvas where you wire boxes together.
- Not a cast of agents with job titles. An agent is a model with a shell and a goal.
- Not a command scanner that calls itself safety.

## Status

Early software. The loud voice stops here, because this part has to be exact:

- It ran on one Linux computer. Other systems are not tested.
- Most real runs used a model server on that computer. On the hosted services of OpenAI and Anthropic, an agent
  with four helpers on each did a small piece of work from start to diff, with prompt caching, and the Demiurge
  answered on both. Work of many hours on a hosted service is not tried. Gateways are tested against stand-in
  servers only.
- The Telegram gateway is tested against a stand-in server only, not against Telegram.
- With Docker Compose, one agent did one piece of work from start to diff. The two speech servers ran from their
  image. The associative memory store is not in the Compose file.
- The associative memory store installs its engine from a different repository.
- The avatar was checked in a test browser with still pictures, and its speech was read back by the speech-to-text
  server. The microphone on a real phone is not tried. Its mouth follows the loudness of the sound, not the words.
- The tiny-voca server is not in the Compose file. Start it with the command at the top of
  `speech/text_to_speech_server_with_tiny_voca.py`.
- MCP servers that need a login in a browser (OAuth) are not supported. Tools only: no resources and no prompts.
- A machine can get a stronger runtime of Docker (gVisor or Kata Containers), and
  `machine/install_a_stronger_runtime.sh` installs one. This was run with the standard runtime only, and the cockpit
  has no control for it.
- The pictures on this page are from real runs on small demonstration repositories. Nothing in them is drawn by
  hand. The pictures of the loud projects (the moving one, the grid, the map, the three repositories, the line and
  the boundary) are from one run on three models. The others are from older runs of a local model.

The full design, with what was run and what was not, is in [docs/DESIGN.md](docs/DESIGN.md). The words the product
uses are in [docs/WORDS.md](docs/WORDS.md).

## License

MIT. See [LICENSE](LICENSE). Take it. Use it. Unleash something.
