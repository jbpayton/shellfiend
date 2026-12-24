// One chat-with-tools call, whatever the provider. The agent loop and the clearance reviewer both use this.
// Two wire formats are spoken: OpenAI chat completions and Anthropic messages. Any endpoint that speaks one of
// them works, so what differs between endpoints (the path, the header for the key, a parameter name) is handled here.
import { Agent, fetch } from "undici";
import { credentials } from "../registry.ts";
import { publish } from "../live.ts";
import type { ModelConfig } from "../types.ts";

// A command that the model wrote and that is not valid JSON stays in the conversation, but an endpoint refuses a
// conversation that has one. So it goes back as valid JSON that holds the text that the model wrote.
function readable(call: ToolCall): string {
  try { if (typeof call.raw === "string") { JSON.parse(call.raw); return call.raw; } } catch { /* not valid JSON */ }
  return JSON.stringify(call.arguments ?? {});
}

export interface ToolCall { id: string; name: string; arguments: Record<string, unknown>; raw: string }
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Pictures that go with a user message, for a model that takes pictures: the type (image/png) and the bytes in base64. */
  pictures?: { type: string; base64: string }[];
  /** The path of the picture in this message, when it stays in the conversation of an agent until the agent lets it go. */
  picture_that_stays?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /**
   * The content blocks of an assistant message exactly as an Anthropic-format endpoint gave them. Reasoning blocks
   * are signed, so they go back unchanged or not at all.
   */
  blocks?: any[];
  /** The address of the endpoint that gave the blocks. No other endpoint gets them. */
  blocks_from?: string;
}
export interface ToolDefinition { name: string; description: string; parameters: Record<string, unknown> }
/** `finish` is "stop", "length" (cut off at the token limit), "tool_calls", "refusal", or what the endpoint said. */
export interface ChatResult {
  message: ChatMessage; prompt_tokens: number; completion_tokens: number; finish: string;
  /** How many characters of reasoning the endpoint gave apart from the message, when it says so. */
  reasoning_chars?: number;
  /** The reasoning itself, only for a reply that was cut off at the token limit: the agent gets the end of it back, so that the work in it is not lost. */
  reasoning_of_a_reply_cut_off?: string;
  /** The part of prompt_tokens that the endpoint took from its cache, when it says so. */
  cached_prompt_tokens?: number;
}
export interface ChatOptions {
  max_tokens?: number; temperature?: number; signal?: AbortSignal;
  /** Called when the endpoint starts to serve the request, with the time that the request waited in the line. */
  on_waited?: (milliseconds: number) => void;
  /** Who the request is for. The cockpit shows it in the line of requests. */
  who?: string;
  /** The workcell of the agent that the request is for, when it is for an agent. */
  cell_id?: string;
  /** The user waits for this request, so it goes before the requests of agents. */
  first?: boolean;
  /**
   * The part of the Demiurge that asks, when the request is not a turn of an agent: "demiurge", "notes", "check",
   * "pictures", "deciding_agent:<id>" or "store:<id>". The map shows the request on the line of that part.
   */
  part?: string;
  /**
   * The answer is short and needs no reasoning first (where a thing is in a picture, yes or no). The settings of the
   * endpoint for reasoning are left out of this one request. An endpoint that refuses that is asked as it is set.
   */
  without_reasoning?: boolean;
  /**
   * The answer needs little reasoning (facts from a text, a line for each line). An endpoint on which the user set
   * something for reasoning is asked as it is set. An endpoint that refuses the field is asked without it.
   */
  little_reasoning?: boolean;
}

export async function chat(model: ModelConfig, messages: ChatMessage[], tools: ToolDefinition[], options: ChatOptions = {}): Promise<ChatResult> {
  return inLine(model, options, () => (model.provider === "anthropic" ? chatAnthropic(model, messages, tools, options) : chatOpenAI(model, messages, tools, options)));
}

// ---- the line of requests ---------------------------------------------------------------------------------------------------
// An endpoint on this computer answers one request at a time, so the requests for it wait in a line here, where the
// cockpit can show them and where a request that the user waits for can go to the front.

