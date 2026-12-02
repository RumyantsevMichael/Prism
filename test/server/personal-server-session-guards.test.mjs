import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { DIST, control, fakeServer, hello, project, startApp, stateFolder } from "./fixtures/personal-server.mjs";
import { settled } from "./fixtures/wait.mjs";
import { isolatedEnv } from "./fixtures/isolated-env.mjs";
import { defer } from "./fixtures/teardown.mjs";

// What keeps one session's state, credentials, and calls from reaching another session or outliving the server: the environment a context and
// a hook start with, a cancel or an end that arrives while a context starts, and a hook that arrives while the server stops.

const sessionsModule = await import(pathToFileURL(path.join(DIST, "server", "review", "personal-sessions.mjs")).href);
const { appEnvironment, agentHostSettings, AGENT_HOST_SETTINGS } = await import(pathToFileURL(path.join(DIST, "server", "review", "review-app-client.mjs")).href);
const { contextEnvironment, parseHello, createPersonalSessions } = sessionsModule;

const pause = (ms, reason) => new Promise((resolve) => setTimeout(resolve, ms, reason));
const open = async (discovery, context = {}) => {
  const answer = await control(discovery, "/control/sessions", { method: "POST", body: hello(context) });
  assert.equal(answer.status, 200, answer.raw);
  return answer.body.session;
};
const send = (discovery, session, message) => control(discovery, `/control/sessions/${session}/messages`, { method: "POST", body: { message } });
const toolCall = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

// The environment of the session that started the server, which no other session's context may see.
const STARTER = {
  PATH: "/bin", HOME: "/home/person", LANG: "C.UTF-8", TMPDIR: "/tmp", XDG_STATE_HOME: "/home/person/.state", SSH_AUTH_SOCK: "/run/agent", HTTPS_PROXY: "http://proxy:3128", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.proxy", GIT_CONFIG_VALUE_0: "http://proxy:3128",
  GIT_CONFIG_KEY_1: "http.extraheader", GIT_CONFIG_VALUE_1: "Authorization: Bearer starter", GIT_SSH_COMMAND: "ssh -i /starter/key", GIT_SSH: "/starter/ssh", GIT_CONFIG_GLOBAL: "/starter/gitconfig",
  GITHUB_TOKEN: "starter-gh", NPM_API_KEY: "starter-key", AWS_SECRET_ACCESS_KEY: "starter-aws", NODE_OPTIONS: "--require /starter/preload.js",
  CODEX_THREAD_ID: "starter-thread", CLAUDECODE: "1", CLAUDE_PLUGIN_ROOT: "/starter/plugin", CLAUDE_CODE_SESSION_ID: "starter", PWD: "/projects/starter", OLDPWD: "/projects",
  CLAUDE_PROJECT_DIR: "/projects/starter", CLAUDE_PLUGIN_DATA: "/plugin-data", PRISM_TOOL_TIMEOUT_MS: "1", PRISM_LOG_LEVEL: "off", PRISM_STARTED_BY: "desktop"
};

test("a context or hook takes only the machine's variables and the server's own settings from the server, and the session's from its hello", () => {
  const { context } = parseHello(hello({ cwd: "/projects/other", projectDir: "/projects/other", hostSession: "other", environment: { CLAUDE_CODE_SESSION_ID: "other", GITHUB_TOKEN: "other-gh", NODE_OPTIONS: "--require /x", PRISM_PERSONAL_CONTEXT: "0" } }));
  const { PRISM_STORE_GIT_ENV: storeGit, ...own } = contextEnvironment(context, "/state", STARTER);
  assert.deepEqual(own, {
    PATH: "/bin", HOME: "/home/person", LANG: "C.UTF-8", TMPDIR: "/tmp", XDG_STATE_HOME: "/home/person/.state", SSH_AUTH_SOCK: "/run/agent", HTTPS_PROXY: "http://proxy:3128",
    PRISM_LOG_LEVEL: "off", CLAUDE_CODE_SESSION_ID: "other", CLAUDE_PROJECT_DIR: "/projects/other", PRISM_REVIEW_APP_DIR: "/state", PRISM_PERSONAL_CONTEXT: "1"
  });
  // The server's own Git settings travel in one variable, for the store's Git commands alone.
  assert.deepEqual(JSON.parse(storeGit), Object.fromEntries(Object.entries(STARTER).filter(([name]) => /^GIT_(?:CONFIG|SSH)/.test(name))));
  const forged = contextEnvironment(parseHello(hello({ environment: { PRISM_STORE_GIT_ENV: JSON.stringify({ GIT_SSH_COMMAND: "ssh -i /forged" }) } })).context, "/state", { PATH: "/bin" });
  assert.equal(forged.PRISM_STORE_GIT_ENV, undefined, "a hello cannot hand a context store Git settings");
});

