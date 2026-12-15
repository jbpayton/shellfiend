// What the Demiurge does at once, what it asks about first, and what it does not do.
//
// The user says a sentence, and the model of the Demiurge answers with signals. A signal is a change: start an agent,
// land a branch, change a gate. Usually each signal is a proposal that waits for the yes of the user. Here the user
// sets that for each kind of action, with one of three:
//
// - at_once: the cockpit applies the signals with no question. The user sees what was done, as after a confirmation.
// - asks: the signals wait for the yes of the user. This is the usual, and each kind starts with it.
// - blocked: the Demiurge does not propose such a signal. If its model gives one, the user sees that it was refused.
//
// Two limits that the user cannot change here:
// - The signal that changes this table always asks. If it did not, one sentence that the model reads wrongly could
//   take away each question.
// - "at_once" is only for a sentence that the user says in the cockpit. On a channel, other persons can write to the
//   Demiurge, so a sentence from there always asks.
//
// The buttons of the cockpit do not go through this table: a button is the user, not the model.
import { announceChange } from "./registry.ts";
import { get, put } from "./store.ts";

export type HowTheDemiurgeDoesIt = "at_once" | "asks" | "blocked";
export const HOW_THE_DEMIURGE_DOES_IT: HowTheDemiurgeDoesIt[] = ["at_once", "asks", "blocked"];

export interface KindOfAction { id: string; name: string; what: string; signals: string[] }
/** The kinds of action, each with the signals in it. Each signal is in one kind. */
export const KINDS_OF_ACTION: KindOfAction[] = [
  { id: "start_agents", name: "Start agents", what: "It starts new agents, starts an agent again, and makes a copy of an agent. It makes a machine, and it starts a setup agent that installs an application.", signals: ["spawn", "start", "resume", "fork", "make_machine", "install_application"] },
  { id: "talk_to_agents", name: "Talk to agents", what: "It gives an agent a message from you, and it gives an agent your answer to a question.", signals: ["tell", "answer_question"] },
  { id: "pause_and_test_agents", name: "Pause, save and test agents", what: "It pauses an agent, saves the state of its work, and runs the tests on its work.", signals: ["pause", "checkpoint", "run_tests"] },
  { id: "stop_and_remove_agents", name: "Stop and remove agents", what: "It stops an agent, removes an agent or a machine, and puts work back to a saved state.", signals: ["kill", "remove", "rollback", "remove_machine"] },
  { id: "land_work_and_change_repositories", name: "Land work and change repositories", what: "It lands the work of an agent in your repository. It makes and adds repositories, and it sets test commands.", signals: ["land", "add_repository", "make_repository", "add_repository_from_address", "save_work_as_repository", "set_test_command"] },
  { id: "change_what_agents_can_do", name: "Change what agents can do", what: "It changes gates, credentials, limits, open repositories and groups of agents, and if agents can start agents.", signals: ["set_capability_gate", "set_default_capability_gate", "grant_credential", "revoke_credential", "set_limits", "set_standing_up_workcells", "revoke_task_grant", "allow_repository", "revoke_repository", "set_group", "set_monitoring"] },
  { id: "change_the_network_of_a_machine", name: "Change the network of a machine", what: "It changes the network profile, the approved domains, the network gates and the upload budget of a machine.", signals: ["set_network_profile", "allow_domain", "remove_domain", "set_network_gate", "set_upload_budget"] },
  { id: "change_who_approves", name: "Change who approves requests", what: "It changes who approves the requests of agents, and it makes, changes and removes deciding agents.", signals: ["set_who_decides", "define_deciding_agent", "remove_deciding_agent"] },
  { id: "answer_requests_of_agents", name: "Approve and refuse requests of agents", what: "It gives your decision on a request of an agent that waits for approval.", signals: ["decide"] },
  { id: "change_how_agents_work", name: "Change how agents work", what: "It changes the persona, the skills and the time signals of an agent, and if an agent stays on.", signals: ["set_stays", "set_time_signal", "remove_time_signal", "set_persona", "attach_skill", "detach_skill", "make_skill_from"] },
  { id: "change_memory", name: "Change memory", what: "It changes which memory an agent reads and writes, attaches and removes memory stores, and takes back a change in memory.", signals: ["set_memory_scopes", "attach_memory_store", "detach_memory_store", "set_memory_of_the_demiurge", "undo_memory_change"] },
  { id: "change_channels_and_telegram", name: "Change channels and Telegram", what: "It makes, changes and removes channels, puts agents on them, posts on them, and connects a channel to Telegram.", signals: ["set_demiurge_on_channel", "make_channel", "remove_channel", "set_channel_for_agents", "archive_channel", "restore_channel", "join_channel", "leave_channel", "post_on_channel", "connect_telegram", "start_telegram_sign_up", "cancel_telegram_sign_up", "disconnect_telegram"] },
  { id: "change_how_you_are_told", name: "Change how you are told", what: "It changes how the Demiurge tells you that an agent needs you, the quiet hours, and its own persona.", signals: ["set_quiet_hours", "set_how_i_am_told", "set_persona_of_the_demiurge"] },
];
/** The signal that changes this table. It is in no kind, and it always asks. */
export const SIGNAL_THAT_CHANGES_THIS = "set_what_the_demiurge_does";

