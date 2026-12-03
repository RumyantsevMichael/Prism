import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, readFile, readlink, readdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { DIST, POSIX, RELEASE, control, fakeServer, hello, hostEnv, project, readDiscovery, startApp, stateFolder } from "./fixtures/personal-server.mjs";
import { gone, pluginCopy, startAppFrom } from "./fixtures/plugin-release.mjs";
import { pause, settled } from "./fixtures/wait.mjs";
import { defer } from "./fixtures/teardown.mjs";
import { createReviewAppClient } from "../../dist/server/review/review-app-client.mjs";

// A stopping personal server leaves nothing it started running: no process of a hook or a session's context, no Git command of a store
// sync, and no second server that lost the start to it. Windows refuses to remove a folder that a running process works in or holds open,
// so anything left running would keep the person from deleting their project or Prism's folder, and keeps a test from cleaning up.

const alive = (pid) => {
  try { process.kill(pid, 0); } catch (error) { return error.code !== "ESRCH"; }
  // A killed process that no parent has reaped yet is a zombie, which no longer runs or holds a file.
  try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.[0] !== "Z"; } catch { return true; }
};
const reap = (context, pid) => defer(context, () => { if (alive(pid)) process.kill(pid, "SIGKILL"); });
const writeServerSettings = (folder, server) => writeFile(path.join(folder.directory, "personal-settings.json"), `${JSON.stringify({ schemaVersion: 1, settings: {}, server })}\n`, { mode: 0o600 });
const open = async (discovery, context) => {
  const answer = await control(discovery, "/control/sessions", { method: "POST", body: hello(context) });
  assert.equal(answer.status, 200, answer.raw);
  return answer.body.session;
};
const message = (discovery, session, value) => control(discovery, `/control/sessions/${session}/messages`, { method: "POST", body: { message: value } });
const toolCall = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

// A hook that starts a process of its own, writes that process's id to PRISM_TEST_CHILD, and holds until the stop ends it.
const SPAWNING_HOOK = `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(process.env.PRISM_TEST_CHILD, String(child.pid));
await new Promise((resolve) => setTimeout(resolve, 120000));
`;

test("a hook that the stop ends takes every process it started with it", async (context) => {
  const folder = await stateFolder(context);
  const copy = await pluginCopy(context, RELEASE, { hooks: { "spawn-for-test": SPAWNING_HOOK } });
  const discovery = await startAppFrom(copy, folder);
  await writeServerSettings(folder, { drainSeconds: 5 });
  const marker = path.join(folder.parent, "hook-child");
  const running = control(discovery, "/control/hooks", { method: "POST", timeoutMs: 120000, body: { hello: hello({ environment: { PRISM_TEST_CHILD: marker } }), hook: "spawn-for-test", input: "{}" } }).catch(() => "broken");
  const child = Number(await settled(() => readFile(marker, "utf8").catch(() => null), (value) => Number(value) > 0));
  assert.ok(child > 0, "the hook started its process");
  reap(context, child);
  assert.equal((await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: false } })).status, 200);
  assert.equal(await running, "broken", "the stop ended the hook after the drain time");
  await gone(discovery.pid);
  assert.equal(alive(child), false, "the process the hook started ended with the hook, before the server exited");
});

test("a session's context does not work in the session's folder, so the person can delete or move it", { skip: existsSync("/proc/self/cwd") ? false : "reads working folders from /proc" }, async (context) => {
  const { root } = await project(context);
  const folder = await stateFolder(context);
  const discovery = await startApp(folder);
  const session = await open(discovery, { cwd: root, projectDir: root, environment: { CLAUDE_PROJECT_DIR: root } });
  const listed = await message(discovery, session, toolCall(1, "list_reviewable_artifacts", { projectRoot: root }));
  assert.equal(listed.status, 200, listed.raw);
  const contexts = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const command = await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "");
    const environment = await readFile(`/proc/${name}/environ`, "utf8").catch(() => "");
    if (command.includes(path.join("server", "mcp.mjs")) && environment.split("\0").includes(`PRISM_REVIEW_APP_DIR=${folder.directory}`)) contexts.push(await readlink(`/proc/${name}/cwd`).catch(() => null));
  }
  assert.equal(contexts.length, 1, "the session's context runs");
  assert.ok(contexts[0] !== null && contexts[0] !== root && !contexts[0].startsWith(`${root}${path.sep}`), `the context works in ${contexts[0]}, not in ${root}`);
});

