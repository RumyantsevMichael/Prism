import assert from "node:assert/strict";
import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { APART, POSIX, fakeServer, hostEnv, project, stateFolder } from "./fixtures/personal-server.mjs";
import { pluginCopy, textItems } from "./fixtures/plugin-release.mjs";
import { STUB_TOOLS, harnessHome, hostOf } from "./fixtures/installed-releases.mjs";
import { settled } from "./fixtures/wait.mjs";

// A session served apart runs its server code in a process that its relay starts, and moves that process between tool calls to a newer
// release of the Prism plugin that its harness installs while the session runs, telling the agent once what stayed on the old release.

const skip = !POSIX && "a session is made to run apart by a state folder that others can read, which Windows guards by its ACL";
const START = "0.0.1";
const moved = (from, to, folder) => `Prism moved this session from release ${from} to release ${to}, which answers its tool calls from now on, while the skills and hooks this session loaded at its start stay of release ${from}. Before you follow a skill of this session, read its newer text in ${path.join(folder, "skills", "<skill>", "SKILL.md")}, and if a tool that the newer text names is not among this session's tools, start a new session to use it.`;
const MOVED = /^Prism moved this session from release /;
const movedNote = (message) => textItems(message).find((text) => MOVED.test(text)) ?? null;
const starts = (log) => log.filter((entry) => entry.event === "start").length;
const callsOf = (log) => log.filter((entry) => entry.event === "message" && entry.message.method === "tools/call").map((entry) => entry.message);

// A session apart, whose state folder others can read, of the plugin at release START installed in the harness's cache.
async function apartSession(context, harness = "claude-code", { env = {}, home: given = null } = {}) {
  const folder = await stateFolder(context);
  await mkdir(folder.directory, { recursive: true, mode: 0o755 });
  await chmod(folder.directory, 0o755);
  const { root } = await project(context);
  const home = given ?? await harnessHome(context, harness);
  const own = await home.install(START);
  const host = await hostOf(context, own, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, ...home.env, ...env }) });
  const first = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(first.error, undefined, JSON.stringify(first.error));
  assert.ok(textItems(first).some((text) => APART.test(text)), "the session runs apart");
  return { folder, root, home, own, host };
}

test("§1 §4 §7 §9 a Claude Code session apart moves to the newer release its harness installs, which gets the host's handshake and the call, and is told once", { skip }, async (context) => {
  const { folder, root, home, host } = await apartSession(context);
  assert.equal(host.initialized.result.capabilities.tools.listChanged, true, "the relay says that its tool list can change");
  const newer = await home.install("0.0.2", { stub: true });
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(textItems(answer)[0], "release 0.0.2 answered list_reviewable_artifacts");
  assert.equal(textItems(answer).at(-1), moved(START, "0.0.2", newer));
  assert.equal(answer.result.structuredContent.notes.at(-1), moved(START, "0.0.2", newer));
  const log = await home.stubLog("0.0.2");
  const [start, ...rest] = log;
  assert.deepEqual(start, { event: "start", argv: [path.join(newer, "dist", "server", "mcp.mjs")], cwd: root, env: { PRISM_REVIEW_APP: "off", PRISM_REVIEW_APP_DIR: folder.apart, CLAUDE_PROJECT_DIR: root } });
  const methods = rest.filter((entry) => entry.event === "message").map((entry) => entry.message.method);
  assert.deepEqual(methods, ["initialize", "notifications/initialized", "tools/call"]);
  assert.deepEqual(rest[0].message.params.clientInfo, { name: "release-move-test", version: "1" }, "the newer release gets the host's own initialize");
  assert.deepEqual(callsOf(log)[0].params, { name: "list_reviewable_artifacts", arguments: { projectRoot: root } });
  const changed = host.messages.findIndex((message) => message.method === "notifications/tools/list_changed");
  assert.ok(changed !== -1 && changed < host.messages.indexOf(answer), "the host hears that the tools changed before the moved call's result");
  assert.equal(movedNote(await host.call("list_reviewable_artifacts", { projectRoot: root })), null, "the notice is said once");
});