/** One request to a model endpoint: the one that the endpoint serves now (`served_since` is set), or one that waits. */
export interface RequestInLine { id: number; who: string; cell_id?: string; model: string; since: string; served_since: string | null; first: boolean }
type Waiting = RequestInLine & { go: (() => void) | null };
const line: Waiting[] = [];
let lastRequest = 0;
const lineListeners = new Set<(line: RequestInLine[]) => void>();
export const requestsInLine = (): RequestInLine[] => line.map(({ go: _go, ...request }) => request);
export function onLineOfRequests(listener: (line: RequestInLine[]) => void): () => void { lineListeners.add(listener); return () => lineListeners.delete(listener); }
const lineChanged = (): void => { const now = requestsInLine(); for (const listener of lineListeners) { try { listener(now); } catch { /* keep going */ } } };

// What an endpoint says about itself: the context of one request and how many requests it serves at the same time.
// llama-server says both at /props. An endpoint that does not say is asked again after ten minutes.
const saidByTheEndpoint = new Map<string, { at: number; context_tokens?: number; slots?: number }>();
const ASK_AGAIN_AFTER_MS = 60_000, ASK_AGAIN_AFTER_NO_ANSWER_MS = 600_000;
/** The context that is used when the user gave none and the endpoint does not say: small, so that it holds for most models. */
export const CONTEXT_WHEN_NOTHING_IS_KNOWN = 32_768;

/**
 * The model settings as the endpoint is now. A context that the user gave stays. With no number from the user, the
 * context is what the endpoint says, so that a larger context at the endpoint is used with no change in Shellfiend.
 */
export async function asTheEndpointIs(model: ModelConfig): Promise<ModelConfig> {
  // A model with a context from the user is not asked: the user knows the endpoint.
  if (model.context_tokens > 0) return model;
  let said = saidByTheEndpoint.get(model.id);
  if (!said || Date.now() - said.at > (said.context_tokens ? ASK_AGAIN_AFTER_MS : ASK_AGAIN_AFTER_NO_ANSWER_MS)) {
    said = { at: Date.now() };
    if (model.provider === "openai_compatible") {
      try {
        const response = await fetch(`${new URL(model.base_url).origin}/props?model=${encodeURIComponent(model.model)}`, { headers: headersFor(model), signal: AbortSignal.timeout(4000) });
        const props = response.ok ? await response.json() as any : null;
        const context = Number(props?.default_generation_settings?.n_ctx), slots = Number(props?.total_slots);
        if (Number.isFinite(context) && context > 0) said.context_tokens = Math.floor(context);
        if (Number.isFinite(slots) && slots > 0) said.slots = Math.floor(slots);
      } catch { /* the endpoint does not say */ }
    }
    // What was known stays known while the endpoint is busy or down for a moment.
    const before = saidByTheEndpoint.get(model.id);
    saidByTheEndpoint.set(model.id, said.context_tokens ? said : { ...before, at: said.at });
    said = saidByTheEndpoint.get(model.id)!;
  }
  return model.context_tokens > 0 ? model : { ...model, context_tokens: said.context_tokens ?? CONTEXT_WHEN_NOTHING_IS_KNOWN };
}
/** What the endpoint said about the context of this model, if it said it. For the cockpit. */
export const contextSaidByTheEndpoint = (modelId: string): number | undefined => saidByTheEndpoint.get(modelId)?.context_tokens;

