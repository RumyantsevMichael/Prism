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

// A note that a person writes on the page of a file that a format migration run proposes and the store does not hold yet
// takes replies, edits, and state changes from the review app and from an agent while the run asks, and stays with the file once the migration creates it.
// A note on such a file whose run fails never shows on a different artifact that is later created at its path.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-proposed-threads-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const skip = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const NEW = "docs/requirements/audit-log.md";
const CONTENT = auditContent();
const PATTERN_LINE = CONTENT.split("\n").findIndex((line) => line === "Pattern: unknown") + 1;
const NOTE = "Which pattern fits the audit log?";

// A store workspace whose audit file breaks its format, with a run asking about a migration that writes it to NEW, which the store does not hold,
// and the review app with a write session, where the person has written NOTE on the proposed file's pattern block.
async function noted(context) {
  const { root, call, hosts } = await runStore(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE });
  execFileSync("git", ["config", "user.name", AUTHOR.name], { cwd: root, stdio: "pipe" });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const run = await runFor(call, AUDIT);
  const bare = await call("propose_migration", auditProposal(run, { target: NEW }));
  const asked = bare.value.points.filter((point) => point.kind !== "remove-source").map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  const removal = bare.value.points.filter((point) => point.kind === "remove-source").map((point) => ({ point, recommendation: "Keep it." }));
  const proposed = await call("propose_migration", auditProposal(run, { target: NEW, asked: [...asked, ...removal] }));
  assert.equal(proposed.refused, false, proposed.text);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "asking");
  assert.equal((await call("get_artifact", { path: NEW })).value?.code, "artifact_not_found", "the store does not hold the target yet");

  const { review, base, opened } = await startActionReview(context, root);
  const headers = await pageSession(review, opened);
  const read = (await get(base, `api/artifact?path=${encodeURIComponent(NEW)}`)).json;
  assert.equal(read.artifact?.proposed?.version, version(CONTENT), "the page reads the proposed file");
  const block = read.artifact.blocks.find((item) => item.text.includes("Pattern: unknown"));
  const target = `artifact:${read.artifact.scope.label}:${NEW}`;
  const write = actionOf(await listing(base, target, headers), "note.write");
  const written = await apply(base, { action: "note.write", target, input: { block: String(block.index), words: "", text: NOTE, mentions: "[]" }, revision: write.revision }, headers);
  assert.equal(written.status, 200, written.text);
  const answer = (await get(base, `api/artifact?path=${encodeURIComponent(NEW)}`)).json.artifact;
  const note = answer.notes.find((item) => item.text === NOTE);
  assert.ok(note, "the page lists the note");
  return { root, call, run, proposed, base, headers, scope: answer.scope, note };
}

// The review app's target of a note on NEW, whose workspace location below the scope's folder drops the docs/ folder.
const noteTarget = (scope, id) => `note:${scope.label}:${NEW.replace(/^docs\//, "")}#${id}`;

// Applies one note action to the note from the review app, against the revision its listing gives, and returns the action's listing entry.
async function act(base, headers, target, id, input = {}) {
  const listed = await listing(base, target, headers);
  assert.equal(listed.status, 200, listed.text);
  const action = actionOf(listed, id);
  assert.ok(action, `the page lists ${id} for the note`);
  const applied = await apply(base, { action: id, target, input, revision: action.revision }, headers);
  assert.equal(applied.status, 200, `${id}: ${applied.text}`);
  return action;
}

const notesOf = async (base) => (await get(base, `api/artifact?path=${encodeURIComponent(NEW)}`)).json.artifact.notes;

// Answers every point of the run's proposal, the pattern with Ubiquitous, and finishes the run, which applies it.
async function applyRun(root, call, run, proposed) {
  const { answerMigrationRun } = await import("../../dist/server/workflow/migration-runs.mjs");
  const at = new Date().toISOString();
  const by = { name: AUTHOR.name, email: null, checkout: "api" };
  const points = proposed.value.migration.points;
  await answerMigrationRun(root, run, Object.fromEntries(points.map((point) => [point.id, point.kind === "remove-source" ? { choice: "keep", value: null, by, at } : { choice: "value", value: point.line === PATTERN_LINE ? "Ubiquitous" : "unknown", by, at }])));
  const finished = await call("finish_migration_run", { run });
  assert.equal(finished.refused, false, finished.text);
  const record = await readRun(call, run);
  assert.equal(record.status, "applied", JSON.stringify(record.failure ?? record.set));
}

