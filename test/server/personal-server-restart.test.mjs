import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { APART, DIST, RELEASE, control, fakeServer, hello, hostEnv, project, readDiscovery, relay, startApp, stateFolder } from "./fixtures/personal-server.mjs";
import { CHECKOUT, gone, pluginCopy, runFrom, startAppFrom, textItems } from "./fixtures/plugin-release.mjs";
import { settled } from "./fixtures/wait.mjs";

// A personal server that stops while sessions are connected ends each call in progress as the contract says, and every relay reconnects to the next
// server without its host restarting the session; prism restart-server restarts the server at the release of the plugin it belongs to.

const STOPPING = "This Prism server is stopping.";
const RESTARTED = "Prism's personal server restarted during this call and ended it before it applied anything. Repeat the call.";
const OTHER = "0.0.1";

const open = async (discovery, context = {}, fields = {}) => {
  const answer = await control(discovery, "/control/sessions", { method: "POST", body: hello(context, fields) });
  assert.equal(answer.status, 200, answer.raw);
  return answer.body.session;
};
const message = (discovery, session, value) => control(discovery, `/control/sessions/${session}/messages`, { method: "POST", body: { message: value } });
const toolCall = (id, name, args, meta) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) } });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; } };

// A hook that marks its start in the file PRISM_TEST_MARK names, keeps running for a while, and then writes one line.
const SLOW_HOOK = `import { writeFileSync } from "node:fs";
writeFileSync(process.env.PRISM_TEST_MARK, "started");
await new Promise((resolve) => setTimeout(resolve, 1500));
process.stdout.write("finished\\n");
`;

test("§10 §11 a stopping server takes no new work, lets the hook in progress end with its own answer, and then exits", async (context) => {
  const folder = await stateFolder(context);
  const copy = await pluginCopy(context, RELEASE, { hooks: { "slow-for-test": SLOW_HOOK } });
  const discovery = await startAppFrom(copy, folder);
  const session = await open(discovery);
  const mark = path.join(folder.parent, "hook-started");
  const running = control(discovery, "/control/hooks", { method: "POST", body: { hello: hello({ environment: { PRISM_TEST_MARK: mark } }), hook: "slow-for-test", input: "{}" } });
  assert.equal(await settled(() => readFile(mark, "utf8").catch(() => null), "started"), "started");
  assert.equal((await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: false } })).status, 200);
  const refusedHello = await control(discovery, "/control/sessions", { method: "POST", body: hello() });
  assert.deepEqual([refusedHello.status, refusedHello.body], [503, { message: STOPPING }]);
  const refusedCall = await message(discovery, session, toolCall(1, "list_reviewable_artifacts", { projectRoot: os.tmpdir() }));
  assert.deepEqual([refusedCall.status, refusedCall.body], [503, { message: STOPPING }]);
  const refusedHook = await control(discovery, "/control/hooks", { method: "POST", body: { hello: hello(), hook: "record-session-facts", input: "{}" } });
  assert.deepEqual([refusedHook.status, refusedHook.body], [503, { message: STOPPING }]);
  const answered = await running;
  assert.equal(answered.status, 200, answered.raw);
  assert.deepEqual(answered.body, { stdout: "finished\n", stderr: "", exitCode: 0 });
  await gone(discovery.pid);
  assert.equal(await readDiscovery(folder.directory), null, "a stop without handoff removes the discovery file");
});

