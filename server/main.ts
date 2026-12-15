// Shellfiend: Doomroom Overdrive. Start the control plane: the records, the proxy channel, the broker and the API.
import { ensureDefaults } from "./registry.ts";
import { openMemory } from "./memory.ts";
import { registerBuiltInCapabilities } from "./capabilities.ts";
import { registerCapabilitiesForStandingUpWorkcells } from "./workcells_standing_up_workcells.ts";
import { registerWebSearch } from "./web_search_through_a_search_provider.ts";
import { registerLookingAtPictures } from "./an_agent_looks_at_a_picture.ts";
import { registerRepositoriesForAgents } from "./the_repositories_of_the_user.ts";
import { startToolsOfMcpServers } from "./tools_of_mcp_servers.ts";
import { registerExtensionCapabilities, restoreInstalledExtensions } from "./extensions.ts";
import { registerSkillCapabilities } from "./the_library_of_personas_and_skills.ts";
import { registerBrowserCapability } from "./browser.ts";
import { registerApplicationCapability } from "./applications_with_a_window.ts";
import { registerRecipesFromSetupAgents } from "./a_setup_agent_installs_an_application.ts";
import { registerCapabilityForAskingTheUser } from "./a_workcell_asks_for_the_user.ts";
import { registerCapabilitiesForMemoryStores, startCapturingForMemoryStores, watchTheClockForTheDailyPasses } from "./memory_stores.ts";
import { registerCapabilitiesForLookingIntoMemoryStores } from "./looking_into_memory_stores.ts";
import { startChannel } from "./channel.ts";
import { registerCapabilitiesForChannels, startGateways } from "./channels_for_agents_people_and_gateways.ts";
import { ensureProxy } from "./proxy.ts";
import { dockerThatIsTooOld, OLDEST_DOCKER } from "./docker.ts";
import { reconcile } from "./machines.ts";
import { registerCapabilitiesForTimeSignals, registerCapabilityForTellingTheUser, startTimeSignals } from "./persistent_agents_and_time_signals.ts";
import { startTheDemiurgeOnChannels } from "./the_demiurge_on_a_channel.ts";
import { AFTER_THE_DEMIURGE_STARTED_AGAIN, startAgent } from "./agent/loop.ts";
import { expireStaleApprovals } from "./gates.ts";
import { startWatchingForAttention } from "./workcells_that_need_attention.ts";
import { startApi } from "./api.ts";
import { startPlugins } from "./plugins.ts";
import { DATA_DIR, emit } from "./store.ts";

openMemory();
ensureDefaults();
registerBuiltInCapabilities();
registerCapabilitiesForStandingUpWorkcells();
registerWebSearch();
registerLookingAtPictures();
registerRepositoriesForAgents();
startToolsOfMcpServers();
registerExtensionCapabilities();
registerSkillCapabilities();
registerCapabilitiesForTimeSignals();
registerCapabilityForTellingTheUser();
registerBrowserCapability();
registerApplicationCapability();
registerRecipesFromSetupAgents();
registerCapabilityForAskingTheUser();
registerCapabilitiesForMemoryStores();
registerCapabilitiesForLookingIntoMemoryStores();
registerCapabilitiesForChannels();
startCapturingForMemoryStores();
watchTheClockForTheDailyPasses();
const tooOld = await dockerThatIsTooOld();
if (tooOld) {
  console.error(`Shellfiend needs Docker ${OLDEST_DOCKER} or later. This computer has Docker ${tooOld}.\nWith an older Docker, a machine can get past its network boundary: its network has a gateway to this computer, and its resolver can send questions out. Install a later Docker, and start Shellfiend again.`);
  process.exit(1);
}
await startPlugins();
await startChannel();
await ensureProxy();
const wereAtWork = await reconcile();
startGateways();
startTheDemiurgeOnChannels();
restoreInstalledExtensions();
expireStaleApprovals();
startWatchingForAttention();
const { url } = await startApi();
emit("control.started", "The Demiurge started", {}, { data: DATA_DIR });
// Agents that were at work when the Demiurge stopped continue from their kept conversation.
for (const cell of wereAtWork) {
  emit("cell.continued", `${cell.name} continues its work after the Demiurge started again`, { machine_id: cell.machine_id, cell_id: cell.id });
  startAgent(cell.id, AFTER_THE_DEMIURGE_STARTED_AGAIN);
}
startTimeSignals();
console.log(`Shellfiend: Doomroom Overdrive\n  data   ${DATA_DIR}\n  open   ${url}`);

// A failure in one workcell's handling must not take the control plane, and everyone else's work, down with it.
process.on("unhandledRejection", (error) => console.error("unhandled rejection", error));
process.on("uncaughtException", (error) => console.error("uncaught exception", error));
