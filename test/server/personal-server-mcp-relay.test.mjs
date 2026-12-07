import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { APART, POSIX, RELEASE, control, exists, fakeServer, hostEnv, project, readDiscovery, relay, stateFolder } from "./fixtures/personal-server.mjs";
import { settled } from "./fixtures/wait.mjs";

// The plugin's MCP server is a relay: a stand-in server of any protocol, release, and starter records what reaches it and answers what the test chooses,
// and a real app shows the whole path, from the first call that starts it to the store clone that only it writes.

const textItems = (message) => message.result.content.filter((item) => item.type === "text").map((item) => item.text);
const apartNote = (message) => textItems(message).find((text) => APART.test(text)) ?? null;
const messagesOf = (fake) => fake.requests.filter((entry) => entry.method === "POST" && /^\/control\/sessions\/[^/]+\/messages$/.test(entry.route)).map((entry) => entry.body.message);
const answering = (reply) => (entry) => /\/messages$/.test(entry.route) && entry.body.message.method === "tools/call" ? reply(entry.body.message) : null;

test("§11 the relay answers initialize and tools/list itself, with its own release and its own release's tools", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { pluginVersion: "0.0.1" });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  assert.equal(host.initialized.message.result.serverInfo.version, RELEASE);
  const listed = (await host.send("tools/list", {})).message.result.tools;
  const own = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, PRISM_REVIEW_APP: "off" }) });
  assert.deepEqual(listed, (await own.send("tools/list", {})).message.result.tools, "the relay lists the tools that its own release serves in process");
  assert.ok(listed.some((tool) => tool.name === "get_roadmap"));
  assert.deepEqual(messagesOf(fake).filter((message) => message.method !== "tools/call"), [], "neither initialize nor tools/list reaches the server");
});

test("§4 §11 the hello names the plugin's release, the host, and the session's context, and only the session's own variables", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { answer: answering((message) => ({ status: 200, body: { message: { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "ok" }] } } } })) });
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: "host-session-1", PRISM_SESSION_OFFER: "off", MCP_TOOL_TIMEOUT: "60000", UNRELATED_SECRET: "never in the context's environment" });
  const host = await relay(context, { cwd: root, env });
  await host.call("get_roadmap", { projectRoot: root });
  const [opened] = fake.posted("/control/sessions");
  assert.ok(opened, "the relay opened a session");
  const { environment, commandEnvironment, ...rest } = opened.body.context;
  // The session's whole environment travels apart, for the commands its own context runs on its behalf (#637).
  assert.equal(commandEnvironment.UNRELATED_SECRET, "never in the context's environment");
  assert.equal(commandEnvironment.PATH, env.PATH);
  // The hello also names the folder of the relay's own plugin, which the release notice's restart command runs.
  const { pluginRoot, ...hello } = opened.body;
  assert.equal(pluginRoot, fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, ""));
  assert.deepEqual({ ...hello, context: rest }, {
    release: RELEASE,
    protocol: 2,
    client: { name: "personal-server-test", version: "1" },
    context: { cwd: root, projectDir: root, pluginData: env.PLUGIN_DATA, hostSession: "host-session-1", arguments: [] }
  });
  assert.equal(environment.CLAUDE_PROJECT_DIR, root);
  assert.equal(environment.CLAUDE_CODE_SESSION_ID, "host-session-1");
  assert.equal(environment.PRISM_SESSION_OFFER, "off");
  assert.equal(environment.MCP_TOOL_TIMEOUT, "60000");
  for (const name of ["UNRELATED_SECRET", "PRISM_REVIEW_APP_DIR", "PRISM_APART_DIR", "HOME", "PATH"]) assert.equal(Object.hasOwn(environment, name), false, `${name} stays out of the hello`);
});

