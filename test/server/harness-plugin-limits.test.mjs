import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import "./fixtures/no-host-path.mjs";
import { startApp, stateFolder } from "./fixtures/personal-server.mjs";
import { POSIX, RELEASE, harnessMachine, pageRequest, writeHeaders, writeSession } from "./fixtures/harness-tools.mjs";
import { defer } from "./fixtures/teardown.mjs";
import { settled } from "./fixtures/wait.mjs";

// A harness program that leaves a descendant holding its output open, as a launcher that starts the real program does, never holds a
// listing or a change past its time limit, and the descendant ends with the program's process group.

const skip = POSIX ? false : "the stub harness is a POSIX script and the process groups are POSIX ones";
const plugins = () => import("../../dist/server/review/harness-plugins.mjs");
const confirmation = () => import("../../dist/server/session/launch-confirmation.mjs");

// STUB_MODE hang: every command starts a descendant with inherited output and never ends; hang-steps: only a change step hangs;
// linger: every command answers, leaves the descendant behind, and ends with exit code 0. Each descendant's pid goes to STUB_PIDS.
const STUB = `#!${process.execPath}
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const argv = process.argv.slice(2);
const mode = process.env.STUB_MODE;
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 100000)"], { stdio: ["ignore", "inherit", "inherit"] });
fs.appendFileSync(process.env.STUB_PIDS, child.pid + "\\n");
const listing = argv[1] === "list";
if (mode === "hang" || (mode === "hang-steps" && !listing)) setInterval(() => {}, 100000);
else { process.stdout.write(listing ? "[]\\n" : "{}\\n"); process.exit(0); }
`;

// A zombie that nobody reaps has ended too.
function alive(pid) {
  try { process.kill(pid, 0); } catch (error) { return error.code === "EPERM"; }
  try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.[0] !== "Z"; } catch { return true; }
}

const pidsOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : []);

async function stubMachine(context, mode) {
  const machine = await harnessMachine(context, { harnesses: [] });
  const claude = path.join(machine.parent, "bin", "claude");
  await writeFile(claude, STUB);
  chmodSync(claude, 0o755);
  const pids = path.join(machine.parent, "descendants.txt");
  defer(context, () => { for (const pid of pidsOf(pids)) { try { process.kill(pid, "SIGKILL"); } catch {} } });
  return { machine, pids, env: { ...machine.env, STUB_MODE: mode, STUB_PIDS: pids } };
}

async function assertDescendantsEnded(pids) {
  const started = pidsOf(pids);
  assert.ok(started.length > 0, "the stub started a descendant");
  assert.deepEqual(await settled(() => started.filter(alive), []), [], "every descendant ended with its program's group");
}

test("a listing whose program leaves a descendant holding its output answers unreadable at the 15-second limit", { skip, timeout: 60000 }, async (context) => {
  const { listHarnesses } = await plugins();
  const { machine, pids, env } = await stubMachine(context, "hang");
  const directory = path.join(machine.parent, "state");
  await mkdir(directory, { recursive: true });
  const started = Date.now();
  const [claude] = await listHarnesses({ release: RELEASE, directory, env });
  const elapsed = Date.now() - started;
  assert.deepEqual([claude.state, claude.reason], ["unreadable", "Prism cannot read which Prism plugin Claude Code has: it did not answer within 15 seconds."]);
  assert.ok(elapsed >= 15000 && elapsed < 20000, `the listing answered after ${elapsed} ms`);
  await assertDescendantsEnded(pids);
});

test("a change step whose program leaves a descendant holding its output fails at its limit, and no later step runs", { skip, timeout: 60000 }, async (context) => {
  const { alignHarnesses, catalogFolder, listHarnesses } = await plugins();
  const { machine, pids, env } = await stubMachine(context, "hang-steps");
  const directory = path.join(machine.parent, "state");
  await mkdir(directory, { recursive: true });
  const [claude] = await listHarnesses({ release: RELEASE, directory, env });
  assert.equal(claude.state, "not-installed");
  const started = Date.now();
  const [outcome] = await alignHarnesses({ entries: [claude], release: RELEASE, directory, env, stepMs: 1500 });
  const elapsed = Date.now() - started;
  assert.deepEqual(outcome, { id: "claude-code", failure: `claude plugin marketplace add ${catalogFolder(directory, "claude-code")} --json failed: it did not end within 5 minutes` });
  assert.ok(elapsed >= 1500 && elapsed < 6000, `the step ended after ${elapsed} ms`);
  assert.equal(pidsOf(pids).length, 2, "the listing and the first step ran, and no later step");
  await assertDescendantsEnded(pids);
});

