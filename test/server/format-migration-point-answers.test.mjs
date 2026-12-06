import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, LOG_ADR, LOG_ADR_SOURCE, auditContent, auditProposal, listedTools, logAdrContent, readRun, runCheckout, runFor } from "./fixtures/format-migration-runs.mjs";
import { actionOf, apply, authorOf, listing, pageSession, startActionReview } from "./fixtures/review-actions.mjs";

// The person answers each point of a format migration run on its own, accepts Prism's recommendations for a file in one step,
// and changes an answer until its file continues; each file continues, with the files linked to it, once its last point is answered,
// while the run's other files keep asking.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-point-answers-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const RECOMMENDATION = "Leave it unknown until the team decides.";
// An unknown point's recommendation is the value itself, one its field accepts, as the migrate-artifact skill gives it: a pattern for the Pattern field.
const PATTERN = "Event-driven";
const ASKED_AGAIN = "The run asked again after the person answered.";
const PURPOSE = "Administrators change settings that nobody can trace.";
const BILLING = "docs/requirements/billing.md";
const BILLING_SOURCE = AUDIT_SOURCE.replace("# Audit log", "# Billing log");
const billingProposal = (run, extra = {}) => ({ ...auditProposal(run), source: BILLING, target: BILLING, content: auditContent().replace("# Audit log", "# Billing log"), ...extra });
const codeOf = (response) => response.json?.code ?? response.json?.error?.code ?? null;
const reasonOf = (response) => response.json?.reason ?? response.json?.message ?? response.json?.error?.message ?? "";
const migrationOf = (record, file) => record.migrations.find((migration) => migration.source.path === file);
const askedOf = (migration) => migration.points.filter((point) => point.asked);

async function served(context, files = { ...CONFORMING, [AUDIT]: AUDIT_SOURCE, [BILLING]: BILLING_SOURCE }) {
  const { root, call, hosts } = await runCheckout(context, files);
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const { review, base, opened } = await startActionReview(context, root);
  const headers = await pageSession(review, opened);
  const target = (run) => `migration-run:${run}`;
  const actions = async (run) => {
    const listed = await listing(base, target(run), headers);
    assert.equal(listed.status, 200, listed.text);
    return listed;
  };
  const act = async (run, id, input, { revision = undefined } = {}) => {
    const action = actionOf(await actions(run), id);
    assert.ok(action, `the run lists ${id}`);
    return apply(base, { action: id, target: target(run), input, revision: revision ?? action.revision, confirmed: true }, headers);
  };
  return { root, call, hosts, base, headers, actions, act };
}

// Propose a file of the run with every point asked under the recommendation, as the run's session does,
// recommending a pattern for the Pattern field unless pattern names another recommendation for it.
async function proposeAsked(call, proposal, recommendation = RECOMMENDATION, { pattern = PATTERN } = {}) {
  const bare = await call("propose_migration", proposal);
  assert.equal(bare.value?.code, "migration_unsettled", bare.text);
  const asked = bare.value.points.map((point) => ({ point, recommendation: point.kind === "leftover" ? "Problem" : point.kind === "unknown" && point.field === "Pattern" ? pattern : recommendation }));
  const proposed = await call("propose_migration", { ...proposal, asked });
  assert.equal(proposed.refused, false, proposed.text);
  return proposed.value.migration;
}

/** A run that asks about both the audit file and the billing file, each a group of its own. */
async function bothAsking(call, { audit = (run) => auditProposal(run), auditPattern = PATTERN } = {}) {
  const run = await runFor(call, AUDIT);
  assert.equal(await runFor(call, BILLING), run, "both requirement files are one set, so one run holds them");
  const auditMigration = await proposeAsked(call, audit(run), RECOMMENDATION, { pattern: auditPattern });
  const billingMigration = await proposeAsked(call, billingProposal(run));
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const record = await readRun(call, run);
  assert.equal(record.status, "asking");
  return { run, audit: askedOf(auditMigration), billing: askedOf(billingMigration) };
}

const one = (point, value = "unknown") => ({ [point.id]: value });

