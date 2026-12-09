import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { APART, fakeServer, hostEnv, project, readDiscovery, relay, runHook, stateFolder } from "./fixtures/personal-server.mjs";

// The personal server's relays against the time limits that their requirements set, measured on the wall clock.
// They run in the timing step, one file at a time, because a test runner loaded with other files stretches every measured time.

const HOOKS = JSON.parse(readFileSync(fileURLToPath(new URL("../../hooks/hooks.json", import.meta.url)), "utf8"));
// The time limit in milliseconds that hooks.json gives the named session-start hook.
const sessionStartLimitMs = (name) => {
  // A hook runs on its own command, or as one of the hooks that a run-hooks command names.
  const hook = HOOKS.hooks.SessionStart.flatMap((group) => group.hooks).find((entry) => entry.command.includes(`/${name}.mjs`) || (entry.command.includes("/run-hooks.mjs\"") && entry.command.split(" ").includes(name)));
  assert.ok(Number.isFinite(hook?.timeout), `hooks.json gives ${name} a time limit`);
  return hook.timeout * 1000;
};
const startInput = (root, session = "hook-session-1") => ({ session_id: session, cwd: root, hook_event_name: "SessionStart", source: "startup" });
const contextOf = (output) => JSON.parse(output.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
const apartLines = (output) => contextOf(output).split("\n").filter((line) => APART.test(line));
const textItems = (message) => message.result.content.filter((item) => item.type === "text").map((item) => item.text);

test("§12 §13 a session-start hook starts the personal server within its time limit and writes what the hook writes in process", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root });
  const output = await runHook("offer-prism", { input: startInput(root), env, cwd: root });
  // The host ends a session-start hook at the time limit that hooks.json gives it, which leaves room for a wait on a start under way.
  const limit = sessionStartLimitMs("offer-prism");
  assert.ok(output.ms < limit, `the hook answered in ${Math.round(output.ms)} ms, within the host's ${limit / 1000}-second limit`);
  const discovery = await readDiscovery(folder.directory);
  assert.deepEqual([discovery?.protocol, discovery?.startedBy], [2, "plugin"], "the hook started the personal server");
  const local = await runHook("offer-prism", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, PRISM_REVIEW_APP: "off" }), cwd: root });
  assert.deepEqual([output.stdout, output.stderr, output.code], [local.stdout, local.stderr, local.code]);
  assert.match(contextOf(output), /Prism is installed but not set up in this project/);
  assert.deepEqual(apartLines(output), []);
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
