// The vocabulary of the control plane. Everything the UI shows is derived from these records.

/** How a boundary crossing is handled, from least to most friction. */
export type GateLevel = "free" | "logged" | "cleared" | "approval" | "never";
export const GATE_LEVELS: GateLevel[] = ["free", "logged", "cleared", "approval", "never"];

export type NetworkProfile =
  | "none"
  | "localhost_only"
  | "approved_domains"
  | "package_registries_via_proxy"
  | "public_web_via_proxy"
  | "open_egress_guarded";

export interface NetworkShape {
  profile: NetworkProfile;
  approved_domains: string[];
  /** Private or host-local destinations this machine may reach anyway, e.g. a model server on the host. */
  private_allow: { host: string; port: number }[];
  /** Bytes each workcell may send to places it holds no credential for before sends need clearance. */
  upload_budget_bytes: number;
  /** A single anonymous send above this size needs clearance even inside the budget. */
  large_send_bytes: number;
  gates: { web_read: GateLevel; web_send_small: GateLevel; web_send_large: GateLevel };
}

export interface Machine {
  id: string;
  name: string;
  image: string;
  container: string;
  network_name: string;
  subnet: string;
  address: string;
  network: NetworkShape;
  cells_have_root: boolean;
  limits: { cpus: number; memory_gb: number; pids: number };
  state: "starting" | "running" | "stopped" | "failed";
  created_at: string;
  next_uid: number;
  error?: string;
  /** The bytes that went out of this machine in requests that said no workcell, or a wrong one. They count for each workcell of the machine. */
  upload_bytes_of_no_workcell?: number;
  /** The Docker runtime that the machine was made with, when it is not the standard one of Docker. */
  runtime?: string;
  /** The machine can use the GPUs of this computer. An application with a window then draws with a GPU. */
  gpu?: boolean;
  /** The image of the machine has the "app" command: the names of the applications that it has notes for. Not set when the image has no such command. */
  applications?: string[];
  /** Set on a machine that exists only to run one installed extension. */
  extension_id?: string;
  /** Set on a machine that a workcell stood up for a workcell of its own: the id of the workcell that asked. */
  stood_up_by_cell?: string;
}

export type CellState = "created" | "running" | "paused" | "waiting" | "finished" | "failed" | "killed";

export interface Workspace {
  /** Path of the repository on the host that this workcell's clone was taken from. */
  repo_path: string;
  repo_name: string;
  base_commit: string;
  base_branch: string;
  branch: string;
  /** Where the clone lives inside the machine. */
  path: string;
}

/** A memory store that is not a scope of notes: an associative store, or a folder of markdown files. */
export interface MemoryStore {
  id: string; kind: "associative" | "folder_of_markdown_files"; name: string; created_at: string;
  /** "the user", or the name of the workcell it was made for. */
  created_by: string;
  /** For a folder of markdown files: where the folder is on this computer. */
  folder?: string;
  /** What the store held when it was last counted, in words for the list of stores. */
  holds?: string;
  /** For an associative store: the time of day ("03:00") at which the Demiurge starts a consolidation pass. Not set: 03:00. "": no pass starts by itself. */
  consolidates_at?: string;
  /** The day ("2026-12-10") of the last time the Demiurge looked at this store for its daily pass. */
  looked_at_for_the_daily_pass?: string;
}
/** One memory store attached to one workcell, and what the workcell gets from it. */
export interface MemoryStoreAttachment {
  store: string;
  /** Which of the store's tools the workcell may call. */
  tools: "none" | "read" | "read_and_write";
  /** The control plane keeps what the workcell says and does in the store. The workcell does nothing for it. */
  captures: boolean;
  /** With each message to the workcell, the control plane gives it the lines of the store that relate to the message. */
  injects: boolean;
}

