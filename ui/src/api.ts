// The records the control plane hands out, and the one way of calling it. Shapes follow server/types.ts.

export type GateLevel = "free" | "logged" | "cleared" | "approval" | "never";
export type Gate = GateLevel | "denied";
export type PostureLevel = "contained" | "bounded" | "exposed";
export type CellState = "created" | "running" | "paused" | "waiting" | "finished" | "failed" | "killed";

export interface NetworkShape {
  profile: string;
  approved_domains: string[];
  private_allow: { host: string; port: number }[];
  upload_budget_bytes: number;
  large_send_bytes: number;
  gates: { web_read: GateLevel; web_send_small: GateLevel; web_send_large: GateLevel };
}
export interface Machine {
  id: string; name: string; image: string; container: string; subnet: string; address: string;
  network: NetworkShape; cells_have_root: boolean; limits: { cpus: number; memory_gb: number; pids: number };
  state: "starting" | "running" | "stopped" | "failed"; created_at: string; error?: string; extension_id?: string; gpu?: boolean; /** Set when the image has a desktop: the names of the applications that are installed with notes. */ applications?: string[];
}
export interface Workspace { repo_path: string; repo_name: string; base_commit: string; base_branch: string; branch: string; path: string }
export interface Cell {
  /** For a copy that writes a skill: the agent whose work the skill is from. For an agent that tries a skill: the skill. */
  makes_a_skill_from?: string; tries_skill?: { skill: string; offer?: string };
  id: string; machine_id: string; name: string; goal: string; unix_user: string; workspace: Workspace | null; model: string;
  /** Each other repository of the workcell, a clone in a folder of its own beside the first. `workspace` can be null when this is not empty. */
  more_workspaces?: Workspace[];
  capabilities: Record<string, GateLevel>; credentials: string[]; task_grants: string[];
  /** Who approves a request of this workcell: a crossing key or a prefix ending in *, to "me", "nobody" or a deciding agent's id. */
  who_decides: Record<string, string>;
  /** The same, for this workcell and every workcell it stands up. */
  who_decides_for_its_line: Record<string, string>;
  /** The group the user put it in, or null. */
  group: string | null;
  open_repositories: { credential: string; repository: string }[];
  memory: { reads: string[]; writes: string[]; stores?: StoreAttachment[]; /** It reads every memory store, also the ones that are made later. */ reads_all_stores?: boolean };
  /** max_workcells_stood_up counts for a whole line of workcells and is read from the one at the top of it. */
  limits: { max_turns: number; max_minutes: number; max_tokens: number; max_workcells_stood_up: number; max_tokens_with_helpers?: number; /** For a persistent agent: the tokens of one day. */ max_tokens_per_day?: number };
  state: CellState; status_line: string; waiting_on: string | null;
  usage: { turns: number; prompt_tokens: number; cached_prompt_tokens?: number; completion_tokens: number; upload_bytes: number; download_bytes: number; requests: number };
  /** `chosen_by`: who chose the command. `runs`: one entry for each repository, when the test commands of repositories ran. */
  tests: { command: string; passed: boolean | null; summary: string; at: string; chosen_by?: "the agent" | "the user";
    /** For a command that failed: did it fail also on the files as they were before the agent started? */
    failed_at_the_start?: boolean; summary_at_the_start?: string;
    runs?: { repository: string; command: string; passed: boolean | null; summary: string; failed_at_the_start?: boolean; summary_at_the_start?: string }[] } | null;
  result: string | null; created_at: string; started_at: string | null; ended_at: string | null; minutes_worked?: number; parent_cell: string | null;
  /** The workcell that stood this one up and wrote its goal; null when the user made it. */
  stood_up_by: string | null;
  /** Set on a helper: the id of the agent whose workcell and files it works in. */
  in_workcell_of?: string | null;
  extension_id?: string; browser?: { url: string; title: string; at: string } | null; application?: { command: string; title: string; at: string; /** The user has the mouse and the keyboard of the display. */ controls?: "user"; private?: boolean } | null;
  agent_running: boolean; posture_level: PostureLevel;
  posture_legs?: { private_data: boolean; untrusted_input: boolean; ways_out: boolean };
  /** The id of the persona of the agent, or none. */
  persona?: string | null;
  /** The ids of the skills that the agent has. */
  skills?: string[];
  /** A persistent agent: when its work is done it rests (the state is "finished"), and the next signal starts it again. */
  stays?: boolean;
  /** The tokens that it used on one day. `day` is `new Date().toDateString()`. */
  tokens_of_the_day?: { day: string; tokens: number };
}
/** When a time signal is due. */
export type Schedule = { kind: "every"; minutes: number } | { kind: "daily"; at: string } | { kind: "once"; at: string };
/** A schedule, a text and the agent that gets it. When it is due, the text goes to the agent like a message. */
export interface TimeSignal {
  id: string; name: string; text: string;
  /** The id of the agent that gets it. */
  cell: string;
  schedule: Schedule; next_at: string | null; last_at: string | null;
  /** What occurred the last time, in words for the user. */
  last_result: string;
  /** "the user", or the id of the agent that set it. */
  made_by: string;
  on: boolean; created_at: string;
  /** The schedule in words. */
  when: string;
  /** "the user", or the name of the agent that set it. */
  set_by: string;
}
/** Who an agent is: a text that goes into its system prompt. `agents` are the ids of the cells that have it. */
export interface Persona { id: string; name: string; description: string; text: string; agents: string[] }
/** How to do one kind of work: a folder with a SKILL.md and other files. `text` is the full SKILL.md, given only for one skill. */
export interface Skill { id: string; name: string; description: string; files: string[]; bytes: number; agents: string[]; text?: string }
/** The personas and the skills: files in a folder on the user's computer. */
/** A skill that an agent wrote and offers to the user. It is not in the library, and no agent has it, until the user accepts it. `source` is the text of each file, given only for one offer. */
export interface OfferedSkill { id: string; skill_id: string; name: string; description: string; files: { path: string; bytes: number }[]; by_cell: string | null; by_name: string; at: string; checks: string[]; from_folder?: string; made_from?: { cell: string; name: string }; after_untrusted_data_from?: string[]; most_like?: { skill: string; words: string[] }; source?: Record<string, string> }
/** An agent whose finished work is probably worth a skill, and why. */
export interface CandidateForASkill { cell: string; name: string; goal: string; steps: number; why: string }
/** One agent that tried a skill. */
export interface TrialOfASkill { cell: string; name: string; state: CellState; task: string; times_it_opened_the_skill: number; result: string; at: string }
/** The personas and the skills: files in a folder on the user's computer. `persona_of_the_demiurge` is the id of a persona, or null. */
export interface Library { folder: string; personas: Persona[]; skills: Skill[]; skills_for_new_agents: string[]; persona_of_the_demiurge?: string | null; offered_skills?: OfferedSkill[] }
export interface EventRecord { seq: number; time: string; machine_id: string | null; cell_id: string | null; type: string; summary: string; details: Record<string, any> }
export interface Crossing { key: string; kind: string; title: string; explanation: string; risk: string; destination?: string; payload_sample?: string; details: Record<string, any> }
export interface Approval {
  id: string; cell_id: string | null; machine_id: string | null; crossing: Crossing; level: GateLevel;
  clearance: { verdict: "allow" | "deny" | "ask_human"; reason: string; model: string; agent: string; agent_name: string } | null;
  status: "pending" | "allowed" | "denied" | "expired"; decision: "allow_once" | "allow_for_task" | "deny" | null;
  /** "user", "policy", or the id of the deciding agent that decided it. */
  decided_by: string | null; note: string; created_at: string; decided_at: string | null;
}
export interface Credential { name: string; description: string; hosts: string[]; placeholder: string; gates: { read: GateLevel; write: GateLevel }; rules: any[]; created_at: string; /** You said that the data that comes back with this credential is trusted. */ trusted?: boolean }
export interface ModelConfig { /** Zero is no limit: the endpoint is the user's own. */ tokens_when_no_limit_is_given?: number; id: string; provider: "openai_compatible" | "anthropic"; base_url: string; model: string; key_credential: string; context_tokens: number; extra_body: Record<string, unknown> }
export interface MemoryScope { scope: string; in_words: string; notes: number }
export interface MemoryNote { scope: string; name: string; text: string; written_by: string; updated_at: string }
export interface MemoryChange {
  commit: string; time: string; by: string; cell_id: string | null; summary: string;
  notes: { scope: string; name: string; change: "added" | "changed" | "removed" }[]; undoes: string | null; undone_by: string | null;
}
export interface MemoryView { scopes: MemoryScope[]; notes: MemoryNote[]; history: MemoryChange[] }
/** A memory store is a thing with tools. A workcell uses it only when it is attached. */
export type KindOfStore = "notes" | "associative" | "folder_of_markdown_files";
export type ToolsOfAStore = "none" | "read" | "read_and_write";
export interface StoreAttachment { store: string; tools: ToolsOfAStore; captures: boolean; injects: boolean }
export interface KindOfStoreInfo { kind: KindOfStore; name: string; in_words: string; available: boolean; why_not: string }
export interface MemoryStore {
  id: string; kind: KindOfStore; kind_name: string; name: string; in_words: string; created_at: string | null; created_by: string | null;
  scope?: string; folder?: string; holds: string; can_capture: boolean; can_inject: boolean; can_be_removed: boolean;
  /** For an associative store: the time of day of its daily consolidation pass, or "" when no pass starts by itself. */
  consolidates_at?: string;
  /** For an associative store: the model endpoints that it asked since the Demiurge started. */
  asks_models?: string[];
  attached: { cell_id: string; cell_name: string; state: CellState; tools: ToolsOfAStore; captures: boolean; injects: boolean }[];
}
/** One memory store that is attached to the Demiurge. `agents_that_write` are the agents that also write to it. */
export interface StoreOfTheDemiurge { store: string; name: string; kind: KindOfStore; kind_name: string; writes: boolean; can_write: boolean; agents_that_write: string[]; in_words: string }
export interface StoreChange { commit: string; time: string; by: string; cell_id: string | null; summary: string }
export interface StoreChangeDetail {
  commit: string; time: string; by: string; summary: string; settings_changed: boolean;
  files: { file: string; added: number; removed: number }[]; tables: { table: string; lines_added: number; lines_removed: number }[];
}
export interface StoreDetail {
  store: MemoryStore; history: StoreChange[];
  /** Only for an associative store. */
  status?: {
    counts: Record<string, number>; bytes: number; models: Record<string, { model?: string; server?: string; api?: string }>; degraded: Record<string, unknown>;
    last_consolidation: Record<string, any> | null; consolidation: { running: boolean; progress?: Record<string, any>; last?: Record<string, any> | null } | null; waits_for_consolidation: number; user_name: string;
  };
  /** Only for a folder of markdown files. */
  files?: { file: string; bytes: number; changed_at: string }[];
}
export interface DecidingAgent { id: string; name: string; model: string; instructions: string; created_at: string; is_default: boolean }
/** A set of workcells the user named, with the rules that hold for all of them. */
export interface Group { name: string; workcells: string[]; who_decides: Record<string, string>; capability_gates: Record<string, Gate> }
/** Something a workcell's agent asked you. The words are the agent's. */
export interface Question { id: string; cell_id: string; machine_id: string; question: string; asked_at: string; status: "open" | "answered" | "closed"; answer: string; ended_at: string | null; /** The agent asks the user to do a step on the display of its application. */ for_the_display?: boolean; the_workcell_waits: boolean }
export interface Standing { who_decides: Record<string, string>; capability_gates: Record<string, Gate> }
export interface ExtensionCapability { name: string; description: string; arguments: Record<string, string>; risk: string; command: string }
export interface Extension {
  id: string; name: string; state: "draft" | "reviewed" | "installed" | "rejected" | "removed";
  manifest: { name: string; version: string; description: string; capabilities: ExtensionCapability[]; network: { hosts: string[] }; credentials: string[]; test?: string };
  files: { path: string; bytes: number }[]; content_hash: string; submitted_by_cell: string | null; submitted_at: string; checks: string[];
  review: { verdict: "pass" | "concerns" | "reject"; summary: string; findings: string[]; model: string; content_hash: string; at: string } | null;
  test: { command: string; passed: boolean | null; output_tail: string; reached: string[]; refused: string[]; at: string } | null;
  gates: Record<string, GateLevel>; machine_id: string | null; cell_id: string | null; installed_at: string | null; note: string;
  source?: Record<string, string>; submitted_by?: string | null;
}
/** "now": it stands still until you act. "soon": something looks wrong. "when_you_can": there is something to read. */
export type Urgency = "now" | "soon" | "when_you_can";
/** From which urgency on a way tells you. */
export type Tell = "off" | Urgency;
export interface ReasonForAttention {
  key: string; kind: "waiting_for_your_decision" | "asks_for_you" | "failed" | "finished" | "quiet" | "repeating_itself" | "only_reads" | "nearly_out" | "refused_at_the_boundary";
  urgency: Urgency; since: string;
  /** Written by the control plane; follows the workcell's name. */
  says: string;
  /** More, which may quote what an agent wrote. */
  detail: string; can_be_marked_seen: boolean;
}
export interface WaysToBeTold {
  sound: Tell; desktop_notification: Tell; spoken: Tell;
  command: { tell: Tell; command: string };
  web_addresses: { name: string; url: string; format: string; tell: Tell }[];
  quiet_minutes: number; nearly_out_percent: number; same_command_times: number; refusals: number;
  /** Hours in which nothing tells you; one alert at their end says what still holds. */
  quiet_hours: { on: boolean; from: string; until: string; lets_through_what_waits_on_you: boolean };
  /** What waits on you is said again every so many minutes (0 for never), this many times at most. */
  repeat_unanswered: { every_minutes: number; times: number };
}
export interface CapabilityInfo { name: string; description: string; arguments: Record<string, string>; risk: string; default_gate: GateLevel; extension_id: string | null }
/** An application that a new machine can get. */
export interface Recipe { name: string; title: string; about: string; uses_a_gpu: boolean; shows_content_from_outside?: boolean; from: "shellfiend" | "user" }
export interface SignalInfo { type: string; target: string; what: string; arguments: Record<string, string> }
export interface Gateway { id: string; kind: "telegram"; credential: string; chat: string; state?: string; /** For a group: the one person who counts as the user. */ owner?: { id: string; name: string } }
export interface ChannelPost { channel: string; n: number; at: string; from: { kind: "user" | "cell" | "gateway" | "demiurge"; id: string; name: string }; text: string }
/** A named place where agents, the user and a gateway post messages. `team_of` is set on the channel of an agent and its helpers. */
/** Set while a channel waits for a Telegram chat to send its code. */
export interface TelegramSignUp { credential: string; bot: string; code: string; link: string; expires_at: string; wrong: number }
export interface Channel { id: string; name: string; cells: string[]; gateways: Gateway[]; telegram_sign_up?: TelegramSignUp; team_of?: string | null; made_by: string; created_at: string; posts: number; last_post: ChannelPost | null; /** The Demiurge answers what a person posts on it. */ demiurge?: boolean;
  /** What an agent that is not on the channel can do. With nothing set, it asks to join, and the channel of a team is not seen. */
  agents_not_on_it?: "ask_to_join" | "join_freely" | "do_not_see_it"; made_by_cell?: string; /** Set while the channel is archived. */ archived_at?: string }