test("§11 a gate wait in progress when the server stops ends at once and answers that the restart ended it before it applied anything", async (context) => {
  const { root } = await project(context, { store: true });
  const discovery = await startApp(await stateFolder(context));
  const session = await open(discovery, { cwd: root, projectDir: root, environment: { CLAUDE_PROJECT_DIR: root, PRISM_TOOL_TIMEOUT_MS: "100000000", PRISM_GATE_WAIT_HEARTBEAT_MS: "200" } }, { client: { name: "claude-code", version: "2.1.331" } });
  assert.equal((await message(discovery, session, toolCall(1, "update_initiative", { initiative: "reports", expectedRevision: null, operations: [{ op: "create", slug: "reports", title: "Reports", requirements: ["r.md#1"] }] }))).status, 200);
  const state = (await message(discovery, session, toolCall(2, "get_coordination_state", { initiative: "reports" }))).body.message.result.structuredContent;
  const asked = await message(discovery, session, toolCall(3, "update_coordination_state", { initiative: "reports", expectedRevision: state.revision, changes: { gateOperations: [{ op: "ask", kind: "visual-review", question: "Review the layout.", artifacts: [] }] } }));
  const gate = asked.body.message.result.structuredContent.openedGates[0].id;
  const waiting = message(discovery, session, toolCall(4, "wait_for_user_gate", { initiative: "reports", gateIds: [gate] }, { progressToken: "w" }));
  await settled(async () => (await control(discovery, `/control/sessions/${session}/notifications?after=0`)).body.notifications, (list) => list?.length >= 1);
  const stopped = Date.now();
  await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: true } });
  const answer = await waiting;
  assert.equal(answer.status, 200, answer.raw);
  assert.deepEqual(answer.body.message, { jsonrpc: "2.0", id: 4, error: { code: -32603, message: RESTARTED, data: { code: "server_restarted" } } });
  assert.ok(Date.now() - stopped < 20000, "the wait ended without waiting out the 30 seconds that other calls get");
  // The server ends its store syncs before it exits, and Windows refuses to remove the store while one of its Git commands still runs.
  await gone(discovery.pid);
});

test("§12 a relay whose server stopped and is gone sends its next call to a new server it starts, in the same process", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const first = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(first.message.error, undefined, first.line);
  const before = await readDiscovery(folder.directory);
  await control(before, "/control/shutdown", { method: "POST", body: { handoff: true } });
  await gone(before.pid);
  const again = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(again.message.error, undefined, again.line);
  assert.deepEqual(again.message.result.structuredContent, first.message.result.structuredContent);
  const after = await readDiscovery(folder.directory);
  assert.notEqual(after?.pid, before.pid, "a new server answered the call");
  assert.equal(host.child.exitCode, null, "the relay process went on");
});

test("§12 a relay whose call finds the connection refused before it was sent sends it once to the server that answers next", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const reply = (text) => (entry) => /\/messages$/.test(entry.route) && entry.body.message.method === "tools/call" ? { status: 200, body: { message: { jsonrpc: "2.0", id: entry.body.message.id, result: { content: [{ type: "text", text }] } } } } : null;
  const first = await fakeServer(context, folder, { answer: reply("first") });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  assert.deepEqual(textItems((await host.call("get_roadmap", { projectRoot: root })).message), ["first"]);
  await first.stop();
  const second = await fakeServer(context, folder, { answer: reply("second") });
  const answer = await host.call("get_roadmap", { projectRoot: root });
  assert.deepEqual(textItems(answer.message), ["second"], answer.line);
  assert.equal(second.posted("/control/sessions").length, 1, "the relay said hello to the next server");
});

test("§12 a relay whose hello a stopping server refuses waits for the next server rather than running apart", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const until = Date.now() + 7000;
  await fakeServer(context, folder, {
    answer: (entry) => {
      if (entry.route === "/control/sessions" && entry.method === "POST" && Date.now() < until) return { status: 503, body: { message: STOPPING } };
      if (/\/messages$/.test(entry.route) && entry.body.message.method === "tools/call") return { status: 200, body: { message: { jsonrpc: "2.0", id: entry.body.message.id, result: { content: [{ type: "text", text: "after the stop" }] } } } };
      return null;
    }
  });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const answer = await host.call("get_roadmap", { projectRoot: root });
  assert.deepEqual(textItems(answer.message), ["after the stop"], answer.line);
  assert.ok(!textItems(answer.message).some((text) => APART.test(text)), "the session did not run apart");
});

