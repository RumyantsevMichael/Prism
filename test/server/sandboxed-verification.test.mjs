import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BILLING, CLAUDE_CODE, CODEX, DESIGNER, DISCOVERER, IMPLEMENTER, INITIATIVE, ORCHESTRATOR, TWO_BILLING, answer, billingDiscovery, command, commitAll, coordination, discoveryProject, node, plannedAndStarted, prismServer, setAutonomy } from "./fixtures/test-commands.mjs";
import { runLog } from "./fixtures/components.mjs";

// Requirements: docs/requirements/test-discovery.md §9, §10, §11.
// Contract: docs/plans/slice-test-selection/slice.md clauses 26-31.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-sandboxed-verification-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const onPath = (name) => {
  try { execFileSync(process.platform === "win32" ? "where" : "which", [name], { stdio: "ignore" }); return true; } catch { return false; }
};
// Whether this machine can start the platform sandbox that Prism runs a command in: bubblewrap on Linux, sandbox-exec on macOS.
const platformSandbox = process.platform === "linux" ? onPath("bwrap") && (() => { try { execFileSync("bwrap", ["--ro-bind", "/", "/", "true"], { stdio: "ignore" }); return true; } catch { return false; } })() : process.platform === "darwin" && onPath("sandbox-exec");

/** A Claude Code user settings folder and, when given, the project's .claude/settings.json, for a server that Claude Code started. */
async function claudeSettings(context, root, project) {
  const config = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-claude-config-")));
  context.after(() => rm(config, { recursive: true, force: true }));
  if (project !== undefined) {
    await mkdir(path.join(root, ".claude"), { recursive: true });
    await writeFile(path.join(root, ".claude/settings.json"), `${JSON.stringify(project)}\n`);
  }
  return { CLAUDE_CONFIG_DIR: config };
}

// A project whose billing command autonomy decided, the billing slice started, and a server that the given harness started.
async function ready(context, { clientInfo = CODEX, env = {}, project, plan = BILLING, capabilities, argv, beforeServer } = {}) {
  const root = await discoveryProject(context);
  await setAutonomy(root, "full");
  const settings = clientInfo === CLAUDE_CODE ? await claudeSettings(context, root, project) : {};
  if (beforeServer) await beforeServer(root);
  const server = await prismServer(context, root, { clientInfo, env: { ...settings, ...env }, capabilities, argv });
  await server.update(DESIGNER, [{ op: "claim", slug: INITIATIVE }]);
  await server.tool(DISCOVERER, "record_test_command", billingDiscovery(beforeServer ? { command: `${node} ../../probe.mjs` } : {}));
  await plannedAndStarted(server, root, plan);
  return { root, server };
}

const verify = (server, slice = "billing-totals", extra = {}) => server.tool(IMPLEMENTER, "verify_slice", { initiative: INITIATIVE, slice, ...extra });

test("clauses 26, 27: a Claude Code session without its sandbox runs the recorded command without asking", async (context) => {
  const runs = await runLog(context);
  const { root, server } = await ready(context, { clientInfo: CLAUDE_CODE, project: { sandbox: { enabled: false } } });
  const passed = await verify(server);
  assert.equal(passed.status, "passed", passed.outputTail ?? passed.message);
  assert.deepEqual(passed.sandbox, { state: "none", harness: "Claude Code", source: "settings", kept: "none" });
  assert.deepEqual((await coordination(root)).pending ?? [], [], "nothing was asked");
  assert.deepEqual((await runs()).map((entry) => entry.name), ["billing"]);
  const run = JSON.parse(await readFile(path.join(root, passed.run), "utf8"));
  assert.deepEqual(run.sandbox, passed.sandbox);
});

test("clause 26: Claude Code without any sandbox setting runs without its sandbox", async (context) => {
  const { server } = await ready(context, { clientInfo: CLAUDE_CODE });
  const passed = await verify(server);
  assert.equal(passed.status, "passed", passed.message);
  assert.equal(passed.sandbox.state, "none");
});

test("clauses 26, 28: a server that runs inside the harness's sandbox runs the command as it is", async (context) => {
  for (const env of [{ SANDBOX_RUNTIME: "1" }, { CODEX_SANDBOX: "seatbelt" }]) {
    const { server } = await ready(context, { env });
    const passed = await verify(server);
    assert.equal(passed.status, "passed", passed.message);
    assert.deepEqual(passed.sandbox, { state: "sandboxed", harness: "codex-mcp-client", source: "inherited", kept: "inherited" });
  }
});

test("clause 26: PRISM_HARNESS_SANDBOX in the server's environment states the sandbox for any harness", async (context) => {
  const other = { name: "another-harness", version: "1.0.0" };
  const none = await ready(context, { clientInfo: other, env: { PRISM_HARNESS_SANDBOX: "none" } });
  const ran = await verify(none.server);
  assert.equal(ran.status, "passed", ran.message);
  assert.deepEqual(ran.sandbox, { state: "none", harness: "another-harness", source: "environment", kept: "none" });
  const inherited = await ready(context, { clientInfo: other, env: { PRISM_HARNESS_SANDBOX: "inherited" } });
  assert.deepEqual((await verify(inherited.server)).sandbox, { state: "sandboxed", harness: "another-harness", source: "environment", kept: "inherited" });
});