export interface Cell {
  id: string;
  machine_id: string;
  name: string;
  goal: string;
  unix_user: string;
  uid: number;
  proxy_token: string;
  workspace: Workspace | null;
  /**
   * A workcell can hold more than one repository. The first is in `workspace`, in the folder "work". Each other one
   * is here, in a folder of its own beside "work", with its own branch, its own diff and its own landing.
   */
  more_workspaces?: Workspace[];
  model: string;
  /** Gate for each capability this workcell may request. A capability that is absent is denied. */
  capabilities: Record<string, GateLevel>;
  /** Names of stored credentials this workcell may use by presenting their placeholder. */
  credentials: string[];
  /** Crossings the user allowed for the rest of this task, by gate key. */
  task_grants: string[];
  /** There when data from a source that is not trusted went into this workcell: since when, and from which sources. It is not taken away. */
  read_untrusted_data?: { since: string; from: string[] };
  /** For a copy of an agent that the user made to write a skill: the id of the agent whose work the skill is from. */
  makes_a_skill_from?: string;
  /** For an agent that the user started to try a skill: the skill, and the offer when the skill is not in the library yet. */
  tries_skill?: { skill: string; offer?: string };
  /** Who decides this workcell's gated requests, by kind of request; see WhoDecides. What is not said here follows the standing settings. */
  who_decides: WhoDecides;
  /** The same, for this workcell and every workcell it stands up, and the ones those stand up. A workcell's own `who_decides` comes first. */
  who_decides_for_its_line: WhoDecides;
  /** The group this workcell is in, if the user put it in one. Rules can be set for a whole group; workcells it stands up are in the same group. */
  group: string | null;
  /** Repositories this workcell may push to and change without anyone being asked, each with the stored credential it does that with. */
  open_repositories: { credential: string; repository: string }[];
  /** The memory scopes this workcell reads, and the ones it may write. `stores` are the memory stores of other kinds that are attached to it. */
  memory: {
    reads: string[]; writes: string[]; stores?: MemoryStoreAttachment[];
    /** The user gave this workcell every memory store to read, also the stores that are made later. It reads them with memory.list_stores, memory.read_store and memory.search_stores. */
    reads_all_stores?: boolean;
  };
  /** max_workcells_stood_up counts every workcell this one stands up and every one those stand up in turn. It only means something on a workcell that holds a capability to stand workcells up. */
  limits: {
    /**
     * For turns and minutes, 0 is no limit, and that is what a workcell starts with. A turn is not a measure that the
     * user cares about, and minutes go by while agents wait for the same model. The limit of an agent is its tokens.
     */
    max_turns: number; max_minutes: number; max_tokens: number; max_workcells_stood_up: number;
    /** Tokens for this agent and all the agents under it together. Absent is no such limit. */
    max_tokens_with_helpers?: number;
    /** For a persistent agent: the tokens that it can use on one day. Absent or 0 is no such limit. */
    max_tokens_per_day?: number;
  };
  state: CellState;
  status_line: string;
  waiting_on: string | null;
  usage: { turns: number; prompt_tokens: number; /** The part of prompt_tokens that the endpoint took from its cache. */ cached_prompt_tokens?: number; completion_tokens: number; upload_bytes: number; download_bytes: number; requests: number };
  /**
   * The last test run. `chosen_by` says who chose the command: the agent can choose a narrow one, the user sets the
   * test command of a repository. `runs` has one entry for each repository when the commands of repositories ran.
   */
  tests: { command: string; passed: boolean | null; summary: string; at: string; chosen_by?: "the agent" | "the user";
    /** When the command failed, the Demiurge runs it on the files as they were at the start also: did it fail before the agent? */
    failed_at_the_start?: boolean; summary_at_the_start?: string;
    runs?: { repository: string; command: string; passed: boolean | null; summary: string; failed_at_the_start?: boolean; summary_at_the_start?: string }[] } | null;
  result: string | null;
  created_at: string;
  started_at: string | null;
  /** A persistent agent: when the work in hand is done it rests, and the next signal starts it again. Its limits of tokens and minutes are for one piece of work. */
  stays?: boolean;
  /** The tokens that the agent used on one day, for the limit of a persistent agent for one day. */
  tokens_of_the_day?: { day: string; tokens: number };
  /** The minutes that the agent worked, in all its runs together. The limit of minutes is measured against this. */
  minutes_worked?: number;
  /** The ids of the workcells whose agents this agent can monitor: it reads their state, their use and their steps. Only the user gives this. */
  monitors?: string[];
  ended_at: string | null;
  /** The workcell whose state this one started from (a fork, or a workcell stood up with its parent's work). */
  parent_cell: string | null;
  /** The workcell that stood this one up, if a workcell did. Its goal was then written by that workcell, not by the user. */
  stood_up_by: string | null;
  /**
   * Set on a helper: an agent that works in the workcell of another agent, on the same files. The value is the id of
   * the agent that owns those files. A helper has a Unix user of its own, so it can be stopped alone and its requests
   * are its own, and both users are in one group that owns the workspace.
   */
  in_workcell_of?: string | null;
  /** The id of the persona of the agent in the library, if it has one. */
  persona?: string | null;
  /** The ids of the skills in the library that are attached to the agent. */
  skills?: string[];
  /** Set on the Unix user that runs an extension's code. Such a cell has no agent. */
  extension_id?: string;
  /** The browser context this workcell has open, if any. */
  browser?: { url: string; title: string; at: string } | null;
  /** The application with a window that this workcell runs, if any. */
  application?: { command: string; title: string; at: string; /** The user has the mouse and the keyboard of the display. */ controls?: "user"; /** And the agent cannot look at it. */ private?: boolean } | null;
}

