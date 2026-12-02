import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, symlink } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { APART, DIST, POSIX, exists, fakeServer, hello, hostEnv, project, relay, stateFolder } from "./fixtures/personal-server.mjs";
import { settled } from "./fixtures/wait.mjs";
import { defer } from "./fixtures/teardown.mjs";

// How the plugin's MCP relay and the review app client decide whether to use, replace, or leave a running personal server,
// and what a relay does when a running server never answers.

const { createReviewAppClient, appEnvironment } = await import(pathToFileURL(path.join(DIST, "server", "review", "review-app-client.mjs")).href);
const { contextEnvironment, parseHello } = await import(pathToFileURL(path.join(DIST, "server", "review", "personal-sessions.mjs")).href);
const ok = (text) => (message) => ({ status: 200, body: { message: { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text }] } } } });
const answering = (reply) => (entry) => /\/messages$/.test(entry.route) && entry.body.message.method === "tools/call" ? reply(entry.body.message) : null;
const LOST = /^Prism lost its connection to the personal server/;
const textItems = (message) => message.result.content.filter((item) => item.type === "text").map((item) => item.text);

test("a relay whose running server never answers runs its session apart once 5 seconds pass, and says why", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { answer: (entry) => entry.route === "/control/health" ? new Promise(() => {}) : null });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const started = performance.now();
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.ok(performance.now() - started >= 4000, "the relay waited for the server before it ran apart");
  assert.deepEqual(answer.message.result.structuredContent.artifacts, ["docs/notes.md"]);
  const note = textItems(answer.message).find((text) => APART.test(text));
  assert.equal(APART.exec(note ?? "")?.[1], "it did not answer or start within 5 seconds");
  assert.equal(fake.posted("/control/shutdown").length, 0, "a busy server is never replaced");
  assert.equal(fake.posted("/control/sessions").length, 0);
  assert.equal(await exists(folder.apart), true);
});

test("a review app client uses an app of its protocol whatever the app's release", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { pluginVersion: "0.0.1" });
  const client = createReviewAppClient({ directory: folder.directory, startTimeoutMs: 3000 });
  defer(context, () => client.close());
  await client.register(root);
  assert.equal(fake.posted("/control/shutdown").length, 0);
  assert.equal(fake.stopped(), false);
});

test("a review app client never replaces an app of an older protocol that the desktop app started", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { protocol: 1, startedBy: "desktop" });
  const client = createReviewAppClient({ directory: folder.directory, startTimeoutMs: 3000 });
  defer(context, () => client.close());
  await assert.rejects(client.register(root), /desktop app started is of an older protocol/);
  assert.equal(fake.posted("/control/shutdown").length, 0);
  assert.equal(fake.stopped(), false);
});

test("no variable whose name says it holds a credential travels in the hello or reaches a context, whatever its letter case", async (context) => {
  const credentials = { CLAUDE_CODE_CLIENT_KEY_PASSPHRASE: "p", PRISM_api_token: "t", PRISM_GITHUB_PAT: "g", PRISM_API_SECRET: "s", CLAUDE_CODE_PASSWORD: "w", PRISM_DB_PWD: "d", CLAUDE_CODE_OAUTH_TOKEN: "o" };
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { answer: answering(ok("ok")) });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, PRISM_SESSION_OFFER: "off", ...credentials }) });
  await host.call("get_roadmap", { projectRoot: root });
  const { environment } = fake.posted("/control/sessions")[0].body.context;
  for (const name of Object.keys(credentials)) assert.equal(Object.hasOwn(environment, name), false, name);
  assert.equal(environment.PRISM_SESSION_OFFER, "off", "the session's other variables still travel");
  const built = contextEnvironment(parseHello(hello({ environment: credentials })).context, "/state", { PATH: "/bin" });
  for (const name of Object.keys(credentials)) assert.equal(built[name], undefined, name);
  const app = appEnvironment("/state", { PATH: "/bin", ...credentials });
  for (const name of Object.keys(credentials)) assert.equal(app[name], undefined, name);
});

test("a process that the personal server starts as a context takes its marker out of its environment, so what it starts relays again", () => {
  const script = `import(${JSON.stringify(pathToFileURL(path.join(DIST, "server", "machine-environment.mjs")).href)}).then(({ personalContext }) => {
    const child = require("node:child_process").execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.env.PRISM_PERSONAL_CONTEXT))"], { encoding: "utf8" });
    process.stdout.write(JSON.stringify({ personalContext, own: process.env.PRISM_PERSONAL_CONTEXT ?? null, child }));
  });`;
  const output = execFileSync(process.execPath, ["-e", script], { env: { ...process.env, PRISM_PERSONAL_CONTEXT: "1" }, encoding: "utf8" });
  assert.deepEqual(JSON.parse(output), { personalContext: true, own: null, child: "undefined" });
});

test("a call whose session the server ends while it runs is answered as lost, and the next call opens a new session", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  let calls = 0;
  const fake = await fakeServer(context, folder, { answer: answering((message) => (++calls === 1 ? { status: 200, body: { message: null } } : ok("again")(message))) });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const ended = await host.call("wait_for_user_gate", { initiative: "reports", gateIds: ["g"] });
  assert.equal(ended.message.error?.data?.code, "server_connection_lost");
  assert.match(ended.message.error.message, LOST);
  assert.deepEqual(textItems((await host.call("get_roadmap", { projectRoot: root })).message), ["again"]);
  assert.equal(fake.posted("/control/sessions").length, 2);
});