/** How many requests the endpoint gets at the same time. 0 is no limit. An endpoint on this computer gets one unless the user said otherwise. */
export function requestsAtATime(model: ModelConfig): number {
  if (typeof model.requests_at_a_time === "number" && model.requests_at_a_time >= 0) return Math.floor(model.requests_at_a_time);
  const said = saidByTheEndpoint.get(model.id)?.slots;
  if (said) return said;
  let host = ""; try { host = new URL(model.base_url).hostname; } catch { /* not an address */ }
  return host === "localhost" || host === "::1" || host === "[::1]" || /^127\./.test(host) ? 1 : 0;
}
function serveTheNext(model: ModelConfig): void {
  const limit = requestsAtATime(model);
  for (;;) {
    const waiting = line.filter((one) => one.model === model.id && !one.served_since && one.go);
    if (!waiting.length || (limit > 0 && line.filter((one) => one.model === model.id && one.served_since).length >= limit)) return;
    const next = waiting.find((one) => one.first) ?? waiting[0];
    next.served_since = new Date().toISOString();
    const go = next.go!; next.go = null; go();
  }
}
async function inLine<T>(model: ModelConfig, options: ChatOptions, run: () => Promise<T>): Promise<T> {
  const one: Waiting = { id: ++lastRequest, who: options.who || "a request", cell_id: options.cell_id, model: model.id, since: new Date().toISOString(), served_since: null, first: !!options.first, go: null };
  line.push(one);
  try {
    await new Promise<void>((resolve, reject) => {
      one.go = resolve;
      options.signal?.addEventListener("abort", () => reject(new Error("the request was stopped while it waited in the line")), { once: true });
      serveTheNext(model);
      lineChanged();
    });
    lineChanged();
    try { options.on_waited?.(Date.now() - Date.parse(one.since)); } catch { /* the count of the caller is its own matter */ }
    if (options.part) publish("traffic", { kind: "model", model: model.id, part: options.part }, options.cell_id);
    return await run();
  } finally {
    line.splice(line.indexOf(one), 1);
    serveTheNext(model);
    lineChanged();
  }
}

/** A request that the endpoint answered with an error status, or did not answer. `status` is 0 when there was no answer. */
export class ModelCallError extends Error {
  status: number;
  body: string;
  constructor(message: string, status: number, body: string) { super(message); this.status = status; this.body = body; }
}

function keyFor(model: ModelConfig): string {
  if (!model.key_credential) return "";
  const credential = credentials.get(model.key_credential);
  if (!credential) throw new Error(`The model endpoint "${model.id}" names the credential "${model.key_credential}". That credential is not stored.`);
  return credential.secret;
}

/**
 * The full address for a request. The address of an endpoint can be given with or without the last parts of the
 * path: "https://api.openai.com", ".../v1" and ".../v1/chat/completions" all work, and the same for "/v1/messages".
 */
export function addressOf(model: ModelConfig): string {
  const anthropic = model.provider === "anthropic";
  const last = anthropic ? "/messages" : "/chat/completions";
  let url: URL;
  try { url = new URL(model.base_url); } catch { throw new Error(`The address of the model endpoint "${model.id}" is not a URL: ${model.base_url}`); }
  let path = url.pathname.replace(/\/+$/, "");
  if (!path.endsWith(last)) {
    // The Anthropic format has its version in the path at all times. An OpenAI-compatible address with a path has it already.
    if (anthropic) path += /\/v\d+$/.test(path) ? last : `/v1${last}`;
    else path += path === "" ? `/v1${last}` : last;
  }
  url.pathname = path;
  return url.toString();
}

/**
 * The headers of a request. The key goes where the format puts it, unless an extra header of the endpoint has
 * "{key}" in its value: then the key goes there only (for example "api-key" on Azure, or a Bearer header on a
 * gateway that speaks the Anthropic format).
 */
function headersFor(model: ModelConfig): Record<string, string> {
  const key = keyFor(model);
  const extra = model.extra_headers ?? {};
  const keyIsPlaced = Object.values(extra).some((value) => String(value).includes("{key}"));
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (model.provider === "anthropic") headers["anthropic-version"] = "2023-06-01";
  if (key && !keyIsPlaced) {
    if (model.provider === "anthropic") headers["x-api-key"] = key; else headers.authorization = `Bearer ${key}`;
  }
  for (const [name, value] of Object.entries(extra)) headers[name.toLowerCase()] = String(value).replaceAll("{key}", key);
  return headers;
}

// A long reply of a slow model can take more than the five minutes that fetch waits for by default. The request is
// then sent again and the time is lost. Half an hour is the most that one reply waits.
const patient = new Agent({ headersTimeout: 30 * 60_000, bodyTimeout: 30 * 60_000 });

