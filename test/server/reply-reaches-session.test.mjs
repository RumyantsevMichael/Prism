import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { holdDeliveries } from "../../dist/server/workflow/note-deliveries.mjs";
import { isolateGit } from "./fixtures/workspace-artifacts.mjs";
import { CLOUD_ACCOUNT } from "./fixtures/gate-askers.mjs";
import { CLAUDE_SESSION, INITIATIVE, LOCATION, artifactTarget, continueNow, continueOf, deliveryOf, get, noteTarget, personNote, posixOnly, replyProject, result, sessionTargets, teammateReply } from "./fixtures/reply-continues.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/note-answers.md §1, §2, §4, §8.
// A reply reaches the session it is aimed at wherever that session is: a running session reads a teammate's reply once the person continues it,
// another of the person's computers continues a reply sent to it once, and a new orchestration session reads what was sent to it.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

// A resumed session that keeps running, so the test sees one start and no second one.
const HOLD = { claude: [{ hold: "forever" }] };
const resumes = (s) => s.starts().filter((entry) => entry.argv.includes(CLAUDE_SESSION));
const OTHER_MACHINE = { id: "machine-0a1b2c3d4e5f6a7b", host: "grace-laptop" };

// Writes a person's reply into the note's folder as a store sync brings one that another computer sent, routed to goesTo and recorded pending with reason.
async function routedReply(store, note, holder, text, { goesTo, account, reason, replyId = "r-00000000000000bb" }) {
  const folder = path.join(store, "artifact-notes", ...LOCATION.split("/"), note);
  await mkdir(folder, { recursive: true });
  const times = [0, 1, 2].map((step) => new Date(Date.now() + step).toISOString());
  const name = (at, tail) => `${at.replace(/[:.]/g, "-")}-${tail}.json`;
  const files = [
    [name(times[0], "000000ba"), { kind: "reply", reply: replyId, text, author: { type: "person", name: "Ada Person", host: "grace-laptop" }, mentions: [], at: times[0] }],
    [name(times[1], "000000bb"), { kind: "route", reply: replyId, to: { kind: "session", id: holder }, goesTo, by: { account, machine: OTHER_MACHINE }, at: times[1] }],
    [name(times[2], "000000bc"), { kind: "delivery", reply: replyId, to: { kind: "session", id: holder }, state: "pending", reason, at: times[2] }]
  ];
  for (const [file, value] of files) await writeFile(path.join(folder, file), `${JSON.stringify(value)}\n`);
  return replyId;
}

// The delivery files of a reply in the note's folder, oldest first.
async function deliveryFiles(store, note, replyId) {
  const folder = path.join(store, "artifact-notes", ...LOCATION.split("/"), note);
  const names = (await readdir(folder)).filter((name) => name.endsWith(".json")).sort();
  const values = await Promise.all(names.map(async (name) => JSON.parse(await readFile(path.join(folder, name), "utf8"))));
  return values.filter((value) => value.kind === "delivery" && value.reply === replyId);
}

const listAttention = (review) => get(review.base, "api/attention", review.headers);

test("a teammate's reply to a session that waits on a gate is continued with Continue, which ends the wait with it and starts nothing", { skip: posixOnly }, async (context) => {
  const { s, review, agent, store, note, holder } = await replyProject(context);
  const other = result(await agent.call("update_artifact", { operations: [{ op: "write", path: "docs/plans/billing/other.md", content: "# Other\n\nAnother page.\n", expectedVersion: null }] })).artifacts[0];
  const asked = result(await agent.call("update_notes", { path: "docs/plans/billing/other.md", operations: [{ op: "ask", version: other.version, line: 3, question: "Keep it?", context: "It is old.", options: [{ id: "yes", label: "Yes", consequence: "Kept." }], recommended: { option: "yes", reason: "Old is fine." } }] })).results[0];
  const waiting = agent.call("wait_for_user_gate", { artifact: "docs/plans/billing/other.md", gateIds: [asked.gate], maxWaitMinutes: 1 });
  await settled(() => sessionTargets(review, noteTarget(note), holder), (entry) => entry?.running === true);
  const replyId = await teammateReply(store, note, holder, "From a teammate.");
  const action = await continueOf(review, note, holder, replyId);
  assert.ok(action, "the teammate's delivery lists note.continue while its session waits");
  assert.equal(action.label, "Continue");
  assert.equal(action.available, true, JSON.stringify(action));
  const continued = await continueNow(review, note, holder, replyId);
  assert.equal(continued.status, 200, JSON.stringify(continued.json));
  const waited = result(await waiting);
  assert.equal(waited.status, "noted");
  assert.match(JSON.stringify(waited), /From a teammate\./);
  const after = await deliveryOf(agent, note, replyId, holder);
  assert.deepEqual([after.state, after.reason], ["delivered", "in its gate wait"]);
  assert.deepEqual([s.starts(), s.runs(), s.wakes()], [[], [], []]);
});