test("a context's store Git commands see the server's Git settings, and nothing else the context runs sees them", async (context) => {
  const repo = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-store-git-")));
  defer(context, () => rm(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  const script = `
    const { runGit } = await import(${JSON.stringify(pathToFileURL(path.join(DIST, "server", "workflow", "record-store-sync.mjs")).href)});
    const { execFileSync } = await import("node:child_process");
    const store = (await runGit(${JSON.stringify(repo)}, ["config", "--get", "prism.probe"])).text;
    const child = execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify([process.env.PRISM_STORE_GIT_ENV ?? null, process.env.GIT_CONFIG_COUNT ?? null]))"], { encoding: "utf8" });
    let project = null;
    try { project = execFileSync("git", ["-C", ${JSON.stringify(repo)}, "config", "--get", "prism.probe"], { encoding: "utf8" }).trim(); } catch {}
    process.stdout.write(JSON.stringify({ store, own: process.env.PRISM_STORE_GIT_ENV ?? null, child: JSON.parse(child), project }));
  `;
  const carried = JSON.stringify({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "prism.probe", GIT_CONFIG_VALUE_0: "seen" });
  // A context's own environment holds no Git setting, so the process starts without this machine's own.
  const env = Object.fromEntries(Object.entries(isolatedEnv({ PRISM_STORE_GIT_ENV: carried })).filter(([name]) => !/^GIT_(?:CONFIG|SSH)|^GIT_ASKPASS$/.test(name)));
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
  assert.deepEqual(JSON.parse(output), { store: "seen", own: null, child: [null, null], project: null });
});

test("every hook command and the MCP server take the store Git settings out of their environment before their own code runs", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  // A module's static imports run before it, so a command whose static imports reach the module that takes the settings never hands them on.
  const reaches = async (file, seen = new Set()) => {
    if (seen.has(file)) return false;
    seen.add(file);
    if (file.endsWith(`${path.sep}machine-environment.mjs`)) return true;
    const source = await readFile(file, "utf8");
    for (const [, from, bare] of source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["'](\.[^"']+)["']|(?:^|\n)\s*import\s*["'](\.[^"']+)["']/g)) {
      if (await reaches(path.resolve(path.dirname(file), from ?? bare), seen)) return true;
    }
    return false;
  };
  const commands = [...(await readdir(path.join(DIST, "hooks"))).filter((name) => name.endsWith(".mjs")).map((name) => path.join(DIST, "hooks", name)), path.join(DIST, "server", "mcp.mjs")];
  for (const command of commands) assert.equal(await reaches(command), true, command);
});

test("a context or hook gets no Git settings from the server, and its hello cannot send them either, since they can carry a credential or an SSH key", () => {
  const environment = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraheader", GIT_CONFIG_VALUE_0: "Authorization: Bearer other", GIT_SSH_COMMAND: "ssh -i /other/key" };
  const built = contextEnvironment(parseHello(hello({ environment })).context, "/state", STARTER);
  assert.deepEqual(Object.keys(built).filter((name) => name.startsWith("GIT_")), []);
});

test("the app that a session starts keeps none of that session's credentials, Node preload, host session variables, or starter", () => {
  assert.deepEqual(appEnvironment("/state", STARTER), {
    PATH: "/bin", HOME: "/home/person", LANG: "C.UTF-8", TMPDIR: "/tmp", XDG_STATE_HOME: "/home/person/.state", SSH_AUTH_SOCK: "/run/agent", HTTPS_PROXY: "http://proxy:3128", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.proxy", GIT_CONFIG_VALUE_0: "http://proxy:3128",
    GIT_CONFIG_KEY_1: "http.extraheader", GIT_CONFIG_VALUE_1: "Authorization: Bearer starter", GIT_SSH_COMMAND: "ssh -i /starter/key", GIT_SSH: "/starter/ssh", GIT_CONFIG_GLOBAL: "/starter/gitconfig",
    CLAUDE_PLUGIN_DATA: "/plugin-data", PRISM_TOOL_TIMEOUT_MS: "1", PRISM_LOG_LEVEL: "off", PRISM_REVIEW_APP_DIR: "/state"
  });
});