export interface ToolOfAnMcpServer { name: string; description: string; input_schema: Record<string, unknown>; gate: GateLevel; changed_to?: { description: string; input_schema: Record<string, unknown> }; gone?: boolean; /** The tool only reads. A tool that does more needs approval after the workcell read untrusted data. */ only_reads?: boolean }
export interface McpServer { id: string; way: "command" | "http"; command?: string; environment?: Record<string, string>; url?: string; key_credential?: string; on: boolean; tools: ToolOfAnMcpServer[]; says_it_is?: string; fault?: string; connected?: boolean; /** You said that the data from the tools of this server is trusted. */ trusted?: boolean;
  /** There when the server wants a login in a browser. "wanted" says that nobody is logged in now. */
  login?: { wanted: boolean; service: { authorization_endpoint: string; registration_endpoint?: string }; client_id?: string; client_id_is_from_the_user?: boolean; logged_in_at?: string } }

export interface Snapshot {
  channels: Channel[];
  time_signals?: TimeSignal[];
  /** The test command that the user set for a repository, by the path of the repository. */
  test_commands_of_repositories?: Record<string, string>;
  requests_in_line?: RequestInLine[];
  library?: Library;
  machines: Machine[]; cells: Cell[]; approvals: { pending: Approval[]; recent: Approval[] };
  credentials: Credential[]; models: ModelConfig[]; memory: { scopes: MemoryScope[]; head: string }; memory_stores: { kinds: KindOfStoreInfo[]; stores: MemoryStore[] }; memory_of_the_demiurge?: StoreOfTheDemiurge[]; deciding_agents: DecidingAgent[]; standing: Standing;
  groups: Group[]; questions: Question[];
  /** The gates a workcell created now would start with, and each "who decides" key in use said in words. */
  new_workcell_capabilities: Record<string, GateLevel>; who_decides_in_words: Record<string, string>; extensions: Extension[]; capabilities: CapabilityInfo[]; /** Absent with an older Demiurge. */ what_the_demiurge_does?: KindOfActionOfTheDemiurge[];
  /** The plugins that the Demiurge found in its folders, on or off. */
  plugins?: Plugin[];
  /** MCP servers that the user added. Each tool is a capability "mcp.<server>.<tool>" with the gate that is here. */
  mcp_servers?: McpServer[];
  /** After a workcell read untrusted data, its sends off this computer need approval. Absent is yes. */
  ask_before_sends_after_untrusted_data?: boolean;
  /** What a model does with the output that a marked workcell reads, and the endpoint that checks ("" is the model of the agent). */
  check_of_untrusted_data?: { level: "off" | "warn" | "hold" | "review"; model: string };
  /** The endpoint that looks at pictures for the agents and for the Demiurge. "" is the model of each agent. */
  model_that_looks_at_pictures?: string;
  settings: {
    clearance_model: string; signal_model: string; stt_url: string; recent_repos: string[]; other_devices: OtherDevices;
    /** The address of the server that speaks, and the voice ("" is the voice that the server uses by default). */
    tts_url?: string; tts_voice?: string;
    /** The search provider behind the tool web.search of the agents. null: none is set, and the agents have no web search. */
    web_search?: { kind: string; url: string; on: boolean } | null; kinds_of_search_provider?: string[];
    /** If each of the two speech servers answers now, and the voices that the server that speaks has. Not there on an older server. */
    speech?: { listens: boolean; speaks: boolean; voices: string[]; /** The Demiurge can start the speech servers itself: their addresses are on this computer. */ can_start?: boolean; /** How far a start of the speech servers by the Demiurge is. */ start?: { step: "none" | "builds" | "starts" | "ready" | "failed"; says: string }; size_of_the_models?: string };
  };
  /** Which workcells need you (by workcell id, the most urgent reason first) and how you are told. */
  attention: { by_workcell: Record<string, ReasonForAttention[]>; ways: WaysToBeTold; quiet_hours_now: boolean; urgencies: Urgency[]; urgency_in_words: Record<Urgency, string>; tell_in_words: Record<Tell, string>; formats_of_a_post: string[] };
  vocabulary: { gate_levels: GateLevel[]; network_profiles: Record<string, string>; signals: SignalInfo[] };
}
export interface MapEntry { label: string; gate: Gate; detail: string; source: string; decided_by?: string; /** Where the rule that names who decides was set, when it was not on the workcell itself. */ rule_set?: string;
  /** For an entry that you can change in the columns: the signal that changes it, and the gate as it is set now. */
  change?: { signal: "set_capability_gate"; capability: string; set: Gate | "denied" } | { signal: "set_network_gate"; which: string; set: Gate } }