test("clauses 2, 3, 4: each point is answered on its own, records who answered and when, and leaves the other points open", { skip: posixOnly }, async (context) => {
  const { root, call, actions, act } = await served(context);
  const { run, audit, billing } = await bothAsking(call);
  const action = actionOf(await actions(run), "migration-run.answer");
  assert.deepEqual(action.fields.map((field) => field.name).sort(), [...audit, ...billing].map((point) => point.id).sort(), "one field per asked point");
  assert.ok(action.fields.every((field) => field.required === false), "no point is required, since each is sent on its own");
  const empty = await act(run, "migration-run.answer", {});
  assert.equal(codeOf(empty), "invalid_input", empty.text);
  const sent = await act(run, "migration-run.answer", one(audit[0]));
  assert.equal(sent.status, 200, sent.text);
  const record = await readRun(call, run);
  assert.deepEqual(Object.keys(record.answers), [audit[0].id], "only the sent point has an answer");
  const answer = record.answers[audit[0].id];
  assert.equal(answer.value, "unknown");
  assert.deepEqual(answer.by, authorOf(root));
  assert.equal(typeof answer.at, "string");
  assert.equal(answer.accepted, false);
  assert.equal(record.status, "asking", "the run still asks the other points");
  assert.ok(record.migrations.every((migration) => migration.continuingAt === null), "no file continues before its last point is answered");
  const next = actionOf(await actions(run), "migration-run.answer");
  assert.notEqual(next.revision, action.revision, "a recorded answer changes the action's revision");
  const stale = await act(run, "migration-run.answer", one(audit[1]), { revision: action.revision });
  assert.equal(codeOf(stale), "stale_revision", stale.text);
});

test("clauses 2, 3: a separate source's removal is a point of its own that takes only remove", { skip: posixOnly }, async (context) => {
  const terms = "docs/requirements/terms.md";
  const glossary = CONFORMING["docs/Glossary.md"];
  const { call, actions, act } = await served(context, { ...CONFORMING, [terms]: "# Payment terms\n\nTerms used by the payments team.\n\n| Term | Definition |\n| --- | --- |\n| Backoff | The wait between two attempts. |\n" });
  const run = await runFor(call, terms);
  const leftover = { statement: "Terms used by the payments team.", home: "Dropped: the glossary keeps its own purpose." };
  const proposal = { run, type: "glossary", source: terms, target: "docs/Glossary.md", content: `${glossary}\n<a id="backoff"></a>\n## Backoff\n\nThe wait between two attempts.\n\nSource: migration\n`, summary: "Moves the payments team's one term into the glossary.", leftovers: [leftover], settled: [{ point: { kind: "leftover", statement: leftover.statement }, reason: "The glossary already states its purpose." }] };
  const migration = await proposeAsked(call, proposal, "Remove it, since its term now lives in the glossary.");
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const removal = migration.points.find((point) => point.kind === "remove-source");
  const field = actionOf(await actions(run), "migration-run.answer").fields.find((item) => item.name === removal.id);
  assert.ok(field, "the removal has a field of its own");
  assert.deepEqual(field.options.map((option) => option.value), ["remove"]);
  const kept = await act(run, "migration-run.answer", { [removal.id]: "keep" });
  assert.equal(codeOf(kept), "invalid_input", kept.text);
  assert.equal((await act(run, "migration-run.answer", { [removal.id]: "remove" })).status, 200);
  const record = await readRun(call, run);
  assert.equal(record.answers[removal.id].choice, "remove");
  assert.equal(typeof migrationOf(record, terms).continuingAt, "string", "the removal was the file's last point, so the file continues");
});

test("clauses 1, 5: the last answer of a file starts its continuation, and the run's other file keeps asking", { skip: posixOnly }, async (context) => {
  const { call, act } = await served(context);
  const { run, audit, billing } = await bothAsking(call);
  for (const point of audit) assert.equal((await act(run, "migration-run.answer", one(point))).status, 200);
  const record = await readRun(call, run);
  assert.equal(record.status, "continuing");
  assert.equal(typeof migrationOf(record, AUDIT).continuingAt, "string", "the audit file continues");
  assert.equal(migrationOf(record, BILLING).continuingAt, null, "the billing file still asks");
  assert.deepEqual(Object.keys(record.answers).sort(), audit.map((point) => point.id).sort());
  const billed = await act(run, "migration-run.answer", one(billing[0]));
  assert.equal(billed.status, 200, "a point of a file that still asks is answered while another file continues");
});