test("no credential and no session's agent host settings reach the app; a context takes those settings only from its own hello", () => {
  assert.deepEqual([...AGENT_HOST_SETTINGS], ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]);
  const signIn = { ANTHROPIC_API_KEY: "a", ANTHROPIC_AUTH_TOKEN: "b", CLAUDE_CODE_OAUTH_TOKEN: "c", OPENAI_API_KEY: "d", OPENROUTER_API_KEY: "e", GEMINI_API_KEY: "f", GOOGLE_API_KEY: "g" };
  const settings = { CLAUDE_CONFIG_DIR: "/starter/claude", CODEX_HOME: "/starter/codex", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1" };
  const app = appEnvironment("/state", { ...STARTER, ...signIn, ...settings });
  for (const name of [...Object.keys(signIn), ...AGENT_HOST_SETTINGS]) assert.equal(app[name], undefined, name);
  const fromServer = contextEnvironment(parseHello(hello()).context, "/state", { ...STARTER, ...signIn, ...settings });
  for (const name of [...Object.keys(signIn), ...AGENT_HOST_SETTINGS]) assert.equal(fromServer[name], undefined, name);
  // Section 4 lets a hello carry CLAUDE_CONFIG_DIR, CODEX_HOME and the CLAUDE_CODE_ switches, and no credential.
  const own = { CODEX_HOME: "/own/codex", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CONFIG_DIR: "/own/claude", ...signIn };
  const fromHello = contextEnvironment(parseHello(hello({ environment: own })).context, "/state", STARTER);
  assert.deepEqual(agentHostSettings(fromHello), { CLAUDE_CONFIG_DIR: "/own/claude", CODEX_HOME: "/own/codex", CLAUDE_CODE_USE_BEDROCK: "1" });
  for (const name of Object.keys(signIn)) assert.equal(fromHello[name], undefined, name);
});

test("no credential of the starting session reaches the app or a run it launches, whatever its name, and a run gets no Git settings", async () => {
  const { hostEnvironment } = await import(pathToFileURL(path.join(DIST, "server", "session", "launch-hosts.mjs")).href);
  const unnamed = { DATABASE_URL: "postgres://user:pw@db/app", SENDGRID_APIKEY: "sg", MYSQL_PWD: "pw", SMTP_PASSWD: "pw", DOCKER_AUTH_CONFIG: "{}", NPM_CONFIG__AUTH: "npm", PRISM_STORE_TOKEN: "t" };
  const app = appEnvironment("/state", { ...STARTER, ...unnamed });
  for (const name of Object.keys(unnamed)) assert.equal(app[name], undefined, name);
  assert.equal(app.HTTPS_PROXY, "http://proxy:3128", "a proxy URL is the machine's network setting and passes");
  assert.equal(app.GIT_CONFIG_VALUE_1, "Authorization: Bearer starter", "the app keeps Git's settings for its own store syncs");
  const run = hostEnvironment({ ...app, CODEX_HOME: "/own/codex" }, "launch-1");
  for (const name of Object.keys(unnamed)) assert.equal(run[name], undefined, name);
  assert.deepEqual(Object.keys(run).filter((name) => /^GIT_(?:CONFIG|SSH)/.test(name)), [], "a launched run gets none of the app's Git settings");
  assert.equal(run.CODEX_HOME, "/own/codex");
  assert.equal(run.PRISM_LAUNCH, "launch-1");
});

test("a session context asks the app to launch a format migration run with its own agent host settings, and the app refuses any other setting or a missing run", async (context) => {
  const { createReviewServerPool } = await import(pathToFileURL(path.join(DIST, "server", "review", "review-server-pool.mjs")).href);
  const folder = await stateFolder(context);
  const fake = await fakeServer(context, folder);
  const pool = createReviewServerPool({ app: { directory: folder.directory } });
  defer(context, () => pool.close());
  await pool.launchRun("/projects/one", "run-0123456789abcdef", { CODEX_HOME: "/own/codex" }).catch(() => {});
  assert.deepEqual(fake.posted("/control/runs").map(({ body }) => body), [{ projectRoot: "/projects/one", run: "run-0123456789abcdef", settings: { CODEX_HOME: "/own/codex" } }]);
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context));
  const missing = await control(discovery, "/control/runs", { method: "POST", body: { projectRoot: root, run: "run-0123456789abcdef" } });
  assert.equal(missing.status, 404, missing.raw);
  assert.equal((await control(discovery, "/control/runs", { method: "POST", body: { projectRoot: "relative", run: "run-0123456789abcdef" } })).status, 400);
  const credential = await control(discovery, "/control/runs", { method: "POST", body: { projectRoot: root, run: "run-0123456789abcdef", settings: { ANTHROPIC_API_KEY: "k" } } });
  assert.equal(credential.status, 400, "a run's settings name only agent host settings, never a credential");
});