test("§13 an idle relay opens a session on the next server without a call, so its project is live there again", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  await host.call("list_reviewable_artifacts", { projectRoot: root });
  const before = await readDiscovery(folder.directory);
  await control(before, "/control/shutdown", { method: "POST", body: { handoff: false } });
  await gone(before.pid);
  const next = await startApp(folder);
  const listed = await settled(async () => (await control(next, "/control/sessions")).body.sessions, (sessions) => sessions?.some((entry) => entry.projectDir === root));
  assert.ok(listed?.some((entry) => entry.projectDir === root && entry.release === RELEASE), "the relay opened a session on the next server");
  assert.equal(host.child.exitCode, null);
});

test("§14 prism restart-server starts the server when none runs, at the release of its plugin", async (context) => {
  const folder = await stateFolder(context);
  const ran = await runFrom(CHECKOUT, { args: ["restart-server"], env: hostEnv(folder) });
  assert.deepEqual([ran.code, ran.stdout, ran.stderr], [0, `Started your personal Prism server at release ${RELEASE}.\n`, ""]);
  assert.equal((await readDiscovery(folder.directory))?.pluginVersion, RELEASE);
});

test("§14 prism restart-server replaces a server of another release with one of its own release", async (context) => {
  const folder = await stateFolder(context);
  const before = await startAppFrom(await pluginCopy(context, OTHER), folder);
  const ran = await runFrom(CHECKOUT, { args: ["restart-server"], env: hostEnv(folder) });
  assert.deepEqual([ran.code, ran.stdout, ran.stderr], [0, `Restarted your personal Prism server at release ${RELEASE}; it ran release ${OTHER}.\n`, ""]);
  const after = await readDiscovery(folder.directory);
  assert.equal(after?.pluginVersion, RELEASE);
  assert.notEqual(after.pid, before.pid);
  assert.equal(alive(before.pid), false);
});

test("§14 prism restart-server leaves a server that the desktop app started and says to update the desktop app", async (context) => {
  const folder = await stateFolder(context);
  const before = await startAppFrom(await pluginCopy(context, OTHER), folder, { PRISM_STARTED_BY: "desktop" });
  const ran = await runFrom(CHECKOUT, { args: ["restart-server"], env: hostEnv(folder) });
  assert.deepEqual([ran.code, ran.stdout, ran.stderr], [1, "", "prism restart-server: the Prism desktop app started your personal Prism server, so update the desktop app to change its release.\n"]);
  assert.equal((await readDiscovery(folder.directory))?.pid, before.pid);
  assert.equal((await control(before, "/control/health")).status, 200);
});

test("§14 prism --help lists restart-server", async () => {
  const ran = await runFrom(CHECKOUT, { args: ["--help"], env: { ...process.env } });
  assert.equal(ran.code, 0);
  assert.match(ran.stdout, /^ {7}prism restart-server$/m);
});

test("§15 a server stopped with a successor hands its start to that plugin, whichever relay starts the next server", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const successor = await pluginCopy(context, OTHER);
  const before = await startApp(folder);
  assert.equal((await control(before, "/control/shutdown", { method: "POST", body: { handoff: true, successor } })).status, 200);
  await gone(before.pid);
  const handed = await readDiscovery(folder.directory);
  assert.equal(handed?.handoff, true);
  assert.equal(handed?.successor, successor);
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(answer.message.error, undefined, answer.line);
  assert.equal((await readDiscovery(folder.directory))?.pluginVersion, OTHER, "the successor's release started");
  assert.ok(DIST.startsWith(CHECKOUT), "the relay itself is the checkout's");
});

test("§15 a shutdown whose successor is not a plugin folder is refused and stops nothing", async (context) => {
  const folder = await stateFolder(context);
  const discovery = await startApp(folder);
  for (const successor of ["relative/prism", 7, path.join(folder.parent, "no-plugin")]) {
    const answer = await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: true, successor } });
    assert.equal(answer.status, 400, `${JSON.stringify(successor)}: ${answer.raw}`);
  }
  assert.equal((await control(discovery, "/control/health")).status, 200, "the server still runs");
});
