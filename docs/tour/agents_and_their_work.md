# Agents and their work

[← Shellfiend](../../README.md) · **The tour:** [Command the operation](command_the_operation.md) · [Agents and their work](agents_and_their_work.md) · [Connect models, tools and people](connect_models_tools_and_people.md) · [The security model](../SECURITY_MODEL.md)

An agent is a model with a shell and a goal. This page is what it gets to work with, how it brings help, and how its work comes back to you.

## One repository, or all of them

A workcell holds as many repositories as the work needs. Say "spawn an agent that works in ashfall-crawler
and in deadreckoner" and one workcell gets a clone of each, on branches of its own. Hand an agent one more
repository while it works. An agent can ask for one too, and you approve it or you do not.

Git cannot land two repositories as one step, so each repository has its own diff and lands by itself. "Land all"
lands them in order and stops at the first that fails. Checkpoints, rollbacks and forks cover the whole workcell.

![One agent with three repositories. Each has its own diff and its own "land" button.](../pictures/several_repositories_in_one_workcell.png)

*`loremaster` got three repositories and one goal. It wrote the lore in two of them, was told to leave the third
alone, and did. Each change waits to be landed on its own.*

## Agents that raise their own helpers

One agent is always in charge of a piece of work. If you allow it, that agent starts helpers in its own workcell.
They share the files, each as its own Unix user, so you can stop one helper and still see who did what. A helper can
start with no memory of the work so far, which is what you want from a reviewer.

Limits are in tokens and minutes, not turns. One limit can cover an agent and all of its helpers together.

## Agents that stay

A task agent does one piece of work and stops. A persistent agent stays. When its work is done it rests, and the next
signal wakes it with its conversation, files and memory intact. A signal is a message from you, a post on a channel,
or a time signal.

![A persistent agent that rests, above the task agents.](../pictures/a_persistent_agent_and_task_agents.png)

A time signal is a schedule, a text and the agent that gets it. You set them. A persistent agent sets them for
itself too, which is how it comes back to work that has no end and no fixed plan. A signal that was due while the
Demiurge was off arrives late and says so. A persistent agent has a token limit for the day and a memory store of
its own, and it does not bother you to say that it is resting.

![A time signal on the map, with its line to the agent that gets it.](../pictures/a_time_signal_on_the_map.png)

*`signal-hunter` is real, and it hunts each night at midnight. One of the two signals came from a sentence to the
Demiurge on a channel. The agent set the other one for itself.*

## Personas and skills

A persona is who an agent is: text that goes into its system prompt. A skill is how to do one kind of work: a folder
with a `SKILL.md` and the files it uses. Both are plain files in a library folder on your computer. Hand them to an
agent at spawn, on its page, or with a sentence. The Demiurge can wear a persona too.

![The personas in the library, and the persona of the Demiurge.](../pictures/the_personas.png)

An agent can read and run its skills and cannot change them. An agent can also write a skill and offer it. An offered
skill is text that an agent wrote and that later agents will obey, so it goes into no agent until you have read it
and put it in the library yourself.

![A skill that an agent wrote and offers, with its files and the checks on them.](../pictures/a_skill_that_an_agent_offers.png)

## Work comes back as a diff, not a surprise

An agent works on a clone. Your checkout does not move until you land the branch. You get the diff, the test result
(the Demiurge runs the tests again and does not take the agent's word for it), checkpoints, rollback and fork.

A fork is a true copy: every repository as it stands, the files git ignores (installed packages, build output), the
rest of the home folder, and the first agent's conversation. Then it gets its new task. Only the path of its home
folder differs, and it is told so.

![The diff of one workcell.](../pictures/the_diff_of_one_workcell.png)

## The agent is told the truth

The agent is one of the parties this is built for, so it is never left with a wrong picture of its own work:

- Roll its files back and it is told which checkpoint, and that the later changes are gone.
- Land its branch and it is told which commit you took.
- It knows its limits from the start, gets a warning when little is left, and at the limit gets one last message to
  write down what is done and what remains. You see that text in its result.
- When a test fails at the finish, the Demiurge runs the same command on the files as they were before the agent
  started. If it failed there too, the agent is told to leave it and report it, and the cockpit shows "failed before
  the agent also".

An agent picks its own test command, and it can pick a narrow one. So you can set the test command of a repository
once, on the Repository page or with a sentence ("test ashfall-crawler with python3 -m unittest"). The Demiurge runs
yours when an agent that changed the repository finishes, and the cockpit shows whose command ran.

## And more

- **Ask about the memory.** "What do the notes say about the release key?" The Demiurge looks through the stores
  and answers. "Make one HTML file out of all the memory" gets an agent that reads every store, page by page.
- **Memory stores.** Notes that Git keeps, a folder of markdown files, or an associative memory. Attach a store to
  one agent or to many, read only or read and write.
- **A browser for each agent,** which you can watch and drive on the browser wall.
- **The files of a workcell.** A file manager and a shell for each workcell, from its card, its machine or the map.
  Markdown and HTML files show as pages.
- **Machines with names.** Three random words, such as `grey-beryl-astrolabe`. "Remove the machine
  grey-beryl-astrolabe" does what it says.

---

Next: [Connect models, tools and people](connect_models_tools_and_people.md)