/** One kind of action of the Demiurge, the signals in it, and how the Demiurge does it when you ask in the cockpit. */
export interface KindOfActionOfTheDemiurge { id: string; name: string; what: string; signals: string[]; how: "at_once" | "asks" | "blocked" }
/** A rule on who decides that reaches a workcell from a workcell above it or from its group. */
export interface RuleFromAbove { set_by: "line" | "group"; set_on: string; set_on_id: string | null; key: string; in_words: string; who: string }
export interface CapabilityMap { allowed: MapEntry[]; gated: MapEntry[]; denied: MapEntry[] }
export interface Leg { present: boolean; what: string[] }
export interface Posture { private_data: Leg; untrusted_input: Leg; ways_out: Leg; statement: string; level: PostureLevel;
  /** A fact: untrusted data went into this workcell, from these sources. */
  read_untrusted_data?: { since: string; from: string[]; sends_need_approval: boolean } }
export interface CellDetail {
  cell: Cell; machine: Machine; posture: Posture; capability_map: CapabilityMap; approvals: Approval[];
  checkpoints: { commit: string; label: string; time: string; more?: { repo: string; folder: string; commit: string }[] }[]; siblings: { id: string; name: string }[];
  who_decides_from_above: RuleFromAbove[];
  standing_up: {
    may: boolean; beside: GateLevel | null; on_its_own_machine: GateLevel | null; stood_up: number; at_most: number;
    count_kept_on: { id: string; name: string }; stood_up_by: { id: string; name: string } | null;
    workcells: { id: string; name: string; state: CellState; machine: string; goal: string; stood_up_by: string }[];
  };
}
/** The repositories of a workcell: the first, then the others. */
export const repositoriesOf = (cell: Cell): Workspace[] => [...(cell.workspace ? [cell.workspace] : []), ...(cell.more_workspaces ?? [])];
/** The clone that a workcell has of one repository of the user, or none. */
export const workspaceFor = (cell: Cell, repoPath: string): Workspace | undefined => repositoriesOf(cell).find((one) => one.repo_path === repoPath);
/** The query that reads the diff of one repository of a workcell. The first repository has no query. */
export const repositoryQuery = (cell: Cell, workspace: Workspace | undefined): string => (!workspace || workspace === cell.workspace ? "" : `repository=${encodeURIComponent(workspace.repo_path)}`);
export interface DiffSummary { stat: string; files: { path: string; added: number; removed: number }[]; commits: string[]; truncated: boolean }
export interface Diff extends DiffSummary { diff: string }
export interface RepoInfo {
  path: string; name: string; branch: string; head: { commit: string; subject: string; date: string } | null; uncommitted: number; remotes: string[];
  branches: { name: string; commit: string; subject: string; date: string; from_workcell: boolean }[]; cells: string[];
}
/** One repository on the list of the user, with a look into it and the agents that work on it. */
export interface RepositoryInTheList {
  id: string; path: string; name: string; added_at: string; how: "from_a_folder" | "made" | "from_an_address" | "from_the_work_of_an_agent"; address?: string; agent?: string;
  missing?: boolean; branch: string; head: { commit: string; subject: string; date: string } | null; uncommitted: number; branches: number; branches_from_agents: number;
  agents: { id: string; name: string; state: CellState }[]; in_the_folder_for_repositories: boolean;
}
export interface Signal { type: string; [argument: string]: any }
export interface SpawnPlan {
  request: Signal; workcells: { goal: string; name: string }[]; repo: string | null; /** The other repositories of each workcell. */ more_repos?: string[]; model: string; machines: string; shared: boolean; /** The applications that the new machines get. */ applications?: { name: string; title: string; uses_a_gpu: boolean }[];
  cells_have_root: boolean; network: NetworkShape; network_says: string; credentials: string[];
  limits: { max_turns: number; max_minutes: number; max_tokens: number; max_workcells_stood_up: number }; capability_map: CapabilityMap; posture: Posture;
  /** Where these workcells may stand up workcells of their own, each with its gate; both null when they may not. */
  may_stand_up_workcells: { in_its_workcell?: GateLevel | null; beside_it: GateLevel | null; on_their_own_machines: GateLevel | null };
  who_decides: Record<string, string>; who_decides_in_words: Record<string, string>;
  /** The group they would be in, and what that group says about who decides. */
  group: string | null; group_says: { key: string; in_words: string; who: string }[];
  open_repositories: { credential: string; repository: string }[]; memory: { reads: string[]; writes: string[]; stores?: StoreAttachment[]; reads_all_stores?: boolean };
  /** The memory stores these workcells get. One that is new is made when the workcells are made. */
  memory_stores?: { name: string; kind: KindOfStore; kind_name: string; is_new: boolean; tools: ToolsOfAStore; captures: boolean; injects: boolean }[];
  /** The name of the persona that these agents get, and the ids of their skills with the ones that each new agent gets. */
  persona?: string | null; skills?: string[];
  /** These agents are persistent agents. */
  stays?: boolean;
  /** Not empty: a persistent agent gets no memory store of its own, and this sentence says why. */
  no_own_memory?: string;
}
export interface Proposal { signal: Signal; says: string; loosens: boolean; error?: string; /** The pictures that the user gave with the sentence. Each goes with this spawn or tell only when its id is in `signal.pictures`. */ pictures_offered?: { id: string; name: string }[]; plan?: SpawnPlan; /** It needs what an earlier step makes, so it is checked when its turn comes. */ after_step?: number }
export interface Compiled { heard: string; turn?: string; proposals: Proposal[]; reply?: string; unclear: string | null; seconds?: number; /** The sentence was the yes or the no of the user to the proposal that waited. */ answer_to_what_waits?: "yes" | "no"; /** You let the Demiurge do each of these steps with no question. */ does_at_once?: boolean }
/** One request to a model endpoint: the one that the endpoint serves now (`served_since` is set), or one that waits in the line. */
export interface RequestInLine { id: number; who: string; cell_id?: string; model: string; since: string; served_since: string | null; first: boolean }
/** One sentence that the user said to the Demiurge at an earlier time, and what the Demiurge answered. */
export interface TurnWithTheDemiurge { id: string; at: string; heard: string; reply: string; says: string[]; applied: string[]; seconds: number; /** The pictures that the user gave with the sentence. */ pictures?: { id: string; name: string }[] }
export type ApplyResult = { ok: true; signal: Signal; did: string; result: unknown } | { ok: false; signal: Signal; error: string; did?: string };
/** What the program saw after it applied the steps of a proposal. */
export interface ReportOfSteps { done: string[]; not_done: { what: string; why: string }[]; says: string }
export interface BrowserFrame { running: boolean; url?: string; title?: string; jpeg?: string; width: number; height: number }
/** A picture of the application with a window that a workcell runs. */
export interface ApplicationFrame { running: boolean; /** The names of the applications that run, and the one that is in front. */ applications?: string[]; in_front?: string; command?: string; title?: string; jpeg?: string; width?: number; height?: number; controls?: "user" | "agent"; /** The user made the display private: there is no picture. */ private?: boolean }
export interface TranscriptEntry {
  n?: number; role: "system" | "user" | "assistant" | "tool"; content: string | null; at?: string; tool_call_id?: string;
  tool_calls?: { id: string; name: string; arguments: Record<string, any> }[];
}

