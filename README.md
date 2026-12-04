# Shellfiend: Doomroom Overdrive

**A cockpit for agents that do real work. You give them a shell and a goal. You keep the boundary.**

Yes, that is the name. The software is more serious than the name.

![The agents. One request waits for a decision.](docs/pictures/the_grid_with_a_request_that_waits_for_you.png)

*Agents at work on one repository, all from a local model. One agent has a team of four helpers. A different agent
wants to send data out with a stored credential, and that request waits for you. One more agent has a question for you.*

## The idea

Most agent tools try to make the agent safe from the inside. They scan commands, they ask you about each step, or they
give the agent a list of permitted tools. Shellfiend does not do that.

- **An agent is the one that acts.** It is a model with a shell and a goal. You start it, talk to it, pause it and kill
  it.
- **A workcell is the place where an agent works.** It is a Unix user of its own in a container, a clone of your
  repository on a branch of its own, and a boundary. Inside the workcell the agent can do what it wants.
- **The Demiurge is the process outside.** It makes the workcells. It holds the credentials. All that crosses a boundary
  goes through it, and it records each crossing.
- **You see the boundary and you change it.** Each workcell shows what it can reach, what can leave it, and what stops
  first. You change this with a switch or with a sentence.

Nothing that an agent writes is trusted because the agent wrote it. The network, the proxy and the Unix permissions do
the work, not a filter on the text of a command.

## What you get

### Talk to the Demiurge

The Demiurge is an agent that you have a conversation with. Type or speak. Ask it what the agents do, why one stopped,
or who can reach the web. Tell it what you want, and it proposes the changes as signals, with the plan and the posture
of what it will make. It changes nothing until you confirm. It knows what was said before, so "do the same for the
other one" has a meaning.

<img src="docs/pictures/one_sentence_to_the_demiurge.png" width="371" alt="A sentence to the Demiurge, its reply, and the plan that it proposes.">

*The sentence was: "Write a changelog for tide-clock from the git history. Use two agents, one writes it and one checks
it against the commits. No network. At most 400 thousand tokens for both together."*

### See what the model does now

A local model serves one request at a time. The strip at the top of the dock shows whom the model serves now and who
waits. The Demiurge goes before the agents, so your sentence does not wait behind a long line.

<img src="docs/pictures/the_line_of_requests_to_the_model.png" width="371" alt="The line of requests to the model: one agent is served, the others wait.">

### A posture that you can read, and a seal that you can check

Each workcell has one of three postures: contained, bounded or exposed. The page says in words what private data is inside, what untrusted input can
reach the agent, and which ways out exist. Below that, the seal lists each thing the workcell can do: allowed, gated, or
denied.

![The boundary page of one workcell, with its posture and its seal.](docs/pictures/the_boundary_and_the_seal_of_one_workcell.png)

### Credentials that the agent never holds

A workcell gets a placeholder, not the secret. The proxy puts the real secret in only for the hosts that you named, and
only after the gate that you set. Here an agent wants to send a POST request with a stored credential. The request is
held, and you see where it goes and what it carries before you decide.

![A request with a credential, held at the boundary until the user decides.](docs/pictures/a_request_held_at_the_boundary.png)

A gate has five levels: free, logged, cleared by a deciding agent with your instructions, held for you, or never.

### Agents that start their own helpers

One agent is always in charge of a piece of work. If you permit it, that agent starts helpers in its own workcell. They
work on the same files, each as a Unix user of its own, so you can stop one helper and see who did what. A helper can
start with no memory of the work so far, for example when it must review the result with fresh eyes.

Limits are in tokens and minutes, not in turns. One limit can cover an agent and all its helpers together.

### Channels, and a gateway to Telegram

Agents on a channel read what the others post. You read and post there too. A post from you starts an agent again that
had stopped. Each team gets a channel automatically. A channel can connect to one Telegram chat, so you can talk to one
agent or to a full room of them from your phone.

![A team channel. The tester tells the coder what is wrong.](docs/pictures/a_team_channel.png)

*This is a real exchange. The tester found that the function from the coder gave the time to the next high tide, not the
next low tide, and said so on the channel.*

### Persistent agents and time signals

A task agent does one piece of work and stops. A persistent agent stays: when its work is done it rests, and the next
signal starts it again with its conversation, its files and its memory as they were. A signal is a message from you, a
post on a channel, or a time signal.

![A persistent agent that rests, above the task agents.](docs/pictures/a_persistent_agent_and_task_agents.png)

A time signal is a schedule, a text and the agent that gets it. It goes to an agent that exists, as a message from a
person does. You set time signals, and a persistent agent sets them for itself: that is how it comes back to work that
has no end and no fixed plan. If a signal was due while the Demiurge was off, it comes late and says so. The limits of a
persistent agent are for one piece of work, and it has a limit of tokens for one day. When it needs you, it asks you or
tells you; its rest is not news. A persistent agent gets a memory store of its own, which it curates.

