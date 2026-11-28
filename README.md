# Shellfiend: Doomroom Overdrive

**A cockpit for agents that do real work. You give them a shell and a goal. You keep the boundary.**

Yes, that is the name. The software is more serious than the name.

![The grid of workcells. One request waits for a decision.](docs/pictures/the_grid_with_a_request_that_waits_for_you.png)

*Four pieces of work on one repository, all from a local model. One agent has a team of four helpers. A different agent
wants to send data out with a stored credential, and that request waits for you in the top right corner.*

## The idea

Most agent tools try to make the agent safe from the inside. They scan commands, they ask you about each step, or they
give the agent a list of permitted tools. Shellfiend does not do that.

- **An agent gets a workcell.** A workcell is a Unix user of its own in a container, a clone of your repository on a
  branch of its own, and a boundary. Inside the workcell the agent has a model and a shell. It can do what it wants
  there.
- **The Demiurge is the process outside.** It makes the workcells. It holds the credentials. All that crosses a boundary
  goes through it, and it records each crossing.
- **You see the boundary and you change it.** Each workcell shows what it can reach, what can leave it, and what stops
  first. You change this with a switch or with a sentence.

Nothing that an agent writes is trusted because the agent wrote it. The network, the proxy and the Unix permissions do
the work, not a filter on the text of a command.

## What you get

### Tell the Demiurge what you want in one sentence

Type or speak a sentence. The Demiurge turns it into signals, shows you the plan and the posture of what it will make,
and makes nothing until you confirm.

<img src="docs/pictures/one_sentence_to_the_demiurge.png" width="371" alt="A sentence in the signal console, and the plan that the Demiurge proposes.">

*The sentence was: "Write a changelog for tide-clock from the git history. Use two agents, one writes it and one checks
it against the commits. No network. At most 400 thousand tokens for both together."*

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

### A map of what talks to what

The map shows the machines, the workcells, the agents and their helpers, the channels, the model endpoints, the memory
stores, the credentials and the web. A line lights up when something crosses it. This is not a flow graph editor, and you
cannot drag a line.

![The map.](docs/pictures/the_map.png)

But you can select things on the map and tell the Demiurge what to change. The proposed signals come back to the dock for
you to confirm.

![One agent selected on the map, and a change told in words.](docs/pictures/the_map_with_a_change_told_in_words.png)

### Work that comes back as a diff, not as a surprise

An agent works on a clone. Your checkout does not change until you land the branch. You get the diff, the result of the
tests (which the Demiurge runs again and does not take on the word of the agent), checkpoints, rollback and fork.

![The diff of one workcell.](docs/pictures/the_diff_of_one_workcell.png)

### Agents that write their own tools, with a review before installation

An agent can write an extension: a new capability that reaches a host and uses a credential. The Demiurge checks the
files, runs the test of the extension in a machine of its own, and gets a review from a model. Then a person decides.
An extension that reaches for a host that it did not declare cannot pass.

![An extension that an agent wrote, with its checks, its test and its review.](docs/pictures/an_extension_that_an_agent_wrote.png)

### A record of everything

Each command, each request at the boundary, each signal and each decision is an event on the timeline.

![The timeline.](docs/pictures/the_timeline.png)

### And more

- **A plan before each spawn.** The spawn page shows the posture and the seal of what you are about to make.
  ([picture](docs/pictures/the_spawn_plan.png))
- **Memory stores.** Notes that Git keeps, a folder of markdown files, or an associative memory. You attach a store to
  one workcell or to many, to read only or to read and write.
- **Deciding agents.** A model with your instructions decides the requests that you do not want to see, and each
  decision is on the record.
- **A browser in each workcell,** which you can see and use on the browser wall.
- **Any model.** Endpoints in the OpenAI format or the Anthropic format, local or hosted, with or without a key.
- **Alerts** when a workcell needs you, with quiet hours.
- **Speech.** Hold the button and say the signal.
- **Other devices.** A second door on your local network, over HTTPS, with a token of its own.

![The cockpit on a phone.](docs/pictures/the_cockpit_on_a_phone.png)

- **Seven themes,** because the default is red on black and not everyone lives in the Doomroom.

![Six of the seven themes.](docs/pictures/the_themes.png)

## Does it do what the switches say?

Do not take this on trust. The tests start real containers, put real processes inside them, and try to get out.

```sh
npm test
```

There are 90 tests in 16 files. Some of the claims that they prove:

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
| A workcell cannot start a helper or a workcell unless you permit it | `tests/helpers_that_work_in_the_workcell_of_their_captain.test.ts`, `tests/workcells_standing_up_workcells.test.ts` |
| A workcell that an agent started has no more than that agent has | `tests/workcells_standing_up_workcells.test.ts` |
| When you kill a captain, its helpers stop | `tests/helpers_that_work_in_the_workcell_of_their_captain.test.ts` |
| An agent that is not on a channel has no channel tool | `tests/channels_for_agents_people_and_gateways.test.ts` |
| An extension that reaches for a host it did not declare cannot pass, whatever the reviewer says | `tests/extension_from_submission_to_call.test.ts` |
| A deciding agent does not let source leave for a place that the goal did not name | `tests/held_requests_and_who_decides_them.test.ts` |
| A finish that claims passing tests is checked | `tests/agent_loop_with_a_scripted_model.test.ts` |
| An alert that leaves the cockpit carries no token and nothing that an agent wrote | `tests/workcells_that_need_attention.test.ts` |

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
- The associative memory store installs its engine from a different repository.
- The pictures on this page are from real runs of a local model on a small demonstration repository. Nothing in them
  is drawn by hand.

The full design, with what was run and what was not, is in [docs/DESIGN.md](docs/DESIGN.md). The words that the product
uses are in [docs/WORDS.md](docs/WORDS.md).

## License

MIT. See [LICENSE](LICENSE). Take it, and use it as you want.
