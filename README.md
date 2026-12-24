<h1><img src="docs/pictures/shellfiend_header_with_the_sigil.svg" alt="Shellfiend: Doomroom Overdrive" width="100%"></h1>

**Let your agents rage behind a wall, and decide for yourself what gets through it.**

Shellfiend is a control room for agents that work on their own. Each agent gets a shell, a goal and a cell to rage
in, and the cell is a real one: a container with its own network, where the only way out is a proxy that passes or
stops every request. No part of that wall is a guess about which commands look dangerous.

Three things follow from that, and they are the reason to look at this:

- **An agent never sees a secret.** It works with a placeholder that is worth nothing anywhere else, and the real key
  goes in on the way out, only to the hosts that you named for it.
- **What leaves can be stopped.** A request that carries a credential, sends a lot of data, or comes after the agent
  read something from the web waits at the wall until you say yes, and you see where it is going and what it carries.
- **Attacks on the wall are stopped, and tests prove it.** Twelve tests attack the wall the way a turned agent would:
  with a name that changes its address at the last moment, a WebSocket disguised as an ordinary read, a raw tunnel,
  and fifteen sends at once against one budget. The wall stops every one. They are part of 244 tests that run on real
  containers behind the real proxy, and [the proof page](docs/PROOF.md) says which test proves which claim.

The part that stands outside the cells is called the Demiurge, and it is two things. One is a program: it makes the
cells, keeps the credentials and runs the wall, and no model has a say in what it enforces. The other is a model that
you talk to. It sees the whole operation and can tell you what every agent is doing, but it can only propose. You
confirm, the program does the steps, and the program reports what was done.

Yes, that is the name, and the software is more serious than the name most of the time.

![The map fills: thirteen agents on three models start their work, one asks a question, and the Demiurge says what each one does.](docs/pictures/thirteen_agents_on_three_models_fill_the_map.gif)

*A real run, at about sixteen times the speed. Thirteen agents build a roguelike, a browser synth, a star map and
a dossier of unexplained signals from space, on Claude, GPT and a model on this computer, all at once, while one of
them stops to ask you a question and the Demiurge tells you what everyone is doing.*

## The idea

Most agent tools try to make the agent behave: they scan its commands, nag you at each step, or hand it a short list
of approved toys. Shellfiend builds a wall and lets the agent loose behind it. The wall is made of a container, its network and a
proxy that every request must pass, and nothing an agent writes is trusted because an agent wrote it.

The system has four parts:

- **The agent** is a model with a shell and a goal, and it has no job title. You start it, talk to it, pause it and
  stop it.
- **The workcell** is where the agent acts: its own Unix user in a container, its own clones of your repositories on
  its own branches, and a boundary around all of it. Inside the boundary the agent does what it wants, which is the
  point of the wall.
- **The Demiurge** is the part that stands outside: a program that makes the workcells, keeps the credentials and
  writes down everything that crosses a boundary, and a model that you talk to, which proposes and changes nothing
  by itself.
- **You** own the boundary. Each workcell shows what it can reach, what can leave and what must ask you first, and
  you change any of that with a switch or a sentence.

![The agents. Two of them wait for you: one for a decision, one for an answer.](docs/pictures/the_grid_with_a_request_that_waits_for_you.png)

*The same world as cards, some minutes later. `herald` waits for your decision on a request that carries a
credential, `deadreckoner` does nothing until you answer its question, and `signal-hunter` stays on and rests until
its next time signal.*

## What you get

**Talk to the Demiurge.** Type or speak to it to ask what the agents are doing, or tell it what you want and it comes
back with a plan that does nothing until you confirm it.

<img src="docs/pictures/one_sentence_to_the_demiurge.png" width="371" alt="A sentence to the Demiurge, its reply, and the plan that it proposes.">

**See the whole operation on the map.** The agents and their helpers are in the middle, with the models, memory,
credentials, repositories, machines and the web on the right, and you and the channels on the left. A line lights up
when something crosses it.

![The map, with thirteen agents, three models, four repositories and five machines.](docs/pictures/the_map.png)

**Decide what gets out.** An agent works with a placeholder where a secret would be, and the Demiurge swaps in the
real thing on the way out. When a request needs your word, it stops at the boundary and waits while you look at where it
is going and what it carries.

![A request with a credential, stopped at the boundary until the user says yes.](docs/pictures/a_request_that_waits_at_the_boundary.png)

Every workcell has a page that shows its wall. At the top it says what private data is inside, what untrusted input
reaches the agent and which ways out exist. Below that are three columns with everything the workcell can do: what it
does freely, what stops and waits for a decision, and what it can never do. You change the wall right there: drag an
entry from one column to another. The Demiurge has the same three columns for its own actions, so you decide which
of them it does at once, which it asks you about first, and which it never does.

![The boundary page of one workcell: its posture, and three columns for what is allowed, gated and denied.](docs/pictures/the_boundary_and_the_seal_of_one_workcell.png)

**Give an agent a desktop.** An agent here is not stuck in a terminal. Each workcell has a desktop of its own inside
the machine, and the agent runs real programs on it: Blender, a picture editor, a texture painter, or something it
wrote ten minutes ago. It looks at its screen by asking a model that can see, it uses the program's own tools and
scripting when the program has them, and it has a mouse and a keyboard for everything else. It does not have to
think between clicks either: it writes the steps once ("click the File menu", "click Export", "type sword.glb"), and
each click lands about a second after the screenshot it was found on. All of it happens behind the same wall as its
shell.

