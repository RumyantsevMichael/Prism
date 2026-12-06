import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, readRun, runFor, runStore } from "./fixtures/format-migration-runs.mjs";
import { AUTHOR, actionOf, apply, get, listing, pageSession, startActionReview } from "./fixtures/review-actions.mjs";
import { version } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/document-changes.md §11; contract clause 20 of docs/plans/document-change-view/slice.md.
// A person's note on a block of a proposed file is a note of the migrated artifact: it is stored on the proposed version with that block's text,
// and once the migration applies the artifact keeps it, at the block that best matches, marked as written on changed text when the answer changed that block.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-proposed-notes-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const skip = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const CONTENT = auditContent();
const PATTERN_LINE = CONTENT.split("\n").findIndex((line) => line === "Pattern: unknown") + 1;

test("clause 20: a note on a proposed file's block is stored on the proposed version and stays on the migrated artifact once it applies", { skip, timeout: 180000 }, async (context) => {
  const { root, call, hosts } = await runStore(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE });
  // The checkout names a Git user, as a person's checkout does, because a note records who wrote it.
  execFileSync("git", ["config", "user.name", AUTHOR.name], { cwd: root, stdio: "pipe" });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const run = await runFor(call, AUDIT);
  const bare = await call("propose_migration", auditProposal(run));
  const asked = bare.value.points.map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  const proposed = await call("propose_migration", auditProposal(run, { asked }));
  assert.equal(proposed.refused, false, proposed.text);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "asking");

  const { review, base, opened } = await startActionReview(context, root);
  const headers = await pageSession(review, opened);
  const read = (await get(base, `api/artifact?path=${encodeURIComponent(AUDIT)}`)).json;
  assert.equal(read.artifact?.proposed?.version, version(CONTENT), "the page reads the proposed file");
  const block = read.artifact.blocks.find((item) => item.text.includes("Pattern: unknown"));
  assert.ok(block, "the answer lists the proposed file's blocks");
  const target = `artifact:${read.artifact.scope.label}:${AUDIT}`;
  const listed = await listing(base, target, headers);
  const write = actionOf(listed, "note.write");
  assert.equal(write?.revision, version(CONTENT), "a note on the proposed file is written against the proposed version");
  const written = await apply(base, { action: "note.write", target, input: { block: String(block.index), words: "", text: "Which pattern fits the audit log?", mentions: "[]" }, revision: write.revision }, headers);
  assert.equal(written.status, 200, written.text);

  const { answerMigrationRun } = await import("../../dist/server/workflow/migration-runs.mjs");
  const at = new Date().toISOString();
  const by = { name: "Ada Reviewer", email: null, checkout: "api" };
  const points = proposed.value.migration.points;
  await answerMigrationRun(root, run, Object.fromEntries(points.map((point) => [point.id, { choice: "value", value: point.line === PATTERN_LINE ? "Ubiquitous" : "unknown", by, at }])));
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "applied");

  const migrated = await call("get_artifact", { path: AUDIT });
  assert.equal(migrated.refused, false, migrated.text);
  assert.ok(migrated.value.content.includes("Pattern: Ubiquitous"), "the answer changed the block the note is on");
  const note = (migrated.value.notes ?? []).find((item) => item.text === "Which pattern fits the audit log?");
  assert.ok(note, "the migrated artifact keeps the note written on its proposed file");
  assert.equal(note.version, version(CONTENT), "the note keeps the version it was written on");
  assert.equal(note.block?.text, "Pattern: unknown", "the note keeps the block text it was written on");
  assert.equal(note.placement?.status ?? note.status, "changed", "the note shows at the matching block, marked as written on text that changed since");
});
