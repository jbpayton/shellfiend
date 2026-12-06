// Web search for agents. A search provider is a setting of the Demiurge, like a model is: the user gives its kind and its
// address. An agent sees one tool, web.search, and does not know what is behind it. The Demiurge makes the request, so a
// machine needs no way to the provider (which can be on this computer or on the private network). With no provider
// there is no tool. SearXNG is the one kind for now.
import { WEB_SEARCH_RESULTS } from "./a_workcell_that_read_untrusted_data.ts";
import { registerCapability, unregisterCapability, requireString } from "./broker.ts";
import { machines } from "./registry.ts";
import { get, put } from "./store.ts";
import type { Cell } from "./types.ts";

export const KINDS_OF_SEARCH_PROVIDER = ["searxng"] as const;
export interface SearchProvider { kind: (typeof KINDS_OF_SEARCH_PROVIDER)[number]; url: string; on: boolean }
interface Found { title: string; address: string; text: string }

const WEB_SEARCH = "web.search";
/** The network profiles with which a machine can read the public web. An agent on a different machine gets no search: a search is a read of the web. */
const WITH_THE_WEB = ["public_web_via_proxy", "open_egress_guarded"];

export const searchProvider = (): SearchProvider | null => get<{ value: SearchProvider | null }>("setting", "web_search")?.value ?? null;
const hasTheWeb = (cell: Cell): boolean => WITH_THE_WEB.includes(machines.get(cell.machine_id)?.network.profile ?? "");
export const canSearchTheWeb = (cell: Cell): boolean => !!searchProvider()?.on && hasTheWeb(cell);

/** One line for the first message of an agent, only when there is a provider and its machine can read the web. */
export const aboutWebSearch = (cell: Cell): string => canSearchTheWeb(cell)
  ? `Web search: \`sf call ${WEB_SEARCH} query="…"\` gives the titles, the addresses and a few lines of text of pages on the web. To read a page, get it with curl or the browser.`
  : "";

async function searchWithSearxng(url: string, query: string, page: number): Promise<Found[]> {
  const address = `${url}/search?${new URLSearchParams({ q: query, format: "json", pageno: String(page) })}`;
  let response: Response;
  try { response = await fetch(address, { signal: AbortSignal.timeout(25_000), headers: { Accept: "application/json" } }); }
  catch (error) { throw new Error(`the search provider at ${url} did not answer (${String((error as Error).message || error).slice(0, 120)})`); }
  if (!response.ok) throw new Error(`the search provider at ${url} answered ${response.status}${response.status === 403 ? '. For SearXNG, "json" must be in the list "formats" of its settings' : ""}`);
  const data = await response.json().catch(() => null) as { results?: { title?: unknown; url?: unknown; content?: unknown }[] } | null;
  if (!data || !Array.isArray(data.results)) throw new Error(`the search provider at ${url} did not give a list of results`);
  return data.results.filter((one) => typeof one.url === "string" && one.url)
    .map((one) => ({ title: String(one.title ?? "").replace(/\s+/g, " ").trim(), address: String(one.url), text: String(one.content ?? "").replace(/\s+/g, " ").trim() }));
}

export async function searchTheWeb(query: string, page = 1): Promise<Found[]> {
  const provider = searchProvider();
  if (!provider?.on) throw new Error("no search provider is set");
  return searchWithSearxng(provider.url, query, page);
}

function register(): void {
  registerCapability({
    name: WEB_SEARCH,
    description: "Search the web. It gives the title, the address and a few lines of text of each page that it found. It does not read the pages: get a page with curl or the browser.",
    arguments: { query: "the words to search for", results: "optional: how many results at most (default 8, at most 20)", page: "optional: 2 for the next results of the same query, and so on" },
    risk: "read_only", default_gate: "logged", for_each_agent: true, answers_in_text: true, untrusted_data_from: () => WEB_SEARCH_RESULTS,
    describe: (cell, args) => ({ title: `${cell.name} searches the web: ${String(args.query ?? "").slice(0, 120)}`, explanation: "The Demiurge sends the words of the query to the search provider that the user set, and gives the agent the list of results.", payload_sample: String(args.query ?? "").slice(0, 300) }),
    handle: async (cell, args) => {
      const query = requireString(args, "query").trim().slice(0, 400);
      if (!hasTheWeb(cell)) throw new Error("the machine of this workcell cannot read the web, so it has no web search");
      const most = Math.max(1, Math.min(20, Math.floor(Number(args.results) || 8))), page = Math.max(1, Math.min(20, Math.floor(Number(args.page) || 1)));
      const found = (await searchTheWeb(query, page)).slice(0, most);
      if (!found.length) return `No results for "${query}"${page > 1 ? ` on page ${page}` : ""}. Try other words.`;
      return `${found.length} results for "${query}"${page > 1 ? `, page ${page}` : ""}:\n`
        + found.map((one, n) => `${n + 1}. ${one.title.slice(0, 160) || "(no title)"}\n   ${one.address}${one.text ? `\n   ${one.text.slice(0, 320)}` : ""}`).join("\n")
        + `\nMore results: sf call ${WEB_SEARCH} query="…" page=${page + 1}`;
    },
  });
}

/** At the start of the Demiurge: the tool is there if a provider is set and on. */
export function registerWebSearch(): void {
  if (searchProvider()?.on) register(); else unregisterCapability(WEB_SEARCH);
}

/**
 * Set the provider, switch it off, or take it away (null). A provider that is switched on must answer one search
 * first: a tool that does not work is worse for an agent than no tool.
 */
export async function setSearchProvider(given: unknown): Promise<SearchProvider | null> {
  if (given === null) { put("setting", "web_search", { value: null }); registerWebSearch(); return null; }
  const asked = (given && typeof given === "object" ? given : {}) as Record<string, unknown>, before = searchProvider();
  const kind = String(asked.kind ?? before?.kind ?? "searxng"), url = String(asked.url ?? before?.url ?? "").trim().replace(/\/+$/, ""), on = asked.on === undefined ? true : asked.on !== false && asked.on !== "false";
  if (!(KINDS_OF_SEARCH_PROVIDER as readonly string[]).includes(kind)) throw new Error(`"${kind}" is not a kind of search provider. The kinds are: ${KINDS_OF_SEARCH_PROVIDER.join(", ")}`);
  if (!/^https?:\/\/[^\s/]+/.test(url)) throw new Error("the address of a search provider must be an http address");
  if (on) await searchWithSearxng(url, "test", 1);
  const provider: SearchProvider = { kind: kind as SearchProvider["kind"], url, on };
  put("setting", "web_search", { value: provider });
  registerWebSearch();
  return provider;
}
