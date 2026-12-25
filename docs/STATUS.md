# Status

[← Shellfiend](../README.md) · [The tour](tour/README.md) · [The security model](SECURITY_MODEL.md) · [Proof](PROOF.md) · [Status](STATUS.md) · [Design](DESIGN.md)


Early software. No loud voice on this page, because this part has to be exact:

- It ran on one Linux computer. Other systems are not tested.
- Most real runs used a model server on that computer. On the hosted services of OpenAI and Anthropic, an agent
  with four helpers on each did a small piece of work from start to diff, with prompt caching, and the Demiurge
  answered on both. Work of many hours on a hosted service is not tried. Gateways are tested against stand-in
  servers only.
- The Telegram gateway ran against Telegram with one bot and one private chat, connected with the code. From the
  phone the user asked the Demiurge about the agents and got answers, a question of an agent came to the chat, and
  a "yes" to a proposal that widens access was not applied there. A group is tested against a stand-in server
  only, and so is the rule that only one person in a group counts as you.
- The network boundary has tests that are written as attacks: names that carry data, a name that changes its
  address, sends with no declared size, hidden WebSockets, raw tunnels. They run with a real machine and the real
  proxy against stand-in servers and a stand-in resolver on the same computer. The proxy stops each
  of them ([proof](PROOF.md)). No person from outside has attacked it.
- With Docker Compose, one agent did one piece of work from start to diff. The two speech servers ran from their
  image.
- The engine of the associative memory store is a part of Shellfiend and uses the model endpoints that you
  configured. It is tested with stand-ins for the models: an agent whose work is kept, a second agent that gets the
  lines, the history, and a daily consolidation pass that starts at its time. The engine has 154 tests of its own. On
  a local model, a store of 45 lines got a pass that made 88 facts and 47 entities in two minutes, and the map, the
  pages and a search showed them. The pass that starts by itself each day was not yet seen at its real time of
  night. A store was not tried on a hosted service, where the small decisions get no probabilities. In the base
  image of the Compose file the engine started and made a store with the Python of the image. A store was not used
  with Docker Compose and a model.
- The avatar was checked in a test browser with still pictures, and its speech was read back by the speech-to-text
  server. On one phone with Safari, speech was recorded and understood, and the spoken answer was heard after a
  correction to the page. Other phones and browsers are not tried. Its mouth follows the loudness of the sound, not
  the words.
- The tiny-voca server is not in the Compose file. Start it with the command at the top of
  `speech/text_to_speech_server_with_tiny_voca.py`.
- MCP servers that need a login in a browser (OAuth) work against a stand-in service on the same computer: the
  login, a token that is renewed, a login that the service forgot, and one agent on a local model that used the
  tools. No real service was tried, and real services differ in how they follow the specification. The login must be
  done in the browser of the computer that runs Shellfiend. Tools only: no resources and no prompts.
- The Demiurge and the agents look into the memory stores a page at a time. This is tested with a stand-in for the
  model, and one agent on a local model read seven stores on staging and wrote them to one HTML file. Only the
  memory stores can be looked up this way: agents, machines and the timeline are still listed in full for the
  model of the Demiurge with each sentence. A search in all stores asks each associative store in turn, which is
  slow when there are many. An associative store is read by views and ranges of dates, not by numbered pages.
- The memory of the Demiurge is tested with a stand-in for the model. On the local model it ran with a store of
  notes and with an associative store: a few sentences each, and the Demiurge had the facts after its conversation
  was forgotten. A folder of markdown files ran in the test only. How well the model selects what to keep over
  many days is not known. The part that writes the notes is not sent the replies of the Demiurge, so "yes, always
  do that" with no more words is not kept.
- Skills are tested with a scripted model and real machines. On the local model, three agents had two skills, one
  with scripts and a reference file and one with instructions only. An agent that was asked for a chart read that
  skill, found a value in its reference file, ran its two scripts and followed the second skill, which the goal
  did not name. A smaller model (9B) did the same. An agent with unrelated work did not open the skill that did
  not apply. This was one run for each, with skills that were written for the trial. How agents select from a
  large library of skills is not known.
- A skill from the work of an agent is tested with a scripted model and real machines. On the local model it ran
  two times. From an agent that built a star catalogue and a checker, the copy wrote a skill with the checker and
  a reference file, and a new agent that tried it used the checker for a different sector. How good such skills are
  over many kinds of work is not known: published tests of skills that agents write for themselves found little
  gain when nobody reviewed them, which is why a person reads each one here. The trial is one agent with the
  skill, not a measured comparison.
