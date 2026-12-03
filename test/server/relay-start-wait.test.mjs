import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { DIST, fakeServer, stateFolder } from "./fixtures/personal-server.mjs";
import { defer } from "./fixtures/teardown.mjs";

// How a relay waits for a personal server start that is under way, which on a busy Windows machine can outlast the relay's own deadline,
// and how relays on Windows share one start through a claim that holds for as long as that start may take.

const { START_CLAIM_MS, claimLaunch, noteLaunched, reach, releaseLaunch } = await import(pathToFileURL(path.join(DIST, "server", "relay-connection.mjs")).href);

// A start as launchReviewApp answers it: a process that has a pid and emits exit when it ends.
function startedProcess(pid = 4242) {
  const child = new EventEmitter();
  child.pid = pid;
  return child;
}

test("a relay waits past its deadline for the start it made and reaches the server once that start answers", async (context) => {
  const folder = await stateFolder(context);
  const started = Date.now();
  let starts = 0;
  const waited = { starting: false };
  const reached = await reach(folder.directory, () => started + 300, {
    startingUntil: () => started + 60000,
    waited,
    start: () => {
      starts += 1;
      const child = startedProcess();
      setTimeout(() => void fakeServer(context, folder), 1500);
      return child;
    }
  });
  assert.ok(reached?.discovery, "the relay reached the server that its start brought up");
  assert.ok(Date.now() - started >= 1500, "the relay waited past its own deadline");
  assert.equal(starts, 1, "the relay made one start and waited for it");
});

test("a start that ends without answering gives a relay no longer wait than its deadline", async (context) => {
  const folder = await stateFolder(context);
  const started = Date.now();
  let starts = 0;
  const waited = { starting: true };
  const reached = await reach(folder.directory, () => started + 500, {
    startingUntil: () => started + 60000,
    waited,
    start: () => {
      starts += 1;
      const child = startedProcess();
      setImmediate(() => child.emit("exit", 1, null));
      return child;
    }
  });
  assert.equal(reached, null);
  assert.equal(waited.starting, false, "no start was under way when the wait ended");
  assert.equal(starts, 2, "a start that ended at once is tried once more, then the relay stops starting");
  assert.ok(Date.now() - started < 30000, "the relay gave up at its own deadline, not the later one of a start under way");
});

async function claimFile(context) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prism-claim-"));
  defer(context, () => rm(directory, { recursive: true, force: true }));
  return path.join(directory, "start.claim");
}

const windows = (file, extra = {}) => ({ platform: "win32", file, ...extra });
const OTHER_RELAY = 2_000_001;
const OTHER_SERVER = 2_000_002;

test("on Windows, another relay's claimed start holds while that relay or the server it started runs, for at most the claim's time", async (context) => {
  const file = await claimFile(context);
  await writeFile(file, String(OTHER_RELAY));
  const now = (await stat(file)).mtimeMs;
  const alive = (running) => (pid) => running.includes(pid);
  assert.equal(claimLaunch("folder", windows(file, { now, alive: alive([OTHER_RELAY]) })), false, "a relay whose start is under way holds its claim");
  assert.equal(claimLaunch("folder", windows(file, { now, alive: alive([]) })), true, "a relay that is gone and named no server holds nothing");
  await writeFile(file, `${OTHER_RELAY} ${OTHER_SERVER}`);
  const named = (await stat(file)).mtimeMs;
  assert.equal(claimLaunch("folder", windows(file, { now: named + 10000, alive: alive([OTHER_SERVER]) })), false, "the server a gone relay started still holds the claim, as after a hook ran apart and exited");
  assert.equal(claimLaunch("folder", windows(file, { now: named + START_CLAIM_MS, alive: alive([OTHER_RELAY, OTHER_SERVER]) })), true, "a claim holds no longer than a start may take");
  assert.equal(await readFile(file, "utf8"), String(process.pid), "the relay that takes a claim over names itself");
});

test("on Windows, a relay names the server it started in its own claim and ends only its own claim", async (context) => {
  const file = await claimFile(context);
  assert.equal(claimLaunch("folder", windows(file)), true);
  noteLaunched("folder", OTHER_SERVER, windows(file));
  assert.equal(await readFile(file, "utf8"), `${process.pid} ${OTHER_SERVER}`);
  await writeFile(file, String(OTHER_RELAY));
  noteLaunched("folder", OTHER_SERVER, windows(file));
  releaseLaunch("folder", windows(file));
  assert.equal(await readFile(file, "utf8"), String(OTHER_RELAY), "another relay's claim is left as it is");
  await writeFile(file, String(process.pid));
  releaseLaunch("folder", windows(file));
  await assert.rejects(stat(file), { code: "ENOENT" });
});

test("outside Windows every relay may start the server, and no claim is written", async (context) => {
  const file = await claimFile(context);
  assert.equal(claimLaunch("folder", { platform: "linux", file }), true);
  await assert.rejects(stat(file), { code: "ENOENT" });
});