test("a note on a proposed file that does not exist yet takes a reply, an edit, an address, and a reopen from the review app, and a reply from an agent, and keeps them once the migration creates the file", { skip, timeout: 180000 }, async (context) => {
  const { root, call, run, proposed, base, headers, scope, note } = await noted(context);
  const target = noteTarget(scope, note.id);
  await act(base, headers, target, "note.reply", { text: "Ubiquitous, it always applies.", mentions: "[]" });
  await act(base, headers, target, "note.edit", { reply: "", text: `${NOTE} Or event-driven?`, mentions: "[]" });
  await act(base, headers, target, "note.address");
  assert.equal((await notesOf(base)).find((item) => item.id === note.id).state, "addressed", "the note is addressed before the migration applies");
  await act(base, headers, target, "note.reopen");
  const agent = await call("update_notes", { path: NEW, operations: [{ op: "reply", note: note.id, text: "I will write Ubiquitous." }] });
  assert.equal(agent.refused, false, `an agent replies to the note on the proposed file: ${agent.text}`);
  await act(base, headers, target, "note.address");
  const before = (await notesOf(base)).find((item) => item.id === note.id);
  assert.deepEqual(before.replies.map((reply) => reply.text), ["Ubiquitous, it always applies.", "I will write Ubiquitous."]);
  assert.equal(before.text, `${NOTE} Or event-driven?`);
  assert.equal(before.state, "addressed");

  await applyRun(root, call, run, proposed);
  const migrated = await call("get_artifact", { path: NEW });
  assert.equal(migrated.refused, false, migrated.text);
  const kept = (migrated.value.notes ?? []).find((item) => item.id === note.id);
  assert.ok(kept, "the created file keeps the note written on its proposed file");
  assert.equal(kept.version, version(CONTENT));
  assert.equal(kept.state, "addressed");
  assert.equal(kept.replies.length, 2, "the note keeps its thread");
});

test("a note on a proposed file whose run fails shows again on a rerun's proposal of that file and stays with the file the rerun creates", { skip, timeout: 180000 }, async (context) => {
  const { root, call, run, base, note } = await noted(context);
  assert.equal((await call("fail_migration_run", { run, reason: "The audit file mixes two decisions." })).refused, false);
  assert.equal((await readRun(call, run)).status, "failed");

  // A rerun proposes the same file again, so its page shows the person's note again, and the file it creates keeps it.
  const { rerunMigration } = await import("../../dist/server/workflow/migration-runs.mjs");
  const rerun = (await rerunMigration(root, run, { name: AUTHOR.name, email: AUTHOR.email })).run.id;
  const bare = await call("propose_migration", auditProposal(rerun, { target: NEW }));
  const asked = bare.value.points.filter((point) => point.kind !== "remove-source").map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  const removal = bare.value.points.filter((point) => point.kind === "remove-source").map((point) => ({ point, recommendation: "Keep it." }));
  const proposed = await call("propose_migration", auditProposal(rerun, { target: NEW, asked: [...asked, ...removal] }));
  assert.equal(proposed.refused, false, proposed.text);
  assert.equal((await call("finish_migration_run", { run: rerun })).refused, false);
  assert.ok((await notesOf(base)).some((item) => item.id === note.id), "the rerun's proposed file shows the note");
  await applyRun(root, call, rerun, proposed);
  assert.ok(((await call("get_artifact", { path: NEW })).value.notes ?? []).some((item) => item.id === note.id), "the file the rerun creates keeps the note");
});

test("a note on a proposed file whose run fails is not a note of an unrelated artifact that a write later creates at that path", { skip, timeout: 180000 }, async (context) => {
  const { call, run } = await noted(context);
  assert.equal((await call("fail_migration_run", { run, reason: "The audit file mixes two decisions." })).refused, false);
  assert.equal((await readRun(call, run)).status, "failed");
  const created = await call("update_artifact", { operations: [{ op: "write", path: NEW, content: auditContent({ problem: "Nobody can tell who changed a setting." }), expectedVersion: null }] });
  assert.equal(created.refused, false, created.text);
  const read = await call("get_artifact", { path: NEW });
  assert.equal(read.refused, false, read.text);
  assert.deepEqual(read.value.notes ?? [], [], "the new artifact shows none of the failed proposal's notes");
  assert.equal(read.value.totalNotes ?? 0, 0);
});