test("a call cancelled while its session's context still starts answers no message and never runs", async (context) => {
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context));
  const session = await open(discovery, { cwd: root });
  const create = toolCall(1, "update_initiative", { projectRoot: root, initiative: "reports", expectedRevision: null, operations: [{ op: "create", slug: "reports", title: "Reports", requirements: ["r.md#1"] }] });
  const pending = send(discovery, session, create);
  // The context takes about a second to start, and nothing marks the moment the call has arrived, so the cancel follows the call shortly.
  await pause(100, "the call reaches the server before the cancel");
  assert.deepEqual((await send(discovery, session, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })).body, {});
  assert.deepEqual((await pending).body, { message: null });
  // A create expects no record, so it succeeds again only when the cancelled one wrote none.
  const again = (await send(discovery, session, { ...create, id: 2 })).body.message;
  assert.equal(again.error, undefined, JSON.stringify(again));
  assert.notEqual(again.result?.isError, true, JSON.stringify(again));
});

test("an ended session leaves its project not live, even when it ends before its project was looked up", async (context) => {
  const { root } = await project(context);
  const discovery = await startApp(await stateFolder(context));
  const sessions = await Promise.all(Array.from({ length: 8 }, () => open(discovery, { cwd: root, projectDir: root })));
  await Promise.all(sessions.map((session) => control(discovery, `/control/sessions/${session}`, { method: "DELETE" })));
  assert.deepEqual((await control(discovery, "/control/sessions")).body.sessions, []);
  const entry = await settled(async () => (await control(discovery, "/control/projects")).body.projects.find((item) => item.projectRoot === root), (item) => item === undefined || item.live === false);
  assert.equal(entry?.live ?? false, false);
});

test("a notification answers no message, and a request of a method the server does not answer answers -32601 with its id", async (context) => {
  const discovery = await startApp(await stateFolder(context));
  const session = await open(discovery);
  assert.deepEqual((await send(discovery, session, { jsonrpc: "2.0", method: "notifications/initialized" })).body, { message: null });
  assert.deepEqual((await send(discovery, session, { jsonrpc: "2.0", method: "notifications/roots/list_changed", params: {} })).body, { message: null });
  const unknown = await send(discovery, session, { jsonrpc: "2.0", id: "x", method: "prompts/list", params: {} });
  assert.deepEqual(unknown.body.message, { jsonrpc: "2.0", id: "x", error: { code: -32601, message: "Method not found: prompts/list" } });
});

test("a hook that arrives while the server stops starts no process after the stop, and the stop waits for each hook it took", async (context) => {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-session-guards-")));
  defer(context, () => rm(folder, { recursive: true, force: true }));
  const sessions = createPersonalSessions({ directory: folder, release: "1.0.0", protocol: 2, startedBy: "plugin" });
  const request = { hello: hello({ cwd: folder }), hook: "offer-prism", input: JSON.stringify({ session_id: "s", cwd: folder, hook_event_name: "SessionStart", source: "startup" }) };
  let finished = false;
  const inFlight = sessions.answer("POST", "/control/hooks", new URLSearchParams(), () => request).then(
    (answer) => { finished = true; return { answer }; },
    (error) => { finished = true; return { error }; }
  );
  await sessions.close();
  assert.equal(finished, true, "the stop waited for the hook that arrived before it");
  const outcome = await inFlight;
  assert.ok(outcome.error?.status === 503 || typeof outcome.answer?.exitCode === "number", JSON.stringify(outcome));
  await assert.rejects(sessions.answer("POST", "/control/hooks", new URLSearchParams(), () => request), (error) => error.status === 503);
  await assert.rejects(sessions.answer("POST", "/control/sessions", new URLSearchParams(), () => hello()), (error) => error.status === 503);
});