test("a reply that another of the person's computers sent to a resume on this computer is resumed here once, after a listing", { skip: posixOnly }, async (context) => {
  const { s, store, review, note, holder } = await replyProject(context, { plans: HOLD });
  const own = await sessionTargets(review, noteTarget(note), holder);
  const resume = own.options.find((option) => option.kind === "resume" && option.machine?.thisMachine);
  assert.ok(resume, "this computer resumes the session");
  const replyId = await routedReply(store, note, holder, "Sent from the laptop.", { goesTo: resume.value, account: CLOUD_ACCOUNT, reason: `Waiting for ${resume.machine.host} to resume the session.` });
  assert.equal((await listAttention(review)).status, 200);
  await settled(() => resumes(s).length, 1);
  assert.equal(resumes(s).length, 1, "the reply resumed the session here");
  // The folder is read directly, since a read through the session's own server would deliver the reply to it as its next result.
  const delivered = await settled(() => deliveryFiles(store, note, replyId), (files) => files.some((file) => file.state !== "pending"));
  assert.deepEqual(delivered.filter((file) => file.state !== "pending").map((file) => [file.state, file.reason]), [["delivered", "by a resume on this computer"]]);
  assert.equal((await listAttention(review)).status, 200);
  await pause(1000, "a continued reply must not be continued again, which no event signals");
  assert.equal(resumes(s).length, 1, "exactly one resume");
  assert.deepEqual(s.dialogs(), []);
});

test("a reply that another person's computer sent to a target on this computer starts nothing here", { skip: posixOnly }, async (context) => {
  const { s, store, review, agent, note, holder } = await replyProject(context, { plans: HOLD });
  const own = await sessionTargets(review, noteTarget(note), holder);
  const resume = own.options.find((option) => option.kind === "resume" && option.machine?.thisMachine);
  const reason = `Waiting for ${resume.machine.host} to resume the session.`;
  const replyId = await routedReply(store, note, holder, "Sent by someone else.", { goesTo: resume.value, account: "9d3b7e21-5a4c-4f08-b6e2-1c7a9f3d5e80", reason });
  assert.equal((await listAttention(review)).status, 200);
  await pause(1000, "a reply that the person did not send must start nothing, which no event signals");
  assert.deepEqual([s.starts(), s.runs(), s.wakes()], [[], [], []]);
  const delivery = await deliveryOf(agent, note, replyId, holder);
  assert.deepEqual([delivery.state, delivery.reason], ["pending", reason]);
});

test("a mention sent to a new orchestration session is read by the first session that claims the mentioned session's work item, and by no other", { skip: posixOnly }, async (context) => {
  const { s, review, holder, version } = await replyProject(context, { plans: HOLD });
  const mentioned = await sessionTargets(review, artifactTarget(), holder, [holder]);
  const fresh = mentioned.options.find((option) => option.kind === "new-session" && option.machine?.thisMachine);
  assert.ok(fresh, "a new orchestration session of the mentioned session's work item is a target");
  const applied = await personNote(review, version, 3, `Start again @session:${holder}`, { mentions: [{ kind: "session", id: holder }], goesTo: { [holder]: fresh.value } });
  assert.equal(applied.status, 200, JSON.stringify(applied.json));
  await settled(() => s.runs("claude").length, 1);
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-new-session-deliveries-")));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const elsewhere = await holdDeliveries({ projectRoot: s.root, session: "session-0000000000000abc", items: ["another-work-item"], how: "in its next Prism result", directory });
  assert.deepEqual(elsewhere.delivered, [], "a session of another work item does not read it");
  const claimer = await holdDeliveries({ projectRoot: s.root, session: "session-0000000000000def", items: [INITIATIVE], how: "in its next Prism result", directory });
  try {
    assert.deepEqual(claimer.delivered.map((item) => [item.sentFor, item.text]), [["new orchestration session", `Start again @session:${holder}`]]);
  } finally {
    claimer.release();
  }
});