test("clause 6: a point answered again before its file continues takes the new answer and keeps the replaced one in the run's history", { skip: posixOnly }, async (context) => {
  const { call, act } = await served(context);
  const { run, audit } = await bothAsking(call);
  assert.equal((await act(run, "migration-run.answer", one(audit[0], "unknown"))).status, 200);
  const first = (await readRun(call, run)).answers[audit[0].id];
  assert.equal((await act(run, "migration-run.answer", one(audit[0], "Retained for a year."))).status, 200);
  const record = await readRun(call, run);
  assert.equal(record.answers[audit[0].id].value, "Retained for a year.");
  assert.equal(record.answerHistory.length, 1);
  const replaced = record.answerHistory[0];
  assert.equal(replaced.point, audit[0].id);
  assert.equal(replaced.value, "unknown");
  assert.equal(replaced.at, first.at);
  assert.deepEqual(replaced.by, first.by);
  assert.equal(typeof replaced.replacedAt, "string");
});

test("clause 7: an answer to a point whose file already continues is refused, keeps the recorded answer, and names who gave it", { skip: posixOnly }, async (context) => {
  const { root, call, act } = await served(context);
  const { run, audit } = await bothAsking(call);
  for (const point of audit) assert.equal((await act(run, "migration-run.answer", one(point))).status, 200);
  const before = await readRun(call, run);
  const late = await act(run, "migration-run.answer", one(audit[0], "Retained for a year."), { revision: "stale" });
  assert.equal(late.status, 409, late.text);
  assert.equal(codeOf(late), "answer_closed", "the closed point is refused before the stale revision");
  assert.ok(reasonOf(late).includes(authorOf(root).name), reasonOf(late));
  const after = await readRun(call, run);
  assert.deepEqual(after.answers, before.answers, "the recorded answer stays");
  assert.deepEqual(after.answerHistory, []);
});

test("clauses 11, 12, 14: accepting Prism's recommendations for a file answers each of its open points in one step and keeps the answered ones", { skip: posixOnly }, async (context) => {
  const { root, call, actions, act } = await served(context);
  const { run, audit, billing } = await bothAsking(call);
  const accept = actionOf(await actions(run), "migration-run.accept");
  assert.ok(accept, "the run lists the accept action");
  assert.equal(accept.label, "Accept Prism's recommendations");
  const field = accept.fields.find((item) => item.name === "migration");
  assert.equal(field?.required, true);
  assert.equal(field.options.length, 2, "one option per file with an open point");
  assert.equal((await act(run, "migration-run.answer", one(audit[0], "Retained for a year."))).status, 200);
  const auditId = migrationOf(await readRun(call, run), AUDIT).id;
  const accepted = await act(run, "migration-run.accept", { migration: auditId });
  assert.equal(accepted.status, 200, accepted.text);
  const record = await readRun(call, run);
  assert.equal(record.answers[audit[0].id].value, "Retained for a year.", "an answered point keeps its answer");
  assert.equal(record.answers[audit[0].id].accepted, false);
  const rest = audit.slice(1).map((point) => record.answers[point.id]);
  assert.ok(audit.slice(1).every((point, index) => rest[index].value === point.asked.recommendation && rest[index].accepted === true), JSON.stringify(rest));
  assert.ok(audit.some((point) => point.field === "Pattern" && record.answers[point.id].value === PATTERN), "the Pattern field takes the pattern Prism recommends");
  assert.equal(new Set(rest.map((answer) => answer.at)).size, 1, "one step records them at one time");
  assert.ok(rest.every((answer) => answer.by.name === authorOf(root).name));
  assert.ok(billing.every((point) => !record.answers[point.id]), "the other file's points stay open");
  assert.equal(typeof migrationOf(record, AUDIT).continuingAt, "string", "the accepted file continues");
  assert.equal(record.status, "continuing");
  const again = await act(run, "migration-run.accept", { migration: auditId });
  assert.equal(codeOf(again), "answer_closed", again.text);
});

test("clause 13: a recommendation that cannot stand as the answer refuses the accept step and records nothing", { skip: posixOnly }, async (context) => {
  const { call, act } = await served(context, { ...CONFORMING, [LOG_ADR]: LOG_ADR_SOURCE });
  const run = await runFor(call, LOG_ADR);
  const proposal = { run, type: "adr", source: LOG_ADR, target: LOG_ADR, content: logAdrContent(), summary: "Adds the format's sections around the decision.", leftovers: [] };
  const migration = await proposeAsked(call, proposal, "unknown");
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const refused = await act(run, "migration-run.accept", { migration: migration.id });
  assert.equal(codeOf(refused), "invalid_input", refused.text);
  assert.equal((await readRun(call, run)).answers ?? null, null, "nothing is recorded");
});

