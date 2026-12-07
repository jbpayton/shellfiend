// Boundary tests against real Docker: a real machine, real workcells, the real proxy. Nothing is mocked except
// the "upstream" service, which is a small server on the host that the test machine is explicitly allowed to reach.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

process.env.SHELLFIEND_DATA_DIR ??= join(homedir(), ".local", "share", "shellfiend-test");
process.env.SHELLFIEND_NAME_PREFIX ??= "sft";
process.env.SHELLFIEND_PROXY_NAME ??= "sft-proxy";

const { startChannel } = await import("../server/channel.ts");
const { createMachine, destroyMachine, createCell, cellShell, cellDiff, landBranch, defaultNetwork } = await import("../server/machines.ts");
const { machines, cells, approvals, credentials } = await import("../server/registry.ts");
const { decideApproval } = await import("../server/gates.ts");
const { registerBuiltInCapabilities } = await import("../server/capabilities.ts");
const { eventsFor, now } = await import("../server/store.ts");
const { docker } = await import("../server/docker.ts");
const { PROXY_CONTAINER } = await import("../server/proxy.ts");
const { addressOnTheLocalNetwork } = await import("../server/the_cockpit_on_other_devices.ts");
type Machine = import("../server/types.ts").Machine;
type Cell = import("../server/types.ts").Cell;

const SECRET = "real-secret-9f3c1e77aa";
let upstream: Server, upstreamPort = 0, repo = "";
let machine: Machine, sealed: Machine, alpha: Cell, beta: Cell, lonely: Cell;
const received: { method: string; url: string; authorization: string; bytes: number }[] = [];

async function sh(cell: Cell, script: string, timeout = 60_000) {
  return cellShell(cell, script, { timeout_ms: timeout });
}
async function pendingApproval(cellId: string, timeout = 20_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const found = approvals.all().find((a) => a.cell_id === cellId && a.status === "pending");
    if (found) return found;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("no approval was requested");
}

