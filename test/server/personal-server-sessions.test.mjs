import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { isolatedEnv } from "./fixtures/isolated-env.mjs";
import { DIST, RELEASE, control, hello, project, readDiscovery, runHook, startApp, stateFolder } from "./fixtures/personal-server.mjs";
import { settled } from "./fixtures/wait.mjs";
import { defer } from "./fixtures/teardown.mjs";

// The personal server is the shared review app grown to answer sessions: each test starts the app in a private folder of its own and talks to it
// through signed control requests, as a relay of any release does, and compares what it answers with what a Prism server of this release answers in process.

const open = async (discovery, context = {}, fields = {}) => {
  const answer = await control(discovery, "/control/sessions", { method: "POST", body: hello(context, fields) });
  assert.equal(answer.status, 200, answer.raw);
  assert.ok(answer.proven, "the answer proves the control credential");
  return answer.body.session;
};
const message = (discovery, session, value) => control(discovery, `/control/sessions/${session}/messages`, { method: "POST", body: { message: value } });
const toolCall = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

// A Prism server of this release that serves the session in its own process, as PRISM_REVIEW_APP=off keeps it.
async function inProcess(context, cwd, env = {}) {
  const child = spawn(process.execPath, [path.join(DIST, "server", "mcp.mjs")], { cwd, env: isolatedEnv({ PRISM_REVIEW_APP: "off", ...env }), stdio: ["pipe", "pipe", "ignore"] });
  defer(context, async () => { child.stdin.end(); await new Promise((resolve) => child.once("exit", resolve)); });
  const pending = new Map();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const value = JSON.parse(line);
    pending.get(value.id)?.(value);
  });
  const send = (value) => new Promise((resolve) => { pending.set(value.id, resolve); child.stdin.write(`${JSON.stringify(value)}\n`); });
  await send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "personal-server-test", version: "1" } } });
  return send;
}

test("§1 the discovery file and health answer carry protocol 2, the server's release, and who started it", async (context) => {
  const plugin = await stateFolder(context);
  const discovery = await startApp(plugin);
  assert.equal(discovery.protocol, 2);
  assert.equal(discovery.pluginVersion, RELEASE);
  assert.equal(discovery.startedBy, "plugin");
  const health = await control(discovery, "/control/health");
  assert.equal(health.status, 200);
  assert.ok(health.proven);
  assert.equal(health.body.protocol, 2);
  assert.equal(health.body.pluginVersion, RELEASE);
  assert.equal(health.body.startedBy, "plugin");
  const desktop = await stateFolder(context);
  const started = await startApp(desktop, { PRISM_STARTED_BY: "desktop" });
  assert.equal(started.startedBy, "desktop");
  assert.equal((await control(started, "/control/health")).body.startedBy, "desktop");
});

test("§3 §4 a hello opens a session and names the server's release, protocol, and starter, and a malformed or unsigned hello opens none", async (context) => {
  const discovery = await startApp(await stateFolder(context));
  const answer = await control(discovery, "/control/sessions", { method: "POST", body: hello() });
  assert.equal(answer.status, 200);
  assert.match(answer.body.session, /^[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual({ ...answer.body, session: "s" }, { session: "s", release: RELEASE, protocol: 2, startedBy: "plugin" });
  for (const body of [hello({}, { release: 7 }), hello({ cwd: 3 }), { release: RELEASE, protocol: 2, client: null }, hello({ environment: [] })]) {
    const refused = await control(discovery, "/control/sessions", { method: "POST", body });
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.equal(typeof refused.body.message, "string");
  }
  const forged = await control({ ...discovery, controlToken: "x".repeat(32) }, "/control/sessions", { method: "POST", body: hello() });
  assert.equal(forged.status, 403);
  assert.equal((await control(discovery, "/control/sessions")).body.sessions.length, 1, "only the valid hello opened a session");
  const projects = await control(discovery, "/control/projects");
  assert.equal(projects.status, 200, "every protocol 1 route still answers");
});

test("§6 a tool call answers the JSON-RPC response that a Prism server of this release gives in process, with the request's id", async (context) => {
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context));
  const session = await open(discovery, { cwd: root, projectDir: root, environment: { CLAUDE_PROJECT_DIR: root } });
  const local = await inProcess(context, root, { CLAUDE_PROJECT_DIR: root });
  for (const [id, args] of [[41, { projectRoot: root }], [42, { projectRoot: "relative/path" }]]) {
    const answer = await message(discovery, session, toolCall(id, "list_reviewable_artifacts", args));
    assert.equal(answer.status, 200, answer.raw);
    assert.ok(answer.proven);
    assert.deepEqual(answer.body.message, await local(toolCall(id, "list_reviewable_artifacts", args)));
  }
  const other = await message(discovery, session, { jsonrpc: "2.0", id: 43, method: "resources/list", params: {} });
  assert.equal(other.body.message.id, 43);
  assert.equal(other.body.message.error.code, -32601);
  const unknown = await message(discovery, "no-such-session", toolCall(44, "list_reviewable_artifacts", { projectRoot: root }));
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { message: "No Prism session no-such-session." });
});

