import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { DIST, fakeServer, hello, hostEnv, project, relay, runHook, startApp, stateFolder } from "./fixtures/personal-server.mjs";

// A session's Claude Code configuration folder, CLAUDE_CONFIG_DIR, travels in its relay's hello as a setting of that session alone,
// so the personal server reads the session's own Claude Code settings rather than those of ~/.claude or of whichever session started it.

const { contextEnvironment, parseHello } = await import(pathToFileURL(path.join(DIST, "server", "review", "personal-sessions.mjs")).href);
const { createSessionCorrelationKey } = await import(pathToFileURL(path.join(DIST, "server", "session", "host-session-facts.mjs")).href);
const answering = (entry) => /\/messages$/.test(entry.route) && entry.body.message.method === "tools/call"
  ? { status: 200, body: { message: { jsonrpc: "2.0", id: entry.body.message.id, result: { content: [{ type: "text", text: "ok" }] } } } }
  : entry.route === "/control/hooks" ? { status: 200, body: { stdout: "", stderr: "", exitCode: 0 } } : null;

test("§4 the MCP relay's hello and a hook relay's hello carry the session's CLAUDE_CONFIG_DIR", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const configDirectory = path.join(root, "claude-config");
  const fake = await fakeServer(context, folder, { answer: answering });
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root, CLAUDE_CONFIG_DIR: configDirectory });
  const host = await relay(context, { cwd: root, env });
  await host.call("get_roadmap", { projectRoot: root });
  const [opened] = fake.posted("/control/sessions");
  assert.ok(opened, "the relay opened a session");
  assert.equal(opened.body.context.environment.CLAUDE_CONFIG_DIR, configDirectory);
  const hook = await runHook("offer-prism", { input: { session_id: "host-session-1", cwd: root, hook_event_name: "SessionStart" }, env, cwd: root });
  assert.equal(hook.code, 0, hook.stderr);
  const [relayed] = fake.posted("/control/hooks");
  assert.ok(relayed, "the hook relayed its run");
  assert.equal(relayed.body.hello.context.environment.CLAUDE_CONFIG_DIR, configDirectory);
});

test("§4 a context runs with its hello's CLAUDE_CONFIG_DIR and never with the server's own", () => {
  const base = { PATH: "/bin", HOME: "/home/person", CLAUDE_CONFIG_DIR: "/starter/claude" };
  const own = contextEnvironment(parseHello(hello({ environment: { CLAUDE_CONFIG_DIR: "/own/claude" } })).context, "/state", base);
  assert.equal(own.CLAUDE_CONFIG_DIR, "/own/claude");
  const bare = contextEnvironment(parseHello(hello()).context, "/state", base);
  assert.equal(bare.CLAUDE_CONFIG_DIR, undefined, "a session whose hello names no folder uses Claude Code's default, not the starter's folder");
});

test("§4 a session's capacity on the personal server follows the autoCompactWindow of its own Claude Code configuration folder", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const starterConfig = path.join(root, "starter-claude");
  const sessionConfig = path.join(root, "session-claude");
  for (const [directory, autoCompactWindow] of [[starterConfig, 300000], [sessionConfig, 400000]]) {
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "settings.json"), JSON.stringify({ autoCompactWindow }));
  }
  // The host's own window controls stay out, so only the settings files decide the window.
  const controls = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: undefined, CLAUDE_CODE_MAX_CONTEXT_TOKENS: undefined, CLAUDE_CODE_DISABLE_1M_CONTEXT: undefined, CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: undefined };
  await startApp(folder, { ...controls, CLAUDE_CONFIG_DIR: starterConfig });
  const sessionId = "claude-config-session";
  const transcriptPath = path.join(root, "transcript.jsonl");
  await writeFile(transcriptPath, `${[
    { type: "user", sessionId, version: "2.1.302" },
    { type: "assistant", sessionId, version: "2.1.302", message: { model: "claude-opus-5-5[1m]" } }
  ].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  const env = hostEnv(folder, { ...controls, CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_CONFIG_DIR: sessionConfig });
  const facts = await runHook("record-session-facts", {
    input: { session_id: sessionId, transcript_path: transcriptPath, cwd: root, hook_event_name: "SessionStart", model: "claude-opus-5-5[1m]" },
    env,
    cwd: root
  });
  assert.equal(facts.code, 0, facts.stderr);
  const host = await relay(context, { cwd: root, env });
  const answer = await host.call("resolve_session_capacity", { projectRoot: root, session: { mode: "active", correlationKey: createSessionCorrelationKey(sessionId), dataDirectory: env.PLUGIN_DATA } });
  assert.equal(answer.message.error, undefined, JSON.stringify(answer.message));
  const capacity = answer.message.result.structuredContent;
  assert.equal(capacity.status, "SUPPORTED", JSON.stringify(capacity));
  // A window of 400000 tokens gives a compaction threshold of 304000, where the starter's 300000 would give 224000 and no setting at all 144000.
  assert.equal(capacity.capacity.compactionThresholdTokens, 304000);
});
