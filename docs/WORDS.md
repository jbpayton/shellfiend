# The words the application shows

All text that Shellfiend shows to the user is in ASD-STE100 Simplified Technical English (STE). This file gives the
rules and the names. Read it before you write or change a sentence that the user can see.

There is no STE dictionary and no STE checker on this computer. The text is written to the rules below by hand.

## What the rule applies to

It applies to:

- labels, titles, hints, placeholders, tooltips, empty-state text and confirmation text in the cockpit (`ui/src`);
- messages that the control plane writes for the user: errors from the API, refusals, timeline entries, alerts,
  descriptions of signals, of gates, of posture and of capabilities (`server`).

It does not apply to:

- text that an agent writes, and the transcript of an agent. That text stays as the model wrote it;
- instructions that Shellfiend writes for a model to read: the system prompt of a workcell, the instructions of the
  reviewer and of a deciding agent, the instructions of the signal compiler. A change there changes how agents
  behave, so it is a different task;
- identifiers: names of fields, of routes, of signals, of capabilities (`memory.read`), of gate levels in data
  (`approval`), of CSS classes, of files;
- code comments, test names and log lines for developers;
- the name of the product and the names of its themes.

## The writing rules

1. Use a word in one meaning only. Use the same name for the same thing each time.
2. Use the active voice. Use the passive only in a description, and only when the doer is not known or not important.
3. Use the simple tenses: present, past, future. Do not use the "-ing" form of a verb as a verb or as a noun
   ("Starting the machine" becomes "The machine starts"). An "-ing" word that is the name of a state or of a thing
   is permitted (`running`, `waiting`, "deciding agent").
4. Keep the articles (`the`, `a`). Do not write in telegram style in a sentence. A label of one to four words is a
   name, not a sentence, and has no article and no full stop.
5. Do not use contractions (`don't`, `it's`, `can't`). Write `do not`, `it is`, `cannot`.
6. One instruction in each sentence. An instruction has 20 words or fewer. A description has 25 words or fewer.
7. A paragraph has one topic and six sentences or fewer. A hint in the cockpit has three sentences or fewer.
8. A group of nouns has three words or fewer. Break a longer group with `of`, `for` or `that`.
9. Do not use a semicolon. Write two sentences. Do not use a dash to join two sentences.
10. Write an instruction as a command: "Store the key first." Put the condition first: "If the key is not there,
    store it."
11. Tell the user what occurred, why, and what to do next. Do not sell. Do not use a figure of speech, a joke or a
    word that has a feeling in it (`just`, `simply`, `easily`, `powerful`, `seamless`).
12. Use words, not symbols, for relations in a sentence: `and`, `or`, `to`, `more than`. The middle dot ( · ) is
    permitted between short facts in a row of facts, as the cockpit does now.
13. Numbers with units stay as they are (`2.0 MB`, `12 s`, `80 turns`).

## Words to use and words not to use

Use the word on the right. This list is not the full STE dictionary. It has the words that occur most in this
application.

| Do not use | Use |
|---|---|
| happen, take place | occur |
| need to, have to, should, ought to | must (or "it is necessary to") |
| may, might, could (possibility) | can, or "it is possible that" |
| display, present, surface (verb) | show |
| ensure, verify, confirm that, check that | make sure that |
| allow, permit, enable (a person or thing to do) | let (or "can": "The workcell can read…") |
| create, generate, set up, stand up (general) | make |
| delete, erase, wipe, drop | remove |
| modify, alter, edit, update (general) | change |
| begin, launch, kick off, fire | start |
| end, terminate, halt, cease | stop |
| finish (verb) | complete |
| pick, choose | select |
| utilize, employ, leverage | use |
| obtain, acquire, fetch, grab, retrieve | get |
| via | through (or "with") |
| within | in |
| upon, once (as "after") | when, after |
| since, as (as "because") | because |
| whether | if |
| however | but |
| therefore, thus, hence | thus (or start a new sentence with "As a result") |
| about, around, roughly (with a number) | approximately |
| enough | sufficient |
| lots of, plenty of, a number of | many |
| instead of | as an alternative to (or rewrite the sentence) |
| prior to, previously | before |
| currently, right now, at the moment | at this time (or use the present tense only) |
| e.g., i.e., etc. | "for example", "that is", or give the full list |

## Names that stay

These are the technical names of the application. Each has one meaning. Do not replace them and do not use a second
name for the same thing.