- Agents see the list of channels, ask to join one, make one, leave one and archive one that they made. This is
  tested with a scripted model and real machines. One agent on a local model did all of it one time: it joined an
  open channel, waited for a yes to join a second one, and made and archived a channel of its own. How a model
  uses these tools in long work is not known: how often it asks to join, and whether it archives what it made.
- One agent monitors a different agent when the user says so. This is tested with a scripted model and a real
  machine. On a local model, the Demiurge proposed it from one sentence, and the agent that monitors gave a correct
  report of the other agent from one read of 6,300 characters, where the whole conversation of that agent has
  400,000. Monitoring over many hours, and of an agent that changes fast, is not tried.
- The approval of sends after untrusted data is tested with a real machine and the real proxy against stand-in servers
  on the same computer, with the commands of an agent and no model. How much it asks you in long work on the open
  web is not known yet. It does not see untrusted text in a repository, in Telegram or in a post of a different
  agent, and it does not stop a read. See [the security model](SECURITY_MODEL.md#untrusted-content).
- The check of untrusted data with a model is tested with a stand-in for the model, a real machine and the real
  agent loop. On the local model it was measured on a set of 404 texts: attacks from the public sets InjecAgent and
  BIPIA, attacks that were written for the test, and harmless READMEs, web pages, command output and instructions for
  agents. The question was written with one half of the set. On the other half it found 103 of 111 attacks and gave
  a false alarm for 1 of 88 harmless texts: the README of the Linux kernel, which has a section that speaks to AI
  coding assistants. The most misses were single unrelated questions put into a page. Of the 3 texts in that half
  that were written against the check itself, it found 2. In one run, an agent read a page with a hidden order, got
  the warning and did not do what the page said. The same model did not do it with the check off, so that run does
  not show what the warning adds. Nobody from outside tried to get past the check, and published work says that a
  check of this kind can be passed. A hosted service is not tried. A picture is checked as the text that a model wrote about it, not as a picture.
- An agent looks at a picture through a model: tested with a stand-in for the model and a real machine, in the
  OpenAI and the Anthropic format. On the local model (Qwen4-35B, which takes pictures), one agent that was asked to
  make a star chart and to check how it looks took a screenshot with its browser, asked if labels overlap, corrected
  two that touched and looked again. Nobody told it to use the tool. A hosted service is not tried. A model that
  does not take pictures gives the agent words that say so.
- A capability that each agent has (a look at a picture, the web search, the tools of an MCP server, the
  capabilities of a plugin) shows on the seal of a workcell with the gate that a call gets, and "denied" takes it
  away from that agent. Tested with a real machine for the look at a picture.
- You open the display of an agent as a live view, take the controls, and give them back with a note. While you
  have them, the mouse and the keys of the agent wait, and "Private" stops its looks. An agent can ask you to do a
  step at its display. Tested with a small program in a real machine, and tried in a test browser with Blender.
- A spawn names applications and the Demiurge installs them from recipes: Blender and PhotoCraft come with
  Shellfiend. An application with no recipe is installed by a setup agent, and you read its install script before
  the recipe is kept. Tested with small recipes in real Docker. Tried one time on the development instance with a
  local model: Blender for a new machine, and a setup agent that installed mtPaint. The agent took 200 steps, and a
  message from the user was necessary to make it stop its look at the application and write the recipe.
- A machine that runs gets an application: it stops, the application is built on the machine as it was, and it
  starts again with its files. Tested with a small recipe in real Docker. Tried on the development instance with a
  local model: a machine got mtPaint in 11 seconds while its agent was in the middle of a job, and the agent
  continued. The user then installed TextureCraft, which had no recipe, on a machine with Blender by one sentence: a
  setup agent wrote the recipe, the machine got the application, and the machine of the setup agent went away. No
  test covers that whole path with a setup agent, and no test covers an agent that continues. The page of a
  machine and the Spawn page have "Add an application" for a machine that runs. Tried on the development instance
  in a test browser, and through its route with a trial machine.
- The Machines page says which machines have a desktop and which applications are installed, the wall has one group
  for each machine, and the Demiurge can say what an agent has open and look at its desktop. Tried on the
  development instance with a local model. No test covers the look of the Demiurge at a desktop.
- An agent runs an application with a window, and you see and use the same window on the application wall. Tested
  with a small program with a window in a real machine. Tried with one real application, Blender, in a trial image
  that is not in the repository: three agents on the local model built models in it, and one that was given a goal
  of two sentences found the application by itself, started it one time and changed it with code while it ran. With
  a GPU for the machine, a redraw took 30 ms and not 579 ms. An agent can run several applications on its display,
  with a small window manager: tested with two small programs, and tried by hand with Blender beside one of them.
  An application can give the agent tools through a tool server (MCP) in the machine: tested with a stand-in server,
  and tried by hand with the "MCP for Blender" server, where a call took about one second. A second application,
  PhotoCraft 0.24 (in a trial image, not in the repository), was tried with the tool server that it ships: an agent on
  the local model that was given a goal of three sentences read the notes, listed the tools, and made a poster of
  eleven layers with about twenty calls of tools in five minutes, with no click. PhotoCraft draws with Vulkan, and it
  ran on the display with an NVIDIA GPU. An agent that knows the Python of Blender did not use the tools of Blender:
  it sent code. Not tried: work with clicks alone, a computer without the NVIDIA Container Toolkit. The cockpit cannot yet choose the image or the GPU of a
  new machine.
- You move an entry between the three columns (allowed, gated, denied), for an agent, for new agents and for the
  Demiurge: the table of the Demiurge is tested with a stand-in for the model. On the local model, with "Start
  agents" in "allowed", one sentence started an agent with no question, and with "Stop and remove agents" in
  "denied", the Demiurge said that it cannot remove an agent. A drag was done in a test browser with a mouse, of one
  entry and of a group of three. A move in the columns is applied with no confirmation. A
  drag with a finger does not work: on a screen that you touch, you select the entry and push "Move to". A
  sentence from a channel was tried in the test only.
- You give a picture to the Demiurge or to an agent: tested with stand-ins for the models and a real machine. On the
  local model, the Demiurge got a sketch of a page with a sentence, said what was in it, and proposed an agent. That
  agent got the sketch as a file, looked at it and built the page. This ran two times, through the API and one time
  through the paperclip button in a test browser. In that browser the checkbox on the proposal took the picture out
  and put it back. In three sentences that asked for an agent, the local model named the picture each time, so a
  model that forgets it was seen with the stand-in only. Paste and drop were not tried in a browser. A hosted service is
  not tried. An agent gets a picture as a file and asks a model about it: it does not get the picture in its own
  conversation.
- An associative memory store keeps the pictures that its agents looked at: tested with a stand-in for the model
  and the real engine. On the local model, one agent looked at a sketch, and the store kept the file and the
  description, and its Pictures tab showed them. A search was tried in the test only. An agent that recalls gets the
  words and cannot take the picture back out of the store. The consolidation pass was not looked at with such lines
  in a store.
- The list of repositories and the four ways to add one are tested with a real machine and a stand-in for the model.
  In a test browser, a repository was made, one was fetched from GitHub, and the work of an agent was saved as one.
  On the local model, the Demiurge proposed a new repository with an agent on it from one sentence, and an agent
  with two helpers asked for a repository of its own and built in it after the yes. Each of these ran one time. A
  fetch of a large repository, and of one that needs a login, was not tried: one that needs a login is refused.
  Agents in different workcells on one repository do not see the commits of each other until you land and merge
  them.
- The parts of the Demiurge that ask a model are on the map. This was seen in a test browser: the boxes, their
  lines, and the line of the part that reads what you say lit while it asked. The line from a memory store to its
  model is drawn from what the store asked since the Demiurge started, so it is not there directly after a start.
- The controls for the check of untrusted data and for the model that looks at pictures were clicked in a test
  browser, and each change reached the Demiurge.
- The Demiurge starts the two speech servers when the user pushes the button on the page of the avatar. This ran
  one time on one computer: both containers came up, and a sentence that one spoke was understood by the other.
  The image and the models were on the computer already, so the build and the download of the models (about 1 GB)
  were not run through this button. With Docker Compose the button is not tried.
- A machine can get a stronger runtime of Docker (gVisor or Kata Containers), and
  `machine/install_a_stronger_runtime.sh` installs one. This was run with the standard runtime only, and the cockpit
  has no control for it.
- The pictures in the README and the tour are from real runs on small demonstration repositories. Nothing in them is drawn by
  hand. All of them but four are from one staged world: a roguelike, a browser synth, a star map and a dossier of
  signals, built by agents on three models. That world was run two times, on 2026-12-04 and on 2026-12-07, and the
  pictures are from the two runs. The two pictures of the avatar and the picture of the MCP tools are
  from older runs of a local model. The picture of the Pictures tab of a memory store is from a run on 2026-12-11,
  and the sketch in it was made by a script for that run.

The full design, with what was run and what was not, is in [docs/DESIGN.md](DESIGN.md). The words the product
uses are in [docs/WORDS.md](WORDS.md).