test("clauses 26, 30, 31: a harness whose sandbox Prism cannot tell asks once for each command and folder on this machine", async (context) => {
  const data = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-sandbox-ask-data-")));
  context.after(() => rm(data, { recursive: true, force: true }));
  const { root, server } = await ready(context, { env: { PLUGIN_DATA: data }, plan: TWO_BILLING });
  const asked = await verify(server);
  assert.equal(asked.status, "approval_needed");
  assert.deepEqual(asked.sandbox, { state: "unknown", harness: "codex-mcp-client", source: "none", kept: null, reason: "unknown" });
  const gate = (await coordination(root)).pending.find((pending) => pending.id === asked.gateId);
  assert.ok(gate.question.includes(command("billing")) && gate.question.includes("packages/billing"));
  assert.match(gate.context, /sandbox/i);
  await answer(root, asked.gateId, "allow");
  const passed = await verify(server, "billing-totals", { approvalGate: asked.gateId });
  assert.equal(passed.status, "passed", passed.message);
  assert.equal(passed.sandbox.kept, "approved");
  await server.update(ORCHESTRATOR, [{ op: "set_status", slug: "billing-refunds", status: "in-progress" }]);
  const again = await verify(server, "billing-refunds");
  assert.equal(again.status, "passed", "the same command in the same folder runs without asking again on this machine");
  assert.equal(again.sandbox.kept, "approved");
});

test("clause 30: a declined command does not run", async (context) => {
  const runs = await runLog(context);
  const { root, server } = await ready(context);
  const asked = await verify(server);
  await answer(root, asked.gateId, "decline");
  const declined = await verify(server, "billing-totals", { approvalGate: asked.gateId });
  assert.equal(declined.status, "declined");
  assert.deepEqual(await runs(), []);
});

test("clauses 29, 30: Claude Code sandbox limits that Prism does not apply make Prism ask", async (context) => {
  const { server } = await ready(context, { clientInfo: CLAUDE_CODE, project: { sandbox: { enabled: true, network: { allowedDomains: ["registry.npmjs.org"] } } } });
  const asked = await verify(server);
  assert.equal(asked.status, "approval_needed");
  assert.deepEqual(asked.sandbox, { state: "sandboxed", harness: "Claude Code", source: "settings", kept: null, reason: "limits" });
});

test("clause 30: a sandboxed session on a machine that cannot start the platform sandbox asks", { skip: process.platform !== "linux" || onPath("bwrap") ? "needs Linux without bubblewrap" : false }, async (context) => {
  const { server } = await ready(context, { clientInfo: CLAUDE_CODE, project: { sandbox: { enabled: true } } });
  const asked = await verify(server);
  assert.equal(asked.status, "approval_needed");
  assert.equal(asked.sandbox.reason, "unavailable");
});

test("clause 29: a sandboxed session's command runs in Prism's sandbox, which writes only in the project and its temporary folder", { skip: platformSandbox ? false : "needs bubblewrap or sandbox-exec" }, async (context) => {
  const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-sandbox-outside-")));
  context.after(() => rm(outside, { recursive: true, force: true }));
  const probe = [
    'import { writeFileSync } from "node:fs";',
    'import path from "node:path";',
    "const tryWrite = (file) => { try { writeFileSync(file, \"x\"); return true; } catch { return false; } };",
    `const outside = tryWrite(${JSON.stringify(path.join(outside, "escaped"))});`,
    'const inside = tryWrite(path.resolve("inside.txt"));',
    'const temporary = tryWrite(path.join(process.env.TMPDIR, "scratch.txt"));',
    "process.exit(!outside && inside && temporary ? 0 : 1);",
    ""
  ].join("\n");
  const { server } = await ready(context, { clientInfo: CLAUDE_CODE, project: { sandbox: { enabled: true } }, beforeServer: async (root) => { await writeFile(path.join(root, "probe.mjs"), probe); commitAll(root, "add the sandbox probe"); } });
  const passed = await verify(server);
  assert.equal(passed.status, "passed", passed.outputTail ?? passed.message);
  assert.deepEqual(passed.sandbox, { state: "sandboxed", harness: "Claude Code", source: "settings", kept: "prism" });
});

test("clause 26: a Claude Code process started with --settings has settings Prism cannot read, so Prism asks", { skip: process.platform === "win32" ? "reads the parent's command line on Linux and macOS" : false }, async (context) => {
  const { server } = await ready(context, { clientInfo: CLAUDE_CODE, project: { sandbox: { enabled: false } }, argv: ["--settings", "{\"sandbox\":{\"enabled\":true}}"] });
  const asked = await verify(server);
  assert.equal(asked.status, "approval_needed");
  assert.equal(asked.sandbox.state, "unknown");
  assert.equal(asked.sandbox.source, "settings");
});

test("clause 26: a harness that reports its sandbox policy over MCP decides the state", async (context) => {
  for (const [policy, expected] of [[{ type: "danger-full-access" }, { status: "passed", state: "none" }], [{ type: "read-only" }, { status: "approval_needed", state: "sandboxed", reason: "limits" }]]) {
    const root = await discoveryProject(context);
    await setAutonomy(root, "full");
    const server = await prismServer(context, root);
    assert.ok(server.initialized.result.capabilities.experimental?.["codex/sandbox-state"], "Prism offers to receive the harness's sandbox state");
    const reported = await server.send("codex/sandbox-state/update", { sandboxPolicy: policy, sandboxCwd: root });
    assert.equal(reported.error, undefined);
    await server.update(DESIGNER, [{ op: "claim", slug: INITIATIVE }]);
    await server.tool(DISCOVERER, "record_test_command", billingDiscovery());
    await plannedAndStarted(server, root, BILLING);
    const result = await verify(server);
    assert.equal(result.status, expected.status, result.message);
    assert.equal(result.sandbox.state, expected.state);
    assert.equal(result.sandbox.source, "harness");
    if (expected.reason) assert.equal(result.sandbox.reason, expected.reason);
  }
});