test("§8 after a move the newer release lists the tools, and a tool it lacks is refused without reaching it", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context);
  await home.install("0.0.2", { stub: true });
  await host.call("list_reviewable_artifacts", { projectRoot: root });
  const listed = await host.send("tools/list", {});
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), STUB_TOOLS);
  const refused = await host.call("get_roadmap", { projectRoot: root });
  assert.deepEqual(refused.error, {
    code: -32603,
    message: `This session's Prism plugin is release ${START}, and release 0.0.2 of Prism, which answers this session's tool calls, has no tool get_roadmap. Start a new session to use the tools of release 0.0.2.`,
    data: { code: "tool_unavailable", tool: "get_roadmap", pluginRelease: START, serverRelease: "0.0.2" }
  });
  assert.equal(callsOf(await home.stubLog("0.0.2")).some((call) => call.params.name === "get_roadmap"), false);
});

test("§6 §7 a session moves only between calls, and a second install moves it again from the release it started at", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context);
  await home.install("0.0.2", { stub: true });
  await host.call("list_reviewable_artifacts", { projectRoot: root });
  // The second release is installed while `slow` runs, so neither `slow` nor the call that arrives during it can find it.
  const slow = host.call("slow", { ms: 15000 });
  await settled(async () => callsOf(await home.stubLog("0.0.2")).some((call) => call.params.name === "slow"), true);
  const latest = await home.install("0.0.3", { stub: true });
  const during = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(textItems(during)[0], "release 0.0.2 answered list_reviewable_artifacts", "a call that arrives while another runs stays on the release that answers it");
  assert.equal(textItems(await slow)[0], "release 0.0.2 answered slow");
  assert.equal(starts(await home.stubLog("0.0.3")), 0);
  const after = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(textItems(after)[0], "release 0.0.3 answered list_reviewable_artifacts");
  assert.equal(textItems(after).at(-1), moved(START, "0.0.3", latest));
  assert.deepEqual((await home.stubLog("0.0.2")).at(-1), { event: "end" }, "the release it left had its input closed");
});

test("§4 §7 a Codex session apart moves to the release folder that replaced its own", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context, "codex");
  const newer = await home.install("0.0.2", { stub: true });
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(textItems(answer)[0], "release 0.0.2 answered list_reviewable_artifacts");
  assert.equal(textItems(answer).at(-1), moved(START, "0.0.2", newer));
});

test("§4 Claude Code's entry for the session's project decides over the user entry, and another project's entry counts for nothing", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context);
  await home.install("0.0.2", { stub: true, scope: "project", projectPath: path.join(path.dirname(root), "elsewhere") });
  assert.equal(movedNote(await host.call("list_reviewable_artifacts", { projectRoot: root })), null);
  await home.install("0.0.3", { stub: true, scope: "local", projectPath: root });
  await home.install("0.0.4", { stub: true });
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(textItems(answer)[0], "release 0.0.3 answered list_reviewable_artifacts");
  assert.equal(starts(await home.stubLog("0.0.2")) + starts(await home.stubLog("0.0.4")), 0);
});

test("§4 a plugin outside a harness's cache never moves", { skip }, async (context) => {
  const folder = await stateFolder(context);
  await mkdir(folder.directory, { recursive: true, mode: 0o755 });
  await chmod(folder.directory, 0o755);
  const { root } = await project(context);
  const home = await harnessHome(context, "claude-code");
  await home.install("0.0.2", { stub: true });
  const own = await pluginCopy(context, START);
  const host = await hostOf(context, own, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, ...home.env }) });
  await host.call("list_reviewable_artifacts", { projectRoot: root });
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.deepEqual(answer.result.structuredContent.artifacts, ["docs/notes.md"]);
  assert.equal(movedNote(answer), null);
  assert.equal(starts(await home.stubLog("0.0.2")), 0);
});

test("§5 an older, unordered, or mislabelled install is no newer release, and nothing is said of it", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context);
  for (const options of [{ release: "0.0.0" }, { release: "dev-build" }, { release: "0.0.4", recordVersion: "0.0.5" }]) {
    await home.install(options.release, { stub: true, recordVersion: options.recordVersion });
    const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
    assert.deepEqual(answer.result.structuredContent.artifacts, ["docs/notes.md"], JSON.stringify(options));
    assert.deepEqual(textItems(answer), ["docs/notes.md"], "no notice names it");
    assert.equal(starts(await home.stubLog(options.release)), 0);
  }
});

