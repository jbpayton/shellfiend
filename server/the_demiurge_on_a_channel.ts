// The Demiurge on a channel. The user can talk to the Demiurge where the user already talks: on a channel in the
// cockpit, and thus from Telegram when the channel is connected to it. What a person posts on such a channel goes to
// the Demiurge as a sentence in the dock does. The Demiurge posts its reply and what it proposes, and "yes" on the
// channel confirms the proposals. One thing is different from the dock: a change that widens access is never applied
// from a channel, because the people in a chat room are not checked as the person at the cockpit is.
//
// A question that an agent asks the user comes to the channel too, so that the user can answer it from the phone:
// "answer <agent>: <the answer>". It goes to each channel where the Demiurge listens and the agent is. If the agent
// is on no such channel, it goes to the channels where the Demiurge listens and that are connected to Telegram.
import { applyInOrderAndCheck } from "./the_demiurge_checks_what_it_did.ts";
import { onAPostForTheDemiurge, post } from "./channels_for_agents_people_and_gateways.ts";
import { appliedFromATurn, applySignal, compileSignal, type Proposal } from "./signals.ts";
import { emit, onEvent } from "./store.ts";
import { cells, channels } from "./registry.ts";
import { answerQuestion, questions } from "./a_workcell_asks_for_the_user.ts";
import type { Channel, ChannelPost } from "./types.ts";

const THE_DEMIURGE: ChannelPost["from"] = { kind: "demiurge", id: "demiurge", name: "The Demiurge" };
const YES = /^(yes|y|ok|okay|apply|apply it|do it|confirm|go|go ahead)[.! ]*$/i, NO = /^(no|n|cancel|dismiss|stop|do not|don't)[.! ]*$/i;

/** What the Demiurge proposed on a channel and the user did not answer yet. A new sentence replaces it. */
const proposed = new Map<string, { turn: string; proposals: Proposal[] }>();
/** One sentence at a time for each channel, in the sequence in which they came. */
const lines = new Map<string, Promise<void>>();

/** "answer <agent>: <text>" answers the open question of that agent immediately, with no proposal. */
const ANSWER = /^answer\s+(?:to\s+)?@?([\w.-]+)\s*[:,]?\s+([\s\S]+)$/i;
function answerToAQuestion(said: string): string | null {
  const match = ANSWER.exec(said);
  if (!match) return null;
  const cell = cells.all().find((one) => one.name.toLowerCase() === match[1].toLowerCase());
  const question = cell ? questions.openOf(cell.id) : null;
  if (!cell || !question) return null;
  answerQuestion(question.id, match[2]);
  return `Done: ${cell.name} has your answer.`;
}

export async function answerOnAChannel(channel: Channel, text: string): Promise<string> {
  const said = text.trim(), waits = proposed.get(channel.id);
  const answered = answerToAQuestion(said);
  if (answered) return answered;
  if (waits && NO.test(said)) { proposed.delete(channel.id); return "Nothing is changed."; }
  if (waits && YES.test(said)) {
    proposed.delete(channel.id);
    const out: string[] = [], did: string[] = [];
    const notDone: string[] = [];
    for (const proposal of waits.proposals) {
      if (proposal.loosens) { out.push(`Not done, because it widens access: ${proposal.says}. Confirm it in the cockpit.`); continue; }
      // One step at a time, in the order of the proposal, and the program looks after each one if the change is there.
      const [result] = (await applyInOrderAndCheck([proposal.signal], `the channel #${channel.name}`)).results;
      if (result.ok) { did.push(result.did!); out.push(`Done: ${result.did}`); }
      else { notDone.push(`${result.did ?? proposal.says}: ${result.error}`); out.push(`Not done: ${result.did ?? proposal.says}. ${String(result.error).slice(0, 300)}`); }
    }
    appliedFromATurn(waits.turn, did, notDone);
    return out.join("\n");
  }
  proposed.delete(channel.id);
  const answer = await compileSignal(said.slice(0, 2000));
  const good = answer.proposals.filter((proposal) => !proposal.error), bad = answer.proposals.filter((proposal) => proposal.error);
  const out = [answer.reply];
  if (good.length) {
    out.push("I propose:", ...good.map((proposal, n) => `${n + 1}. ${proposal.says}${proposal.loosens ? " (widens access)" : ""}`));
    const here = good.filter((proposal) => !proposal.loosens);
    out.push(here.length === 0 ? "This widens access, so you confirm it in the cockpit, not here." : `Answer "yes" to apply ${good.length === 1 ? "it" : here.length === good.length ? "them" : "what does not widen access. Confirm the rest in the cockpit"}, or "no".`);
    if (here.length) proposed.set(channel.id, { turn: answer.turn, proposals: good });
  }
  for (const proposal of bad) out.push(`I cannot do this: ${proposal.error}`);
  return out.filter(Boolean).join("\n");
}

export function startTheDemiurgeOnChannels(): void {
  onEvent((event) => {
    if (event.type !== "question.asked" || !event.cell_id) return;
    const cell = cells.get(event.cell_id), listens = channels.all().filter((channel) => channel.demiurge);
    if (!cell || !listens.length) return;
    const withTheAgent = listens.filter((channel) => channel.cells.includes(cell.id));
    for (const channel of withTheAgent.length ? withTheAgent : listens.filter((one) => one.gateways.length)) {
      try { post(channel.id, THE_DEMIURGE, `${cell.name} asks you: ${String(event.details.question ?? "").slice(0, 2000)}\nTo answer, write: answer ${cell.name}: and then your answer.`, undefined, true); } catch { /* the channel is gone */ }
    }
  });
  onAPostForTheDemiurge((channel, made) => {
    const next = (lines.get(channel.id) ?? Promise.resolve()).then(async () => {
      let reply: string;
      try { reply = await answerOnAChannel(channel, made.text); }
      catch (error) {
        reply = `I could not answer: ${String((error as Error).message || error).slice(0, 300)}`;
        emit("channel.demiurge_failed", `The Demiurge could not answer on #${channel.name}: ${reply.slice(0, 200)}`, {}, { channel: channel.id });
      }
      try { post(channel.id, THE_DEMIURGE, reply || "I have no answer."); } catch { /* the channel is gone */ }
    });
    lines.set(channel.id, next);
  });
}