async function post(model: ModelConfig, body: unknown, signal?: AbortSignal): Promise<any> {
  const url = addressOf(model), headers = headersFor(model);
  let last = new ModelCallError(`The model endpoint "${model.id}" gave no answer.`, 0, "");
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1500 * attempt));
    let response: Response;
    try {
      response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal, dispatcher: patient }) as unknown as Response;
    } catch (error) {
      if (signal?.aborted) throw error;
      const cause = (error as any)?.cause?.message || (error as Error).message || String(error);
      last = new ModelCallError(`The Demiurge cannot connect to the model endpoint "${model.id}" at ${url}: ${cause}`, 0, "");
      continue;
    }
    const text = await response.text();
    if (response.ok) {
      try { return JSON.parse(text); } catch { throw new ModelCallError(`The model endpoint "${model.id}" gave an answer that is not JSON: ${text.slice(0, 300)}`, response.status, text); }
    }
    last = new ModelCallError(`The model endpoint "${model.id}" refused the request with status ${response.status}: ${text.slice(0, 500)}`, response.status, text);
    // A reply of the model that the endpoint cannot read is not a fault of the endpoint: the loop of the agent decides.
    // An endpoint that does not take pictures says so with each try (llama-server with the status 500).
    if ((response.status < 500 && response.status !== 429) || /parse tool call|tool call arguments|output that does not match the expected|(image|vision|multimodal)[^.]{0,40}not supported|mmproj/i.test(text)) break;
  }
  throw last;
}

function parseArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" ? parsed : { value: parsed };
  } catch {
    return { __unparsed: raw };
  }
}

// ---- OpenAI chat completions -----------------------------------------------------------------------------------------

const hostOf = (url: string): string => { try { return new URL(url).hostname; } catch { return ""; } };
const cachedOf = (tokens: unknown): { cached_prompt_tokens?: number } => (Number(tokens) > 0 ? { cached_prompt_tokens: Math.floor(Number(tokens)) } : {});

/** What an endpoint refused, learned from its answer, so that the next request does not ask for it again. */
const learned = new Map<string, { max_completion_tokens?: boolean; no_temperature?: boolean; no_cache_control?: boolean; no_prompt_cache_key?: boolean; reasons_always?: boolean; no_reasoning_effort?: boolean }>();

