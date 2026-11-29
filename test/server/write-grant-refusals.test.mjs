import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { createWriteSessions } = await import("../../dist/server/review/write-sessions.mjs");
const { log, LOG_FILE } = await import("../../dist/server/log.mjs");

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