test("clauses 8, 10: the answer and accept actions say what they do, ask no confirmation, and refuse a run that does not ask", { skip: posixOnly }, async (context) => {
  const { call, actions, base, headers } = await served(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE, [LOG_ADR]: LOG_ADR_SOURCE });
  const run = await runFor(call, AUDIT);
  await proposeAsked(call, auditProposal(run));
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const listed = await actions(run);
  const answer = actionOf(listed, "migration-run.answer");
  assert.equal(answer.label, "Send answer");
  assert.equal(answer.effect, "Records your answer to this one point. Prism applies its file, with the files linked to it, once their last point is answered, and you can change the answer until then.");
  assert.equal(answer.confirm ?? null, null);
  const accept = actionOf(listed, "migration-run.accept");
  assert.equal(accept.effect, "Records Prism's recommendation as your answer to each point of this file that has none yet. Prism applies the file, with the files linked to it, once their last point is answered.");
  assert.equal(accept.confirm ?? null, null);
  assert.doesNotMatch(JSON.stringify(listed.json), /cannot change the answers|One answer settles/i);
  const other = (await call("check_artifacts", {})).value.artifacts.find((artifact) => artifact.path === LOG_ADR).migration.run;
  assert.notEqual(other, run);
  for (const id of ["migration-run.answer", "migration-run.accept"]) {
    const refused = await apply(base, { action: id, target: `migration-run:${other}`, input: id === "migration-run.answer" ? { p1: "unknown" } : { migration: "migration-0000000000000000" }, revision: "x", confirmed: true }, headers);
    assert.equal(codeOf(refused), "run_not_asking", refused.text);
  }
});

test("clauses 16, 17, 19: finishing applies the file that continues, leaves the asking file asked, and refuses a proposal of the asking file", { skip: posixOnly }, async (context) => {
  const { root, call, act } = await served(context);
  const { run, billing } = await bothAsking(call);
  const auditId = migrationOf(await readRun(call, run), AUDIT).id;
  assert.equal((await act(run, "migration-run.accept", { migration: auditId })).status, 200);
  const asking = await call("propose_migration", billingProposal(run));
  assert.equal(asking.value?.code, "migration_asking", asking.text);
  assert.equal(asking.value.run, run);
  assert.equal(asking.value.migration, migrationOf(await readRun(call, run), BILLING).id);
  const before = await readRun(call, run);
  const finished = await call("finish_migration_run", { run });
  assert.equal(finished.refused, false, finished.text);
  const record = await readRun(call, run);
  assert.equal(migrationOf(record, AUDIT).outcome?.status, "applied");
  assert.notEqual(await readFile(path.join(root, AUDIT), "utf8"), AUDIT_SOURCE);
  assert.equal(migrationOf(record, BILLING).outcome, null, "the asking file is not failed");
  assert.equal(record.status, "asking", "the run asks again about the file that still asks");
  assert.deepEqual(record.question, before.question, "the question stays as it was asked");
  assert.equal(await readFile(path.join(root, BILLING), "utf8"), BILLING_SOURCE);
  for (const point of billing) assert.equal((await act(run, "migration-run.answer", one(point))).status, 200);
  assert.equal((await readRun(call, run)).status, "continuing");
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "applied");
});

test("clause 16: a file with an answered leftover applies only once the run's session proposed it again after it started to continue", { skip: posixOnly }, async (context) => {
  const { call, act } = await served(context);
  const dropped = (run) => auditProposal(run, { content: auditContent({ problem: "unknown" }), leftovers: [{ statement: PURPOSE, home: "Problem" }] });
  const { run } = await bothAsking(call, { audit: dropped });
  const auditId = migrationOf(await readRun(call, run), AUDIT).id;
  assert.equal((await act(run, "migration-run.accept", { migration: auditId })).status, 200);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  let record = await readRun(call, run);
  assert.equal(migrationOf(record, AUDIT).outcome, null, "the leftover's answer is not placed yet");
  assert.equal(record.status, "continuing", "the run continues until its session proposes the file again");
  const points = migrationOf(record, AUDIT).points;
  const asked = points.filter((point) => point.asked).map(({ id, settled, asked: question, ...point }) => ({ point, recommendation: question.recommendation }));
  const again = await call("propose_migration", auditProposal(run, { leftovers: [{ statement: PURPOSE, home: "Problem" }], asked: asked.filter(({ point }) => !(point.kind === "unknown" && point.field === "Problem")) }));
  assert.equal(again.refused, false, again.text);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  record = await readRun(call, run);
  assert.equal(migrationOf(record, AUDIT).outcome?.status, "applied");
  assert.equal(record.status, "asking");
});

