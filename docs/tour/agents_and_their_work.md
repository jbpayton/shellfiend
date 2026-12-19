# Agents and their work

[← Shellfiend](../../README.md) · **The tour:** [Command the operation](command_the_operation.md) · [Agents and their work](agents_and_their_work.md) · [Connect models, tools and people](connect_models_tools_and_people.md) · [The security model](../SECURITY_MODEL.md)

An agent is a model with a shell and a goal. This page shows what it gets to work with, how it brings in help, and how its work comes back to you.

## One repository, or all of them

A workcell takes as many repositories as the work needs. Say "spawn an agent that works in ashfall-crawler and in
deadreckoner" and one workcell gets a clone of each, on branches of its own. You can hand an agent one more
repository while it works, and an agent can ask for one too, which you approve or refuse.

**Your repositories are on one page.** Each one shows how it came, what its head is, which agents work on it and
how many branches came back from agents. One of them is where new agents start unless you name a different one, and
looking at a second repository does not change that. There are four ways to add one, by a button or by a sentence
to the Demiurge:

- **From a folder** on your computer. The repository stays where it is.
- **Make a new one.** "Make a repository called tide-engine and put three agents on it" gets an empty repository
  with a first commit, and the agents on it.
- **From a web address.** "Add github.com/someone/project" fetches a public repository. The Demiurge fetches it, and
  nothing in it is run.
- **From the work of an agent.** An agent that began in an empty folder and built something has a "Save as a
  repository" button on its Diff tab. After that its work folder is a clone of the new repository.

Agents do not add repositories to your list. An agent with web access can clone what it likes into its own workcell
for its own use, with nobody asked. The one thing it can ask for is a new, empty repository for its work, for
example a team lead whose helpers need one place to build in. That request waits for your yes unless you set its
gate lower. In a run on a local model, a lead with two helpers was told that its work needed a repository of its
own. It found the tool, asked with two sentences of reasons, and built in the repository after the yes.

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

The best skills are already sitting in your agents. After an hour of work, an agent's conversation holds the steps
that worked, the traps it fell into and the script that finally passed, and all of it is gone when the agent is.
So push "Make a skill" on the page of an agent, or tell the Demiurge "save how star-cataloguer did that as a
skill". A copy of the agent, with its whole conversation, writes the skill while the agent itself works on
undisturbed. The Demiurge also points out finished work that looks worth keeping: long work where the agent got out
of trouble or you had to correct it.

What comes back is an offer, with the checks of every offer and three more things. It says which agent's work it is
from. It says if that agent had read the web first, because a skill is a fine place for a planted instruction to
hide. And it names the skill in your library that is most like it, so you can improve that one and not collect
five skills for one job. Before you decide, push "Try it": a new agent gets the skill and one small piece of work,
and you see if it opened the skill and how the work ended.

<img src="../pictures/a_skill_from_the_work_of_an_agent.png" width="620" alt="A skill made from the work of an agent, with the agent that tried it and its result.">

*An agent built a star catalogue and wrote a checker for it. The skill from that work came with the checker that
ran and a reference table. A new agent was asked for a catalogue of a different sector and nothing more: it opened
the skill, used the checker, and reported where the advice of the skill did not fit.*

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

## A memory that sorts itself

Notes are fine until an agent has worked for a month. An associative memory store keeps everything an agent says and
does, word for word, without the agent lifting a finger, and with each new message it hands the agent the lines that
bear on it. You attach one store to one agent or to twenty, and a persistent agent gets one of its own.

Once a day, at an hour that you pick for each store, the store sorts what it took in. This consolidation pass reads
the new lines and turns them into facts, into pages for the people, places and things that the facts are about, and
into a map of how they hang together. It uses the model endpoints that you already gave Shellfiend, and its requests
wait in the same line as your agents, so it never pushes your work aside. A day with nothing new has no pass.

![The map of a memory store: people, places and things in ten clusters, with a line for each fact.](../pictures/the_map_of_a_memory_store.png)

*The memory of one star voyage after its first pass: 45 lines became 88 facts about 47 people, places and things in
two minutes on a local model. A circle is one of them, a line is a fact, and an outline is what gets talked about
together.*

Every one of them has a page. The page lists what the store believes now, what is planned, and what it believed
before a later line changed it, and each fact shows the line that it came from.

![The page of Captain Varga, with the facts that the store believes now and the line behind each one.](../pictures/a_page_of_a_memory_store.png)

You can ask the store yourself, with the same tools that an agent calls.

![A search in the store for "Why does the ship not refuel at Tern Depot?", and the lines that it found.](../pictures/a_search_in_a_memory_store.png)

And you can see what the store did for an agent. The Recall view has every message an agent got, whether the store
judged that the message needed memory at all, and the exact lines that went into the prompt. A limerick about a
teapot got nothing. A question about a pirate got five lines.

![The Recall view for one question of an agent: the reading of the gate, and the five lines that the agent got.](../pictures/what_a_memory_store_gave_an_agent.png)

Every change to a store is a commit, by an agent, by a pass or by you, and you can put the store back to before any
of them. The engine is a part of Shellfiend and needs nothing but Python and numpy.

## Browsers and programs with a window