test("§5 §10 a newer release whose folder others can write is not run, and the session is told so once", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context);
  const newer = await home.install("0.0.2", { stub: true });
  await chmod(newer, 0o757);
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.deepEqual(answer.result.structuredContent.artifacts, ["docs/notes.md"]);
  assert.equal(textItems(answer).at(-1), `Prism found release 0.0.2 of its plugin installed in ${newer} but does not run it, because other users can write to ${newer}, so release ${START} still answers this session's tool calls.`);
  assert.deepEqual(textItems(await host.call("list_reviewable_artifacts", { projectRoot: root })), ["docs/notes.md"]);
  assert.equal(starts(await home.stubLog("0.0.2")), 0);
});

test("§10 a newer release that fails to start leaves the session on its release, says why, and is not tried again", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context);
  await home.install("0.0.2", { stub: true, exitAtStart: true });
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.deepEqual(answer.result.structuredContent.artifacts, ["docs/notes.md"], "the release it ran before answers the call");
  assert.equal(textItems(answer).at(-1), `Prism could not move this session to release 0.0.2, because it exited with code 4 before it answered, so release ${START} still answers this session's tool calls.`);
  assert.deepEqual(textItems(await host.call("list_reviewable_artifacts", { projectRoot: root })), ["docs/notes.md"]);
  assert.equal(starts(await home.stubLog("0.0.2")), 1);
});

test("§10 a newer release that fails to start, where its own release is gone, refuses each call and says to start a new session", { skip }, async (context) => {
  const { root, home, host, own } = await apartSession(context, "codex");
  await home.install("0.0.2", { stub: true, exitAtStart: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const refused = await host.call("list_reviewable_artifacts", { projectRoot: root });
    assert.equal(refused.error?.code, -32603, JSON.stringify(refused));
    assert.equal(refused.error.message, `Prism cannot answer this session's tool calls: it could not move this session to release 0.0.2, because it exited with code 4 before it answered, and release ${START} no longer starts from ${own}. Start a new session.`);
    assert.deepEqual(refused.error.data, { code: "release_unavailable", pluginRelease: START, release: "0.0.2" });
  }
  assert.equal(starts(await home.stubLog("0.0.2")), 1);
});

test("§6 a session that the personal server answers, or that runs with PRISM_REVIEW_APP=off, never moves", { skip }, async (context) => {
  const home = await harnessHome(context, "claude-code");
  const own = await home.install(START);
  await home.install("0.0.2", { stub: true });
  const { root } = await project(context);
  const relayed = await stateFolder(context);
  const fake = await fakeServer(context, relayed, { answer: (entry) => /\/messages$/.test(entry.route) && entry.body.message.method === "tools/call" ? { status: 200, body: { message: { jsonrpc: "2.0", id: entry.body.message.id, result: { content: [{ type: "text", text: "served" }] } } } } : null });
  const viaServer = await hostOf(context, own, { cwd: root, env: hostEnv(relayed, { CLAUDE_PROJECT_DIR: root, ...home.env }) });
  for (let call = 0; call < 2; call += 1) assert.deepEqual(textItems(await viaServer.call("list_reviewable_artifacts", { projectRoot: root })), ["served"]);
  assert.ok(fake.posted("/control/sessions").length >= 1);
  const off = await stateFolder(context);
  const offHost = await hostOf(context, own, { cwd: root, env: hostEnv(off, { CLAUDE_PROJECT_DIR: root, PRISM_REVIEW_APP: "off", ...home.env }) });
  for (let call = 0; call < 2; call += 1) assert.equal(movedNote(await offHost.call("list_reviewable_artifacts", { projectRoot: root })), null);
  assert.equal(starts(await home.stubLog("0.0.2")), 0);
});

test("§2 a server process that exits during a call answers that call as lost, and the next call starts the same release again", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context);
  await home.install("0.0.2", { stub: true });
  await host.call("list_reviewable_artifacts", { projectRoot: root });
  const lost = await host.call("crash");
  assert.deepEqual(lost.error, { code: -32603, message: "Prism's server for this session stopped during this call, so it cannot tell whether the call finished. Read the records before you repeat it.", data: { code: "server_connection_lost" } });
  const next = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(textItems(next)[0], "release 0.0.2 answered list_reviewable_artifacts");
  assert.equal(movedNote(next), null, "starting the same release again is no move");
  assert.equal(starts(await home.stubLog("0.0.2")), 2);
});

test("§3 a host that closes its input ends the session's server process, and the relay exits", { skip }, async (context) => {
  const { root, home, host } = await apartSession(context);
  await home.install("0.0.2", { stub: true });
  await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(await host.close(), 0);
  assert.deepEqual((await home.stubLog("0.0.2")).at(-1), { event: "end" });
});