test("a change whose programs end but leave a descendant holding their output answers, and the next change is not refused", { skip, timeout: 90000 }, async (context) => {
  const { pids, env } = await stubMachine(context, "linger");
  const folder = await stateFolder(context);
  const discovery = await startApp(folder, env);
  const headers = await writeHeaders(discovery, await writeSession(discovery));
  const align = () => pageRequest(discovery, "api/harnesses/align", { method: "POST", headers, body: { harnesses: ["claude-code"], release: RELEASE } });
  const listed = await pageRequest(discovery, "api/harnesses", { headers });
  assert.equal(listed.body.harnesses[0].state, "not-installed", listed.raw);
  const started = Date.now();
  const first = await align();
  assert.equal(first.status, 200, first.raw);
  assert.ok(Date.now() - started < 30000, "the change answered long before its descendants would have ended");
  // The stub never records an install, so the harness still offers its change, and a change that ended no longer holds the slot.
  const second = await align();
  assert.equal(second.status, 200, second.raw);
  await assertDescendantsEnded(pids);
});

test("on Windows nothing is killed by the program's process id after it exited, while POSIX ends its group", { skip, timeout: 60000 }, async (context) => {
  const { run } = await plugins();
  const { machine, pids, env } = await stubMachine(context, "linger");
  const claude = path.join(machine.parent, "bin", "claude");
  for (const platform of ["win32", "linux"]) {
    const kills = [];
    const started = Date.now();
    const result = await run(claude, ["plugin", "list", "--json"], { env, cwd: machine.parent, timeoutMs: 15000, platform, kill: (child, signal) => kills.push([child.pid, signal]) });
    assert.deepEqual([result.code, result.timedOut, result.stdout], [0, false, "[]\n"], platform);
    assert.ok(Date.now() - started < 5000, `${platform}: the call ended without waiting on the descendant`);
    assert.equal(kills.length, platform === "win32" ? 0 : 1, `${platform}: ${JSON.stringify(kills)}`);
  }
  // The injected kill ended nothing, so the descendants are ended here.
  for (const pid of pidsOf(pids)) { try { process.kill(pid, "SIGKILL"); } catch {} }
  await assertDescendantsEnded(pids);
});

test("a program that exits just before its deadline while a descendant holds its output is not timed out or killed by the deadline", { skip, timeout: 60000 }, async (context) => {
  const { run } = await plugins();
  const machine = await harnessMachine(context, { harnesses: [] });
  const pids = path.join(machine.parent, "late.txt");
  defer(context, () => { for (const pid of pidsOf(pids)) { try { process.kill(pid, "SIGKILL"); } catch {} } });
  // It leaves a descendant with its output, then ends with exit code 0 700 ms into a 1000 ms limit.
  const late = path.join(machine.parent, "late");
  await writeFile(late, `#!${process.execPath}\nconst child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { stdio: ["ignore", "inherit", "inherit"] });\nrequire("node:fs").appendFileSync(${JSON.stringify(pids)}, child.pid + "\\n");\nsetTimeout(() => process.exit(0), 700);\n`);
  chmodSync(late, 0o755);
  for (const platform of ["win32", "linux"]) {
    const kills = [];
    const result = await run(late, [], { env: machine.env, cwd: machine.parent, timeoutMs: 1000, platform, kill: (child, signal) => kills.push([child.pid, signal]) });
    assert.deepEqual([result.timedOut, result.code], [false, 0], platform);
    assert.equal(kills.length, platform === "win32" ? 0 : 1, `${platform}: ${JSON.stringify(kills)}`);
  }
  for (const pid of pidsOf(pids)) { try { process.kill(pid, "SIGKILL"); } catch {} }
  assert.deepEqual(await settled(() => pidsOf(pids).filter(alive), []), []);
});

test("the harness dialog shows a hidden character escaped and a double quote inside a quoted word unambiguously", async () => {
  const { commandLine, harnessChangeText } = await confirmation();
  assert.equal(commandLine(["claude", "a\" b", "", "plain", "C:\\Program Files\\x\\"]), "claude \"a\\\" b\" \"\" plain \"C:\\Program Files\\x\\\\\"");
  for (const hidden of ["\u061c", "\u200b", "\u2060", "\ufeff", "\u00ad"]) {
    const text = harnessChangeText({ release: "1.2.3", harnesses: [{ id: "claude-code", name: "Claude Code", folder: `/home/me/.cl${hidden}aude`, commands: [["claude", "plugin", "list"]] }] });
    assert.ok(!text.includes(hidden), `U+${hidden.codePointAt(0).toString(16).toUpperCase()} is not shown raw`);
    assert.ok(text.includes(`/home/me/.cl\\u{${hidden.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}}aude`), text);
  }
  const quoted = harnessChangeText({ release: "1.2.3", harnesses: [{ id: "claude-code", name: "Claude Code", folder: "/home/me/a\" b", commands: [["claude", "plugin", "marketplace", "add", "/state/a\" b", "--json"]] }] });
  assert.ok(quoted.includes("Claude Code in /home/me/a\" b: Prism runs claude plugin marketplace add \"/state/a\\\" b\" --json."), quoted);
});