test("§5 each session runs its calls in its own context: its project folder, and a claim holder of its own", async (context) => {
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context));
  const named = await open(discovery, { cwd: root, projectDir: root, environment: { CLAUDE_PROJECT_DIR: root } });
  const bare = await open(discovery, { cwd: root });
  const listed = await message(discovery, named, toolCall(1, "list_reviewable_artifacts", {}));
  assert.deepEqual(listed.body.message.result.structuredContent.artifacts, ["docs/notes.md"], "a call without projectRoot uses the session's project folder");
  const refused = await message(discovery, bare, toolCall(2, "list_reviewable_artifacts", {}));
  assert.match(refused.body.message.error.message, /projectRoot argument is required/, "another session's project folder never serves it");
  const create = toolCall(3, "update_initiative", { projectRoot: root, initiative: "reports", expectedRevision: null, operations: [{ op: "create", slug: "reports", title: "Reports", requirements: ["r.md#1"] }] });
  assert.equal((await message(discovery, named, create)).body.message.result?.isError ?? false, false);
  const revision = async (session, id) => JSON.parse((await message(discovery, session, toolCall(id, "get_initiative", { projectRoot: root, initiative: "reports" }))).body.message.result.content[0].text).revision;
  const first = await message(discovery, named, toolCall(5, "update_initiative", { projectRoot: root, initiative: "reports", expectedRevision: await revision(named, 4), operations: [{ op: "claim", slug: "reports" }] }));
  assert.equal(first.body.message.error, undefined, JSON.stringify(first.body.message));
  const second = await message(discovery, bare, toolCall(7, "update_initiative", { projectRoot: root, initiative: "reports", expectedRevision: await revision(bare, 6), operations: [{ op: "claim", slug: "reports" }] }));
  assert.equal(second.body.message.error?.data?.code, "slice_claimed", "two sessions of one server never share a claim holder");
});

test("§8 §9 sessions are listed, renewed, and ended, and an ended session answers no more calls", async (context) => {
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context));
  const session = await open(discovery, { cwd: root, projectDir: root, hostSession: "host-session-1", environment: { CLAUDE_PROJECT_DIR: root } });
  const listed = await control(discovery, "/control/sessions");
  assert.deepEqual(listed.body.sessions, [{ session, hostSession: "host-session-1", release: RELEASE, client: { name: "personal-server-test", version: "1" }, projectDir: root, live: true }]);
  assert.deepEqual((await control(discovery, `/control/sessions/${session}`, { method: "PUT", body: {} })).body, {});
  assert.deepEqual((await control(discovery, `/control/sessions/${session}`, { method: "DELETE" })).body, {});
  assert.deepEqual((await control(discovery, "/control/sessions")).body.sessions, []);
  assert.equal((await message(discovery, session, toolCall(1, "list_reviewable_artifacts", { projectRoot: root }))).status, 404);
  assert.equal((await control(discovery, `/control/sessions/${session}/notifications?after=0`)).status, 404);
});