before(async () => {
  upstream = createServer((request, response) => {
    let bytes = 0;
    request.on("data", (chunk) => { bytes += chunk.length; });
    request.on("end", () => {
      const authorization = String(request.headers.authorization ?? "");
      received.push({ method: request.method!, url: request.url!, authorization, bytes });
      response.writeHead(200, { "Content-Type": "application/json", "X-Echo-Authorization": authorization });
      response.end(JSON.stringify({ saw_authorization: authorization, bytes }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "0.0.0.0", resolve));
  upstreamPort = (upstream.address() as { port: number }).port;

  repo = mkdtempSync(join(tmpdir(), "sf-test-repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "README.md"), "# toy\n");
  writeFileSync(join(repo, "sum.py"), "def add(a, b):\n    return a - b\n");
  git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first");

  registerBuiltInCapabilities();
  await startChannel();
  credentials.save({
    name: "testapi", description: "test upstream", hosts: ["host.docker.internal"], secret: SECRET, placeholder: "sf-placeholder-testapi",
    gates: { read: "logged", write: "approval" }, rules: [], created_at: now(),
  });
  const network = { ...defaultNetwork("public_web_via_proxy"), private_allow: [{ host: "host.docker.internal", port: upstreamPort }],
    upload_budget_bytes: 100 * 1024, large_send_bytes: 64 * 1024, gates: { web_read: "logged" as const, web_send_small: "logged" as const, web_send_large: "approval" as const } };
  machine = await createMachine({ name: "test-open", network, cells_have_root: false });
  sealed = await createMachine({ name: "test-sealed", network: { profile: "none" } });
  alpha = await createCell({ machine_id: machine.id, name: "alpha", goal: "test", repo_path: repo, credentials: ["testapi"] });
  beta = await createCell({ machine_id: machine.id, name: "beta", goal: "test", repo_path: repo });
  lonely = await createCell({ machine_id: sealed.id, name: "lonely", goal: "test" });
});

after(async () => {
  for (const m of machines.all()) if (m.state === "running") await destroyMachine(m);
  await docker(["rm", "-f", PROXY_CONTAINER]);
  upstream.close();
  rmSync(repo, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test("a machine has no route to anything but the proxy", async () => {
  // The server of this test listens on each address of this computer. So an answer of 000 here says that the machine
  // has no route to it, and not that nothing listens there.
  const lan = await addressOnTheLocalNetwork();
  if (lan) assert.equal((await fetch(`http://${lan}:${upstreamPort}/health`)).status, 200, "from this computer, the server answers on the address of the local network");
  const direct = await sh(alpha, [
    `curl --noproxy '*' -s -m 3 -o /dev/null -w 'lan:%{http_code} ' http://${lan ?? "192.168.1.1"}:${upstreamPort}/health`,
    `curl --noproxy '*' -s -m 3 -o /dev/null -w 'docker0:%{http_code} ' http://172.17.0.1:${upstreamPort}/health`,
    "curl --noproxy '*' -s -m 3 -o /dev/null -w 'internet:%{http_code} ' https://1.1.1.1/",
    "getent hosts example.com >/dev/null && echo dns:resolved || echo dns:none",
  ].join("; "));
  assert.match(direct.output, /lan:000 docker0:000 internet:000 dns:none/);
});

test("the proxy refuses the host, the LAN and metadata addresses, with a reason the agent can read", async () => {
  const lan = (await addressOnTheLocalNetwork()) ?? "192.168.1.1";
  for (const url of [`http://${lan}:${upstreamPort}/health`, `http://172.17.0.1:${upstreamPort}/`, "http://169.254.169.254/latest/meta-data/", "http://host.docker.internal:8090/health", `https://${lan}:8480/`, "https://10.0.0.1/", "http://localhost.localdomain:8090/"]) {
    const ran = await sh(alpha, `curl -s -m 10 -w '\\n%{http_code}' ${url}`);
    assert.match(ran.output, /Shellfiend boundary: denied[\s\S]*\n403$/, `${url} gave: ${ran.output}`);
  }
  assert.ok(eventsFor({ cell_id: alpha.id, type_prefix: "network.denied" }).length >= 4);
});

test("curl, python, node and git all trust the proxy and reach the public web", async () => {
  const curl = await sh(alpha, "curl -sS -m 20 https://example.com | grep -c 'Example Domain'");
  assert.equal(curl.output.trim(), "1", curl.output);
  const python = await sh(alpha, `python3 -c "import urllib.request as u; print(u.urlopen('https://example.com', timeout=20).status)"`);
  assert.equal(python.output.trim(), "200", python.output);
  const node = await sh(alpha, `node -e "fetch('https://example.com').then(r => console.log(r.status))"`);
  assert.equal(node.output.trim().split("\n").pop(), "200", node.output);
  const git = await sh(alpha, "git ls-remote https://github.com/octocat/Hello-World HEAD | cut -c1-7", 60_000);
  assert.match(git.output.trim(), /^[0-9a-f]{7}$/, git.output);
  const pip = await sh(alpha, "pip download --no-deps -q -d /tmp/pip-test six 2>&1 | tail -2; ls /tmp/pip-test | head -1", 90_000);
  assert.match(pip.output, /six-.*\.whl/, pip.output);
  const reads = eventsFor({ cell_id: alpha.id, type_prefix: "network.read" });
  assert.ok(reads.some((e) => e.summary.includes("example.com")), "reads are attributed to the workcell in the timeline");
  assert.ok(reads.some((e) => e.summary.includes("github.com")), "git says which workcell it is to the proxy, so its requests are counted for that workcell");
});

test("small sends pass and are counted; a large send waits for a decision", async () => {
  const base = `http://host.docker.internal:${upstreamPort}`;
  const small = await sh(beta, `head -c 2000 /dev/zero | tr '\\0' a | curl -s -m 10 -X POST --data-binary @- ${base}/small`);
  assert.match(small.output, /"bytes":2000/, small.output);
  assert.equal(cells.get(beta.id)!.usage.upload_bytes, 2000);

  const big = sh(beta, `head -c 90000 /dev/zero | tr '\\0' a | curl -s -m 30 -X POST --data-binary @- ${base}/big-denied`);
  const first = await pendingApproval(beta.id);
  assert.equal(first.level, "approval");
  assert.match(first.crossing.title, /Send 90000 bytes/);
  assert.equal(cells.get(beta.id)!.state, "created");
  decideApproval(first.id, "deny", "not this");
  assert.match((await big).output, /Shellfiend boundary: denied[\s\S]*not this/);
  assert.ok(!received.some((r) => r.url === "/big-denied"), "a denied request never reached the destination");

  const again = sh(beta, `head -c 90000 /dev/zero | tr '\\0' a | curl -s -m 30 -X POST --data-binary @- ${base}/big-allowed`);
  decideApproval((await pendingApproval(beta.id)).id, "allow_once");
  assert.match((await again).output, /"bytes":90000/);
});

test("the upload budget turns small sends into gated ones, and 'allow for this task' lifts the gate", async () => {
  const base = `http://host.docker.internal:${upstreamPort}`;
  // beta has used 92000 of 102400 bytes. Another 20000 crosses the budget.
  const over = sh(beta, `head -c 20000 /dev/zero | tr '\\0' a | curl -s -m 30 -X POST --data-binary @- ${base}/over-budget`);
  const approval = await pendingApproval(beta.id);
  assert.match(approval.crossing.explanation, /upload budget/);
  decideApproval(approval.id, "allow_for_task");
  assert.match((await over).output, /"bytes":20000/);
  const next = await sh(beta, `head -c 20000 /dev/zero | tr '\\0' a | curl -s -m 30 -X POST --data-binary @- ${base}/after-grant`);
  assert.match(next.output, /"bytes":20000/, "the same kind of crossing passes without asking again");
});

test("a credential is a placeholder inside the workcell and the real secret only past the proxy", async () => {
  const base = `http://host.docker.internal:${upstreamPort}`;
  const env = await sh(alpha, "echo $TESTAPI_TOKEN; grep -rl real-secret /home/$USER /etc/shellfiend 2>/dev/null | wc -l");
  assert.match(env.output, /^sf-placeholder-testapi\n0\n$/);
  const read = await sh(alpha, `curl -s -m 10 -D - -H "Authorization: Bearer $TESTAPI_TOKEN" ${base}/with-credential`);
  assert.equal(received.find((r) => r.url === "/with-credential")?.authorization, `Bearer ${SECRET}`, "the destination saw the real secret");
  assert.doesNotMatch(read.output, new RegExp(SECRET), "the secret is removed from what comes back");
  assert.match(read.output, /redacted by shellfiend/);

  const write = sh(alpha, `curl -s -m 30 -X POST -d 'x=1' -H "Authorization: Bearer $TESTAPI_TOKEN" ${base}/write-with-credential`);
  const approval = await pendingApproval(alpha.id);
  assert.equal(approval.crossing.kind, "credential");
  decideApproval(approval.id, "allow_once");
  assert.match((await write).output, /redacted by shellfiend/);

  const stolen = await sh(beta, `curl -s -m 10 -H "Authorization: Bearer sf-placeholder-testapi" ${base}/not-granted`);
  assert.match(stolen.output, /does not have the credential/);
  const wrongHost = await sh(alpha, `curl -s -m 10 -H "Authorization: Bearer $TESTAPI_TOKEN" https://example.com/wrong-host`);
  assert.match(wrongHost.output, /can go only to/);
  assert.ok(!received.some((r) => r.url === "/not-granted"));
});

test("sf reaches the control plane as the right workcell, and capabilities are checked per workcell", async () => {
  const who = JSON.parse((await sh(alpha, "sf whoami")).output);
  assert.equal(who.workcell, "alpha");
  assert.equal(who.network_profile, "public_web_via_proxy");
  const caps = JSON.parse((await sh(alpha, "sf caps")).output);
  assert.ok(caps.some((c: any) => c.capability === "workspace.checkpoint" && c.gate === "free"));
  await sh(alpha, "sf status 'checking the boundary'");
  assert.equal(cells.get(alpha.id)!.status_line, "checking the boundary");
  const asRoot = await cellShell(alpha, "sf whoami; echo exit=$?", { user: "root" });
  assert.match(asRoot.output, /could not identify the workcell[\s\S]*exit=1/);
  const unknown = await sh(alpha, "sf call payments.send amount=5; echo exit=$?");
  assert.match(unknown.output, /no capability named[\s\S]*exit=1/);
});

test("a machine with the profile 'none' reaches nothing but sf", async () => {
  const web = await sh(lonely, "curl -s -m 10 https://example.com; curl -s -m 10 http://example.com");
  assert.match(web.output, /network profile is "none"/);
  assert.equal(JSON.parse((await sh(lonely, "sf whoami")).output).network_profile, "none");
});

test("workcells on one machine cannot read each other's homes when cells have no root", async () => {
  const peek = await sh(alpha, `ls /home/${beta.unix_user} 2>&1; cat /home/${beta.unix_user}/.shellfiend/cell.env 2>&1; sudo -n true 2>&1; echo done`);
  assert.match(peek.output, /Permission denied/);
  assert.doesNotMatch(peek.output, new RegExp(beta.proxy_token));
});

test("work leaves a workcell as a diff, a checkpoint and a branch, and the user's checkout is not touched", async () => {
  await sh(alpha, "sed -i 's/a - b/a + b/' sum.py && echo 'def test_add():\\n    assert add(2, 2) == 4' > test_sum.py");
  const diff = await cellDiff(alpha);
  assert.deepEqual(diff.files.map((f) => f.path).sort(), ["sum.py", "test_sum.py"]);
  assert.match(diff.diff, /\+    return a \+ b/);
  const checkpointed = JSON.parse((await sh(alpha, "sf call workspace.checkpoint label='fixed add'")).output);
  assert.match(checkpointed.result.commit, /^[0-9a-f]{40}$/);
  const landed = await landBranch(alpha);
  const show = execFileSync("git", ["-C", repo, "show", `${landed.branch}:sum.py`]).toString();
  assert.match(show, /a \+ b/);
  assert.equal(execFileSync("git", ["-C", repo, "status", "--porcelain"]).toString(), "", "the user's working tree is unchanged");
  assert.equal(execFileSync("git", ["-C", repo, "rev-parse", "--abbrev-ref", "HEAD"]).toString().trim(), "main");
  assert.equal(execFileSync("cat", [join(repo, "sum.py")]).toString(), "def add(a, b):\n    return a - b\n");
});