test("§11 every call goes to the server as the host sent it, and its answer and refusal reach the host unchanged", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context, { store: true });
  const refusal = { code: -32603, message: "This record store holds records of format 2, which Prism 9.0.0 wrote.", data: { code: "store_format_newer", storeFormat: 2, format: 1, release: "9.0.0", heldChanges: 0 } };
  const fake = await fakeServer(context, folder, {
    answer: answering((message) => ({ status: 200, body: { message: message.params.name === "update_roadmap"
      ? { jsonrpc: "2.0", id: message.id, error: refusal }
      : { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "from the server" }, { type: "text", text: "a note" }], structuredContent: { served: "server" } } } } }))
  });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const read = await host.send("tools/call", { name: "get_roadmap", arguments: { projectRoot: root }, _meta: { progressToken: "p1" } }, 7);
  assert.deepEqual(read.message, { jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "from the server" }, { type: "text", text: "a note" }], structuredContent: { served: "server" } } });
  const refused = await host.call("update_roadmap", { projectRoot: root, expectedRevision: null, operations: [] });
  assert.deepEqual(refused.message.error, refusal);
  assert.deepEqual(messagesOf(fake)[0], { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_roadmap", arguments: { projectRoot: root }, _meta: { progressToken: "p1" } } });
  assert.equal(await exists(path.join(folder.directory, "stores")), false, "the relay cloned no store");
  assert.equal(await exists(folder.apart), false);
});

test("§7 §11 each notification of the session reaches the host unchanged, once and in order", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const progress = (seq) => ({ seq, message: { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: "w", progress: seq, message: `step ${seq}` } } });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const fake = await fakeServer(context, folder, {
    answer: async (entry) => {
      const after = /\/notifications\?after=(\d+)$/.exec(entry.route)?.[1];
      if (after === "0") return { status: 200, body: { notifications: [progress(1), progress(2)] } };
      if (after === "2") { await held; return { status: 200, body: { notifications: [] } }; }
      if (/\/messages$/.test(entry.route)) { await held; return { status: 200, body: { message: { jsonrpc: "2.0", id: entry.body.message.id, result: { content: [{ type: "text", text: "done" }] } } } }; }
      return null;
    }
  });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const call = host.send("tools/call", { name: "wait_for_user_gate", arguments: { initiative: "reports", gateIds: ["g"] }, _meta: { progressToken: "w" } });
  const relayed = await settled(() => host.lines.map((line) => JSON.parse(line)).filter((message) => message.method === "notifications/progress"), (list) => list.length >= 2);
  assert.deepEqual(relayed, [progress(1).message, progress(2).message]);
  assert.ok(fake.requests.some((entry) => /\/notifications\?after=2$/.test(entry.route)), "the next poll asks only for later notifications");
  release();
  assert.deepEqual(textItems((await call).message), ["done"]);
});

test("§2 a running server of protocol 2 is used whatever its release, and never replaced", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { pluginVersion: "0.0.1", answer: answering((message) => ({ status: 200, body: { message: { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "older release" }] } } } })) });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  assert.deepEqual(textItems((await host.call("get_roadmap", { projectRoot: root })).message), ["older release"]);
  assert.equal(fake.posted("/control/shutdown").length, 0);
  assert.equal(fake.stopped(), false);
});

test("§2 a server of an older protocol that a plugin started is replaced, and the call is answered by the new server", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { protocol: 1, startedBy: undefined });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.deepEqual(answer.message.result.structuredContent.artifacts, ["docs/notes.md"]);
  assert.equal(apartNote(answer.message), null);
  assert.deepEqual(fake.posted("/control/shutdown").map((entry) => entry.body), [{ handoff: true }]);
  const discovery = await readDiscovery(folder.directory);
  assert.equal(discovery.protocol, 2);
  assert.notEqual(discovery.pid, process.pid);
  assert.equal((await control(discovery, "/control/sessions")).body.sessions.length, 1);
});

test("§2 §15 a server of an older protocol that the desktop app started keeps running, and the session runs apart and says why", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { protocol: 1, startedBy: "desktop" });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.deepEqual(answer.message.result.structuredContent.artifacts, ["docs/notes.md"]);
  assert.equal(APART.exec(apartNote(answer.message) ?? "")?.[1], "the personal server that the desktop app started is of an older protocol");
  assert.equal(fake.posted("/control/shutdown").length, 0);
  assert.equal(fake.stopped(), false);
});

