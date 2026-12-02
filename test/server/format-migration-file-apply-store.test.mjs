import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { CONFORMING, PATHS, REQUIREMENT } from "./fixtures/artifact-formats.mjs";
import { storeRead } from "./fixtures/artifact-formats-store.mjs";
import { AUDIT, AUDIT_SOURCE, auditProposal, readRun, runFor, runStore } from "./fixtures/format-migration-runs.mjs";

// Each file or group of a format migration run of store artifacts is a store commit of its own, made when it applies.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const UNANCHORED = REQUIREMENT.replace('<a id="2"></a>\n', "");
const storeGit = (place, ...args) => execFileSync("git", args, { cwd: place.store, encoding: "utf8" });
const commitsOf = (place, run) => storeGit(place, "log", "--format=%H%x1f%s").split("\n").filter(Boolean).map((line) => line.split("\u001f")).filter(([, subject]) => subject === `prism: format migration ${run}`).map(([hash]) => hash);
const filesOf = (place, commit) => storeGit(place, "show", "--name-only", "--format=", commit).split("\n").filter(Boolean);

test("clauses 5, 6: each applied group is one store commit holding only its files, made when it applies", { skip: posixOnly }, async (context) => {
  const { place, root, call } = await runStore(context, { ...CONFORMING, [PATHS.requirements]: UNANCHORED, [AUDIT]: AUDIT_SOURCE }, { gitStore: true });
  const run = await runFor(call, PATHS.requirements);
  assert.equal(await runFor(call, AUDIT), run, "both store requirement files are one set");
  assert.equal((await call("propose_migration", { run, type: "requirements", source: PATHS.requirements, target: PATHS.requirements, content: REQUIREMENT, summary: "Adds the anchor of section 2.", leftovers: [] })).refused, false);
  const bare = await call("propose_migration", auditProposal(run));
  const asked = bare.value.points.map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  const proposed = await call("propose_migration", auditProposal(run, { asked }));
  assert.equal(proposed.refused, false, proposed.text);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "asking");
  assert.equal((await storeRead(call, PATHS.requirements)).content, REQUIREMENT, "the store file without a question applied");
  assert.equal((await storeRead(call, AUDIT)).content, AUDIT_SOURCE);
  const first = commitsOf(place, run);
  assert.equal(first.length, 1, "the applied file is one commit");
  const firstFiles = filesOf(place, first[0]);
  assert.ok(firstFiles.length > 0 && firstFiles.every((file) => file.includes("retries")), `the first commit holds only the applied file's files: ${firstFiles.join(", ")}`);
  const { answerMigrationRun } = await import("../../dist/server/workflow/migration-runs.mjs");
  const at = new Date().toISOString();
  await answerMigrationRun(root, run, Object.fromEntries(proposed.value.migration.points.map((point) => [point.id, { choice: "value", value: "unknown", by: { name: "Ada", email: null, checkout: "here" }, at }])));
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "applied");
  const both = commitsOf(place, run);
  assert.equal(both.length, 2, "the answered file is a second commit of its own");
  const secondFiles = filesOf(place, both.find((hash) => hash !== first[0]));
  assert.ok(secondFiles.length > 0 && secondFiles.every((file) => file.includes("audit")), `the second commit holds only the answered file's files: ${secondFiles.join(", ")}`);
});
