import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { splitEvidence } from "./fixtures/split-evidence.mjs";

// Requirements: docs/requirements/gate-resolution.md §9, §10, §11, §21, §24.
// Contract: docs/plans/shared-gate-resolution/slice.md clauses 25 to 30 and 34.
// The ask to run a test command outside a harness's sandbox is answered only in a review app, counts only on the machine whose
// verification asked, keeps every approval of the earlier approval file without writing it, and keeps no approval store of its own.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-sandbox-ask-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
delete process.env.CLAUDE_CODE_REMOTE;
delete process.env.CLAUDE_CODE_REMOTE_SESSION_ID;
delete process.env.PRISM_REVIEW_APP_REACHABLE;
test.after(() => rm(privateData, { recursive: true, force: true }));
const { getInitiative, updateInitiative } = await import("../../dist/server/workflow/initiative.mjs");
const { verifySlice } = await import("../../dist/server/workflow/verification.mjs");
const { answerUserGate, readCoordinationState, updateCoordinationState } = await import("../../dist/server/workflow/state.mjs");

const INITIATIVE = "reports";
const MACHINE = os.hostname().split(".")[0] || "an unnamed host";
const COMMAND = `${process.execPath} check.mjs`;
const APPROVALS = path.join(privateData, "verification-approvals.json");
const ONLY_REVIEW_APP = "The ask to run a test command outside a harness's sandbox accepts only the person's answer in a review app, on this or any machine that shares the records; call verify_slice without chatApproval and wait for the answer with wait_for_user_gate.";
const skill = (name) => readFileSync(fileURLToPath(new URL(`../../skills/${name}/SKILL.md`, import.meta.url)), "utf8");

// Each test runs as one machine, whose review app folder is its own, and can switch to another machine's folder.
async function machine(context) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-sandbox-ask-app-")));
  const saved = process.env.PRISM_REVIEW_APP_DIR;
  process.env.PRISM_REVIEW_APP_DIR = folder;
  context.after(async () => {
    if (saved === undefined) delete process.env.PRISM_REVIEW_APP_DIR;
    else process.env.PRISM_REVIEW_APP_DIR = saved;
    await rm(folder, { recursive: true, force: true });
  });
  return folder;
}

async function project(context) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-sandbox-ask-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await mkdir(path.join(root, "test"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), `## Paths\n- Plans: docs/plans\n\n## Stack\n- Test command: ${COMMAND}\n`);
  await writeFile(path.join(root, "check.mjs"), "process.exit(0);\n");
  for (const slug of ["download", "audit"]) await writeFile(path.join(root, "test", `${slug}.test.mjs`), "// frozen acceptance test\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  await updateInitiative({ projectRoot: root, initiative: INITIATIVE, expectedRevision: null, operations: [
    { op: "create", slug: INITIATIVE, title: "Signed reports", requirements: ["req.md#R1", "req.md#R2"] },
    { op: "split", parent: INITIATIVE, children: [{ slug: "download", title: "Download reports", requirements: ["req.md#R1"] }, { slug: "audit", title: "Audit downloads", requirements: ["req.md#R2"] }], evidence: await splitEvidence(root, `docs/plans/${INITIATIVE}`, "download") }
  ] });
  for (const slug of ["download", "audit"]) {
    const current = await getInitiative({ projectRoot: root, initiative: INITIATIVE });
    await updateInitiative({ projectRoot: root, initiative: INITIATIVE, expectedRevision: current.revision, operations: [{ op: "set_status", slug, status: "in-progress" }, { op: "accept_design", slug, frozenTests: [`test/${slug}.test.mjs`], review: "none" }] });
  }
  return root;
}

const verify = (root, slice = "download", extra = {}) => verifySlice({ projectRoot: root, initiative: INITIATIVE, slice, ...extra });
const readJson = (file) => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
// The record of the gate's asking: its id's folder, and the file named by the SHA-256 of the askedAt that its coordination state holds.
function resolutionFile(root, gate) {
  const state = readJson(path.join(root, ".prism/initiatives", INITIATIVE, "state.json"));
  const askedAt = [...(state?.pending ?? []), ...(state?.closed ?? [])].find((item) => item?.id === gate)?.askedAt;
  assert.equal(typeof askedAt, "string", `the coordination state holds the gate ${gate}`);
  return path.join(root, ".prism/initiatives", INITIATIVE, "resolutions", gate, `asking-${createHash("sha256").update(askedAt, "utf8").digest("hex").slice(0, 16)}.json`);
}
const key = (cwd, command) => createHash("sha256").update(`${cwd}\n${command}`).digest("hex");
async function latestRun(root, slice = "download") {
  const folder = path.join(root, ".prism/initiatives", INITIATIVE, "slices", slice, "runs");
  const names = (await readdir(folder)).filter((name) => name.endsWith(".json")).sort();
  return JSON.parse(await readFile(path.join(folder, names.at(-1)), "utf8"));
}

