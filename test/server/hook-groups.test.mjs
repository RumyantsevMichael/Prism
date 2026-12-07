import assert from "node:assert/strict";
import test from "node:test";
import { joinHookOutputs } from "../../dist/server/hook-relay.mjs";
import { APART, fakeServer, hostEnv, project, readDiscovery, runHook, stateFolder } from "./fixtures/personal-server.mjs";

// The hooks of one host event run as one command, run-hooks, so the host starts one Node process for the event and the personal server one more.

const SESSION_START = ["record-session-facts", "record-session-trace", "deliver-gate-answers", "keep-orchestrator-role", "withdraw-launch-questions", "offer-prism"];
const startInput = (root) => ({ session_id: "group-session-1", cwd: root, hook_event_name: "SessionStart", source: "startup" });
const context = (text) => ({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } });
const line = (value) => `${JSON.stringify(value)}\n`;
const contextOf = (output) => JSON.parse(output.stdout || "{}").hookSpecificOutput?.additionalContext ?? "";

test("joining one hook's output passes it on as it is, and nothing joins to nothing", () => {
  assert.equal(joinHookOutputs([]), "");
  assert.equal(joinHookOutputs(["", "  \n"]), "");
  assert.equal(joinHookOutputs(["", "plain text\n"]), "plain text\n");
  assert.equal(joinHookOutputs([line(context("one"))]), line(context("one")));
});

test("joining several hooks' outputs keeps each context in the hooks' order and each other field from the first hook that gives it", () => {
  const joined = JSON.parse(joinHookOutputs([line(context("first")), "", line({ ...context("second"), continue: true, systemMessage: "a" }), line({ systemMessage: "b" })]));
  assert.deepEqual(joined, { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "first\n\nsecond" }, continue: true, systemMessage: "a" });
});

test("a refusal or a block of any hook wins the joined output, with every hook's reason", () => {
  const allow = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "fine" } };
  const deny = (reason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
  assert.deepEqual(JSON.parse(joinHookOutputs([line(allow), line(deny("one")), line(deny("two"))])).hookSpecificOutput, { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "one\ntwo" });
  assert.deepEqual(JSON.parse(joinHookOutputs([line({ decision: "approve", reason: "ok" }), line({ decision: "block", reason: "wait" }), line({ decision: "block", reason: "and this" })])), { decision: "block", reason: "wait\nand this" });
});

test("an output that is not a JSON object is dropped when other hooks answer too", () => {
  assert.deepEqual(JSON.parse(joinHookOutputs(["not json", line(context("kept")), line(["array"])])), context("kept"));
  assert.equal(joinHookOutputs(["not json", "nor this"]), "");
});

test("a session's start hooks run here in one process when the personal server is off, and a name run-hooks does not know is skipped", async (t) => {
  const folder = await stateFolder(t);
  const { root } = await project(t);
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root, PRISM_REVIEW_APP: "off" });
  const grouped = await runHook("run-hooks", { input: startInput(root), env, cwd: root, args: [...SESSION_START, "no-such-hook"] });
  assert.deepEqual([grouped.code, grouped.stderr], [0, ""]);
  assert.match(contextOf(grouped), /Prism is installed but not set up in this project/);
  const alone = await runHook("offer-prism", { input: startInput(root), env, cwd: root });
  assert.ok(contextOf(grouped).includes(contextOf(alone)), "the group's context holds what the offer hook says alone");
  assert.equal(await readDiscovery(folder.directory), null, "no personal server started");
});

test("§12 a session's start hooks reach the personal server as one hook run, which runs each of them", async (t) => {
  const folder = await stateFolder(t);
  const { root } = await project(t);
  const output = await runHook("run-hooks", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }), cwd: root, args: SESSION_START });
  assert.deepEqual([output.code, output.stderr], [0, ""]);
  const discovery = await readDiscovery(folder.directory);
  assert.deepEqual([discovery?.protocol, discovery?.startedBy], [2, "plugin"], "the group started the personal server");
  assert.match(contextOf(output), /Prism is installed but not set up in this project/);
  assert.deepEqual(contextOf(output).split("\n").filter((text) => APART.test(text)), []);
});

test("a personal server that runs the group gets one hook request that names every hook", async (t) => {
  const folder = await stateFolder(t);
  const { root } = await project(t);
  const fake = await fakeServer(t, folder, { answer: (entry) => entry.route === "/control/hooks" ? { status: 200, body: { stdout: line(context(`ran ${entry.body.hello.context.arguments.join(" ")}`)), stderr: "", exitCode: 0 } } : null });
  const output = await runHook("run-hooks", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }), cwd: root, args: ["offer-prism", "keep-orchestrator-role"] });
  assert.deepEqual(fake.posted("/control/hooks").map((entry) => [entry.body.hook, entry.body.hello.context.arguments]), [["run-hooks", ["offer-prism", "keep-orchestrator-role"]]]);
  assert.equal(contextOf(output), "ran offer-prism keep-orchestrator-role");
});

test("a personal server of an earlier release, which has no run-hooks, runs each hook of the group as its own request, and their answers are joined", async (t) => {
  const folder = await stateFolder(t);
  const { root } = await project(t);
  const answer = (entry) => {
    if (entry.route !== "/control/hooks") return null;
    if (entry.body.hook === "run-hooks") return { status: 404, body: { error: "Prism has no hook named run-hooks." } };
    return { status: 200, body: { stdout: line(context(`${entry.body.hook} ${entry.body.hello.context.arguments.length}`)), stderr: "", exitCode: 0 } };
  };
  const fake = await fakeServer(t, folder, { answer });
  const output = await runHook("run-hooks", { input: startInput(root), env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }), cwd: root, args: ["offer-prism", "keep-orchestrator-role"] });
  assert.deepEqual([output.code, output.stderr], [0, ""]);
  assert.deepEqual(fake.posted("/control/hooks").map((entry) => entry.body.hook).sort(), ["keep-orchestrator-role", "offer-prism", "run-hooks"]);
  assert.equal(contextOf(output), "offer-prism 0\n\nkeep-orchestrator-role 0", "each hook ran without arguments, in the group's order");
});