![A time signal on the map, with its line to the agent that gets it.](docs/pictures/a_time_signal_on_the_map.png)

*The agent in these pictures is real. It read the repository, set a time signal for itself for the next day, and
rested. The second signal came from one sentence to the Demiurge.*

### Talk to the Demiurge on a channel, or from Telegram

The Demiurge can listen on a channel. It answers what you post there, and "yes" confirms what it proposes. Connect the
channel to a Telegram chat, and you have the Demiurge on your phone. A change that widens access is never applied from a
channel: you confirm it in the cockpit.

When an agent asks you a question, the Demiurge posts the question on the channel. Write "answer" and the name of the
agent and your answer, for example "answer coder: use the blue one", and the agent has it.

To connect a chat, you do not type the id of the chat, and all the steps are in the panel "Telegram" of the channel:

1. Scan the first code with your phone. It opens BotFather in Telegram. Send `/newbot` there, and BotFather gives you
   a token.
2. Put the token in the panel. The Demiurge asks Telegram if the token is good and stores it as a credential.
3. Scan the second code and push **Start** in Telegram. The chat that sends the code becomes the chat of the channel.

The second code is good one time and for 10 minutes, five wrong codes end the sign-up, and the Demiurge refuses each
other chat. With a bot that is stored already, you can also say "connect this channel to my Telegram".

![The panel shows a code that opens BotFather and a box for the token.](docs/pictures/connect_a_new_telegram_bot.png)

![The page of a channel shows a code to scan with the phone that has Telegram.](docs/pictures/connect_telegram_with_a_code.png)

![The Demiurge on a channel: a question, a proposal, and "yes".](docs/pictures/the_demiurge_on_a_channel.png)

### Personas and skills

A persona is who an agent is: a text that goes into its system prompt. A skill is how to do one kind of work: a folder
with a `SKILL.md` and the files that it uses. The two are plain files in a library folder on your computer. You give
them to an agent when you spawn it, on its page, or with a sentence. The Demiurge can have a persona too.

![The personas in the library, and the persona of the Demiurge.](docs/pictures/the_personas.png)

An agent gets a skill in its workcell, where it can read and run the files and cannot change them. An agent can also
write a skill and offer it. An offered skill is text that an agent wrote and that later agents will follow, so it is in
no agent until you read it and put it in the library.

![A skill that an agent wrote and offers, with its files and the checks on them.](docs/pictures/a_skill_that_an_agent_offers.png)

### A map of what talks to what

The map shows the agents and their helpers in the middle. At the right is what the agents use: the model endpoints,
the memory stores, the credentials, the repositories, the machines and the web. At the left are you and the channels.
An agent is not in a machine. It uses one, and a line shows which. A line lights up when something crosses it. You can move the map and zoom it.
This is not a flow graph editor, and you cannot drag a line.

![The map.](docs/pictures/the_map.png)

But you can select things on the map and tell the Demiurge what to change. The proposed signals come back to the dock for
you to confirm.

![One agent selected on the map, and a change told in words.](docs/pictures/the_map_with_a_change_told_in_words.png)

### Work that comes back as a diff, not as a surprise

An agent works on a clone. Your checkout does not change until you land the branch. You get the diff, the result of the
tests (which the Demiurge runs again and does not take on the word of the agent), checkpoints, rollback and fork.

A fork is a true copy. It has each repository as it is at that moment, the files that git ignores (installed
packages, build output), the other files of the home folder, and the conversation of the first agent. Then it gets
its new task. Only the path of its home folder is different, and it is told that.

### The agent is told what you do to its work

The agent is one of those for whom Shellfiend is made, so it is not left with a wrong picture:

- When you roll its files back, it is told which checkpoint, and that the later changes are gone.
- When you land its branch, it is told which commit you took.
- It knows its limits from the start. It gets a warning when little is left. At the limit it gets one last message
  to write what is done and what remains, and you see that text in its result.
- When a test fails at the finish, the Demiurge runs the same command on the files as they were before the agent
  started. If the test failed there too, the agent is told to leave it and to report it, and the cockpit shows
  "failed before the agent also".

An agent chooses its test command, and it can choose a narrow one. So you can set the test command of a repository
one time, on the Repository page or with a sentence ("test tide-clock with python3 -m unittest"). The Demiurge then
runs your command when an agent that changed the repository finishes. The cockpit shows whose command ran.

![The diff of one workcell.](docs/pictures/the_diff_of_one_workcell.png)

### Work in several repositories at one time

