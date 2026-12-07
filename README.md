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

- **The agent acts.** A model, a shell and a goal. No job titles. You start it, talk to it, pause it, stop it.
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

**A Demiurge you can talk to.** Type or speak. Ask what the agents are doing. Tell it what you want and it comes back
with a plan. Nothing happens until you confirm.

<img src="docs/pictures/one_sentence_to_the_demiurge.png" width="371" alt="A sentence to the Demiurge, its reply, and the plan that it proposes.">

**The map.** Agents and their helpers in the middle. Models, memory, credentials, repositories, machines and the web
on the right. You and the channels on the left. A line lights up when something crosses it.

![The map, with thirteen agents, three models, four repositories and five machines.](docs/pictures/the_map.png)

**Gates you hold.** An agent gets a placeholder, never the secret. A request that needs your word stops at the
boundary and waits. You see where it goes and what it carries, and then you decide.

![A request with a credential, stopped at the boundary until the user says yes.](docs/pictures/a_request_held_at_the_boundary.png)

**And the rest:**

- Any model service: hosted, a gateway, or a server under your desk. Many at once.
- One workcell holds as many repositories as the work needs. Work comes back as a diff that you land.
- Agents that start their own helpers, with one limit of tokens and minutes for the whole team.
- Agents that stay, rest, and wake on a message or a time signal.
- Channels for agents and people, and Telegram, so the whole room fits in your pocket.
- The Demiurge with a face and a voice, on your phone, if you are that kind of person.
- MCP servers, plugins, personas, skills, and tools that agents write. Each one behind a gate.
- Every command, request and decision on a timeline.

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

## Read more

| | |
| --- | --- |
| [**The tour**](docs/tour/README.md) | Every feature, with pictures: [command the operation](docs/tour/command_the_operation.md), [agents and their work](docs/tour/agents_and_their_work.md), [connect models, tools and people](docs/tour/connect_models_tools_and_people.md). |
| [**The security model**](docs/SECURITY_MODEL.md) | What the wall is made of. What untrusted content is. What the Demiurge can and cannot do. What is not protected. |
| [**Proof**](docs/PROOF.md) | 160 tests that start real containers and try to break out. Which test proves which claim. |
| [**Status**](docs/STATUS.md) | What was run, and what was not. Exact, and not loud. |
| [**Design**](docs/DESIGN.md) | The full design, for people who read those. The words of the product are in [WORDS](docs/WORDS.md), the API in [API](docs/API.md). |

## What this is not

- Not a chat window with a terminal bolted on.
- Not a canvas where you wire boxes together.
- Not a cast of agents with job titles. An agent is a model with a shell and a goal.
- Not a command scanner that calls itself safety.

## Status

Early software, and this part is exact. It ran on one Linux computer. Agents did real work on a model on that
computer and on the hosted services of OpenAI and Anthropic. Work of many hours on a hosted service is not tried, and
Telegram is tested against a stand-in server only. The full list of what was run and what was not is in
[docs/STATUS.md](docs/STATUS.md).

## License

MIT. See [LICENSE](LICENSE). Take it. Use it. Unleash something.