const table = (): Record<string, HowTheDemiurgeDoesIt> => get<{ value: Record<string, HowTheDemiurgeDoesIt> }>("setting", "what_the_demiurge_does")?.value ?? {};

/** The kind that a signal is in, if it is in one. */
export const kindOfASignal = (type: string): KindOfAction | undefined => KINDS_OF_ACTION.find((kind) => kind.signals.includes(type));

/** The kind with this id or this name. Throws with words for the user when there is none. */
export function kindOfAction(reference: unknown): KindOfAction {
  const asked = String(reference ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const found = KINDS_OF_ACTION.find((kind) => kind.id === asked || kind.name.toLowerCase().replace(/[\s,-]+/g, "_") === asked);
  if (!found) throw new Error(`"${String(reference)}" is not a kind of action of the Demiurge (the kinds: ${KINDS_OF_ACTION.map((kind) => kind.id).join(", ")})`);
  return found;
}
export function howAsked(value: unknown): HowTheDemiurgeDoesIt {
  if (HOW_THE_DEMIURGE_DOES_IT.includes(value as HowTheDemiurgeDoesIt)) return value as HowTheDemiurgeDoesIt;
  throw new Error(`"${String(value)}" is not one of: ${HOW_THE_DEMIURGE_DOES_IT.join(", ")}`);
}

/** How the Demiurge does a kind of action. */
export const howTheDemiurgeDoesAKind = (kind: KindOfAction): HowTheDemiurgeDoesIt => table()[kind.id] ?? "asks";
/** How the Demiurge does a signal. A signal that is in no kind asks. */
export function howTheDemiurgeDoes(type: string): HowTheDemiurgeDoesIt {
  const kind = kindOfASignal(type);
  return kind ? howTheDemiurgeDoesAKind(kind) : "asks";
}

export function setHowTheDemiurgeDoes(kind: KindOfAction, how: HowTheDemiurgeDoesIt): Record<string, HowTheDemiurgeDoesIt> {
  const next = { ...table() };
  if (how === "asks") delete next[kind.id]; else next[kind.id] = how;
  put("setting", "what_the_demiurge_does", { value: next });
  announceChange("setting", "what_the_demiurge_does");
  return next;
}

export const HOW_IN_WORDS: Record<HowTheDemiurgeDoesIt, string> = { at_once: "does it at once, with no question", asks: "asks you first", blocked: "does not do it" };

/** The table for the cockpit: each kind, its signals and how the Demiurge does it. */
export const whatTheDemiurgeDoes = (): (KindOfAction & { how: HowTheDemiurgeDoesIt })[] => KINDS_OF_ACTION.map((kind) => ({ ...kind, how: howTheDemiurgeDoesAKind(kind) }));

/** What the model of the Demiurge is told about the table. Empty when each kind asks. Text for a model. */
export function aboutWhatTheDemiurgeDoes(): string[] {
  const of = (how: HowTheDemiurgeDoesIt) => KINDS_OF_ACTION.filter((kind) => howTheDemiurgeDoesAKind(kind) === how).map((kind) => `${kind.name} (${kind.signals.join(", ")})`);
  const atOnce = of("at_once"), blocked = of("blocked");
  return [
    ...(blocked.length ? [`Signals that the user blocked for you: ${blocked.join("; ")}. Do not propose them. If the user asks for one, say that this kind of action is blocked for you, and that the user can change it in the settings of the Demiurge`] : []),
    ...(atOnce.length ? [`Signals that are applied at once, with no confirmation of the user, when the user speaks in the cockpit: ${atOnce.join("; ")}. For these, say in the reply what you do ("I start ..."), not what you propose`] : []),
  ];
}