async function chatOpenAI(model: ModelConfig, messages: ChatMessage[], tools: ToolDefinition[], options: ChatOptions): Promise<ChatResult> {
  const about = learned.get(`${model.base_url} ${model.model}`) ?? {};
  learned.set(`${model.base_url} ${model.model}`, about);
  const build = () => {
    const body: Record<string, unknown> = {
      model: model.model,
      messages: messages.map((m) => {
        if (m.role === "assistant" && m.tool_calls?.length) {
          return { role: "assistant", content: m.content || null, tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: readable(c) } })) };
        }
        if (m.role === "tool") return { role: "tool", tool_call_id: m.tool_call_id, content: m.content };
        if (m.role === "user" && m.pictures?.length) return { role: "user", content: [{ type: "text", text: m.content }, ...m.pictures.map((one) => ({ type: "image_url", image_url: { url: `data:${one.type};base64,${one.base64}` } }))] };
        return { role: m.role, content: m.content };
      }),
    };
    // Newer OpenAI models take the limit as max_completion_tokens and refuse max_tokens. Most other endpoints know max_tokens only.
    if (!("max_tokens" in model.extra_body) && !("max_completion_tokens" in model.extra_body)) body[about.max_completion_tokens ? "max_completion_tokens" : "max_tokens"] = options.max_tokens ?? 4096;
    if (options.temperature !== undefined && !about.no_temperature) body.temperature = options.temperature;
    // The cache of the prompt. Most services in this format (OpenAI, DeepSeek, Gemini, a llama-server) keep the start of
    // a conversation with no field. A Claude model behind a gateway keeps it only when it is asked to. OpenAI and
    // OpenRouter send the requests of one conversation to the same cache when they get a key for it.
    if (/claude|anthropic/i.test(model.model) && !about.no_cache_control) body.cache_control = { type: "ephemeral" };
    if (options.cell_id && /(^|\.)(openai\.com|openrouter\.ai)$/.test(hostOf(model.base_url)) && !about.no_prompt_cache_key) body.prompt_cache_key = options.cell_id;
    if (options.little_reasoning && !about.no_reasoning_effort && !["reasoning", "thinking", "chat_template_kwargs"].some((field) => field in model.extra_body)) body.reasoning_effort = "low";
    Object.assign(body, model.extra_body);
    if (options.without_reasoning && !about.reasons_always) {
      for (const field of ["reasoning_effort", "reasoning", "thinking"]) delete body[field];
      body.chat_template_kwargs = { ...(body.chat_template_kwargs as object | undefined), enable_thinking: false };
    }
    if (tools.length) body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    return body;
  };
  let data: any;
  for (let changes = 0; ; changes++) {
    const body = build();
    try { data = await post(model, body, options.signal); break; } catch (error) {
      if (!(error instanceof ModelCallError) || error.status !== 400 || changes >= 2) throw error;
      if ("max_tokens" in body && !("max_tokens" in model.extra_body) && /max_completion_tokens/.test(error.body)) about.max_completion_tokens = true;
      else if ("temperature" in body && !("temperature" in model.extra_body) && /temperature/i.test(error.body)) about.no_temperature = true;
      else if ("prompt_cache_key" in body && !("prompt_cache_key" in model.extra_body) && /prompt_cache_key/.test(error.body)) about.no_prompt_cache_key = true;
      else if ("cache_control" in body && !("cache_control" in model.extra_body) && /cache_control/.test(error.body)) about.no_cache_control = true;
      else if ("reasoning_effort" in body && !("reasoning_effort" in model.extra_body) && /reasoning/i.test(error.body)) about.no_reasoning_effort = true;
      else if (options.without_reasoning && !about.reasons_always) about.reasons_always = true;
      else throw error;
    }
  }
  const choice = data.choices?.[0];
  if (!choice?.message) throw new Error(`The model endpoint "${model.id}" gave an answer with no message in it: ${JSON.stringify(data).slice(0, 300)}`);
  const calls: ToolCall[] = (choice.message.tool_calls ?? []).map((c: any, i: number) => {
    const raw = typeof c.function?.arguments === "string" ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {});
    return { id: c.id || `call_${Date.now()}_${i}`, name: c.function?.name ?? "", arguments: parseArguments(raw), raw };
  });
  // Some endpoints give the content as a list of parts.
  const content = Array.isArray(choice.message.content)
    ? choice.message.content.map((part: any) => (typeof part === "string" ? part : part?.text ?? "")).join("")
    : choice.message.content ?? "";
  const refused = typeof choice.message.refusal === "string" && choice.message.refusal ? choice.message.refusal : "";
  const finish = refused || choice.finish_reason === "content_filter" ? "refusal" : choice.finish_reason ?? "";
  return {
    message: { role: "assistant", content: content || refused, ...(calls.length ? { tool_calls: calls } : {}) },
    prompt_tokens: data.usage?.prompt_tokens ?? 0, completion_tokens: data.usage?.completion_tokens ?? 0, finish,
    ...cachedOf(data.usage?.prompt_tokens_details?.cached_tokens ?? data.timings?.cache_n),
    ...(typeof choice.message.reasoning_content === "string" ? { reasoning_chars: choice.message.reasoning_content.length } : {}),
    ...(typeof choice.message.reasoning_content === "string" && finish === "length" ? { reasoning_of_a_reply_cut_off: choice.message.reasoning_content } : {}),
  };
}

// ---- Anthropic messages ----------------------------------------------------------------------------------------------

const isReasoning = (block: any) => block?.type === "thinking" || block?.type === "redacted_thinking";

/**
 * Take the reasoning blocks out of every message. A reasoning block is bound to the messages before it, so after an
 * older message is changed all of them go, not some of them.
 */
export function dropReasoningBlocks(messages: ChatMessage[]): void {
  for (const message of messages) {
    if (message.blocks) message.blocks = message.blocks.filter((block) => !isReasoning(block));
  }
}