| Name | What it is |
|---|---|
| agent | The one that acts: a model at work. It is what the user sees, talks to, starts, pauses, resumes, stops and tells. An agent runs commands, uses tokens, has limits, asks, waits, finishes, fails, starts helpers and is on channels. Each card in the cockpit is an agent. |
| workcell | The place where an agent works: its files (the clone, the diff, checkpoints) and its boundary (posture, seal, network), in a machine. The user changes the boundary of a workcell, looks at its diff and removes it. A captain and its helpers are several agents in one workcell. |
| machine | The container that one or more workcells run in. |
| the Demiurge | The Shellfiend process on the user's computer: the thing outside the workcells that makes them, keeps the secrets, decides what crosses a boundary and records it. It replaces "the control plane", "the broker" and "Shellfiend" as the name of what acts. Write it with "the" and a capital letter. "Shellfiend" is the name of the product only. |
| helper | An agent that works in the workcell of the agent that started it, on the same files. |
| channel | A named place where agents, the user and a gateway post messages. |
| monitor (an agent) | To read the state and the steps of a different agent. The user gives this for one agent at a time. It changes nothing in that agent. |
| archived channel | A channel that keeps its posts and takes no new post. No agent is on it. The user restores it. |
| gateway | The connection of a channel to a system outside (a Telegram chat). |
| proxy | The process that all web traffic of a machine goes through. |
| gate | The rule for one type of request. Its levels are free, logged, cleared, approval, never. |
| capability | A named tool that the broker gives to a workcell. |
| credential | A stored secret with the hosts that it is for. |
| placeholder | The text that a workcell sees in the position of a secret. |
| network profile | The set of rules for what a machine can reach. |
| posture | The summary of what can leave a workcell (the words are those in `server/policy.ts`). |
| seal | The list of what a workcell can do and what stops first. |
| signal | One change that the user orders (pause, resume, stop, grant, and the others). |
| signal console | The field where the user types or speaks, and the signals that come from it. |
| request that needs approval | A request that waits until you, or a deciding agent, allow or refuse it. The page is "Approvals". Do not write "held request" or "the gate holds it": a new user does not know those words. |
| deciding agent | A model with instructions that approves or refuses requests in your place. The reviewer is the one that ships. |
| timeline | The record of what crossed the boundary. |
| extension | The name for everything that adds to what an agent knows or can do. The kinds are skill, tool and plugin. |
| skill | Instructions and files for one kind of work: a folder with a SKILL.md in the library. An agent reads a skill when it needs it. A skill runs in the workcell, inside its boundary. |
| tool | Code that does one thing that an agent cannot do itself, for example a call with a credential. It runs outside the workcell, and it gets a review and a gate. An agent can write one. |
| plugin | Code that adds to the Demiurge or to the cockpit, for example a gateway or avatars. Only the user turns one on. |
| offer (a skill) | An agent offers a skill that it wrote. The skill is in no agent until the user puts it in the library. Use "offer" for a skill and "submit" for a tool. |
| task agent | An agent that does one piece of work and stops. |
| persistent agent | An agent that stays: it rests when its work is done, and the next signal starts it again. Say "rests", not "finished", for a persistent agent that has no work in hand. |
| signal (to an agent) | What starts an agent or reaches it at work: a message from the user, a post on a channel, a time signal. (A "signal" to the Demiurge is a change that the user asks for. The context says which.) |
| time signal | A schedule, a text and the agent that gets it. Say "set" and "remove" for a time signal, and "given" when it reached the agent. Do not say "cron job" or "reminder". |
| persona | Who an agent is: a text from the library that goes into its system prompt. An agent has one or none. A persona is not an extension. |
| library | The folder on the user's computer that has the personas and the skills as files. |
| memory store | A named store that agents can be attached to. Its kinds are Notes, Associative memory, Folder of markdown files. |
| memory of the Demiurge | The memory stores that the user attached to the Demiurge. The Demiurge "keeps" what the user says there. With no store, it has only the conversation. |
| model endpoint | An address that answers model requests, with its model name and its key. |
| workspace | The directory that a workcell works in. A checkpoint is a commit of the workspace. |
| clone | The copy of the repository that a workcell gets. When a workcell has a repository, its workspace is the clone. |
| repository, branch, commit | As Git uses them. "Land the branch" puts the commits of a workcell into the user's repository. |
| group, line | A group is a name for many agents. A line is an agent and the agents that it started. |
| map | The page that shows what there is and what talks to what. |
| dock | The panel on the right for approvals, questions and the signal console. |
| application wall | The page that shows the browsers and the applications with a window that agents run. |
| live view | The display of the applications of one agent, shown while the user watches. The wall shows pictures. |
| recipe | What installs one application on a machine: a script and notes. The user allows a recipe before it is kept. |
| setup agent | An agent that finds out how to install an application and writes its recipe. |
| the controls | The mouse and the keyboard of a display. The agent has them unless the user takes them in a live view. |
| alert | A message that Shellfiend sends out when an agent needs the user. |

The verbs for what the user and the agents do also stay, one verb for one action: spawn (make and start
agents, each in a workcell), pause, resume, stop (end an agent for good; it stays in the list until it is removed; do not write "kill" for the user, although the signal has the name `kill` in the API), remove (the agent and its workcell leave the list), land, attach, detach, grant, revoke,
allow, deny, store (a credential), remove, put back (a memory store). The states of an agent stay: created,
running, paused, waiting, finished, failed, stopped (the state `killed` in the API).

## Examples

| Before | After |
|---|---|
| Store one below, then grant it by name when you spawn or with a signal. Workcells never see the secret itself. | Store a credential below. Then grant it by name when you spawn, or with a signal. A workcell does not see the secret. |
| Taken from a stored credential; never typed here | Select a stored credential. Do not type the key here. |
| requests leave from the control plane, not from a machine | The control plane sends the requests. A machine does not. |
| Nothing is created until you press the button. | Shellfiend makes nothing until you push the button. |
| Through the proxy; every request is in the timeline | The request goes through the proxy. The timeline records each request. |
| Not granted to this workcell | This workcell does not have it. |
| Couldn't reach the model (it may be loading) | Shellfiend cannot get an answer from the model. It is possible that the model is not loaded. |
