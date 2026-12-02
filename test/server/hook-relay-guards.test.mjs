import assert from "node:assert/strict";
import test from "node:test";
import { APART, fakeServer, hostEnv, project, runHook, stateFolder } from "./fixtures/personal-server.mjs";

// How a hook relay keeps within its host's time limit when a running server never answers, and what its hello never carries.

const startInput = (root) => ({ session_id: "hook-guard-session", cwd: root, hook_event_name: "SessionStart", source: "startup" });
const apartReasons = (output) => (JSON.parse(output.stdout || "{}").hookSpecificOutput?.additionalContext ?? "").split("\n").flatMap((line) => APART.exec(line)?.slice(1) ?? []);

test("a hook whose running server never answers runs apart once 3 seconds pass, within the host's limit, and the session start says why", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { answer: (entry) => entry.route === "/control/health" ? new Promise(() => {}) : null });
  const output = await runHook("record-session-facts", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }), cwd: root });
  assert.equal(output.code, 0, output.stderr);
  assert.ok(output.ms >= 2500 && output.ms < 5000, `the hook answered in ${Math.round(output.ms)} ms`);
  assert.deepEqual(apartReasons(output), ["it did not answer or start within 3 seconds"]);
  assert.equal(fake.posted("/control/hooks").length, 0);
  assert.equal(fake.posted("/control/shutdown").length, 0, "a busy server is never replaced");
});

test("no variable whose name says it holds a credential travels in a hook's hello, whatever its letter case", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { answer: (entry) => entry.route === "/control/hooks" ? { status: 200, body: { stdout: "", stderr: "", exitCode: 0 } } : null });
  const secrets = { PRISM_GITHUB_TOKEN: "t", PRISM_SIGNING_KEY: "k", prism_api_secret: "s", CLAUDE_CODE_CLIENT_KEY_PASSPHRASE: "p", PRISM_STORE_PASSWORD: "w" };
  const output = await runHook("offer-prism", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, PRISM_SESSION_OFFER: "on", ...secrets }), cwd: root });
  assert.equal(output.code, 0, output.stderr);
  const [sent] = fake.posted("/control/hooks");
  assert.equal(sent.body.hello.context.environment.PRISM_SESSION_OFFER, "on");
  for (const name of Object.keys(secrets)) assert.equal(Object.hasOwn(sent.body.hello.context.environment, name), false, name);
  assert.equal(JSON.stringify(sent.body.hello).includes("PASSPHRASE"), false);
});