const FINISH_OF_ANTHROPIC: Record<string, string> = { end_turn: "stop", stop_sequence: "stop", max_tokens: "length", tool_use: "tool_calls", refusal: "refusal" };

async function chatAnthropic(model: ModelConfig, messages: ChatMessage[], tools: ToolDefinition[], options: ChatOptions): Promise<ChatResult> {
  const about = learned.get(`${model.base_url} ${model.model}`) ?? {};
  learned.set(`${model.base_url} ${model.model}`, about);
  const build = () => {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const turns: { role: "user" | "assistant"; content: any[] }[] = [];
    const add = (role: "user" | "assistant", block: any) => {
      const last = turns[turns.length - 1];
      if (last && last.role === role) last.content.push(block); else turns.push({ role, content: [block] });
    };
    for (const m of messages) {
      if (m.role === "system") continue;
      if (m.role === "user") { for (const one of m.pictures ?? []) add("user", { type: "image", source: { type: "base64", media_type: one.type, data: one.base64 } }); add("user", { type: "text", text: m.content || " " }); }
      // All results of one assistant turn go in one user turn, before any text: consecutive user blocks are joined above.
      else if (m.role === "tool") add("user", { type: "tool_result", tool_use_id: m.tool_call_id, content: m.content });
      else if (m.blocks?.length && m.blocks_from === model.base_url) for (const block of m.blocks) add("assistant", block);
      else {
        if (m.content) add("assistant", { type: "text", text: m.content });
        for (const call of m.tool_calls ?? []) add("assistant", { type: "tool_use", id: call.id, name: call.name, input: call.arguments });
      }
    }
    // The conversation of an agent grows at its end and its start stays the same. With this field the endpoint keeps
    // what it read up to the last block, and the next request pays a small part of the price for that start.
    const body: Record<string, unknown> = { model: model.model, max_tokens: options.max_tokens ?? 4096, messages: turns, ...(about.no_cache_control ? {} : { cache_control: { type: "ephemeral" } }), ...model.extra_body };
    if (system) body.system = system;
    if (tools.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    return body;
  };
  let data: any;
  try { data = await post(model, build(), options.signal); } catch (error) {
    // A reasoning block that the endpoint does not accept (an older message was changed, or the block is from another
    // model) is a 400 that names the signature. The request goes one more time without the reasoning blocks.
    const hasReasoning = messages.some((m) => m.blocks?.some(isReasoning));
    // An endpoint in this format that does not know the field for the cache refuses it: the request goes again without it, also the next times.
    const refusedTheCache = error instanceof ModelCallError && error.status === 400 && !about.no_cache_control && /cache_control/i.test(error.body);
    if (refusedTheCache) about.no_cache_control = true;
    else if (!(error instanceof ModelCallError) || error.status !== 400 || !hasReasoning || !/signature|thinking/i.test(error.body)) throw error;
    else dropReasoningBlocks(messages);
    data = await post(model, build(), options.signal);
  }
  const blocks: any[] = Array.isArray(data.content) ? data.content : [];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
  const calls: ToolCall[] = blocks.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, arguments: b.input ?? {}, raw: JSON.stringify(b.input ?? {}) }));
  // An answer that is reasoning only (cut off before it said anything) is not sent back: an assistant turn cannot end in a reasoning block.
  const keep = blocks.some((b) => !isReasoning(b)) && blocks.some(isReasoning);
  return {
    message: { role: "assistant", content: text, ...(calls.length ? { tool_calls: calls } : {}), ...(keep ? { blocks, blocks_from: model.base_url } : {}) },
    prompt_tokens: (data.usage?.input_tokens ?? 0) + (data.usage?.cache_read_input_tokens ?? 0) + (data.usage?.cache_creation_input_tokens ?? 0),
    completion_tokens: data.usage?.output_tokens ?? 0, finish: FINISH_OF_ANTHROPIC[data.stop_reason] ?? data.stop_reason ?? "",
    ...cachedOf(data.usage?.cache_read_input_tokens),
  };
}

