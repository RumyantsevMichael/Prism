import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, readRun, runFor, runStore, entryFor } from "./fixtures/format-migration-runs.mjs";
import { AUTHOR, actionOf, apply, get, listing, pageSession, startActionReview } from "./fixtures/review-actions.mjs";

// Review probe: a note written on a proposed, not yet created file shows on the proposed page of the run that supersedes its run
// (the person changed the source while the run asked), so it must also stay with the file that run creates.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-proposed-superseded-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const skip = false;
const NEW = "docs/requirements/audit-log.md";
const NOTE = "Which pattern fits the audit log?";

async function proposeAndAsk(call, run, more = {}) {
  const bare = await call("propose_migration", auditProposal(run, { target: NEW, ...more }));
  const asked = bare.value.points.filter((point) => point.kind !== "remove-source").map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  const removal = bare.value.points.filter((point) => point.kind === "remove-source").map((point) => ({ point, recommendation: "Keep it." }));
  const proposed = await call("propose_migration", auditProposal(run, { target: NEW, ...more, asked: [...asked, ...removal] }));
  assert.equal(proposed.refused, false, proposed.text);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  return proposed;
}

test("a note shown on the proposed page of a run that supersedes the run it was written in stays with the file that run creates", { skip, timeout: 180000 }, async (context) => {
  const { root, call, hosts, place } = await runStore(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE });
  execFileSync("git", ["config", "user.name", AUTHOR.name], { cwd: root, stdio: "pipe" });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const run = await runFor(call, AUDIT);
  await proposeAndAsk(call, run);

  const { review, base, opened } = await startActionReview(context, root);
  const headers = await pageSession(review, opened);
  const read = (await get(base, `api/artifact?path=${encodeURIComponent(NEW)}`)).json;
  const block = read.artifact.blocks.find((item) => item.text.includes("Pattern: unknown"));
  const target = `artifact:${read.artifact.scope.label}:${NEW}`;
  const write = actionOf(await listing(base, target, headers), "note.write");
  const written = await apply(base, { action: "note.write", target, input: { block: String(block.index), words: "", text: NOTE, mentions: "[]" }, revision: write.revision }, headers);
  assert.equal(written.status, 200, written.text);

  // The person changes the source while the run asks, so a new run supersedes it and proposes the same file.
  const stored = readdirSync(place.store, { recursive: true }).map((file) => path.join(place.store, file)).filter((file) => path.basename(file) === "audit.md" && file.split(path.sep).join("/").includes("/store/artifacts/"));
  assert.equal(stored.length, 1, stored.join(", "));
  writeFileSync(stored[0], AUDIT_SOURCE.replace("nobody can trace", "nobody can trace or undo"));
  await entryFor(call, AUDIT);
  assert.notEqual((await readRun(call, run)).status, "asking", "the first run is superseded");
  const next = await runFor(call, AUDIT);
  assert.notEqual(next, run);
  const proposed = await proposeAndAsk(call, next, { content: auditContent({ problem: "Administrators change settings that nobody can trace or undo." }) });
  const shown = (await get(base, `api/artifact?path=${encodeURIComponent(NEW)}`)).json.artifact.notes;
  assert.ok(shown.some((item) => item.text === NOTE), "the new run's proposed page shows the note");

  const { answerMigrationRun } = await import("../../dist/server/workflow/migration-runs.mjs");
  const at = new Date().toISOString();
  const by = { name: AUTHOR.name, email: null, checkout: "api" };
  await answerMigrationRun(root, next, Object.fromEntries(proposed.value.migration.points.map((point) => [point.id, point.kind === "remove-source" ? { choice: "keep", value: null, by, at } : { choice: "value", value: "unknown", by, at }])));
  assert.equal((await call("finish_migration_run", { run: next })).refused, false);
  assert.equal((await readRun(call, next)).status, "applied");
  const migrated = await call("get_artifact", { path: NEW });
  assert.ok((migrated.value.notes ?? []).some((item) => item.text === NOTE), "the created file keeps the note that its proposed page showed");
});