// Starts a server whose session context runs a store sync with a push that holds for three seconds, and answers once that push runs.
async function pushing(context) {
  const { root } = await project(context, { store: true });
  const folder = await stateFolder(context);
  // A Git stand-in that, once the test creates its flag, writes a push's process id and holds the push for three seconds before it runs the real Git as that process.
  const bin = path.join(folder.parent, "slow-git");
  await mkdir(bin);
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const marker = path.join(folder.parent, "push-pid");
  const flag = path.join(folder.parent, "slow-push");
  await writeFile(path.join(bin, "git"), `#!/bin/sh\nif [ -e ${JSON.stringify(flag)} ]; then for arg in "$@"; do if [ "$arg" = push ]; then echo $$ > ${JSON.stringify(marker)}; sleep 3; fi; done; fi\nexec ${JSON.stringify(real)} "$@"\n`);
  await chmod(path.join(bin, "git"), 0o755);
  const discovery = await startApp(folder, { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  const session = await open(discovery, { cwd: root, projectDir: root, environment: { CLAUDE_PROJECT_DIR: root } });
  // The first write syncs the store before its call answers; the second syncs it in the background once its debounce passes.
  const first = await message(discovery, session, toolCall(1, "update_artifact", { operations: [{ op: "write", path: "docs/plans/notes.md", content: "# Notes\n", expectedVersion: null }] }));
  assert.equal(first.body.message.result?.isError ?? false, false, first.raw);
  await writeFile(flag, "");
  const second = await message(discovery, session, toolCall(2, "update_artifact", { operations: [{ op: "write", path: "docs/plans/later.md", content: "# Later\n", expectedVersion: null }] }));
  assert.equal(second.body.message.result?.isError ?? false, false, second.raw);
  const push = Number(await settled(() => readFile(marker, "utf8").catch(() => null), (value) => Number(value) > 0));
  assert.ok(push > 0, "the context's store sync started its push");
  reap(context, push);
  return { discovery, session, push };
}

test("a context's store sync in progress ends before the server exits", { skip: POSIX ? false : "the slow Git stand-in is a POSIX script" }, async (context) => {
  const { discovery, push } = await pushing(context);
  assert.equal((await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: false } })).status, 200);
  await gone(discovery.pid);
  assert.equal(alive(push), false, "the push ended before the context and the server exited");
});

test("a context that an ended session is still stopping ends before the server exits", { skip: POSIX ? false : "the slow Git stand-in is a POSIX script" }, async (context) => {
  const { discovery, session, push } = await pushing(context);
  // The relay of an ending host session asks to end it and exits without waiting, so the server's stop begins while that context still stops.
  const ended = control(discovery, `/control/sessions/${session}`, { method: "DELETE" }).catch(() => null);
  await settled(async () => (await control(discovery, "/control/sessions")).body.sessions.length, 0);
  assert.equal((await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: false } })).status, 200);
  await gone(discovery.pid);
  assert.equal(alive(push), false, "the push ended before the context and the server exited");
  await ended;
});

test("a start that lost to a running server never takes the lock that server's stop releases", async (context) => {
  const folder = await stateFolder(context);
  await mkdir(folder.directory, { recursive: true, mode: 0o700 });
  // Two starts at once, as a relay and prism restart-server make: one serves, and the other must leave rather than wait for the lock.
  const starts = [0, 1].map(() => {
    const child = spawn(process.execPath, [path.join(DIST, "server", "review-app.mjs")], { cwd: folder.parent, env: hostEnv(folder), stdio: "ignore", detached: true });
    child.unref();
    reap(context, child.pid);
    return child.pid;
  });
  const discovery = await settled(() => readDiscovery(folder.directory), (value) => starts.includes(value?.pid));
  assert.ok(starts.includes(discovery?.pid), "one start serves");
  // The other start leaves once it finds the lock held. It is waited for before the stop, since a start that a loaded runner has not yet
  // brought to the lock is a later start, which rightly takes the lock that the stop releases.
  await gone(starts.find((pid) => pid !== discovery.pid));
  assert.equal((await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: false } })).status, 200);
  await gone(discovery.pid);
  await pause(1500, "a start that lost would take the released lock within its one-second wait, so nothing must start in that time");
  assert.equal(await readDiscovery(folder.directory), null, "no server took over after the stop");
});

test("a registration in flight is released after it lands, so a closed client leaves its project not live", async (context) => {
  const folder = await stateFolder(context);
  const events = [];
  const fake = await fakeServer(context, folder, {
    answer: async (request) => {
      if (request.method === "DELETE") events.push("released");
      if (request.method !== "PUT") return null;
      await pause(500, "the registration lands after the client closes");
      events.push("registered");
      return null;
    }
  });
  const client = createReviewAppClient({ directory: folder.directory, launch: () => null });
  const registered = client.register(path.join(folder.parent, "project")).catch(() => null);
  await settled(() => fake.requests.some((request) => request.method === "PUT"), true);
  await client.close();
  await registered;
  assert.deepEqual(events, ["registered", "released"], "the lease was released once its registration had landed");
});