/** Ask for a JSON object and get one, tolerating a model that wraps it in prose or a code fence. */
export async function chatJson(model: ModelConfig, messages: ChatMessage[], options: ChatOptions = {}): Promise<Record<string, unknown>> {
  const asked = { max_tokens: 1200, temperature: 0, ...options };
  let result = await chat(model, messages, [], asked);
  // A model that reasons first can use the full limit before it writes the object. Then it gets one more try with more room.
  if (result.finish === "length" && !result.message.content.includes("}")) result = await chat(model, messages, [], { ...asked, max_tokens: Math.max(8000, asked.max_tokens * 4) });
  const read = (text: string): Record<string, unknown> | string => {
    const start = text.indexOf("{"), end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return "it has no JSON object";
    try { return JSON.parse(text.slice(start, end + 1)); } catch (error) { return String((error as Error).message); }
  };
  let text = result.message.content, object = read(text);
  // A small model at times writes an object with a fault in it (a quote that is not escaped, a comma that is missing).
  // A large model at times answers in plain words with no object at all. The same request gives the same answer, so
  // it is shown its answer and the fault, and asked one more time.
  if (typeof object === "string" && result.finish !== "refusal" && text.trim()) {
    result = await chat(model, [...messages, { role: "assistant", content: text }, { role: "user", content: `Your answer is not valid JSON (${object}), so nothing could be read from it. Give the same answer again as one valid JSON object and nothing else. In a string, write a quote as \\" and a new line as \\n.` }], [], { ...asked, max_tokens: Math.max(8000, asked.max_tokens * 4) });
    text = result.message.content; object = read(text);
  }
  if (typeof object === "string") {
    if (result.finish === "refusal") throw new Error(`The model "${model.id}" refused the request${text ? `: ${text.slice(0, 200)}` : "."}`);
    throw new Error(`The model "${model.id}" did not give a JSON object that can be read (${object}). It gave: ${text.slice(0, 200) || "(nothing)"}`);
  }
  return object;
}

// ---- two more kinds of request, for the memory stores -----------------------------------------------------------------------
// An associative memory store needs vectors for its lines, and answers of one token with the probability of each
// possible answer. Both go to an endpoint that the user configured, with its address, its key and its headers.

async function postTo(model: ModelConfig, url: string, body: unknown, signal?: AbortSignal): Promise<any> {
  let response: Response;
  try { response = await fetch(url, { method: "POST", headers: headersFor(model), body: JSON.stringify(body), signal, dispatcher: patient }) as unknown as Response; }
  catch (error) { throw new ModelCallError(`The Demiurge cannot connect to the model endpoint "${model.id}" at ${url}: ${(error as any)?.cause?.message || (error as Error).message}`, 0, ""); }
  const text = await response.text();
  if (!response.ok) throw new ModelCallError(`The model endpoint "${model.id}" refused the request with status ${response.status}: ${text.slice(0, 300)}`, response.status, text);
  try { return JSON.parse(text); } catch { throw new ModelCallError(`The model endpoint "${model.id}" gave an answer that is not JSON: ${text.slice(0, 200)}`, response.status, text); }
}
/** The address of a different service at the server of an endpoint in the OpenAI format: "/embeddings", "/models". */
export const addressAtTheServerOf = (model: ModelConfig, service: string): string => addressOf({ ...model, provider: "openai_compatible" }).replace(/\/chat\/completions$/, service);

/**
 * One vector for each text, from the embeddings model `name` at the server of this endpoint. These requests are
 * small and go to a different model than the one that writes, so they do not wait in the line of requests.
 */
export async function embeddingsFrom(model: ModelConfig, name: string, texts: string[], signal?: AbortSignal): Promise<number[][]> {
  if (model.provider === "anthropic") throw new Error(`The model endpoint "${model.id}" has the Anthropic format, which has no embeddings. Select an endpoint in the OpenAI format whose server has an embeddings model.`);
  const answer = await postTo(model, addressAtTheServerOf(model, "/embeddings"), { model: name, input: texts }, signal);
  const rows = [...(answer?.data ?? [])].sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0)).map((row: any) => row.embedding);
  if (rows.length !== texts.length || rows.some((row) => !Array.isArray(row))) throw new Error(`The embeddings model "${name}" at the endpoint "${model.id}" gave ${rows.length} vectors for ${texts.length} texts.`);
  return rows;
}
/** The names of the models that the server of an endpoint in the OpenAI format says it has. Empty when it does not say. */
export async function modelsAtTheServerOf(model: ModelConfig): Promise<string[]> {
  if (model.provider === "anthropic") return [];
  try {
    const response = await fetch(addressAtTheServerOf(model, "/models"), { headers: headersFor(model), signal: AbortSignal.timeout(5000) });
    const listed = (await response.json() as any)?.data;
    return Array.isArray(listed) ? listed.map((one: any) => String(one?.id ?? "")).filter(Boolean) : [];
  } catch { return []; }
}

