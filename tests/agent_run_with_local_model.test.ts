// One whole run: a workcell with the configured local model fixes a bug in a toy repository, and the control
// plane confirms the tests itself. Skipped when no model server answers.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellDiff } = await import("../server/machines.ts");
const { machines, cells, models, ensureDefaults } = await import("../server/registry.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { startAgent, isRunning } = await import("../server/agent/loop.ts");
const { eventsFor } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");

ensureDefaults();
const model = models.get("local")!;
const modelAnswers = await fetch(`${model.base_url}/models`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
let repo = "";

before(async () => {
  if (!modelAnswers) return;
  repo = mkdtempSync(join(tmpdir(), "sf-test-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "README.md"), "# pricing\n\nRun the tests with `python3 -m unittest -q`.\n");
  writeFileSync(join(repo, "pricing.py"), 'def total(prices, discount_percent=0):\n    """Sum of prices with a percentage discount applied."""\n    subtotal = sum(prices)\n    return subtotal - discount_percent\n');
  writeFileSync(join(repo, "test_pricing.py"), "import unittest\nfrom pricing import total\n\nclass T(unittest.TestCase):\n    def test_no_discount(self):\n        self.assertEqual(total([10, 20]), 30)\n    def test_discount(self):\n        self.assertEqual(total([100, 100], discount_percent=10), 180)\n\nif __name__ == '__main__':\n    unittest.main()\n");
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first"]);
  registerBuiltInCapabilities();
  await startChannel();
});

after(async () => {
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  if (repo) rmSync(repo, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("a workcell fixes a failing test with only a bash tool, and the control plane confirms it", { skip: !modelAnswers && "no model server answers", timeout: 600_000 }, async () => {
  const machine = await createMachine({ name: "agent-test", network: { profile: "package_registries_via_proxy" } });
  const cell = await createCell({ machine_id: machine.id, name: "fix-discount", repo_path: repo, limits: { max_turns: 30, max_minutes: 8 },
    goal: "The test suite in this repository is failing. Find the bug, fix it, make sure the tests pass, and commit the fix." });
  startAgent(cell.id);
  while (isRunning(cell.id)) await new Promise((r) => setTimeout(r, 500));
  const done = cells.get(cell.id)!;
  console.log(`state=${done.state} turns=${done.usage.turns} tokens=${done.usage.prompt_tokens}+${done.usage.completion_tokens}`);
  console.log(`result: ${done.result}`);
  console.log(eventsFor({ cell_id: cell.id, limit: 200 }).map((e) => `  ${e.type}: ${e.summary.slice(0, 150)}`).join("\n"));
  assert.equal(done.state, "finished");
  const diff = await cellDiff(done);
  assert.ok(diff.files.some((f) => f.path === "pricing.py"), "pricing.py was changed");
  const verified = await (await import("../server/agent/loop.ts")).runTests(done, "python3 -m unittest -q", "the test's own check");
  assert.equal(verified.passed, true, verified.summary);
});
