# Connect models, tools and people

[← Shellfiend](../../README.md) · **The tour:** [Command the operation](command_the_operation.md) · [Agents and their work](agents_and_their_work.md) · [Connect models, tools and people](connect_models_tools_and_people.md) · [The security model](../SECURITY_MODEL.md)

Shellfiend is the wall and the gates. What you plug into it is up to you: any model service, any MCP server, a Telegram chat, a plugin, a tool that an agent wrote this morning.

## Plug in anything

Shellfiend has no favourite model. It does not care whose logo is on the model, or where the model lives.

- **Any model service.** A hosted service, a gateway in front of many models, or a server under your desk. An
  endpoint speaks the OpenAI format or the Anthropic format. Add as many as you want.
- **The key stays with the Demiurge.** It is a stored credential like any other. No agent ever sees it.
- **Different models for different work.** The agents on one endpoint, the Demiurge on a faster one, the deciding
  agents on a third.
- **The same goes for the rest.** Tools come from any MCP server. The voice is any speech server. Channels reach
  Telegram. Plugins add what is not here yet.

## Channels, and Telegram

Agents on a channel read what the others post. So do you, and you can post too. A post from you wakes an agent that
had stopped. Every team gets a channel. A channel can connect to a Telegram chat, so one agent or a whole room of
them fits in your pocket.

![A team channel. Four helpers say which part each one builds.](../pictures/a_team_channel.png)

*A real exchange. The four helpers of `voidchoir` build one synth in one workspace. Each says on the channel which
files are its own, so that no one writes over the work of another.*

## Plugins, and the work list

A plugin is a folder of plain files that adds to the Demiurge, the cockpit, or both. Drop it in `<data dir>/plugins`,
open Extensions, Plugins, and turn it on. No build. No restart. Only you can turn one on, because it runs with the
reach of the Demiurge, and while it is off the agents have nothing of it. [`plugins/README.md`](../../plugins/README.md) says how to write one.

The **work list** is the first. An agent and its helpers put the parts of a big task on the list, take them, and
move them through states that you set (open, in work, to verify, done). Items can wait on other items. The list
refuses no move. It gives guidance instead, in text that you can change: work is not done until it is verified, and
whoever completes an item sees to it that an agent who did not do the work reviews it. The list lives outside the
agents' conversations. They ask for the small part they need (`sf call work.list`, `sf call work.show item=3`). You
see every list in the cockpit and can add and move items there.

The [avatar](command_the_operation.md#the-demiurge-with-a-face) is the second.

## MCP servers, behind a gate

Add MCP servers: a command on your computer, or an address. The Demiurge talks to the server. The machine does not,
so a workcell needs no route to it and holds none of its keys. Each tool is a capability with a gate, like every
other way out:

- A new tool starts at "approval". You see each call before it goes, until you pick a different gate.
- An agent sees only the description you accepted. If the server changes that description later, the tool stops
  until you have looked. A description is text that a model obeys, so a silent change is an attack.
- A server that wants a login gets one. Push "Log in", say yes on the page of its login service, and the Demiurge
  keeps the token and renews it. No agent ever holds it.
- What a tool hands back is untrusted until you say the server is trusted. The agent gets it fenced off as data, and
  the workcell is marked. From then on, anything that workcell tries to send off your computer stops and waits for
  you. Tools that only read keep going.
- An agent gets one line naming the servers and their tools, and asks for the arguments when it needs them. Twenty
  tools do not eat its context.

![The tools of one MCP server. Two have the gate "logged", the others wait for approval.](../pictures/the_tools_of_an_mcp_server_with_their_gates.png)

*The public reference server "everything". The agent used `get-sum` and `echo`, and its call of `get-tiny-image`
waited for approval.*

## Agents that forge their own tools

An agent can write a tool: a new capability that reaches a host and uses a credential. The Demiurge checks the
files, runs the tool's test in a machine of its own, and gets a review from a model. Then a person decides. A tool
that reaches for a host it did not declare cannot pass, whatever the reviewer says. Tools are few on purpose. An
agent already has a shell, and every tool costs room in its context. A tool is for the calls that need a credential
the agent must not hold.

![A tool that an agent wrote, with its checks, its test and its review.](../pictures/a_tool_that_an_agent_wrote.png)

## And more

- **Deciding agents.** A model with your instructions decides the requests you do not want to see. Every decision is
  on the record.
- **Prompt caching** where the model service has it, with no library added.
- **Web search.** Set a search provider (SearXNG for now) and every agent whose machine can read the web gets one
  tool, `web.search`. The Demiurge makes the request, so the provider can sit on your private network.

---

Next: [The security model](../SECURITY_MODEL.md)