test("clause 25: the ask records its sandbox-exit kind beside the gate and this machine's ask in its review app folder", async (context) => {
  const app = await machine(context);
  const root = await project(context);
  const asked = await verify(root);
  assert.equal(asked.status, "approval_needed");
  const gate = (await readCoordinationState({ projectRoot: root, initiative: INITIATIVE })).state.pending.find((item) => item.id === asked.gateId);
  assert.deepEqual(gate.options.map((option) => option.id), ["allow", "decline"]);
  const record = readJson(resolutionFile(root, asked.gateId));
  assert.deepEqual([record.schemaVersion, record.gate, record.askedAt, record.kind, record.allows], [1, asked.gateId, gate.askedAt, "sandbox-exit", [{ command: COMMAND, folder: "" }]]);
  assert.equal(record.resolver, undefined, "the ask has no resolution yet");
  const asks = path.join(app, "sandbox-asks.json");
  const kept = JSON.stringify(JSON.parse(readFileSync(asks, "utf8")));
  assert.ok(kept.includes(asked.gateId) && kept.includes(JSON.stringify(COMMAND).slice(1, -1)) && kept.includes(root), kept);
  if (process.platform !== "win32") assert.equal(statSync(asks).mode & 0o077, 0, "only its owner reads the machine's asks");
  assert.equal(existsSync(APPROVALS), false, "no approval file is written");
});

test("clauses 27, 30: the person's review app allow runs the command, and every later run of it on this machine names that resolution", async (context) => {
  await machine(context);
  const root = await project(context);
  const asked = await verify(root);
  await answerUserGate({ projectRoot: root, initiative: INITIATIVE, id: asked.gateId, choice: "allow" });
  const passed = await verify(root, "download", { approvalGate: asked.gateId });
  assert.equal(passed.status, "passed");
  assert.deepEqual([passed.allowedBy.gate, passed.allowedBy.resolver, passed.allowedBy.choice, passed.allowedBy.kind], [asked.gateId, "review-app", "allow", "sandbox-exit"]);
  assert.equal((await latestRun(root)).allowedBy.gate, asked.gateId, "the run entry names the resolution");
  const other = await verify(root, "audit");
  assert.equal(other.status, "passed", "the same command in the same folder runs without asking again");
  assert.equal(other.allowedBy.gate, asked.gateId);
  assert.equal(existsSync(APPROVALS), false, "no approval file is written");
});

test("clause 26: chatApproval is refused, and a cloud session's ask offers no chat path", async (context) => {
  await machine(context);
  const root = await project(context);
  process.env.CLAUDE_CODE_REMOTE = "true";
  context.after(() => { delete process.env.CLAUDE_CODE_REMOTE; });
  const asked = await verify(root);
  assert.equal(asked.status, "approval_needed");
  assert.equal(asked.chatApproval, undefined);
  await assert.rejects(verify(root, "download", { approvalGate: asked.gateId, chatApproval: { quote: "Yes, run it." } }), (error) => error.code === "resolution_not_accepted" && error.message === ONLY_REVIEW_APP);
  assert.ok((await readCoordinationState({ projectRoot: root, initiative: INITIATIVE })).state.pending.some((item) => item.id === asked.gateId), "the ask stays open");
});

test("clauses 7, 9: an agent cannot quote the person's allow into the ask, even where no review app is reachable", async (context) => {
  await machine(context);
  const root = await project(context);
  const asked = await verify(root);
  process.env.CLAUDE_CODE_REMOTE = "true";
  context.after(() => { delete process.env.CLAUDE_CODE_REMOTE; });
  const current = await readCoordinationState({ projectRoot: root, initiative: INITIATIVE });
  await assert.rejects(updateCoordinationState({ projectRoot: root, initiative: INITIATIVE, expectedRevision: current.revision, changes: { gateOperations: [{ op: "resolve", id: asked.gateId, quote: "Yes, run npm test.", choice: "allow" }] } }), (error) => error.code === "resolution_not_accepted" && error.kind === "sandbox-exit");
  delete process.env.CLAUDE_CODE_REMOTE;
  assert.equal((await verify(root)).status, "approval_needed", "the command still waits for the person");
});