/** For each endpoint, the form of the one-letter question that it answered: 0 with reasoning turned off, 1 as the endpoint is set, 2 only the plain way. */
const formThatWorks = new Map<string, number>();
/**
 * The possible first tokens of the answer to a prompt, each with the logarithm of its probability, most probable
 * first. The answer is one letter, so the model is asked not to reason first: the settings of the endpoint for
 * reasoning are left out of this one request. An endpoint that refuses that is asked as it is set. An endpoint that
 * gives no probabilities gives its one answer, with the probability 1. So does a model whose first token is no
 * letter: some models always reason, or write a part of their chat format, before the answer. Such a model is asked
 * the plain way, where it can write that first.
 */
export async function firstTokenFrom(model: ModelConfig, prompt: string, most: number, options: ChatOptions = {}): Promise<[string, number][]> {
  if (model.provider !== "anthropic" && (formThatWorks.get(model.id) ?? 0) < 2) {
    const tops = await inLine(model, options, async () => {
      const { reasoning_effort: _effort, reasoning: _reasoning, thinking: _thinking, chat_template_kwargs: _kwargs, ...withoutReasoning } = model.extra_body as Record<string, unknown>;
      const question = { model: model.model, messages: [{ role: "user", content: prompt }], max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: Math.max(1, Math.min(20, Math.floor(most))) };
      const forms = [{ ...withoutReasoning, ...question, chat_template_kwargs: { enable_thinking: false } }, { ...model.extra_body, ...question }];
      let gaveProbabilities = false;
      for (let form = formThatWorks.get(model.id) ?? 0; form < forms.length; form++) {
        let answer: any;
        try { answer = await postTo(model, addressOf(model), forms[form], options.signal); }
        catch (error) { if (error instanceof ModelCallError && error.status >= 400) continue; throw error; }
        const first = answer?.choices?.[0]?.logprobs?.content?.[0];
        const listed = (first?.top_logprobs ?? []).map((one: any): [string, number] => [String(one?.token ?? ""), Number(one?.logprob)]).filter((one: [string, number]) => Number.isFinite(one[1]));
        // The most probable token must be the letter. Each list can have a single letter far down (the word "a"), and that is no answer.
        const most_probable = listed.reduce((best: [string, number] | null, one: [string, number]) => (best && best[1] >= one[1] ? best : one), null);
        if (most_probable && /^[A-Z0-9]$/.test(most_probable[0].trim())) { formThatWorks.set(model.id, form); return listed; }
        gaveProbabilities ||= listed.length > 0;
      }
      // An endpoint that gave probabilities, but no letter this time, is asked this way again the next time: the cause
      // can be this one text.
      if (!gaveProbabilities) formThatWorks.set(model.id, 2);
      return null;
    });
    if (tops) return tops;
  }
  const said = await chat(model, [{ role: "user", content: `${prompt}\n\nAnswer with the one letter only.` }], [], { ...options, max_tokens: 2000, temperature: 0, little_reasoning: true });
  const answer = String(said.message.content ?? "").trim();
  if (!answer) throw new Error(`The model endpoint "${model.id}" gave no answer to a question with one letter as its answer.`);
  // One letter, possibly with marks around it, is the answer. Other text is given as it is: it is not an answer.
  return [[/^[^A-Za-z0-9]*([A-Za-z0-9])[^A-Za-z0-9]*$/.exec(answer)?.[1] ?? answer.slice(0, 40), 0]];
}
