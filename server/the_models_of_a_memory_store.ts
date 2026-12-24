// The models of an associative memory store. The engine of those stores needs three kinds of work from models:
// vectors for its lines (embeddings), a small decision with each message (which lines of the store relate to it), and
// the writing of a consolidation pass (facts and pages from the lines that wait). The engine has no model server of its
// own: each call comes here, and goes to a model endpoint that the user configured, with its key and in its line of
// requests. Which endpoint does which work is in the settings of the store. A new store gets the endpoint that the
// Demiurge itself uses.
import { publish } from "./live.ts";
import { chat, embeddingsFrom, firstTokenFrom, modelsAtTheServerOf, requestsInLine, type ChatOptions } from "./agent/providers.ts";
import { announceChange, memoryStores, models } from "./registry.ts";
import { get } from "./store.ts";
import { associativeMemoryIsAvailable, theEngineAsksModelsWith } from "./the_service_for_associative_memory.ts";
import type { ModelConfig } from "./types.ts";

/** The endpoint that the Demiurge itself uses: the one for a store that names none, or names one that is gone. */
const endpointOfTheDemiurge = (): ModelConfig | undefined => models.get(get<{ id: string }>("setting", "signal_model")?.id || "local") ?? models.all()[0];
/**
 * The endpoint that a setting of a store names. The setting is the id of an endpoint. A store from before 2026-12-10
 * has the name of a model there: then it is the endpoint that has that model.
 */
function endpointFor(named: unknown): ModelConfig {
  const wanted = String(named ?? "").trim();
  const found = (wanted && (models.get(wanted) ?? models.all().find((one) => one.model === wanted))) || endpointOfTheDemiurge();
  if (!found) throw new Error("There is no model endpoint. Add one in the Demiurge settings.");
  return found;
}
/** An endpoint whose server can have an embeddings model: not one in the Anthropic format. */
function endpointForEmbeddings(named: unknown): ModelConfig {
  const wanted = String(named ?? "").trim();
  const usable = (one: ModelConfig | undefined): one is ModelConfig => !!one && one.provider !== "anthropic";
  const found = [wanted ? models.get(wanted) : undefined, endpointOfTheDemiurge(), ...models.all()].find(usable);
  if (!found) throw new Error("An associative memory store needs an embeddings model, and no model endpoint in the OpenAI format is configured. Add one in the Demiurge settings.");
  return found;
}

const nameOf = (storeId: unknown): string => memoryStores.get(String(storeId ?? ""))?.name ?? "a memory store";
/** What the last call of each kind of work to each endpoint gave: "" when it answered, or why it did not. */
const lastFailure = new Map<string, string>();
async function noted<T>(work: string, endpoint: ModelConfig, call: () => Promise<T>): Promise<T> {
  try { const answer = await call(); lastFailure.set(`${work} ${endpoint.id}`, ""); return answer; }
  catch (error) { lastFailure.set(`${work} ${endpoint.id}`, String((error as Error).message).slice(0, 200)); throw error; }
}

/** The endpoints that each store asked since the Demiurge started. The map draws a line from the store to each. */
const asked = new Map<string, Set<string>>();
export const endpointsThatAStoreAsked = (storeId: string): string[] => [...(asked.get(storeId) ?? [])];
/** The part of the Demiurge that a call of this store is, for the map. */
function partOf(storeId: unknown, endpoint: ModelConfig): string {
  const id = String(storeId ?? "");
  if (!asked.get(id)?.has(endpoint.id)) { asked.set(id, new Set([...(asked.get(id) ?? []), endpoint.id])); if (memoryStores.get(id)) announceChange("memory_store", id); }
  return `store:${id}`;
}

/**
 * The text for a consolidation pass. The limit that the engine gives is for the text. A model that reasons first can use
 * all of it before it writes a word, so an answer that was cut off is asked for one more time with more room. No text
 * at all is an error: the engine then reads the same lines again in the next pass, and nothing is lost.
 */
export async function textFrom(endpoint: ModelConfig, system: string, prompt: string, limit: number, options: ChatOptions): Promise<string> {
  const messages = [...(system ? [{ role: "system" as const, content: system }] : []), { role: "user" as const, content: prompt }];
  let answer = await chat(endpoint, messages, [], { ...options, max_tokens: limit, little_reasoning: true });
  if (answer.finish === "length") answer = await chat(endpoint, messages, [], { ...options, max_tokens: Math.max(8000, limit * 4), little_reasoning: true });
  const text = String(answer.message.content ?? "");
  if (!text.trim() && answer.finish === "length") throw new Error(`The model endpoint "${endpoint.id}" used all of its tokens for reasoning and wrote no text.`);
  return text;
}

