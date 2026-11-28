// Shellfiend: Doomroom Overdrive. Start the control plane: the records, the proxy channel, the broker and the API.
import { ensureDefaults } from "./registry.ts";
import { openMemory } from "./memory.ts";
import { registerBuiltInCapabilities } from "./capabilities.ts";
import { registerCapabilitiesForStandingUpWorkcells } from "./workcells_standing_up_workcells.ts";
import { registerExtensionCapabilities, restoreInstalledExtensions } from "./extensions.ts";
import { registerBrowserCapability } from "./browser.ts";
import { registerCapabilityForAskingTheUser } from "./a_workcell_asks_for_the_user.ts";
import { registerCapabilitiesForMemoryStores, startCapturingForMemoryStores } from "./memory_stores.ts";
import { startChannel } from "./channel.ts";
import { registerCapabilitiesForChannels, startGateways } from "./channels_for_agents_people_and_gateways.ts";
import { ensureProxy } from "./proxy.ts";
import { reconcile } from "./machines.ts";
import { expireStaleApprovals } from "./gates.ts";
import { startWatchingForAttention } from "./workcells_that_need_attention.ts";
import { startApi } from "./api.ts";
import { DATA_DIR, emit } from "./store.ts";

openMemory();
ensureDefaults();
registerBuiltInCapabilities();
registerCapabilitiesForStandingUpWorkcells();
registerExtensionCapabilities();
registerBrowserCapability();
registerCapabilityForAskingTheUser();
registerCapabilitiesForMemoryStores();
registerCapabilitiesForChannels();
startCapturingForMemoryStores();
await startChannel();
await ensureProxy();
await reconcile();
startGateways();
restoreInstalledExtensions();
expireStaleApprovals();
startWatchingForAttention();
const { url } = await startApi();
emit("control.started", "The Demiurge started", {}, { data: DATA_DIR });
console.log(`Shellfiend: Doomroom Overdrive\n  data   ${DATA_DIR}\n  open   ${url}`);

// A failure in one workcell's handling must not take the control plane, and everyone else's work, down with it.
process.on("unhandledRejection", (error) => console.error("unhandled rejection", error));
process.on("uncaughtException", (error) => console.error("uncaught exception", error));