/** The second door: the cockpit on the user's laptop, tablet and phone, over the local network. */
export interface OtherDevices {
  wanted: boolean; open: boolean; problem: string; address: string; also_as: string[];
  certificate: { fingerprint: string; shown_by_a_browser: string; expires: string; authority: string } | null;
}
export interface OtherDevicesWithLink extends OtherDevices { asked_from: "this computer" | "other devices"; link: string }

// ---- the session token ------------------------------------------------------------------------------------------------

const TOKEN_KEY = "shellfiend-session-token";
/** Whether this page was opened on the computer the control plane runs on, or on another device over the local network. */
export const onThisComputer = ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname);
// On this computer the token lasts as long as the tab. A phone or tablet keeps it until the user forgets other devices,
// so that it does not have to be let in again each time its browser throws the tab away.
const keep = (): Storage => (onThisComputer ? sessionStorage : localStorage);
function takeToken(): string {
  const given = /[#&]token=([0-9a-fA-F]{16,})/.exec(window.location.hash);
  if (given) {
    try { keep().setItem(TOKEN_KEY, given[1]); } catch { /* private window: keep it in memory only */ }
    // Out of the address bar and the history, so it is not copied along with a link.
    window.history.replaceState(null, "", window.location.pathname + "#/");
    return given[1];
  }
  try { return keep().getItem(TOKEN_KEY) || ""; } catch { return ""; }
}
/** A token the control plane refused is no use to keep. */
export function dropToken(): void { try { keep().removeItem(TOKEN_KEY); } catch { /* nothing kept */ } }
export const token = takeToken();

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
let onRejected: () => void = () => {};
export function whenRejected(handler: () => void): void { onRejected = handler; }

export async function call<T = any>(method: string, path: string, body?: unknown, raw?: { type: string; data: Blob }): Promise<T> {
  let response: Response | undefined;
  // Creating or destroying a machine changes this computer's network interfaces, and a browser drops the connections
  // it is in the middle of opening when that happens. Reading again is harmless, so a read is tried three times.
  for (let attempt = 0; !response; attempt++) {
    try {
      response = await fetch(path, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(raw ? { "Content-Type": raw.type } : body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: raw ? raw.data : body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      if (method !== "GET" || attempt >= 2) throw new ApiError(0, "The Demiurge did not answer.");
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!response.ok) {
    if (response.status === 401) onRejected();
    throw new ApiError(response.status, data?.error || text.slice(0, 300) || `The Demiurge answered with the status ${response.status}.`);
  }
  return data as T;
}
export const get = <T = any>(path: string) => call<T>("GET", path);
export const post = <T = any>(path: string, body: unknown = {}) => call<T>("POST", path, body);
export const remove = <T = any>(path: string) => call<T>("DELETE", path);

/** One folder of a workcell, read inside its machine as the Unix user of the workcell. */
export interface FileEntry { name: string; kind: "folder" | "file" | "link" | "other"; size: number; changed_at: string; link_to?: string; to_a_folder?: boolean }
export interface FolderOfAWorkcell { path: string; home: string; work_folder: string; entries: FileEntry[]; not_shown: number }
export interface FileOfAWorkcell { path: string; size: number; changed_at: string; kind: "text" | "image" | "binary"; text?: string; cut?: boolean }

/** The address of something that the browser gets by itself (a download, a picture), where no header carries the token. */
export function addressWithTheToken(path: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}token=${token}`;
}

export function socketUrl(path: string): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}${path}${path.includes("?") ? "&" : "?"}token=${token}`;
}

/** A plugin: code that adds to the Demiurge, to the cockpit, or to both. Only the user turns one on. */
export interface Plugin {
  id: string; name: string; description: string; version?: string; folder: string; shipped: boolean; on: boolean; problem?: string;
  server?: string; cockpit?: string; rail?: { label: string; icon?: string }; dock?: boolean; capabilities: string[];
}