![The application wall: two agents with Blender open, on a lighthouse and on a spaceship, and two with a browser on a page they built.](docs/pictures/the_application_wall.png)

You watch any desktop live, and you take the mouse and the keyboard whenever you want them. While you have them the
agent's own hands wait, and it looks again when you give them back. The Demiurge can look too, so "what does the
shipwright have on its screen?" gets an answer in words.

A machine starts with no programs on it, and you put one there by saying so. "Give me an agent on a machine with
Blender that builds a spaceship" is one sentence to the Demiurge, and the machine gets your graphics card if the
program draws with one. "Install TextureCraft on that machine" works for a program that Shellfiend has never heard
of: an agent works out the install in a throwaway machine with the web, you read the install script it wrote, and
when you say yes the program is on your machine and every later machine can have it by name. This ran here on a
model on this computer. One agent worked out the install of a texture painter, and the next one modelled an elven
sword in Blender and textured it with the program that had just arrived.

**And the rest:**

- Any model service works, whether it is hosted, a gateway, or a server under your desk, and you can use many at
  once.
- One workcell takes as many repositories as the work needs, and the work comes back as a diff that you land.
- Agents start their own helpers, with one limit of tokens and minutes for the whole team.
- Agents can stay on, rest when their work is done, and wake on a message or a time signal.
- One agent can monitor another if you say so: it reads the state and the steps of that agent, and touches nothing.
- Channels connect agents and people, and Telegram puts the whole room in your pocket. Agents make channels of
  their own, and one that wants into a room asks you first.
- The Demiurge can have a face and a voice on your phone, if you are that kind of person.
- An agent can have a memory that keeps what it says and does, hands it the lines that bear on each message, and
  sorts itself into facts and a map once a day, on the models you already use.
- The Demiurge takes a persona and a memory if you give it one, and only your own words go into that memory.
- A skill can come out of the work of an agent: a copy of the agent writes down how it did the job, you try it on
  a new agent, and you decide if it goes in the library.
- Your repositories are on one page, and you add one from a folder, from a web address, as a new empty one, or from
  what an agent built in an empty folder. An agent can ask for a new repository for its team, and you decide.
- Pictures work end to end. You hand the Demiurge a sketch with a sentence, it reads the sketch and passes it to the
  agent it starts. An agent that made a page takes a screenshot and asks a model that can see how it turned out, and
  its memory keeps the picture with what the model said.
- After an agent read something from outside, a model reads what it reads next and warns it about text that tries to
  give it orders. That is a help and not the wall, and the wall does not lean on it.
- MCP servers, plugins, personas, skills and the tools that agents write are all here, each one behind a gate.
- Every command, request and decision is on a timeline.

## Start it

You need Linux with Docker 28 or later, Node 24 or later, and a model endpoint.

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
docker compose up --build -d
docker compose logs demiurge
```

`docker compose --profile speech up --build -d` starts the two speech servers too. With either way of starting,
the page of the avatar plugin has a button that starts them for you when none answers.

The Demiurge makes the agents' machines with the Docker of your computer, so its container gets the Docker socket.
The data folder and the folder with your repositories have the same paths inside the container as outside. That
folder is your home folder unless you set `SHELLFIEND_REPOSITORIES` in `.env`.

If the computer has an NVIDIA GPU, `machine/install_gpu_drawing_for_machines.sh` lets a machine draw with it. That is
optional, and it matters only for agents that run 3D programs.

Shellfiend prints an address with a token. Open it in a browser. Then give it a model: add an endpoint in
"Demiurge settings" (the address, the format, the name of the model and the key), or set `SHELLFIEND_MODEL_URL` and
`SHELLFIEND_MODEL` before you start. With nothing set, it looks for a server in the OpenAI format at
`http://127.0.0.1:8090/v1`.

## Read more

| | |
| --- | --- |
| [**The tour**](docs/tour/README.md) | Every feature, with pictures: [command the operation](docs/tour/command_the_operation.md), [agents and their work](docs/tour/agents_and_their_work.md), [connect models, tools and people](docs/tour/connect_models_tools_and_people.md). |
| [**The security model**](docs/SECURITY_MODEL.md) | What the wall is made of, what counts as untrusted content, what the Demiurge can and cannot do, and what is not protected. |
| [**Proof**](docs/PROOF.md) | 244 tests, most of them on real containers behind the real proxy, with a list of which test proves which claim. |
| [**Status**](docs/STATUS.md) | What was run and what was not, stated exactly and without the noise. |
| [**Design**](docs/DESIGN.md) | The full design, for people who read those. The words of the product are in [WORDS](docs/WORDS.md), the API in [API](docs/API.md). |

## What this is not

Shellfiend has no chat window with a terminal bolted on and no canvas where you wire boxes together. It has no cast
of agents with job titles either, because an agent is a model with a shell and a goal. It does not scan commands and
call that safety.

## Status

This is early software, and this section is exact about it. It ran on one Linux computer, where agents did real work
on a local model and on the hosted services of OpenAI and Anthropic. Work of many hours on a hosted service is not
tried. Telegram ran with one bot and one private chat, and a group is tested against a stand-in server only. The
full list of what was run and what was not is in [docs/STATUS.md](docs/STATUS.md).

## License

MIT, in [LICENSE](LICENSE): take it, use it, and unleash something of your own.