theEngineAsksModelsWith(async (kind, about) => {
  const who = `the memory store "${nameOf(about.store)}"`;
  if (kind === "embed") {
    const endpoint = endpointForEmbeddings(about.endpoint);
    const name = String(about.model || "") || (await embeddingsModelAt(endpoint));
    if (!name) throw new Error(`The server of the model endpoint "${endpoint.id}" has no embeddings model. Select a different endpoint in the settings of the store.`);
    publish("traffic", { kind: "model", model: endpoint.id, part: partOf(about.store, endpoint) });
    return noted("embed", endpoint, () => embeddingsFrom(endpoint, name, (about.input as unknown[]).map(String)));
  }
  if (kind === "choose") {
    const endpoint = endpointFor(about.endpoint);
    return noted("decider", endpoint, () => firstTokenFrom(endpoint, String(about.prompt ?? ""), Number(about.top_logprobs) || 10, { who: `${who}, to select lines`, part: partOf(about.store, endpoint) }));
  }
  if (kind === "write") {
    const endpoint = endpointFor(about.endpoint);
    return noted("sleep", endpoint, () => textFrom(endpoint, String(about.system ?? ""), String(about.prompt ?? ""), Math.max(256, Number(about.max_tokens) || 1024),
      { temperature: Number(about.temperature) || 0, who: `${who}, consolidation`, part: partOf(about.store, endpoint) }));
  }
  if (kind === "health") return healthOfTheModels(String(about.store ?? ""));
  throw new Error(`the Demiurge does not know the kind of model call "${kind}"`);
});

/** The first model at the server of an endpoint whose name says that it makes embeddings. */
async function embeddingsModelAt(endpoint: ModelConfig): Promise<string> {
  return (await modelsAtTheServerOf(endpoint)).find((name) => /embed/i.test(name)) ?? "";
}

/**
 * The models of a new store: the endpoint of the Demiurge for the decisions and for consolidation, and the first
 * endpoint whose server has an embeddings model. `given` are values that are set already.
 */
export async function modelsForANewStore(given: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const own = endpointOfTheDemiurge();
  if (!own) throw new Error("There is no model endpoint. Add one in the Demiurge settings. An associative memory store uses it.");
  if (given.embed_model) return { decider_model: own.id, sleep_model: own.id, embed_endpoint: endpointForEmbeddings(given.embed_endpoint).id };
  const candidates = [own, ...models.all().filter((one) => one.id !== own.id)].filter((one) => one.provider !== "anthropic");
  for (const endpoint of candidates) {
    const name = await embeddingsModelAt(endpoint);
    if (name) return { decider_model: own.id, sleep_model: own.id, embed_endpoint: endpoint.id, embed_model: name };
  }
  throw new Error(`An associative memory store needs an embeddings model, and none of your model endpoints has one${candidates.length ? ` (looked at: ${candidates.map((one) => one.id).join(", ")})` : ""}. Add a model endpoint in the OpenAI format whose server has an embeddings model, for example nomic-embed-text. Then try again.`);
}

// A persistent agent gets a store of its own with no word from the user. That must not fail, so it happens only when
// the Demiurge found an embeddings model. It looks when a spawn is planned, and keeps the answer for one minute.
let known: { at: number; why_not: string } | null = null;
let looking: Promise<void> | null = null;
function lookForAnEmbeddingsModel(): Promise<void> {
  looking ??= modelsForANewStore().then(() => { known = { at: Date.now(), why_not: "" }; }, (error) => { known = { at: Date.now(), why_not: String((error as Error).message) }; }).finally(() => { looking = null; });
  return looking;
}
/** Whether a new agent can get an associative store of its own now, and if not, why, in words for the user. */
export async function canANewAgentHaveAStoreOfItsOwn(): Promise<{ available: boolean; why_not: string }> {
  const engine = associativeMemoryIsAvailable();
  if (!engine.available) return engine;
  if (!known || Date.now() - known.at > 60_000) await lookForAnEmbeddingsModel();
  return { available: !known!.why_not, why_not: known!.why_not };
}
/** The same from what the Demiurge found the last time, for a text that cannot wait. Not known is "no". */
export const aNewAgentCanHaveAStoreOfItsOwn = (): boolean => associativeMemoryIsAvailable().available && !!known && !known.why_not;

/** The endpoints for a list to select from in the settings of a store. */
export function endpointsToSelect(forEmbeddings: boolean): { value: string; label: string; description: string }[] {
  return models.all().filter((one) => !forEmbeddings || one.provider !== "anthropic").map((one) => ({ value: one.id, label: `${one.id} (${one.model})`, description: "" }));
}

/** The settings of a store that name its models, as the engine has them. */
async function settingsOf(storeId: string): Promise<Record<string, string>> {
  const { askTheMemoryService } = await import("./the_service_for_associative_memory.ts");
  const { fields } = await askTheMemoryService<{ fields: { key: string; default: unknown }[] }>("settings", { store: storeId });
  return Object.fromEntries(fields.map((field) => [field.key, String(field.default ?? "")]));
}
/** The three models of a store for the strip at the top of its view: the endpoint, if its last call was answered, and if it serves a request now. */
async function healthOfTheModels(storeId: string): Promise<Record<string, unknown>[]> {
  const settings = await settingsOf(storeId);
  const line = requestsInLine();
  return (["embed", "decider", "sleep"] as const).map((role) => {
    const endpoint = role === "embed" ? endpointForEmbeddings(settings.embed_endpoint) : endpointFor(settings[`${role}_model`]);
    const failure = lastFailure.get(`${role} ${endpoint.id}`) ?? "";
    return { role, model: role === "embed" ? settings.embed_model || "(the first embeddings model)" : `${endpoint.id} (${endpoint.model})`, server: endpoint.id, up: !failure, ...(failure ? { error: failure } : {}),
      busy: role !== "embed" && line.some((one) => one.model === endpoint.id && one.served_since) };
  });
}