test("clause 28: an allow that reaches another machine through the shared records allows nothing there", async (context) => {
  await machine(context);
  const root = await project(context);
  const asked = await verify(root);
  await answerUserGate({ projectRoot: root, initiative: INITIATIVE, id: asked.gateId, choice: "allow" });
  assert.equal((await verify(root, "download", { approvalGate: asked.gateId })).status, "passed");
  // The same records, read on a teammate's machine, whose review app folder never asked.
  await machine(context);
  const there = await verify(root, "audit");
  assert.equal(there.status, "approval_needed");
  assert.notEqual(there.gateId, asked.gateId);
  const reused = await verify(root, "audit", { approvalGate: asked.gateId }).catch((error) => ({ status: error.code }));
  assert.notEqual(reused.status, "passed", "naming the other machine's allowed gate does not run the command here");
});

test("clauses 27, 29: approvals of the earlier approval file still count, read as resolutions, and the file is never written", async (context) => {
  await machine(context);
  for (const [entry, resolver, evidence] of [
    [{ approvedAt: "2026-10-01T10:00:00.000Z", gate: "gate-0000000000aa" }, "review-app", { entry: null, by: null }],
    [{ approvedAt: "2026-10-01T10:00:00.000Z", gate: "gate-0000000000bb", via: "chat", quote: "Yes, run it." }, "quoted-answer", { quote: "Yes, run it." }]
  ]) {
    const root = await project(context);
    const bytes = `${JSON.stringify({ schemaVersion: 1, approved: { [key(root, COMMAND)]: { root, folder: "", command: COMMAND, ...entry } }, requests: {} }, null, 2)}\n`;
    await writeFile(APPROVALS, bytes);
    const passed = await verify(root);
    assert.equal(passed.status, "passed", "an earlier approval keeps the command from asking again");
    assert.deepEqual([passed.allowedBy.resolver, passed.allowedBy.evidence, passed.allowedBy.recorded, passed.allowedBy.recordedBy.machine], [resolver, evidence, false, MACHINE]);
    assert.equal(await readFile(APPROVALS, "utf8"), bytes, "the earlier file stays exactly as it was");
    assert.equal(existsSync(path.join(root, ".prism/initiatives", INITIATIVE, "resolutions")), false, "an earlier approval writes no record");
  }
  await rm(APPROVALS, { force: true });
});

test("clause 27: an ask that the earlier release left open counts as this machine's ask once the person allows it", async (context) => {
  await machine(context);
  const root = await project(context);
  const opened = await updateCoordinationState({ projectRoot: root, initiative: INITIATIVE, expectedRevision: (await readCoordinationState({ projectRoot: root, initiative: INITIATIVE })).revision, changes: { gateOperations: [{ op: "ask", kind: "decision", slice: "download", question: `Allow Prism to run this test command to verify slices in this project?\n\n${COMMAND}`, context: "A slice is done only when Prism itself runs the project's tests and they pass.", artifacts: [".prism/workflow.md"], options: [{ id: "allow", label: "Allow this command", consequence: "Prism runs it." }, { id: "decline", label: "Decline", consequence: "Prism does not run it." }], recommended: { option: "allow", reason: "It is the configured command." } }] } });
  const gateId = opened.openedGates[0].id;
  const bytes = `${JSON.stringify({ schemaVersion: 1, approved: {}, requests: { [gateId]: { key: key(root, COMMAND), initiative: INITIATIVE, askedAt: "2026-10-01T10:00:00.000Z" } } }, null, 2)}\n`;
  await writeFile(APPROVALS, bytes);
  context.after(() => rm(APPROVALS, { force: true }));
  await answerUserGate({ projectRoot: root, initiative: INITIATIVE, id: gateId, choice: "allow" });
  const passed = await verify(root, "download", { approvalGate: gateId });
  assert.equal(passed.status, "passed");
  assert.deepEqual([passed.allowedBy.gate, passed.allowedBy.resolver], [gateId, "review-app"]);
  assert.equal(await readFile(APPROVALS, "utf8"), bytes, "the earlier file stays exactly as it was");
});

test("clause 34: implementation and orchestration no longer pass a chat approval", () => {
  assert.doesNotMatch(skill("implement"), /chatApproval/);
  assert.doesNotMatch(skill("orchestrate"), /chatApproval/);
  assert.match(skill("workflow"), /`sandbox-exit`/);
});