A workcell can hold any number of repositories. One is the usual case. Say "spawn an agent that works in tide-clock
and in tide-tables", and one workcell gets a clone of each, in a folder of its own, with a branch of its own. You can
give an agent one more repository while it works, and an agent can ask for one, which you approve. Each repository
has its own diff and lands by itself, because Git cannot land two repositories as one step. "Land all" lands them one
after the other and stops at the first that fails. A checkpoint is of the full workcell, a rollback puts each
repository back, and a fork starts with each repository. A draft pull request is for one repository, which the agent
names.

### Plugins, and the work list

A plugin is code that adds to the Demiurge, to the cockpit, or to both. It is a folder that you put in
`<data dir>/plugins`. No build and no restart is necessary: open Extensions, Plugins, and turn it on. Only you turn
one on, because it runs with the reach of the Demiurge. While it is off, agents have nothing of it. `plugins/README.md`
says how to write one.

The first plugin is the **work list**. It is off until you turn it on. An agent and its helpers put the parts of a
large task on the list, take them and move them through states that you set (open, in work, to verify, done). An item
can wait for other items, and the list shows which items can start. The list refuses no move. How to use it is
guidance in text that you can change: work is not done until it is verified, and the agent that completes an item is
responsible that an agent that did not do the work reviews it. An agent gets one short line about the list at its
start, the guidance when it asks (`sf call work.help`), and one sentence when it brings an item into a state that has
one. The list itself is kept outside the conversation of the agents: an agent asks for a small part when it needs it
(`sf call work.list`, `sf call work.show item=3`). You see each list in the cockpit, and you can add and move items
and change the states and the guidance there.

### A face and a voice for the Demiurge

The second plugin is the **avatar of the Demiurge**. Give it a VRM file (a 3D figure in the open VRM format), and the
Demiurge stands at the top of the dock in a red laser grid. While the Demiurge works, the figure looks down and types.
When the answer comes, it looks up and says the answer, and its mouth follows the sound. The "voice" button makes it
silent.

<img src="docs/pictures/the_avatar_of_the_demiurge_at_work_in_the_dock.png" width="371" alt="The figure at the top of the dock, with its hands on a desk of light. The label says that it works.">

On a phone, the page of the plugin is the full screen: the figure, one line to type in, and a button to hold while you
talk. So the phone becomes a place where you talk to the Demiurge, and the cockpit is one push away.

<img src="docs/pictures/the_avatar_on_a_phone_at_work_and_speaking.png" width="560" alt="Two phone screens. Left: the figure types while the Demiurge works. Right: the figure speaks the answer.">

*The question was typed, the model was a local one, and the answer on the right is the one that the figure said. The
figure in the pictures is "Demiurge Sophia" by SeraphiusNoctis (CC BY). It is not in the repository: bring a VRM file
of your own.*