test("a call that cannot connect again after a lost connection is answered as lost and not applied, with the reason", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const first = await fakeServer(context, folder, { answer: answering(ok("first")) });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  assert.deepEqual(textItems((await host.call("get_roadmap", { projectRoot: root })).message), ["first"]);
  await first.stop();
  const desktop = await fakeServer(context, folder, { protocol: 1, startedBy: "desktop" });
  const lost = await host.call("get_roadmap", { projectRoot: root });
  assert.equal(lost.message.error?.data?.code, "server_connection_lost");
  const again = await host.call("get_roadmap", { projectRoot: root });
  assert.equal(again.message.error?.data?.code, "server_connection_lost");
  assert.match(again.message.error.message, /could not connect again, because the personal server that the desktop app started is of an older protocol, so this call was not applied/);
  assert.equal(desktop.posted("/control/shutdown").length, 0);
});

test("a hello that the server never answers keeps the first call no longer than the relay's 5 seconds", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  await fakeServer(context, folder, { answer: (entry) => entry.route === "/control/sessions" && entry.method === "POST" ? new Promise(() => {}) : null });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const started = performance.now();
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.ok(performance.now() - started < 8000, `the call ran apart after ${Math.round(performance.now() - started)} ms`);
  assert.equal(APART.exec(textItems(answer.message).find((text) => APART.test(text)) ?? "")?.[1], "it did not answer or start within 5 seconds");
});

test("a session that opens after the relay's host closed its input is ended", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  let opened;
  const answered = new Promise((resolve) => { opened = resolve; });
  const fake = await fakeServer(context, folder, { answer: async (entry) => {
    if (entry.route !== "/control/sessions" || entry.method !== "POST") return null;
    await answered;
    return { status: 200, body: { session: "late-session", release: "x", protocol: 2, startedBy: "plugin" } };
  } });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  await settled(() => fake.posted("/control/sessions").length, 1);
  const closed = host.close();
  opened();
  await closed;
  const deleted = await settled(() => fake.requests.filter((entry) => entry.method === "DELETE" && entry.route === "/control/sessions/late-session").length, 1);
  assert.equal(deleted, 1);
});

test("a call's progress notifications reach the host before its result", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const progress = { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: "w", progress: 1, message: "step 1" } };
  await fakeServer(context, folder, { answer: async (entry) => {
    if (/\/notifications\?after=0&wait=0$/.test(entry.route)) return { status: 200, body: { notifications: [{ seq: 1, message: progress }] } };
    if (/\/notifications\?after=0$/.test(entry.route)) return new Promise(() => {});
    return answering(ok("done"))(entry);
  } });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const answer = await host.send("tools/call", { name: "wait_for_user_gate", arguments: { initiative: "reports", gateIds: ["g"] }, _meta: { progressToken: "w" } });
  const written = host.lines.map((line) => JSON.parse(line));
  const at = written.findIndex((message) => message.method === "notifications/progress");
  assert.ok(at >= 0 && at < written.findIndex((message) => message.id === answer.message.id), JSON.stringify(written));
});

test("a host that lists tools before initialize gets the list, and server/discover is not a method", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  await fakeServer(context, folder);
  const child = spawn(process.execPath, [path.join(DIST, "server", "mcp.mjs")], { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }), stdio: ["pipe", "pipe", "ignore"] });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  defer(context, async () => { child.stdin.end(); await exited; });
  const answers = new Map();
  readline.createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); if (message.id !== undefined) answers.set(message.id, message); });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
  const listed = await settled(() => answers.get(2) ?? null, (value) => value !== null);
  assert.ok(listed.result.tools.some((tool) => tool.name === "get_roadmap"));
  assert.equal((await settled(() => answers.get(1) ?? null, (value) => value !== null)).error.code, -32601);
});

test("a session apart because its state folder is not private says how to make the folder private", { skip: !POSIX && "Windows guards the folder by its ACL" }, async (context) => {
  const folder = await stateFolder(context);
  await mkdir(folder.directory, { recursive: true, mode: 0o755 });
  const { root } = await project(context);
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const items = textItems((await host.call("list_reviewable_artifacts", { projectRoot: root })).message);
  assert.ok(APART.test(items.at(-1)), "the notice stays the last text item");
  assert.ok(items.at(-2).includes(`chmod 700 ${JSON.stringify(folder.directory)}`), items.at(-2));
});

for (const [kind, make] of [
  ["that others can write", (folder) => mkdir(folder.directory, { recursive: true, mode: 0o775 }).then(() => chmod(folder.directory, 0o775))],
  ["that is a link", async (folder) => { await mkdir(`${folder.directory}-target`, { recursive: true, mode: 0o700 }); await symlink(`${folder.directory}-target`, folder.directory); }]
]) {
  test(`a session apart because its state folder is one ${kind} says not to make it private in place`, { skip: !POSIX && "Windows guards the folder by its ACL" }, async (context) => {
    const folder = await stateFolder(context);
    await make(folder);
    const { root } = await project(context);
    const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
    const items = textItems((await host.call("list_reviewable_artifacts", { projectRoot: root })).message);
    assert.ok(APART.test(items.at(-1)), "the notice stays the last text item");
    assert.ok(items.at(-2).includes("do not make it private in place") && items.at(-2).includes(folder.directory), items.at(-2));
    assert.equal(items.at(-2).includes("chmod"), false);
  });
}
