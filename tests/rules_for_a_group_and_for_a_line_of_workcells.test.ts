// Who decides can be said in four places: for one workcell, for a workcell together with the ones it stands up (its
// line), for a named group, and for every workcell. The nearest place wins. No Docker here: the rules are read from
// the control plane's own records, so the records are written directly.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { cells, decidingAgents, ensureDefaults } = await import("../server/registry.ts");
const { newId, now, put } = await import("../server/store.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { registerCapabilityForAskingTheUser } = await import("../server/a_workcell_asks_for_the_user.ts");
const { applySignal, describeSignal, loosens } = await import("../server/signals.ts");
const { groups, rulesFromAbove, rulesOfGroup, rulesOfGroups, saveStanding, standing, whereItWasSet, whoDecides } = await import("../server/deciders.ts");
const { planSpawn } = await import("../server/spawn.ts");
type Cell = import("../server/types.ts").Cell;

const MACHINE = "m_no_machine_for_rule_tests";
const made: string[] = [];
const SEND = "web.send:example.com", PR = "capability:github.pr.create_draft";
const standingBefore = (ensureDefaults(), standing());
const groupsBefore = rulesOfGroups();

function record(name: string, more: Partial<Cell> = {}): Cell {
  const cell: Cell = {
    id: newId("wc"), machine_id: MACHINE, name, goal: "a goal", unix_user: `cell-${name}`, uid: 0, proxy_token: "", workspace: null, model: "local",
    capabilities: { "github.pr.create_draft": "logged" }, credentials: [], task_grants: [], who_decides: {}, who_decides_for_its_line: {}, group: null, open_repositories: [], memory: { reads: [], writes: [] },
    limits: { max_turns: 30, max_minutes: 60, max_tokens: 4_000_000, max_workcells_stood_up: 4 }, state: "finished", status_line: "", waiting_on: null,
    usage: { turns: 1, prompt_tokens: 1000, completion_tokens: 100, upload_bytes: 0, download_bytes: 0, requests: 0 },
    tests: null, result: null, created_at: now(), started_at: now(), ended_at: now(), parent_cell: null, stood_up_by: null, ...more,
  };
  made.push(cell.id);
  return cells.save(cell);
}
const fresh = (cell: Cell) => cells.get(cell.id)!;
/** Who decides a held send from this workcell, and where that was said. */
const asked = (cell: Cell, key = SEND) => { const decider = whoDecides(fresh(cell), key, "approval"); return [decider.who, whereItWasSet(decider, fresh(cell))]; };

before(() => {
  registerBuiltInCapabilities();
  registerCapabilityForAskingTheUser();
  decidingAgents.save({ id: "night-watch", name: "Night Watch", model: "local", instructions: "Allow what the goal names.", created_at: now() });
});

beforeEach(() => {
  saveStanding({ ...standing(), who_decides: {} });
  put("setting", "rules_of_groups", { value: {} });
});

after(() => {
  for (const id of made) cells.drop(id);
  decidingAgents.drop("night-watch");
  saveStanding(standingBefore);
  put("setting", "rules_of_groups", { value: groupsBefore });
});

test("the nearest place that speaks wins: the workcell, then its line, then its group, then every workcell", async () => {
  const lead = record("lead-of-the-line", { group: "night-shift" });
  const helper = record("helper-of-the-lead", { group: "night-shift", stood_up_by: lead.id });
  const helpersHelper = record("helper-of-the-helper", { group: "night-shift", stood_up_by: helper.id });
  const alone = record("stands-alone");

  assert.deepEqual(asked(helpersHelper), ["me", ""], "with nothing said, a held request waits for the user");

  await applySignal({ type: "set_who_decides", about: "everything", who: "nobody" }, "test");
  assert.deepEqual(asked(helpersHelper), ["nobody", "set for every workcell"]);
  assert.deepEqual(asked(alone), ["nobody", "set for every workcell"]);

  // A group speaks before the standing settings.
  const forGroup = { type: "set_who_decides", group: "Night Shift", about: SEND, who: "Night Watch" };
  assert.match(describeSignal(forGroup), /^For the workcells of the group night-shift, now and later \(3 workcells now: .*\): sends to example\.com: /);
  assert.equal(loosens(forGroup), true, "handing a decision to an agent widens what happens without the user");
  await applySignal(forGroup, "test");
  assert.deepEqual(rulesOfGroup("night-shift").who_decides, { [SEND]: "night-watch" });
  assert.deepEqual(asked(helpersHelper), ["night-watch", "set for the group night-shift"]);
  assert.deepEqual(asked(alone), ["nobody", "set for every workcell"], "a workcell outside the group is not touched");
  assert.deepEqual(asked(helpersHelper, PR), ["nobody", "set for every workcell"], "the group spoke only of sends to example.com");

  // A line speaks before a group, and the nearest workcell above speaks first.
  const forLine = { type: "set_who_decides", cell: lead.name, with_those_it_stood_up: true, about: "web", who: "me" };
  assert.match(describeSignal(forLine), /^For lead-of-the-line and the workcells that it makes, now and later \(2 workcells so far: /);
  assert.equal(loosens(forLine), false);
  await applySignal(forLine, "test");
  assert.deepEqual(fresh(lead).who_decides_for_its_line, { "web.*": "me" });
  assert.deepEqual(fresh(lead).who_decides, {}, "a rule for the line is kept apart from a rule for the workcell alone");
  assert.deepEqual(asked(lead), ["me", "set for this workcell and the workcells that it makes"]);
  assert.deepEqual(asked(helpersHelper), ["me", "set for lead-of-the-line and the workcells that it makes"]);
  await applySignal({ type: "set_who_decides", cell: helper.name, with_those_it_stood_up: "yes", about: "web", who: "nobody" }, "test");
  assert.deepEqual(asked(helpersHelper), ["nobody", "set for helper-of-the-lead and the workcells that it makes"]);
  assert.deepEqual(asked(lead), ["me", "set for this workcell and the workcells that it makes"], "a rule further down the line does not reach up");

  // The workcell's own word comes before all of it.
  await applySignal({ type: "set_who_decides", cell: helpersHelper.name, about: SEND, who: "Night Watch" }, "test");
  assert.deepEqual(asked(helpersHelper), ["night-watch", "set for this workcell"]);

  // What reaches a workcell from above is listed for the cockpit, nearest first.
  assert.deepEqual(rulesFromAbove(fresh(helpersHelper)).map((rule) => [rule.set_by, rule.set_on, rule.key, rule.who]), [
    ["line", "helper-of-the-lead", "web.*", "nobody"], ["line", "lead-of-the-line", "web.*", "me"], ["group", "night-shift", SEND, "night-watch"],
  ]);

  // Back to the default in one place uncovers the next place.
  await applySignal({ type: "set_who_decides", cell: helpersHelper.name, about: SEND, who: "default" }, "test");
  await applySignal({ type: "set_who_decides", cell: helper.name, with_those_it_stood_up: true, about: "web", who: "default" }, "test");
  assert.deepEqual(asked(helpersHelper), ["me", "set for lead-of-the-line and the workcells that it makes"]);
  const back = { type: "set_who_decides", cell: lead.name, with_those_it_stood_up: true, about: "web", who: "default" };
  assert.equal(loosens(back), true, "taking away a rule that named the user hands the decision to whoever is next");
  await applySignal(back, "test");
  assert.deepEqual(asked(helpersHelper), ["night-watch", "set for the group night-shift"]);

  // Removing a deciding agent takes it out of the rules of groups and lines too: what it decided goes back to the user.
  await applySignal({ type: "set_who_decides", cell: helper.name, with_those_it_stood_up: true, about: PR, who: "Night Watch" }, "test");
  assert.deepEqual(asked(helpersHelper, PR), ["night-watch", "set for helper-of-the-lead and the workcells that it makes"]);
  await applySignal({ type: "remove_deciding_agent", name: "Night Watch" }, "test");
  assert.deepEqual(fresh(helper).who_decides_for_its_line, {});
  assert.deepEqual(rulesOfGroups(), {}, "a group with no rule left is not kept");
  assert.deepEqual(groups().find((group) => group.name === "night-shift")?.workcells.length, 3, "it is still a group while workcells are in it");
  await applySignal({ type: "set_who_decides", about: "everything", who: "default" }, "test");
});

test("workcells are put in a group and taken out, alone or with the ones they stood up", async () => {
  const lead = record("lead-to-be-grouped");
  const helper = record("helper-to-be-grouped", { stood_up_by: lead.id });
  const other = record("another-to-be-grouped");

  assert.throws(() => describeSignal({ type: "set_group", cell: lead.name, name: "all" }), /"all" cannot be the name of a group/);
  assert.throws(() => describeSignal({ type: "set_group", cell: lead.name, name: "none" }), /is not in a group/);
  assert.throws(() => describeSignal({ type: "set_who_decides", cell: lead.name, group: "release", about: "web", who: "me" }), /name a workcell or a group, not both/);

  const join = { type: "set_group", cell: lead.name, with_those_it_stood_up: true, name: "Release Crew" };
  assert.match(describeSignal(join), /^Put lead-to-be-grouped and the one workcell that it made \(helper-to-be-grouped\) in the group release-crew\. The group has no rules on who decides yet$/);
  assert.equal(loosens(join), false);
  await applySignal(join, "test");
  assert.deepEqual([fresh(lead).group, fresh(helper).group, fresh(other).group], ["release-crew", "release-crew", null]);

  // Joining a group whose rules hand decisions away from the user is marked as widening.
  await applySignal({ type: "set_who_decides", group: "release-crew", about: "everything", who: "nobody" }, "test");
  const joinsLate = { type: "set_group", cell: other.name, name: "release-crew" };
  assert.equal(loosens(joinsLate), true);
  assert.match(describeSignal(joinsLate), /What the group says about who decides holds for it from now on: /);
  await applySignal(joinsLate, "test");
  assert.equal(whoDecides(fresh(other), SEND, "approval").who, "nobody");

  const leave = { type: "set_group", cell: other.name, name: "none" };
  assert.match(describeSignal(leave), /^Take another-to-be-grouped out of the group release-crew\./);
  await applySignal(leave, "test");
  assert.equal(fresh(other).group, null);
  assert.equal(whoDecides(fresh(other), SEND, "approval").who, "me");

  // Leaving a group that gave decisions to the user is widening too.
  await applySignal({ type: "set_who_decides", group: "release-crew", about: "everything", who: "me" }, "test");
  assert.equal(loosens({ type: "set_group", cell: lead.name, name: "none" }), true);
  await applySignal({ type: "set_who_decides", group: "release-crew", about: "everything", who: "default" }, "test");
});

test("a gate is set for a group or a line at once, and a group keeps it for the workcells created in it later", async () => {
  const lead = record("lead-with-gates", { group: "gated-crew" });
  const helper = record("helper-with-gates", { group: "gated-crew", stood_up_by: lead.id });
  const outside = record("outside-the-gated-crew");

  const forGroup = { type: "set_capability_gate", group: "gated-crew", capability: "github.pr.create_draft", gate: "approval" };
  assert.match(describeSignal(forGroup), /^Gate github\.pr\.create_draft as "approval" for the 2 workcells of the group gated-crew \(.*\), and start with that gate for workcells made in that group from now on$/);
  assert.equal(loosens(forGroup), false, "a stricter gate widens nothing");
  await applySignal(forGroup, "test");
  assert.deepEqual([lead, helper, outside].map((cell) => fresh(cell).capabilities["github.pr.create_draft"]), ["approval", "approval", "logged"]);
  assert.deepEqual(rulesOfGroup("gated-crew").capability_gates, { "github.pr.create_draft": "approval" });
  assert.equal(loosens({ ...forGroup, gate: "free" }), true);

  // A workcell planned into the group starts with the group's gate; one planned outside it does not.
  const inGroup = await planSpawn({ goal: "anything", network: "none", group: "Gated Crew" });
  assert.equal(inGroup.group, "gated-crew");
  assert.ok(inGroup.capability_map.gated.some((entry) => entry.label === "github.pr.create_draft"), "held for a decision in the group");
  const elsewhere = await planSpawn({ goal: "anything", network: "none" });
  assert.equal(elsewhere.group, null);
  assert.ok(elsewhere.capability_map.allowed.some((entry) => entry.label === "github.pr.create_draft"), "and not held anywhere else");
  // What the request itself says still comes last.
  const overridden = await planSpawn({ goal: "anything", network: "none", group: "gated-crew", capabilities: { "github.pr.create_draft": "denied" } });
  assert.ok(overridden.capability_map.denied.some((entry) => entry.label === "github.pr.create_draft"));

  // The group's rules on who decides are shown in the plan.
  await applySignal({ type: "set_who_decides", group: "gated-crew", about: "web", who: "nobody" }, "test");
  assert.deepEqual((await planSpawn({ goal: "anything", network: "none", group: "gated-crew" })).group_says.map((rule) => [rule.key, rule.who]), [["web.*", "nobody"]]);

  // For a line: the workcell and the ones it stood up, and nobody else.
  const forLine = { type: "set_capability_gate", cell: lead.name, with_those_it_stood_up: true, capability: "github.pr.create_draft", gate: "denied" };
  assert.match(describeSignal(forLine), /^Take github\.pr\.create_draft away from lead-with-gates and the one workcell that it made \(helper-with-gates\)$/);
  assert.equal(loosens(forLine), false);
  await applySignal(forLine, "test");
  assert.deepEqual([lead, helper, outside].map((cell) => fresh(cell).capabilities["github.pr.create_draft"]), [undefined, undefined, "logged"]);

  // Asking the user is given like any capability, to one workcell or to a group.
  assert.ok(!elsewhere.capability_map.allowed.some((entry) => entry.label === "user.ask"), "a new workcell may not ask for the user unless it is given that");
  const mayAsk = { type: "set_capability_gate", group: "gated-crew", capability: "user.ask", gate: "free" };
  assert.equal(loosens(mayAsk), true);
  await applySignal(mayAsk, "test");
  assert.deepEqual([lead, helper, outside].map((cell) => fresh(cell).capabilities["user.ask"]), ["free", "free", undefined]);
  assert.ok((await planSpawn({ goal: "anything", network: "none", group: "gated-crew" })).capability_map.allowed.some((entry) => entry.label === "user.ask"));

  // Signals that only make sense for one workcell say so.
  assert.throws(() => describeSignal({ type: "checkpoint", group: "gated-crew" }), /"checkpoint" cannot be given to a group\. It needs one workcell/);
  assert.throws(() => describeSignal({ type: "pause", group: "nobody-is-in-this" }), /no workcell is in the group "nobody-is-in-this"/);
  put("setting", "rules_of_groups", { value: {} });
});