/** A way for a channel to talk with a system outside Shellfiend. What comes in is a post on the channel, and each post on the channel goes out. */
export interface Gateway {
  id: string;
  kind: "telegram";
  /** The stored credential that holds the token of the bot. The control plane uses it. No workcell gets it from this. */
  credential: string;
  /** The id of the one Telegram chat that this gateway talks with. Messages from other chats are refused. */
  chat: string;
  /**
   * For a group: the one Telegram account that counts as the user, which is the person who sent the code of the
   * sign-up. What the other persons in the group write is a post for the agents and no more. A private chat has one
   * person, and that person counts as the user. A group that was connected with its id and no code has no such person.
   */
  owner?: { id: string; name: string };
  /** The last update that was read, so that a restart does not read a message again. */
  last_update?: number;
  /** "connected", or what went wrong the last time. */
  state?: string;
}

/** A code that the user sends from Telegram to make one chat the chat of a channel. It is good one time and for a short time. */
export interface TelegramSignUp {
  credential: string;
  /** The user name of the bot, from Telegram. */
  bot: string;
  code: string;
  /** The link that opens the bot in Telegram and sends the code. The cockpit shows it as a code to scan. */
  link: string;
  expires_at: string;
  /** How many times a chat sent a code that was not this code. */
  wrong: number;
}

/** A named place where agents, the user and gateways post messages. Each member gets what the others post. */
export interface Channel {
  id: string;
  name: string;
  /** The ids of the workcells whose agents are on the channel. */
  cells: string[];
  gateways: Gateway[];
  /** The Demiurge listens on this channel: it answers what a person posts there. */
  demiurge?: boolean;
  /** Set while the user connects a Telegram chat with a code: the chat that sends the code becomes the chat of the channel. */
  telegram_sign_up?: TelegramSignUp;
  /** Set on the channel that Shellfiend makes for an agent and its helpers: the id of that agent. */
  team_of?: string | null;
  /**
   * What an agent that is not on the channel can do: ask the user to join it, join it with nobody asked, or not see
   * it at all. With nothing set, an agent asks, and the channel of a team is not seen.
   */
  agents_not_on_it?: "ask_to_join" | "join_freely" | "do_not_see_it";
  /** Set when an agent made the channel: the id of its workcell. That agent can archive the channel. */
  made_by_cell?: string;
  /** Set while the channel is archived: its posts stay, nobody is on it and nobody posts on it. */
  archived_at?: string;
  made_by: string;
  created_at: string;
}

export interface ChannelPost {
  channel: string;
  n: number;
  at: string;
  /** `counts_as_the_user` is for a post from a gateway: the person who wrote it is the person who connected the chat. */
  from: { kind: "user" | "cell" | "gateway" | "demiurge"; id: string; name: string; counts_as_the_user?: boolean };
  text: string;
}

export interface EventRecord {
  seq: number;
  time: string;
  machine_id: string | null;
  cell_id: string | null;
  /** Dotted type, e.g. cell.created, shell.command, network.boundary, capability.request, approval.decided. */
  type: string;
  summary: string;
  details: Record<string, unknown>;
}

export type RiskClass =
  | "read_only" | "write_local" | "write_external" | "user_visible" | "destructive"
  | "production_impacting" | "financial" | "credential_impacting";

/** One boundary crossing, described well enough for a person or a reviewing agent to decide on it. */
export interface Crossing {
  /** Stable key for "allow for this task", e.g. web.send:example.com or capability:github.pr.create_draft. */
  key: string;
  /** When "allow for this task" must allow less than the key says (one channel, not each channel): the key that it allows. */
  key_for_the_task?: string;
  kind: "network" | "capability" | "credential" | "extension" | "memory";
  title: string;
  /** Concrete account of what is being attempted and why it stopped here. */
  explanation: string;
  risk: RiskClass;
  destination?: string;
  payload_sample?: string;
  details: Record<string, unknown>;
}

/**
 * Who approves a request that needs approval (the gate "cleared" or "approval"), by kind of request. The key is a crossing key
 * (capability:github.pr.create_draft, web.send:example.com) or the start of one followed by * (web.send:*, or * alone
 * for everything). The value is "me" (the user), "nobody" (it goes through and is logged) or the id of a deciding agent.
 */
export type WhoDecides = Record<string, string>;

/** An agent the user set up to decide requests in their place. The instructions are the user's own words. */
export interface DecidingAgent {
  id: string;
  name: string;
  model: string;
  instructions: string;
  created_at: string;
}