test("§6 §7 a call's progress reaches the session's notifications in order, and a cancelled call answers no message", async (context) => {
  const { root } = await project(context, { store: true });
  const discovery = await startApp(await stateFolder(context));
  // A Claude Code session whose own tool timeout outlasts the background handoff waits on a gate, and a short heartbeat makes the wait report progress.
  const session = await open(discovery, { cwd: root, projectDir: root, environment: { CLAUDE_PROJECT_DIR: root, PRISM_TOOL_TIMEOUT_MS: "100000000", PRISM_GATE_WAIT_HEARTBEAT_MS: "200" } }, { client: { name: "claude-code", version: "2.1.331" } });
  const create = toolCall(1, "update_initiative", { initiative: "reports", expectedRevision: null, operations: [{ op: "create", slug: "reports", title: "Reports", requirements: ["r.md#1"] }] });
  assert.equal((await message(discovery, session, create)).status, 200);
  const state = (await message(discovery, session, toolCall(2, "get_coordination_state", { initiative: "reports" }))).body.message.result.structuredContent;
  const asked = await message(discovery, session, toolCall(3, "update_coordination_state", { initiative: "reports", expectedRevision: state.revision, changes: { gateOperations: [{ op: "ask", kind: "visual-review", question: "Review the layout.", artifacts: [] }] } }));
  const gate = asked.body.message.result.structuredContent.openedGates[0].id;
  const waiting = message(discovery, session, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "wait_for_user_gate", arguments: { initiative: "reports", gateIds: [gate] }, _meta: { progressToken: "w" } } });
  const seen = await settled(async () => (await control(discovery, `/control/sessions/${session}/notifications?after=0`)).body.notifications, (list) => list?.length >= 2);
  assert.ok(seen.length >= 2, "the wait's heartbeats reached the session's notifications");
  assert.deepEqual(seen.map(({ seq }) => seq), [...seen.map(({ seq }) => seq)].sort((a, b) => a - b));
  for (const { message: sent } of seen) assert.deepEqual([sent.method, sent.params.progressToken], ["notifications/progress", "w"]);
  const later = await control(discovery, `/control/sessions/${session}/notifications?after=${seen.at(-1).seq}`);
  assert.ok(later.body.notifications.every(({ seq }) => seq > seen.at(-1).seq), "after names the last notification the relay has");
  const cancel = await message(discovery, session, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 4 } });
  assert.deepEqual(cancel.body, {});
  assert.deepEqual((await waiting).body, { message: null });
});

test("§4 a session whose context names its project registers that project in the review app while it is open", async (context) => {
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context));
  const session = await open(discovery, { cwd: root, projectDir: root, environment: { CLAUDE_PROJECT_DIR: root } });
  const live = await settled(async () => (await control(discovery, "/control/projects")).body.projects.find((entry) => entry.projectRoot === root), (entry) => entry?.live === true);
  assert.equal(live?.live, true);
  await control(discovery, `/control/sessions/${session}`, { method: "DELETE" });
  const ended = await settled(async () => (await control(discovery, "/control/projects")).body.projects.find((entry) => entry.projectRoot === root), (entry) => entry?.live === false);
  assert.equal(ended?.live, false);
});

test("§10 a hook runs in the server with the hook's input and context, and answers what the hook writes in process", async (context) => {
  const { root } = await project(context);
  const folder = await stateFolder(context);
  const discovery = await startApp(folder);
  const input = JSON.stringify({ session_id: "hook-session-1", cwd: root, hook_event_name: "SessionStart", source: "startup" });
  const answer = await control(discovery, "/control/hooks", { method: "POST", body: { hello: hello({ cwd: root, projectDir: root, environment: { CLAUDE_PROJECT_DIR: root } }), hook: "offer-prism", input } });
  assert.equal(answer.status, 200, answer.raw);
  assert.ok(answer.proven);
  const local = await runHook("offer-prism", { input, cwd: root, env: isolatedEnv({ PRISM_REVIEW_APP: "off", PRISM_REVIEW_APP_DIR: folder.apart, CLAUDE_PROJECT_DIR: root }) });
  assert.deepEqual(answer.body, { stdout: local.stdout, stderr: local.stderr, exitCode: local.code });
  assert.match(answer.body.stdout, /Prism is installed but not set up in this project/);
  const unknown = await control(discovery, "/control/hooks", { method: "POST", body: { hello: hello({ cwd: root }), hook: "no-such-hook", input } });
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { message: "This Prism server has no hook no-such-hook." });
});

test("§4 the server opens a session for a relay of another release and keeps running", async (context) => {
  const folder = await stateFolder(context);
  const discovery = await startApp(folder);
  const before = await readDiscovery(folder.directory);
  const session = await open(discovery, {}, { release: "0.0.1" });
  assert.ok(session, "a relay of another release opens a session on the running server");
  assert.equal((await readDiscovery(folder.directory)).pid, before.pid);
});
