# Does it do what the switches say?

[← Shellfiend](../README.md) · [The tour](tour/README.md) · [The security model](SECURITY_MODEL.md) · [Proof](PROOF.md) · [Status](STATUS.md) · [Design](DESIGN.md)


Do not take our word for it. Most of the tests start real containers behind the real proxy and put real processes
inside them. Some of those try to get out. The others test one part with no container: the formats of the model
services, the line of requests, the lookups in the memory stores.

```sh
npm test
```

241 tests in 36 files. Some of the claims they prove:

| The claim | Where it is tested |
| --- | --- |
| A machine has no route to anything but the proxy | `tests/boundary.test.ts` |
| The proxy refuses the host, the local network and cloud metadata addresses | `tests/boundary.test.ts` |
| A machine with the profile "none" reaches nothing | `tests/boundary.test.ts` |
| A credential is a placeholder inside the workcell, and the real secret exists only past the proxy | `tests/boundary.test.ts` |
| A large send waits for a decision, and small sends are counted against a budget | `tests/boundary.test.ts` |
| Workcells on one machine cannot read the home directories of each other, when the machine gives them no root | `tests/boundary.test.ts` |
| Your checkout is not touched until you land the work | `tests/boundary.test.ts` |
| A name that the profile refuses is not looked up, so a name cannot carry data to a resolver; a workcell gets no answer from a resolver | `tests/attacks_on_the_network_boundary.test.ts` |
| A name that gives a public address first and a private address after that does not get to the private address | `tests/attacks_on_the_network_boundary.test.ts` |
| A private address is refused in each form: a number, hexadecimal, IPv6 that contains IPv4, a redirect, a Host header with a different name | `tests/attacks_on_the_network_boundary.test.ts` |
| A send that does not say its size, and a send of 80 MB, wait for a decision before a byte goes out; 15 sends at the same moment do not pass the budget together | `tests/attacks_on_the_network_boundary.test.ts` |
| A WebSocket waits for a decision, also when the request hides what it is; a server cannot change an ordinary request into a channel | `tests/attacks_on_the_network_boundary.test.ts` |
| A raw tunnel carries bytes only for the profile that has it, and not to a private address | `tests/attacks_on_the_network_boundary.test.ts` |
| A proxy that cannot ask the Demiurge refuses each request | `tests/attacks_on_the_network_boundary.test.ts` |
| No machine can be pointed at the Demiurge, whatever its lists say (a test of the check, with no container) | `tests/the_cockpit_on_other_devices.test.ts` |
| When you set that sends are asked about after untrusted data: after a workcell read a web page, its next send to the web waits for you, and a read does not | `tests/a_workcell_that_read_untrusted_data.test.ts` |
| A request that says no workcell gets no way around the mark or the count of bytes, and a GET that carries data is a send | `tests/a_workcell_that_read_untrusted_data.test.ts` |
| When you turned the check on: after the mark, output with an order for an AI in it reaches the agent with a warning, or waits for you if you set that; the text cannot name the letters of the answer or the end of the data, and a result lowers no gate | `tests/a_check_of_untrusted_data_with_a_model.test.ts` |
| An agent at work sees a picture itself, also after it read the web, a new look takes the place of the look before it, a picture of the user and a picture that the agent keeps stay, and when you set that a model checks untrusted data, a model looks for a marked workcell | `tests/an_agent_looks_at_a_picture.test.ts` |
| An agent asks about a picture in its workcell, a model that takes pictures gets it in a request with no tools, in the OpenAI and the Anthropic format, and the answer comes back as data | `tests/an_agent_looks_at_a_picture.test.ts` |
| A new repository gets a first commit, only a public https address is fetched, the work of an agent with no repository becomes one and lands after that, and an agent that asks for a repository needs approval by default | `tests/the_repositories_of_the_user.test.ts` |
| A picture that you give with a sentence reaches the model of the Demiurge, the spawn or the tell that it proposes says if the picture goes with it, and the agent gets it as a file of its own before it starts; a model that takes no pictures gets the words of one that does | `tests/pictures_from_the_user.test.ts` |
| A picture that an agent looked at is kept in the memory store that records its work, a search finds it by what the model said, and only a name from the list of the store gets a file | `tests/memory_stores_and_what_workcells_get_from_them.test.ts` |
| The Demiurge and the agents read the memory stores a page at a time, and an agent sees only the stores that it was given | `tests/looking_into_memory_stores.test.ts` |
| A capability that each agent has shows on the seal with the gate that a call gets, and when you deny it for one agent, the call of that agent is refused | `tests/an_agent_looks_at_a_picture.test.ts` |
| An agent starts a program with a window, clicks and types in it, and the user sees and uses the same window; each workcell has a display that the others cannot reach | `tests/applications_with_a_window.test.ts` |
| An agent gives some steps in one command: a model finds each thing on a new screenshot and the click comes at once, a thing that is not there stops the steps, and a dialog that nobody named is left alone | `tests/applications_with_a_window.test.ts` |
| The user watches a display live and takes the mouse and the keyboard: those of the agent wait and are not sent after the wait, a private display gives no picture, an agent asks for the user at its display, and a live view that stops gives the controls back | `tests/applications_with_a_window.test.ts` |
| A machine gets its applications from recipes: the image is built one time, a recipe from a setup agent is kept only when it builds, and only plain small files come out of the workcell | `tests/applications_installed_on_a_machine.test.ts` |
| A machine that runs gets an application: it starts again from itself with the application, with its files, its address and what it had | `tests/applications_installed_on_a_machine.test.ts` |
| A program that stops is not shown as running, and a machine gets a GPU only when Docker can give one | `tests/applications_with_a_window.test.ts` |
| What an untrusted MCP server gives back reaches the agent marked as data; with the same setting, a tool that writes needs approval after that, and a tool that only reads does not | `tests/a_workcell_that_read_untrusted_data.test.ts` |
| The boundary applies to the browser in a workcell too | `tests/browser_in_a_workcell.test.ts` |
| A signal that widens access is marked by the code, not by the model | `tests/signals_and_spawn_plan.test.ts` |
| A sentence makes a proposal, and nothing is created until you apply it | `tests/signals_and_spawn_plan.test.ts` |
| An agent cannot start a helper or a different agent unless you permit it | `tests/helpers_that_work_in_the_workcell_of_their_captain.test.ts`, `tests/workcells_standing_up_workcells.test.ts` |
| An agent that an agent started has no more than that agent has | `tests/workcells_standing_up_workcells.test.ts` |
| When you stop a captain, its helpers stop | `tests/helpers_that_work_in_the_workcell_of_their_captain.test.ts` |
| An agent that is not on a channel has no channel tool | `tests/channels_for_agents_people_and_gateways.test.ts` |
| An agent joins a channel only after you say yes, the request says what the join opens, and a channel that you keep out of the list is not there for it | `tests/channels_for_agents_people_and_gateways.test.ts` |
| An agent reads the steps of a different agent only after you let it monitor that agent, the steps come to it as data, and what that agent read from an untrusted source counts for it too | `tests/channels_for_agents_people_and_gateways.test.ts` |
| An agent archives only a channel that it made, and an archived channel keeps its posts and takes no post | `tests/channels_for_agents_people_and_gateways.test.ts` |
| In a Telegram group only the person who connected it counts as you: a different member gets no answer from the Demiurge and starts no agent | `tests/channels_for_agents_people_and_gateways.test.ts` |
| A tool that reaches for a host it did not declare cannot pass, whatever the reviewer says | `tests/extension_from_submission_to_call.test.ts` |
| A deciding agent does not let source leave for a place that the goal did not name | `tests/requests_that_need_approval_and_who_decides_them.test.ts` |
| A finish that claims passing tests is checked | `tests/agent_loop_with_a_scripted_model.test.ts` |
| An alert that leaves the cockpit carries no token and nothing that an agent wrote | `tests/workcells_that_need_attention.test.ts` |
| An associative memory store uses the model endpoints of the Demiurge, and its daily pass starts at its time, one time each day | `tests/memory_stores_and_what_workcells_get_from_them.test.ts` |
| An agent can read and run its skills and cannot change them | `tests/personas_and_skills_from_the_library.test.ts` |
| An agent runs a script of a skill by its path, and is told one time when the files of a skill change | `tests/personas_and_skills_from_the_library.test.ts` |
| A skill from a folder gets the checks of an offer and waits until you accept it | `tests/personas_and_skills_from_the_library.test.ts` |
| A skill from the work of an agent is written by a copy with its conversation, says where it is from and if untrusted data was read, and a new agent can try it before it is in the library | `tests/personas_and_skills_from_the_library.test.ts` |
| A skill that an agent offers is in no agent until you accept it | `tests/personas_and_skills_from_the_library.test.ts` |
| A persona of the Demiurge changes its words and not its signals | `tests/personas_and_skills_from_the_library.test.ts` |
| Only your words go into the memory of the Demiurge: the request that writes its notes has no text that an agent wrote | `tests/the_memory_of_the_demiurge.test.ts` |
| A request that you wait for goes before the requests of agents | `tests/the_line_of_requests_to_a_model.test.ts` |
| The Demiurge proposes, and nothing changes until you confirm | `tests/the_conversation_with_the_demiurge.test.ts` |
| The steps of a proposal are done in their order, and the report of what was done comes from the program, not from the model | `tests/the_conversation_with_the_demiurge.test.ts` |
| An agent that was at work when the Demiurge stopped continues when it starts again | `tests/agent_loop_with_a_scripted_model.test.ts` |
| The limit of minutes counts work, not the time that an agent waits or is paused | `tests/agent_loop_with_a_scripted_model.test.ts` |
| A time signal that was due while the Demiurge was off comes late, one time, and says so | `tests/persistent_agents_and_time_signals.test.ts` |
| An agent cannot change a time signal that you set, or set one that repeats faster than each 5 minutes | `tests/persistent_agents_and_time_signals.test.ts` |
| A persistent agent stops at its limit of tokens for one day | `tests/persistent_agents_and_time_signals.test.ts` |
| A change that widens access is not applied from a channel | `tests/persistent_agents_and_time_signals.test.ts` |
| A new tool of an MCP server waits for your approval, and a tool whose description changed stops | `tests/what_an_agent_is_given_and_told_so_that_it_can_do_its_work.test.ts` |
| An agent has nothing of a plugin that is off | `tests/plugins_and_the_work_list.test.ts` |