The voice comes from the speech server that you set. A small server for
[tiny-voca](https://huggingface.co/n4ze3m/tiny-voca) is in `speech/`: its model is 21 MB, it runs on the CPU, and it
made 6.6 seconds of speech in 0.13 seconds here. The plugin is plain files with no build, as each plugin is, and it
brings its 3D library with it.

### Machines have names of their own

A machine gets a random name of three words: a colour, a stone and a kind of machine, such as
`grey-beryl-astrolabe`. No two machines have the same name. The name says nothing about the work, because agents use
a machine and the work on it changes. "Remove the machine grey-beryl-astrolabe" or "clean up all machines" takes a
machine away, with the agents that use it and their workcells.

### Agents that write their own tools, with a review before installation

An agent can write a tool: a new capability that reaches a host and uses a credential. The Demiurge checks the files,
runs the test of the tool in a machine of its own, and gets a review from a model. Then a person decides. A tool that
reaches for a host that it did not declare cannot pass. Tools are few on purpose: an agent already has a shell, and each
tool costs room in its context. A tool is for the calls that need a credential that the agent must not hold.

![A tool that an agent wrote, with its checks, its test and its review.](docs/pictures/a_tool_that_an_agent_wrote.png)

### Tools of MCP servers, behind a gate

You can add MCP servers: a command on your computer, or an address. The Demiurge speaks with the server. A machine
does not, so a workcell needs no way to it and holds none of its keys. Each tool of a server is a capability with a
gate, like each other way out of a workcell:

- A new tool has the gate "approval". You see each call before it goes, until you choose a different gate.
- An agent sees only the description that you accepted. If the server gives a different description later, the tool
  stops until you look at the change. A description is text that a model follows, so a silent change is an attack.
- An agent gets one line that names the servers and their tools. It asks for the arguments of a tool when it needs
  them, so twenty tools do not fill its context.

![The tools of one MCP server. Two have the gate "logged", the others wait for approval.](docs/pictures/the_tools_of_an_mcp_server_with_their_gates.png)

*This is the public reference server "everything". A local model used `get-sum` and `echo`, and its call of
`get-tiny-image` waited for approval.*

### A record of everything

Each command, each request at the boundary, each signal and each decision is an event on the timeline.

![The timeline.](docs/pictures/the_timeline.png)

### And more

- **A plan before each spawn.** The spawn page shows the posture and the seal of what you are about to make.
  ([picture](docs/pictures/the_spawn_plan.png))
- **Memory stores.** Notes that Git keeps, a folder of markdown files, or an associative memory. You attach a store to
  one agent or to many, to read only or to read and write.
- **Deciding agents.** A model with your instructions decides the requests that you do not want to see, and each
  decision is on the record.
- **A browser for each agent,** which you can see and use on the browser wall.
- **Any model.** Endpoints in the OpenAI format or the Anthropic format, local or hosted, with or without a key.
  Prompt caching is used where the service has it, with no library added.
- **Web search.** Set a search provider (SearXNG for now) and each agent whose machine can read the web gets one
  tool, `web.search`. The Demiurge makes the request, so the provider can be on your private network.
- **The files of a workcell.** A file manager and a shell for each workcell, from its card, its machine or the map.
  A Markdown file or an HTML file shows as a page.
- **Alerts** when an agent needs you, with quiet hours.
- **Speech, as an option.** Hold the button and talk to the Demiurge, and the cockpit reads approvals and alerts to
  you. Two small servers do this on the CPU: Parakeet turns speech into text, and Kokoro speaks. A third, smaller server
  speaks with tiny-voca. Shellfiend works with none of them, and any server with the OpenAI speech endpoints can
  take their place.
- **Other devices.** A second door on your local network, over HTTPS, with a token of its own.

![The cockpit on a phone.](docs/pictures/the_cockpit_on_a_phone.png)

- **Seven themes,** because the default is red on black and not everyone lives in the Doomroom.

![Six of the seven themes.](docs/pictures/the_themes.png)

## Does it do what the switches say?

Do not take this on trust. The tests start real containers, put real processes inside them, and try to get out.

```sh
npm test
```

There are 145 tests in 23 files. Some of the claims that they prove:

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

Most tests use a scripted model, so the result does not depend on what a model decides to do. Some tests use a local
model endpoint.

## Start it

You need Linux with Docker, Node 24 or later, and a model endpoint.

```sh
npm install
npm run build:images
(cd ui && npm install)
npm run build:ui
npm start
```

Or start it with Docker Compose. Copy `compose.env.example` to `.env` first and set your user id and the id of the
`docker` group there:

```sh
docker compose up --build
docker compose logs demiurge
```

With `docker compose --profile speech up --build`, the two speech servers start too.

The Demiurge makes the machines of the agents with the Docker of your computer, so its container gets the Docker
socket. The data folder and the folder with your repositories have the same paths inside the container as outside.

Shellfiend prints an address with a token. Open it in a browser. By default it looks for a model at
`http://127.0.0.1:8090/v1`. Set `SHELLFIEND_MODEL_URL` and `SHELLFIEND_MODEL` to change that, or add an endpoint in
"Demiurge settings".

## What this is not

- It is not a chat window with a terminal attached.
- It is not a canvas where you connect blocks.
- It is not a set of agents with job titles. An agent is a model with a shell and a goal.
- It does not scan commands and call that safety.

## Status

This is early software. Know these things before you use it:

- It ran on one Linux computer, with a local model. Other systems are not tested.
- The Telegram gateway is tested against a stand-in server only, not against Telegram.
- With Docker Compose, one agent did one piece of work from start to diff. The two speech servers ran from their image.
  The associative memory store is not in the Compose file.
- The associative memory store installs its engine from a different repository.
- The avatar was checked in a test browser with still pictures, and its speech was read back by the speech-to-text
  server. The microphone on a real phone is not tried. Its mouth follows the loudness of the sound, not the words.
- The tiny-voca server is not in the Compose file. Start it with the command at the top of
  `speech/text_to_speech_server_with_tiny_voca.py`.
- MCP servers that need a login in a browser (OAuth) are not supported. Tools only: no resources and no prompts.
- A machine can get a stronger runtime of Docker (gVisor or Kata Containers), and `machine/install_a_stronger_runtime.sh`
  installs one. This was run with the standard runtime only, and the cockpit has no control for it.
- The pictures on this page are from real runs of a local model on a small demonstration repository. Nothing in them
  is drawn by hand.

The full design, with what was run and what was not, is in [docs/DESIGN.md](docs/DESIGN.md). The words that the product
uses are in [docs/WORDS.md](docs/WORDS.md).

## License

MIT. See [LICENSE](LICENSE). Take it, and use it as you want.