test("clause 18: a file whose continuation finds a point the person was not asked fails alone, and the other file keeps asking", { skip: posixOnly }, async (context) => {
  const { root, call, act } = await served(context);
  const { run } = await bothAsking(call);
  const auditId = migrationOf(await readRun(call, run), AUDIT).id;
  assert.equal((await act(run, "migration-run.accept", { migration: auditId })).status, 200);
  const bare = await call("propose_migration", auditProposal(run, { content: auditContent({ problem: "unknown" }), leftovers: [{ statement: PURPOSE, home: "Problem" }] }));
  assert.equal(bare.value?.code, "migration_unsettled", bare.text);
  const asked = bare.value.points.map((point) => ({ point, recommendation: point.kind === "unknown" && point.field === "Pattern" ? PATTERN : RECOMMENDATION }));
  assert.equal((await call("propose_migration", auditProposal(run, { content: auditContent({ problem: "unknown" }), leftovers: [{ statement: PURPOSE, home: "Problem" }], asked }))).refused, false);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const record = await readRun(call, run);
  assert.equal(migrationOf(record, AUDIT).outcome?.status, "failed");
  assert.equal(migrationOf(record, AUDIT).outcome.reason, ASKED_AGAIN);
  assert.equal(migrationOf(record, BILLING).outcome, null);
  assert.equal(record.status, "asking");
  assert.equal(await readFile(path.join(root, AUDIT), "utf8"), AUDIT_SOURCE);
});

test("clause 16: a file whose answered value its field does not accept fails alone with the format's reason when it continues, and the other file keeps asking", { skip: posixOnly }, async (context) => {
  const { root, call, act } = await served(context);
  const { run } = await bothAsking(call, { auditPattern: RECOMMENDATION });
  const auditId = migrationOf(await readRun(call, run), AUDIT).id;
  assert.equal((await act(run, "migration-run.accept", { migration: auditId })).status, 200, "the accept step records the recommendation as it stands");
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const record = await readRun(call, run);
  assert.equal(migrationOf(record, AUDIT).outcome?.status, "failed");
  assert.match(migrationOf(record, AUDIT).outcome.reason, /requirements\.pattern/);
  assert.equal(migrationOf(record, BILLING).outcome, null, "the other file is not failed");
  assert.equal(record.status, "asking", "the run asks again about the file that still asks");
  assert.equal(await readFile(path.join(root, AUDIT), "utf8"), AUDIT_SOURCE);
});

test("clause 21: a continuation that cannot start fails only the file that continues, and the run asks again about the other", { skip: posixOnly }, async (context) => {
  const { root, call, act } = await served(context);
  const { run } = await bothAsking(call);
  const auditId = migrationOf(await readRun(call, run), AUDIT).id;
  assert.equal((await act(run, "migration-run.accept", { migration: auditId })).status, 200);
  const { failContinuation } = await import("../../dist/server/workflow/migration-runs.mjs");
  await failContinuation(root, run, "No host is available.");
  const record = await readRun(call, run);
  assert.equal(migrationOf(record, AUDIT).outcome?.status, "failed");
  assert.ok(migrationOf(record, AUDIT).outcome.reason.startsWith("The run could not continue after the answer: "), migrationOf(record, AUDIT).outcome.reason);
  assert.equal(migrationOf(record, BILLING).outcome, null);
  assert.equal(record.status, "asking");
});

test("clauses 23, 24: the run tools and the migrate-artifact skill describe answers point by point and a continuation per file", async (context) => {
  const { root } = await runCheckout(context);
  const tools = await listedTools(context, root);
  assert.match(tools.get_migration_run.description, /continuingAt/);
  assert.match(tools.get_migration_run.description, /answerHistory/);
  assert.match(tools.propose_migration.description, /migration_asking/);
  assert.match(tools.finish_migration_run.description, /continuingAt/);
  for (const name of ["get_migration_run", "propose_migration", "finish_migration_run", "fail_migration_run"]) {
    assert.doesNotMatch(tools[name].description, /answers? (its|the) question once|one answer/i, name);
  }
  const skill = await readFile(fileURLToPath(new URL("../../skills/migrate-artifact/SKILL.md", import.meta.url)), "utf8");
  assert.match(skill, /continuingAt/);
  assert.match(skill, /migration_asking/);
  assert.doesNotMatch(skill, /continues this session with the answers\./);
});