To run one file:

```sh
node --disable-warning=ExperimentalWarning --test tests/boundary.test.ts
```

Most tests use a scripted model, so the result does not depend on what a model answers. Seven use a real model
endpoint, and they are skipped when none answers. Two rows of the table are of that kind: the sentence that makes a
proposal, and the deciding agent that does not let source leave. A real model does not give the same answer each
time, so one of these can fail in a run and pass in the next. The test of the sentence gives the model a second try.

The file `tests/attacks_on_the_network_boundary.test.ts` is written as attacks: each test is something that an agent
can try when it wants to send data out with nobody asked. The proxy stops each one:

- A name that changes its address at the moment of the connection does not get to a private address.
- Bytes that are not HTTP go through a tunnel only with the profile `open_egress_guarded`.
- A WebSocket that is opened in words that are not the usual ones waits for a decision, as each WebSocket does.
- A Host header with a different name than the destination is refused.
- A name that the profile refuses is not looked up, so it does not go to a resolver.
- A send that does not say its size, and a send of 80 MB, wait for a decision before a byte goes out. A refusal
  comes back with its reason.
- 15 sends at the same moment do not pass the budget together.

Each of these tests goes to stand-in servers on the same computer, and the proxy of the test asks a stand-in
resolver. None of them goes to the internet.

What each of these claims means, and what is not claimed, is in [the security model](SECURITY_MODEL.md).