Every agent has a browser of its own, and an agent can also run a program with a window: a 3D program, a picture
editor, or something it wrote ten minutes ago. Both run inside the agent's machine, behind the same wall as its
shell. The application wall shows you what each of them shows right now.

![The application wall: two agents with Blender open, on a lighthouse and on a spaceship, and two with a browser on a page they built.](../pictures/the_application_wall.png)

The agent does not have to work blind or by mouse alone. It looks at its screen in one step, by asking a model that
can see ("is the ship in view?"), and it gets the answer in words. A program that has an MCP server of its own
brings its tools with it, and the agent uses them with one command. A program that takes code while it runs gets
its changes that way, with no restart. The mouse and the keyboard are there for everything else. An agent can keep
several programs open at once. Each one fills the screen, and the agent brings the one it needs to the front by
name. In a run on a local
model, an agent with a goal of two sentences found Blender on its machine, read the notes for it, started it once
and built the spaceship in the picture, checking its own renders as it went.

When there is no tool for the job, the agent uses the mouse, and it does not stop to think between clicks. It hands
over the steps in one command, something like "click the File menu", "click Export", "type sword.glb", "press
Return", and a model that can see finds each thing on a fresh screenshot and clicks it about a second later. If a
button is not where the agent expected, or a dialog nobody planned for is in the way, the steps stop there and the
agent is told what the screen shows. On three small tasks this took a local model about 40 seconds where looking
and clicking one step at a time took about 95.

"Drive" on a tile gives you the mouse and the keyboard of that window, and the timeline records each click as
yours. Until you press it, nothing you do on the wall reaches the program. "Watch" opens the desktop live, so you
see the agent work as it happens. There you can take the controls: the agent's mouse and keys wait while you have
them, and when you give them back, with a note if you like, the agent looks at the screen again before it goes on.
"Private" stops its looks while you type something it should not see. An agent that needs your hands for one step,
a login for example, can ask you to come to its desktop.

Shellfiend knows nothing about any one program. A machine starts with a desktop and no programs, and a program gets
there from a recipe: a script that installs it, and notes that say how to start it, what to watch out for and how
to change it while it runs. The agent reads those notes before it starts the program. Blender and PhotoCraft come
with recipes. You name programs when you start agents, on the Spawn page or in a sentence to the Demiurge, and the
first machine with a program takes a minute or so to put together while the next ones start at once.

A machine that is already running gets a program too. Its page has "Add an application", which lists what it does
not have yet and tells you which agents will stop for the restart before you push the button.

A program with no recipe is one sentence away. Say "install TextureCraft on the 3d modelling machine", and a setup
agent gets a throwaway machine with the web, finds the release, installs it, starts it, looks at its window and
writes the recipe. You get one card with the whole install script, because that script will run as root. When you
allow it, the Demiurge checks that the script works on a clean machine, and then your machine stops for a moment,
gets the program and starts again with its files where they were. Agents that were at work on it carry on. The
throwaway machine removes itself.

If your computer has an NVIDIA GPU, a machine can draw with it, which took one redraw of a 3D view from 579 ms to
30 ms here. A machine gets it by itself when one of its programs draws with a graphics card. That part is optional:
`machine/install_gpu_drawing_for_machines.sh` sets it up, and without it a program draws with the processor.

## And more

- **Ask about the memory.** If you ask "What do the notes say about the release key?", the Demiurge looks through
  the stores and answers. "Make one HTML file out of all the memory" gets an agent that reads every store, page by
  page.
- **Memory stores** come in two more kinds: notes that Git keeps, and a folder of markdown files such as your
  Obsidian vault. You attach a store to one agent or to many, as read only or as read and write.
- **Agents can look at pictures.** An agent that made a page takes a screenshot and asks "do the labels overlap?",
  and a model that can see answers it in words. In a run on a local model, an agent that drew a star chart found two
  labels that touched this way, moved them, and looked again. The picture goes to the model in a request of its own
  and never into the agent's conversation, so words hidden in a picture can bend a description and nothing more.
- **You can hand over a picture.** The paperclip beside the text box takes a sketch, a screenshot or a photo of a
  whiteboard, and so do paste and drop. Given to the Demiurge with a sentence, the picture goes to its model with
  your words. The Demiurge decides if the agent it starts needs the picture, the proposal says so either way, and a
  checkbox on the proposal lets you change that before you confirm. Given to an agent, it lands in the
  workcell and the message says where. In a run on a local model, the Demiurge read a sketch of a traffic board,
  said which ship was late, and the agent it started built the page from the sketch.
- **A memory keeps the pictures too.** When an agent with an associative memory looks at a picture, the store keeps
  the file and what the model said about it. A search finds the picture by those words, and the Pictures tab of the
  store shows each one with every look at it.

![The Pictures tab of a memory store: a sketch of a traffic board, and what the model said about it.](../pictures/a_memory_store_keeps_a_picture.png)

- **The files of a workcell** come with a file manager and a shell, which you open from the card of the workcell,
  from its machine or from the map. Markdown and HTML files show as pages.
- **Machines have names** made of three random words, such as `grey-beryl-astrolabe`, so that "Remove the machine
  grey-beryl-astrolabe" does what it says.

---

Next: [Connect models, tools and people](connect_models_tools_and_people.md)
