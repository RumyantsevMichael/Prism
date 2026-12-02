import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { APART, POSIX, RELEASE, exists, fakeServer, hostEnv, project, readDiscovery, runHook, stateFolder } from "./fixtures/personal-server.mjs";

// Each hook command is a relay: what a host gives the command reaches the personal server, what the server's hook writes reaches the host,
// and a hook that can neither reach nor start the server runs apart, which only the session start announces.

const startInput = (root, session = "hook-session-1") => ({ session_id: session, cwd: root, hook_event_name: "SessionStart", source: "startup" });
const contextOf = (output) => JSON.parse(output.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";
const apartLines = (output) => contextOf(output).split("\n").filter((line) => APART.test(line));

test("§12 a hook sends its name, its input, and the session's context, and writes the server's answer as the hook's own", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { answer: (entry) => entry.route === "/control/hooks" ? { status: 200, body: { stdout: "from the server\n", stderr: "a warning\n", exitCode: 2 } } : null });
  const input = JSON.stringify(startInput(root));
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: "hook-session-1", UNRELATED_SECRET: "never sent" });
  const output = await runHook("offer-prism", { input, env, cwd: root });
  assert.deepEqual([output.stdout, output.stderr, output.code], ["from the server\n", "a warning\n", 2]);
  const [sent] = fake.posted("/control/hooks");
  assert.equal(sent.body.hook, "offer-prism");
  assert.equal(sent.body.input, input, "the input reaches the server byte for byte");
  assert.equal(sent.body.hello.release, RELEASE);
  assert.equal(sent.body.hello.protocol, 2);
  assert.equal(sent.body.hello.context.cwd, root);
  assert.equal(sent.body.hello.context.projectDir, root);
  assert.equal(sent.body.hello.context.hostSession, "hook-session-1");
  assert.equal(sent.body.hello.context.pluginData, env.PLUGIN_DATA);
  assert.equal(sent.body.hello.context.environment.CLAUDE_PROJECT_DIR, root);
  assert.equal(Object.hasOwn(sent.body.hello.context.environment, "UNRELATED_SECRET"), false);
});

test("§12 a hook that the server lacks ends with no output, the server's message on stderr, and success", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  await fakeServer(context, folder, { answer: (entry) => entry.route === "/control/hooks" ? { status: 404, body: { message: "This Prism server has no hook offer-prism." } } : null });
  const output = await runHook("offer-prism", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }), cwd: root });
  assert.equal(output.stdout, "");
  assert.match(output.stderr, /This Prism server has no hook offer-prism\./);
  assert.equal(output.code, 0);
});

test("§12 §13 a session-start hook starts the personal server within its time limit and writes what the hook writes in process", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root });
  const output = await runHook("offer-prism", { input: startInput(root), env, cwd: root });
  assert.ok(output.ms < 5000, `the hook answered in ${Math.round(output.ms)} ms, within the host's 5-second limit`);
  const discovery = await readDiscovery(folder.directory);
  assert.deepEqual([discovery?.protocol, discovery?.startedBy], [2, "plugin"], "the hook started the personal server");
  const local = await runHook("offer-prism", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, PRISM_REVIEW_APP: "off" }), cwd: root });
  assert.deepEqual([output.stdout, output.stderr, output.code], [local.stdout, local.stderr, local.code]);
  assert.match(contextOf(output), /Prism is installed but not set up in this project/);
  assert.deepEqual(apartLines(output), []);
});

test("§13 §14 §15 a hook whose state folder is not private runs apart, and only the session-start facts hook says so", { skip: !POSIX && "Windows guards the folder by its ACL" }, async (context) => {
  const folder = await stateFolder(context);
  await mkdir(folder.directory, { recursive: true, mode: 0o755 });
  const { root } = await project(context);
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root });
  const facts = await runHook("record-session-facts", { input: startInput(root), env, cwd: root });
  assert.equal(facts.code, 0, facts.stderr);
  assert.deepEqual(apartLines(facts).map((line) => APART.exec(line)[1]), [`its state folder ${folder.directory} is not private to this user`]);
  const offer = await runHook("offer-prism", { input: startInput(root), env, cwd: root });
  assert.deepEqual(apartLines(offer), [], "another hook runs apart without repeating the notice");
  assert.match(contextOf(offer), /Prism is installed but not set up in this project/);
  const prompt = await runHook("record-session-facts", { input: { ...startInput(root), hook_event_name: "UserPromptSubmit", prompt: "go" }, env, cwd: root });
  assert.deepEqual(apartLines(prompt), [], "a later event of the session says nothing more");
  assert.equal(await exists(`${folder.directory}/review-app.json`), false);
});

test("§16 a hook under PRISM_REVIEW_APP=off runs in its own process and starts no server", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const output = await runHook("record-session-facts", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root, PRISM_REVIEW_APP: "off" }), cwd: root });
  assert.equal(output.code, 0, output.stderr);
  assert.deepEqual(apartLines(output), []);
  assert.equal(await readDiscovery(folder.directory), null);
});
