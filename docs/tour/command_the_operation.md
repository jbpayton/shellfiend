# Command the operation

[← Shellfiend](../../README.md) · **The tour:** [Command the operation](command_the_operation.md) · [Agents and their work](agents_and_their_work.md) · [Connect models, tools and people](connect_models_tools_and_people.md) · [The security model](../SECURITY_MODEL.md)

You do not babysit twelve terminals. You talk to the Demiurge, you look at the map, and you decide what crosses the wall. This page is the part of Shellfiend that you touch.

## A Demiurge you can talk to

The Demiurge is an agent too, and it is the one you talk to. Type or speak. Ask what the agents are doing, why one
stopped, who can reach the web. Tell it what you want and it comes back with a plan: the signals, the workcells, the
posture of what it is about to make. Then it waits. Nothing happens until you confirm. It remembers the conversation,
so "do the same for the other one" works.

<img src="../pictures/one_sentence_to_the_demiurge.png" width="371" alt="A sentence to the Demiurge, its reply, and the plan that it proposes.">

*One sentence, one plan. Nothing exists until you push "Apply it".*

## The map: see the whole operation

Twelve agents, four models, six repositories, and you want to know who touches what. Look at the map.

Agents and their helpers in the middle. On the right, what they use: models, memory stores, credentials,
repositories, machines, the web. On the left, you and the channels. An agent is not inside a machine. It uses one,
and a line shows which. A line lights up when something crosses it. Pan it, zoom it. It is not a flow editor and you
cannot drag a line.

![The map, with thirteen agents, three models, four repositories and five machines.](../pictures/the_map.png)

*Two minutes into the run. The model is serving eight requests. The lit line is `cryptverb` talking to GPT.*

What you can do is select things on the map and tell the Demiurge what to change. The proposal comes back to the
dock for you to confirm.

![One agent selected on the map, and a change told in words.](../pictures/the_map_with_a_change_told_in_words.png)

## See who has the model

No model service answers everyone at once, and a swarm wants more. The strip at the top of the dock shows who is
being served and who waits. The Demiurge cuts the line, so your sentence never sits behind twelve agents.

<img src="../pictures/the_line_of_requests_to_the_model.png" width="371" alt="The line of requests to the models: five agents are served on three models, and three wait for the local model.">

## The Demiurge, with a face

Turn on the **avatar** plugin and the Demiurge stands at the top of the dock in a red laser
grid. While it works, it looks down and types. When the answer comes, it looks up and says it out loud, and its mouth
follows the sound. Normal productivity software.

The figure that comes with the plugin is "Demiurge Sophia" by SeraphiusNoctis, under CC BY: use it, and say who
made it. Any other VRM file works too: give its path on the page of the plugin.

Say what you want, and when the Demiurge proposes it, answer the way you would answer a person: "yeah, go ahead and do
that" applies it, "nah, forget it" drops it.

<img src="../pictures/the_avatar_of_the_demiurge_at_work_in_the_dock.png" width="371" alt="The figure at the top of the dock, with its hands on a desk of light. The label says that it works.">

On a phone the avatar takes the whole screen: the figure, a line to type in, and a button to hold while you talk.
The cockpit is one push away.

<img src="../pictures/the_avatar_on_a_phone_at_work_and_speaking.png" width="560" alt="Two phone screens. Left: the figure types while the Demiurge works. Right: the figure speaks the answer.">

*A typed question, and the answer the figure spoke. The figure is "Demiurge Sophia" by SeraphiusNoctis
(CC BY). It is not in the repository. Bring your own VRM.*

The voice is whatever speech server you point it at. A small one for
[tiny-voca](https://huggingface.co/n4ze3m/tiny-voca) is in `speech/`: 21 MB, runs on the CPU, and made 6.6 seconds
of speech in 0.13 seconds here.

## The Demiurge on a channel, or on your phone

The Demiurge can listen on a channel. It answers what you post, and "yes" confirms what it proposes. Connect that
channel to Telegram and the Demiurge is on your phone. One hard rule: a change that widens access is never applied
from a channel. You confirm those in the cockpit.

When an agent has a question for you, the Demiurge posts it on the channel. Answer with "answer deadreckoner: the
core of the galaxy" and the agent has it.

You never type a chat id. The steps are in the "Telegram" panel of the channel:

1. Scan the first code with your phone. It opens BotFather. Send `/newbot` and BotFather gives you a token.
2. Put the token in the panel. The Demiurge checks it with Telegram and stores it as a credential.
3. Scan the second code and push **Start**. The chat that sends the code becomes the chat of the channel.

The second code works once, for 10 minutes. Five wrong codes end the sign-up, and the Demiurge refuses every other
chat. If a bot is stored already, "connect this channel to my Telegram" does it.

![The panel shows a code that opens BotFather and a box for the token.](../pictures/connect_a_new_telegram_bot.png)

![The page of a channel shows a code to scan with the phone that has Telegram.](../pictures/connect_telegram_with_a_code.png)

![The Demiurge on a channel: a question, a proposal, and "yes".](../pictures/the_demiurge_on_a_channel.png)

## Everything is on the record

Each command, each request at the boundary, each signal and each decision is an event on the timeline.

![The timeline.](../pictures/the_timeline.png)

## And more

- **A plan before each spawn.** The spawn page shows the posture and the seal of what you are about to make.
  ([picture](../pictures/the_spawn_plan.png))
- **Alerts** when an agent needs you, with quiet hours.
- **Speech, if you want it.** Hold the button and talk to the Demiurge, and the cockpit reads approvals and alerts
  to you. Small servers do this on the CPU: Parakeet listens, Kokoro or tiny-voca speaks. Shellfiend runs fine with
  none of them, and any server with the OpenAI speech endpoints can take their place.
- **Other devices.** A second door on your local network, over HTTPS, with a token of its own.

![The cockpit on a phone.](../pictures/the_cockpit_on_a_phone.png)

- **Seven themes,** because the default is red on black and not everyone lives in the Doomroom.

![Six of the seven themes.](../pictures/the_themes.png)

---

Next: [Agents and their work](agents_and_their_work.md)
