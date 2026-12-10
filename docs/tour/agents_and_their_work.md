# Agents and their work

[← Shellfiend](../../README.md) · **The tour:** [Command the operation](command_the_operation.md) · [Agents and their work](agents_and_their_work.md) · [Connect models, tools and people](connect_models_tools_and_people.md) · [The security model](../SECURITY_MODEL.md)

An agent is a model with a shell and a goal. This page shows what it gets to work with, how it brings in help, and how its work comes back to you.

## One repository, or all of them

A workcell takes as many repositories as the work needs. Say "spawn an agent that works in ashfall-crawler and in
deadreckoner" and one workcell gets a clone of each, on branches of its own. You can hand an agent one more
repository while it works, and an agent can ask for one too, which you approve or refuse.

Git cannot land two repositories as one step, so each repository has its own diff and lands by itself. "Land all"
lands them in order and stops at the first that fails. Checkpoints, rollbacks and forks cover the whole workcell.

![One agent with three repositories. Each has its own diff and its own "land" button.](../pictures/several_repositories_in_one_workcell.png)

*`loremaster` got three repositories and one goal. It wrote the lore in two of them and left the third alone as it
was told to, and each change waits to be landed on its own.*

## Agents start their own helpers

One agent is always in charge of a piece of work. If you allow it, that agent starts helpers in its own workcell.
They share the files, each as its own Unix user, so you can stop one helper and still see who did what. A helper can
start with no memory of the work so far, which is what you want from a reviewer.

Limits are counted in tokens and minutes, and one limit can cover an agent and all of its helpers together.

An agent sees what its own helpers do, and no other agent. If you want a watchman, say "let status-watch monitor
horse-scene", and from then on it can read the state and the steps of that one agent, a part at a time. It only
reads: it cannot tell the other agent anything, stop it or touch its files.

## Persistent agents stay on

A task agent does one piece of work and stops, while a persistent agent stays. When its work is done it rests, and
the next signal wakes it with its conversation, files and memory intact. A signal is a message from you, a post on a
channel, or a time signal.

![A persistent agent that rests, above the task agents.](../pictures/a_persistent_agent_and_task_agents.png)

A time signal is a schedule, a text and the agent that gets it. You set them, and a persistent agent sets them for
itself too, which is how it comes back to work that has no end and no fixed plan. A signal that was due while the
Demiurge was off arrives late and says so. A persistent agent has a token limit for the day and a memory store of
its own, and it does not bother you to say that it is resting.

![A time signal on the map, with its line to the agent that gets it.](../pictures/a_time_signal_on_the_map.png)

*`signal-hunter` is real, and it hunts each night at midnight. One of the two signals came from a sentence to the
Demiurge on a channel, and the agent set the other one for itself.*

## Personas and skills

A persona is who an agent is, as text that goes into its system prompt. A skill is how to do one kind of work, as a
folder with a `SKILL.md` and the files that it uses. Both are plain files in a library folder on your computer, and
you hand them to an agent at spawn, on its page, or with a sentence. The Demiurge can wear a persona too.

![The personas in the library, and the persona of the Demiurge.](../pictures/the_personas.png)

An agent does not carry its skills around in its head. Its prompt has one line for each skill, with the name and when
to use it. When the work calls for a skill, the agent opens the `SKILL.md`, and it opens a script or a reference only
when the instructions send it there, so twenty skills cost an agent twenty lines until it needs one. You write the
instructions and the other files of a skill in the cockpit, or bring in a folder that you got from somewhere else,
which waits for you to read it like any other offer.

![A skill in the library with its instructions and one of its scripts.](../pictures/a_skill_with_a_script_in_the_library.png)

*An agent with this skill was asked for a chart of the sector Vela-9 and nothing more. It read the instructions,
looked up the seed in the reference file, ran the two scripts, and wrote the ship's log, which is a second skill
that nobody had named.*

An agent can read and run its skills and cannot change them. An agent can also write a skill and offer it. An offered
skill is text that an agent wrote and that later agents will obey, so it goes into no agent until you have read it
and put it in the library yourself.

![A skill that an agent wrote and offers, with its files and the checks on them.](../pictures/a_skill_that_an_agent_offers.png)

## Work comes back as a diff that you land

An agent works on a clone, and your checkout does not move until you land the branch. You get the diff, the test
result (the Demiurge runs the tests again and does not take the agent's word for it), checkpoints, rollback and fork.

A fork is a true copy: every repository as it stands, the files that git ignores (installed packages, build output),
the rest of the home folder, and the conversation of the first agent. Then it gets its new task. Only the path of its
home folder differs, and it is told so.

![The diff of one workcell.](../pictures/the_diff_of_one_workcell.png)

## The agent is told the truth

The agent is one of the parties that this is built for, so it is never left with a wrong picture of its own work:

- When you roll its files back, it is told which checkpoint, and that the later changes are gone.
- When you land its branch, it is told which commit you took.
- It knows its limits from the start and gets a warning when little is left. At the limit it gets one last message
  to write down what is done and what remains, and you see that text in its result.
- When a test fails at the finish, the Demiurge runs the same command on the files as they were before the agent
  started. If it failed there too, the agent is told to leave it and report it, and the cockpit shows "failed before
  the agent also".

An agent picks its own test command, and it can pick a narrow one. So you can set the test command of a repository
once, on the Repository page or with a sentence ("test ashfall-crawler with python3 -m unittest"). The Demiurge runs
yours when an agent that changed the repository finishes, and the cockpit shows whose command ran.

## And more

- **Ask about the memory.** If you ask "What do the notes say about the release key?", the Demiurge looks through
  the stores and answers. "Make one HTML file out of all the memory" gets an agent that reads every store, page by
  page.
- **Memory stores** are notes that Git keeps, a folder of markdown files, or an associative memory. You attach a
  store to one agent or to many, as read only or as read and write.
- **A browser for each agent,** which you can watch and drive on the browser wall.
- **The files of a workcell** come with a file manager and a shell, which you open from the card of the workcell,
  from its machine or from the map. Markdown and HTML files show as pages.
- **Machines have names** made of three random words, such as `grey-beryl-astrolabe`, so that "Remove the machine
  grey-beryl-astrolabe" does what it says.

---

Next: [Connect models, tools and people](connect_models_tools_and_people.md)
