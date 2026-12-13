# Command the operation

[← Shellfiend](../../README.md) · **The tour:** [Command the operation](command_the_operation.md) · [Agents and their work](agents_and_their_work.md) · [Connect models, tools and people](connect_models_tools_and_people.md) · [The security model](../SECURITY_MODEL.md)

Nobody should have to babysit twelve terminals. In Shellfiend you talk to the Demiurge, look at the map, and decide what crosses the wall, and this page covers those parts of it, the ones that you touch.

## Talk to the Demiurge

The Demiurge is the process that runs outside every workcell: it makes the workcells, keeps the credentials, and
passes or stops whatever tries to leave one. It is also an agent, and it is the one that you talk to. Type or speak
to ask it what the agents are doing, why one of them stopped, or which of them can reach the web. When you tell it
what you want, it comes back with a plan that shows the signals, the workcells and the posture of what it is about to
make, and then it waits, because nothing happens until you confirm. It remembers the conversation, so "do the same
for the other one" works.

<img src="../pictures/one_sentence_to_the_demiurge.png" width="371" alt="A sentence to the Demiurge, its reply, and the plan that it proposes.">

*One sentence gets one plan, and nothing exists until you push "Apply it".*

## The map shows the whole operation

When you have twelve agents on four models in six repositories and want to know who touches what, you look at the
map.

The agents and their helpers are in the middle. What they use is on the right: models, memory stores, credentials,
repositories, machines and the web. You and the channels are on the left. An agent is not drawn inside a machine,
because it uses one, and a line shows which. A line lights up when something crosses it. You can pan and zoom the
map, but it is not a flow editor and you cannot drag a line.

The Demiurge asks a model for some of its own work, and those parts are on the map as well, at the far right: the
part that reads what you say, each deciding agent, the check of untrusted data, the look at pictures, and the notes
that the Demiurge keeps. Each has a line to the model endpoint that it asks, and the line lights up when it asks. A
memory store that asks a model gets a line too. One checkbox above the map hides all of them.

![The map, with thirteen agents, three models, four repositories and five machines.](../pictures/the_map.png)

*Two minutes into the run, the model is serving eight requests, and the lit line is `cryptverb` talking to GPT.*

What you can do is select things on the map and tell the Demiurge what to change about them. The proposal comes back
to the dock for you to confirm. If you get tired of saying yes to the same kind of thing, the settings of the
Demiurge have three columns for its own actions: allowed, gated and denied. Drag "Start agents" into "allowed" and it
starts them the moment you ask. Drag "Stop and remove agents" into "denied" and it will not do that for anyone.

![One agent selected on the map, and a change told in words.](../pictures/the_map_with_a_change_told_in_words.png)

## See who has the model

No model service answers everyone at once, and a swarm of agents always wants more than it can get. The strip at the
top of the dock shows who is being served and who waits. The Demiurge goes to the front of the line, so your sentence
never sits behind twelve agents.

<img src="../pictures/the_line_of_requests_to_the_model.png" width="371" alt="The line of requests to the models: five agents are served on three models, and three wait for the local model.">

## Give the Demiurge a memory

Out of the box the Demiurge remembers the conversation you are having and nothing before it. If you want it to know
you, attach a memory store to it under **Demiurge settings**, or just say "I want you to remember things". You pick
the kind of store the same way you would for an agent: plain notes, an associative memory, or a folder of markdown
files such as your Obsidian vault.

From then on it reads that memory with every sentence, and it keeps what you tell it to remember: your name, that
"Moonwater" means the tide-clock project, that you want two attempts and not three. It writes without asking, and
every note is on the timeline and on the Memory page, where you can change it or undo it.

Only your own words go in. The part that writes the notes is sent what you said and nothing else, so no agent and no
web page can plant a thought in the Demiurge's memory.

## Give the Demiurge a face

Turn on the **avatar** plugin and the Demiurge stands at the top of the dock in a red laser grid. While it works, it
looks down and types, and when the answer comes it looks up and says it out loud with its mouth following the sound,
as all normal productivity software does.