/** What holds for every workcell unless the workcell says otherwise, and what new workcells start with. */
export interface Standing {
  who_decides: WhoDecides;
  /** Changes to the gates a new workcell starts with, by capability name. */
  capability_gates: Record<string, GateLevel | "denied">;
}

/** What holds for the workcells of one group, between what one workcell says and what holds for every workcell. */
export interface RulesOfAGroup {
  who_decides: WhoDecides;
  /** Changes to the gates a workcell starts with when it is created in this group, by capability name. */
  capability_gates: Record<string, GateLevel | "denied">;
}

/** Something a workcell's agent asked the user. The words are the agent's, so they are shown in the cockpit and sent nowhere else. */
export interface QuestionForTheUser {
  id: string;
  cell_id: string;
  machine_id: string;
  question: string;
  asked_at: string;
  /** "closed": the user closed it without answering, the workcell took it back, or the workcell is gone. */
  status: "open" | "answered" | "closed";
  answer: string;
  ended_at: string | null;
  /** The workcell asks the user to do a step on the display of its application. */
  for_the_display?: boolean;
}

export interface Approval {
  id: string;
  cell_id: string | null;
  machine_id: string | null;
  crossing: Crossing;
  level: GateLevel;
  /** What a deciding agent said about it, if one looked. `agent` is the agent's id. */
  clearance: { verdict: "allow" | "deny" | "ask_human"; reason: string; model: string; agent: string; agent_name: string } | null;
  status: "pending" | "allowed" | "denied" | "expired";
  decision: "allow_once" | "allow_for_task" | "deny" | null;
  /** "user", "policy" (the control plane itself, e.g. the workcell was killed), or the id of the deciding agent. */
  decided_by: string | null;
  note: string;
  created_at: string;
  decided_at: string | null;
}

export interface Credential {
  name: string;
  description: string;
  /** Hosts the secret may be sent to. A leading "*." matches subdomains. */
  hosts: string[];
  /** How the secret is written into the request in place of the placeholder. */
  secret: string;
  placeholder: string;
  gates: { read: GateLevel; write: GateLevel };
  /** Finer rules for writes, first match wins: a method, a path pattern with * wildcards, a capability name and gate. */
  rules: { method: string; path: string; capability: string; gate: GateLevel; risk: RiskClass }[];
  /** The user said that what comes back from these hosts with this credential is trusted. Absent: it is untrusted data. */
  trusted?: boolean;
  created_at: string;
}

export interface ModelConfig {
  id: string;
  provider: "openai_compatible" | "anthropic";
  base_url: string;
  model: string;
  /** Name of a stored credential holding the API key, or empty for none. */
  key_credential: string;
  /** The context of the model in tokens. 0: the Demiurge asks the endpoint, at each start of an agent and while it works, so that a change at the endpoint is used with no change here. */
  context_tokens: number;
  /** The most tokens of one reply. Not set: the part of the context that stays free before the conversation is made shorter. For an endpoint that permits less. */
  reply_tokens?: number;
  /** How many requests the endpoint gets at the same time. 0 is no limit. Not set: what the endpoint says it has room for; if it does not say, one for an endpoint on this computer and no limit for others. */
  requests_at_a_time?: number;
  extra_body: Record<string, unknown>;
  /** Headers added to each request. "{key}" in a value is replaced by the key, and then the key is sent there only. */
  extra_headers?: Record<string, string>;
}

/** What an extension says about itself. Written by whoever authored it, so it is a claim to be checked, not a fact. */
export interface ExtensionManifest {
  name: string;
  version: string;
  description: string;
  capabilities: { name: string; description: string; arguments: Record<string, string>; risk: RiskClass; command: string }[];
  network: { hosts: string[] };
  credentials: string[];
  test?: string;
}

export interface Extension {
  id: string;
  name: string;
  state: "draft" | "reviewed" | "installed" | "rejected" | "removed";
  manifest: ExtensionManifest;
  files: { path: string; bytes: number }[];
  /** Host directory holding the submitted source. Read as data; never run on the host. */
  dir: string;
  /** SHA-256 over the submitted files. A review and an install only ever refer to this exact content. */
  content_hash: string;
  submitted_by_cell: string | null;
  submitted_at: string;
  /** What the deterministic checks found before any model looked: facts, not opinions. */
  checks: string[];
  review: { verdict: "pass" | "concerns" | "reject"; summary: string; findings: string[]; model: string; content_hash: string; at: string } | null;
  /** The test run in the extension's own machine, with the hosts it tried to reach while it ran. */
  test: { command: string; passed: boolean | null; output_tail: string; reached: string[]; refused: string[]; at: string } | null;
  /** Gate for each capability, set at install. */
  gates: Record<string, GateLevel>;
  machine_id: string | null;
  cell_id: string | null;
  installed_at: string | null;
  note: string;
}
