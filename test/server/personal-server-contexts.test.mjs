import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { DIST, control, hello, project, startApp, stateFolder } from "./fixtures/personal-server.mjs";

// How the personal server builds each session's context: what a context inherits from the server's own process, and which sessions share one.

const { contextEnvironment, parseHello } = await import(pathToFileURL(path.join(DIST, "server", "review", "personal-sessions.mjs")).href);

const open = async (discovery, context = {}) => {
  const answer = await control(discovery, "/control/sessions", { method: "POST", body: hello(context) });
  assert.equal(answer.status, 200, answer.raw);
  return answer.body.session;
};
const call = (discovery, session, id, name, args) => control(discovery, `/control/sessions/${session}/messages`, { method: "POST", body: { message: { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } } } });

test("a context takes the session's variables from its hello and never from the server's own process", () => {
  const base = { PATH: "/bin", HOME: "/home/person", CLAUDE_PROJECT_DIR: "/first", CLAUDE_CODE_SESSION_ID: "first", PRISM_TOOL_TIMEOUT_MS: "1", PRISM_LOG_LEVEL: "off", PRISM_STARTED_BY: "desktop", PRISM_REVIEW_APP: "off" };
  const { context } = parseHello(hello({ cwd: "/work", projectDir: "/second", pluginData: "/data", environment: { CLAUDE_CODE_SESSION_ID: "second", NODE_OPTIONS: "--require=/x", PRISM_REVIEW_APP_DIR: "/elsewhere", PRISM_GATE_HOLD_MS: "5", GITHUB_TOKEN: "t" } }));
  assert.deepEqual(contextEnvironment(context, "/state", base), { PATH: "/bin", HOME: "/home/person", PRISM_LOG_LEVEL: "off", CLAUDE_CODE_SESSION_ID: "second", PRISM_GATE_HOLD_MS: "5", CLAUDE_PROJECT_DIR: "/second", PLUGIN_DATA: "/data", PRISM_REVIEW_APP_DIR: "/state", PRISM_PERSONAL_CONTEXT: "1" });
});

test("a session opened by a server whose own environment names a project still has only the project its hello names", async (context) => {
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context), { CLAUDE_PROJECT_DIR: root });
  const bare = await open(discovery, { cwd: root });
  const refused = await call(discovery, bare, 1, "list_reviewable_artifacts", {});
  assert.match(refused.body.message.error.message, /projectRoot argument is required/);
});

test("two relays of one host session share one context and its claim holder, and the context outlives either alone", async (context) => {
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context));
  const shared = { cwd: root, projectDir: root, hostSession: "host-1", environment: { CLAUDE_PROJECT_DIR: root } };
  const first = await open(discovery, shared);
  const second = await open(discovery, shared);
  const create = { projectRoot: root, initiative: "reports", expectedRevision: null, operations: [{ op: "create", slug: "reports", title: "Reports", requirements: ["r.md#1"] }] };
  assert.equal((await call(discovery, first, 1, "update_initiative", create)).body.message.error, undefined);
  const revision = async (session, id) => JSON.parse((await call(discovery, session, id, "get_initiative", { projectRoot: root, initiative: "reports" })).body.message.result.content[0].text).revision;
  const claim = async (session, id) => (await call(discovery, session, id, "update_initiative", { projectRoot: root, initiative: "reports", expectedRevision: await revision(session, id + 100), operations: [{ op: "claim", slug: "reports" }] })).body.message;
  assert.equal((await claim(first, 2)).error, undefined);
  await control(discovery, `/control/sessions/${first}`, { method: "DELETE" });
  const again = await claim(second, 3);
  assert.equal(again.error, undefined, JSON.stringify(again));
});

test("a notification wait ends with the session, and a notification without a request id answers no message", async (context) => {
  const discovery = await startApp(await stateFolder(context));
  const session = await open(discovery);
  const quiet = await control(discovery, `/control/sessions/${session}/messages`, { method: "POST", body: { message: { jsonrpc: "2.0", method: "notifications/initialized" } } });
  assert.deepEqual(quiet.body, { message: null });
  const waiting = control(discovery, `/control/sessions/${session}/notifications?after=0`);
  await control(discovery, `/control/sessions/${session}`, { method: "DELETE" });
  const ended = await waiting;
  assert.deepEqual(ended.body, { notifications: [] });
  const malformed = await control(discovery, "/control/hooks", { method: "POST", body: { hello: hello(), hook: 3, input: "" } });
  assert.equal(malformed.status, 400);
});