test("§13 §14 §15 a state folder that is not private makes the session run apart, with clones of its own and one notice", { skip: !POSIX && "Windows guards the folder by its ACL" }, async (context) => {
  const folder = await stateFolder(context);
  await mkdir(folder.directory, { recursive: true, mode: 0o755 });
  const { root, clone } = await project(context, { store: true });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const first = await host.call("get_roadmap", { projectRoot: root });
  assert.equal(first.message.error, undefined, JSON.stringify(first.message.error));
  const note = apartNote(first.message);
  assert.equal(APART.exec(note ?? "")?.[1], `its state folder ${folder.directory} is not private to this user`);
  assert.ok(first.message.result.structuredContent.notes.includes(note), "the notice also reaches a host that reads only structured content");
  assert.equal(apartNote((await host.call("get_roadmap", { projectRoot: root })).message), null, "the notice is said once");
  assert.equal(await exists(path.join(folder.apart, "stores", clone, ".git")), true, "the session apart clones the store into its own folder");
  assert.equal(await exists(path.join(folder.directory, "stores")), false, "and never into the personal server's");
  assert.equal(await exists(path.join(folder.directory, "review-app.json")), false, "no server was started in a folder that is not private");
});

test("§16 PRISM_REVIEW_APP=off serves the session in its own process with the folder it is given, and says nothing", async (context) => {
  const folder = await stateFolder(context);
  const { root, clone } = await project(context, { store: true });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, PRISM_REVIEW_APP: "off" }) });
  const answer = await host.call("get_roadmap", { projectRoot: root });
  assert.equal(apartNote(answer.message), null);
  assert.equal(await exists(path.join(folder.directory, "stores", clone, ".git")), true);
  assert.equal(await readDiscovery(folder.directory), null, "no personal server was started");
});

test("§17 a call whose connection breaks is reported as lost, and the next call opens a new session", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  let calls = 0;
  const fake = await fakeServer(context, folder, { answer: answering((message) => (++calls === 1 ? "drop" : { status: 200, body: { message: { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "again" }] } } } })) });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const lost = await host.call("update_roadmap", { projectRoot: root, expectedRevision: null, operations: [] });
  assert.deepEqual(lost.message.error, { code: -32603, message: "Prism lost its connection to the personal server during this call, so it cannot tell whether the call finished. Read the records before you repeat it.", data: { code: "server_connection_lost" } });
  assert.deepEqual(textItems((await host.call("get_roadmap", { projectRoot: root })).message), ["again"]);
  assert.equal(fake.posted("/control/sessions").length, 2, "the relay said hello again");
});

test("§18 a relay whose host closes its input ends its session on the server", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { answer: answering((message) => ({ status: 200, body: { message: { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "ok" }] } } } })) });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  await host.call("get_roadmap", { projectRoot: root });
  const session = fake.requests.find((entry) => /^\/control\/sessions\/[^/]+\/messages$/.test(entry.route)).route.split("/")[3];
  await host.close();
  const ended = await settled(() => fake.requests.filter((entry) => entry.method === "DELETE" && entry.route === `/control/sessions/${session}`), (list) => list.length === 1);
  assert.equal(ended.length, 1);
});

test("§13 §3 the first call starts the personal server when none runs, and only that server writes the store clone", async (context) => {
  const folder = await stateFolder(context);
  const { root, clone } = await project(context, { store: true });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: "host-session-2" }) });
  const answer = await host.call("get_roadmap", { projectRoot: root });
  assert.equal(answer.message.error, undefined, JSON.stringify(answer.message.error));
  assert.equal(apartNote(answer.message), null);
  const discovery = await readDiscovery(folder.directory);
  assert.deepEqual([discovery.protocol, discovery.startedBy, discovery.pluginVersion], [2, "plugin", RELEASE]);
  const sessions = (await control(discovery, "/control/sessions")).body.sessions;
  assert.deepEqual(sessions.map(({ hostSession, release, projectDir, live }) => ({ hostSession, release, projectDir, live })), [{ hostSession: "host-session-2", release: RELEASE, projectDir: root, live: true }]);
  assert.equal(await exists(path.join(folder.directory, "stores", clone, ".git")), true);
  assert.equal(await exists(folder.apart), false);
});

test("§14 an apart folder that is not private refuses every tool call and names both folders", { skip: !POSIX && "Windows guards the folder by its ACL" }, async (context) => {
  const folder = await stateFolder(context);
  await mkdir(folder.directory, { recursive: true, mode: 0o755 });
  await mkdir(folder.apart, { recursive: true, mode: 0o755 });
  const { root } = await project(context, { store: true });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const refused = await host.call("get_roadmap", { projectRoot: root });
  assert.equal(refused.message.error?.data?.code, "state_folder_untrusted");
  assert.ok(refused.message.error.message.includes(folder.directory) && refused.message.error.message.includes(folder.apart), refused.message.error.message);
  assert.equal(await exists(path.join(folder.apart, "stores")), false);
});