The figure that comes with the plugin is "Demiurge Sophia" by SeraphiusNoctis, under CC BY, so you can use it as
long as you say who made it. Any other VRM file works too if you give its path on the page of the plugin.

Say what you want, and when the Demiurge proposes it, answer the way you would answer a person: "yeah, go ahead and do
that" applies it, and "nah, forget it" drops it.

<img src="../pictures/the_avatar_of_the_demiurge_at_work_in_the_dock.png" width="371" alt="The figure at the top of the dock, with its hands on a desk of light. The label says that it works.">

On a phone the avatar takes the whole screen, with the figure, a line to type in, and a button to keep pushed while
you talk. The cockpit is one push away.

<img src="../pictures/the_avatar_on_a_phone_at_work_and_speaking.png" width="560" alt="Two phone screens. Left: the figure types while the Demiurge works. Right: the figure speaks the answer.">

*A typed question, and the answer that the figure spoke. The figure is "Demiurge Sophia" by SeraphiusNoctis (CC BY),
and any other VRM file can take its place.*

Speech needs two small servers, one that listens and one that speaks. When none answers, the page of the avatar
says so and offers to start them: the Demiurge builds them with Docker and they get their models (about 1 GB) one
time. Until then the figure speaks with the voice of the browser and you type. The voice is whatever speech server
you point it at. A small one for
[tiny-voca](https://huggingface.co/n4ze3m/tiny-voca) is in `speech/`: it is 21 MB, runs on the CPU, and made 6.6
seconds of speech in 0.13 seconds here.

## Reach the Demiurge on a channel or on your phone

The Demiurge can listen on a channel, where it answers what you post and takes "yes" as a confirmation of what it
proposes. If you connect that channel to Telegram, the Demiurge is on your phone. There is one hard rule: a proposal
that is marked as widening access is never applied from a channel, and you confirm those in the cockpit. A spawn is
not marked that way, so a "yes" on a channel does start agents.

When an agent has a question for you, the Demiurge posts it on the channel. Answer with "answer deadreckoner: the
core of the galaxy" and the agent has its answer.

You never type a chat id. The steps are in the "Telegram" panel of the channel:

1. Scan the first code with your phone. It opens BotFather, where you send `/newbot` and BotFather gives you a token.
2. Put the token in the panel. The Demiurge checks it with Telegram and stores it as a credential.
3. Scan the second code and push **Start**. The chat that sends the code becomes the chat of the channel.

The second code works once, for 10 minutes. Five wrong codes end the sign-up, and the Demiurge refuses every other
chat. If a bot is stored already, the sentence "connect this channel to my Telegram" does all of it.

If you send the code from a group, you are the only one in that group who can talk to the Demiurge. The agents on the
channel still see what your friends write, marked as not from you, but a friend cannot start an agent or answer a
question in your place.

![The panel shows a code that opens BotFather and a box for the token.](../pictures/connect_a_new_telegram_bot.png)

![The page of a channel shows a code to scan with the phone that has Telegram.](../pictures/connect_telegram_with_a_code.png)

![The Demiurge on a channel: a question, a proposal, and "yes".](../pictures/the_demiurge_on_a_channel.png)

## Everything is on the record

Each command, each request at the boundary, each signal and each decision is an event on the timeline.

![The timeline.](../pictures/the_timeline.png)

## And more

- **A plan before each spawn.** The spawn page shows the posture and the seal of what you are about to make.
  ([picture](../pictures/the_spawn_plan.png))
- **Alerts** tell you when an agent needs you, and they respect quiet hours.
- **Speech, if you want it.** Push the button and talk to the Demiurge, and the cockpit reads approvals and alerts
  to you. Small servers do this on the CPU: Parakeet listens, and Kokoro or tiny-voca speaks. Shellfiend runs fine
  with none of them, and any server with the OpenAI speech endpoints can take their place.
- **Other devices** come in through a second door on your local network, over HTTPS, with a token of its own.

![The cockpit on a phone.](../pictures/the_cockpit_on_a_phone.png)

- **Seven themes,** because the default is red on black and not everyone lives in the Doomroom.

![Six of the seven themes.](../pictures/the_themes.png)

---

Next: [Agents and their work](agents_and_their_work.md)
