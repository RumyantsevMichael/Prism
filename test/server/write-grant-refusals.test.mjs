import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { createWriteSessions, createWriteTabOpener } = await import("../../dist/server/review/write-sessions.mjs");
const { log, LOG_FILE } = await import("../../dist/server/log.mjs");

// The fields of each log record of one event.
async function events(directory, name) {
  await log.flush();
  const text = await readFile(path.join(directory, LOG_FILE), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter(({ event }) => event === name).map(({ at, level, process, pid, event, thread, ...fields }) => fields);
}

// The refusals that the log holds, as their reason and age.
async function refusals(directory) {
  await log.flush();
  const text = await readFile(path.join(directory, LOG_FILE), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter(({ event }) => event === "write_grant_refused").map(({ reason, ageMs }) => ({ reason, ageMs }));
}

test("a refused grant is logged with why: used, expired, unknown, or malformed", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prism-grant-refusals-"));
  log.configure({ name: "test", directory, level: 20 });
  context.after(async () => {
    log.configure({ name: "test", directory: null });
    await rm(directory, { recursive: true, force: true });
  });
  let clock = 1_000_000;
  const sessions = await createWriteSessions({ now: () => clock });

  const used = sessions.issueGrant();
  clock += 5_000;
  assert.ok(await sessions.exchange(used), "the first exchange takes the grant");
  clock += 1_000;
  assert.equal(await sessions.exchange(used), null, "a second exchange is refused");

  const late = sessions.issueGrant();
  clock += 121_000;
  assert.equal(await sessions.exchange(late), null, "a grant past two minutes is refused");

  assert.equal(await sessions.exchange("B".repeat(43)), null, "a grant this app never issued is refused");
  assert.equal(await sessions.exchange("not a grant"), null);

  assert.deepEqual(await refusals(directory), [
    { reason: "used", ageMs: 6_000 },
    { reason: "expired", ageMs: 121_000 },
    { reason: "unknown", ageMs: undefined },
    { reason: "malformed", ageMs: undefined }
  ]);
});

test("a taken grant is logged with its age, so the log tells a tab that took its link from one that never sent it", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prism-grant-taken-"));
  log.configure({ name: "test", directory, level: 20 });
  context.after(async () => {
    log.configure({ name: "test", directory: null });
    await rm(directory, { recursive: true, force: true });
  });
  let clock = 1_000_000;
  const sessions = await createWriteSessions({ now: () => clock });
  const grant = sessions.issueGrant();
  clock += 7_000;
  assert.ok(await sessions.exchange(grant));
  assert.deepEqual(await events(directory, "write_grant_taken"), [{ ageMs: 7_000 }]);
});

test("a read-only tab's ask opens one new tab with a fresh grant that only the browser receives, at most once per gap", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prism-write-tab-"));
  log.configure({ name: "test", directory, level: 20 });
  context.after(async () => {
    log.configure({ name: "test", directory: null });
    await rm(directory, { recursive: true, force: true });
  });
  let clock = 1_000_000;
  const sessions = await createWriteSessions({ now: () => clock });
  const opened = [];
  let works = true;
  const open = createWriteTabOpener({ writeSessions: sessions, openBrowser: async (url) => { opened.push(url); return works; }, gapMs: 5_000, now: () => clock });

  const answer = await open("http://127.0.0.1:1/session/x/w/y/review?artifact=roadmap", "link");
  assert.deepEqual(answer, { opened: true }, "the answer carries no grant");
  assert.equal(opened.length, 1);
  const url = new URL(opened[0]);
  assert.equal(`${url.origin}${url.pathname}${url.search}`, "http://127.0.0.1:1/session/x/w/y/review?artifact=roadmap");
  const grant = new URLSearchParams(url.hash.slice(1)).get("write");
  assert.ok(await sessions.exchange(grant), "the opened tab's grant gives a write session");

  clock += 1_000;
  assert.deepEqual(await open("http://127.0.0.1:1/", "link"), { opened: false, tooSoon: true });
  assert.equal(opened.length, 1, "a second ask within the gap opens nothing");

  clock += 5_000;
  works = false;
  assert.deepEqual(await open("http://127.0.0.1:1/", "grant"), { opened: false });
  assert.deepEqual(await events(directory, "write_tab_opened"), [{ reason: "link", opened: true }, { reason: "grant", opened: false }]);
});
