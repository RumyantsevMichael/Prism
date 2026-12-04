import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_ASKER_ENV, CLOUD_SESSION, CODEX_CLIENT, CODEX_SESSION, INITIATIVE, actionOf, apply, askGate, askerFixture, askerServer, answer, card, listing } from "./fixtures/gate-askers.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §9, §12, §13, §23, §24, §25, §26.
// Contract: docs/plans/late-gate-answers/slice.md clauses 19 to 21; docs/plans/answer-continues-work/slice.md clauses 2, 3, 4, and 6; docs/plans/answer-continues-work/remote-answer-continues/slice.md clauses 7 and 9.
// On the machine where the asker ran, answering a gate whose asker is not running resumes that very session in the same press, with no
// confirmation outside the page, headless in its own checkout, and it shows and stops as a launched session; elsewhere another way applies.

const posixOnly = process.platform === "win32" ? "the stub hosts and dialogs are POSIX scripts" : false;
const prompt = (id) => `Prism: the person answered your question ${id} of the initiative ${INITIATIVE} in the review app. Read the answer from Prism's records and continue.`;

async function asked(t, { client = CLAUDE_CLIENT, env = { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION }, meta, app, plans = {}, state = "not-running", dialog = { code: 0 } } = {}) {
  const s = await askerFixture(t, { dialog, plans });
  const server = await askerServer(t, s, { client, env, meta, ...(app ? { app } : {}) });
  const id = await askGate(server);
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker?.state, state);
  return { s, id, review };
}

async function answered(t, options = {}) {
  const found = await asked(t, options);
  const response = await answer(found.review, found.id);
  assert.equal(response.status, 200, response.text);
  return { ...found, continuation: response.json.continuation };
}

test("clause 19: a Claude Code asker that ran here and is not running is resumed", { skip: posixOnly }, async (t) => {
  const { continuation } = await answered(t);
  assert.deepEqual([continuation.kind, continuation.state, continuation.reason], ["resume", "started", null]);
});

test("clause 19: an asker on another machine, in the cloud, of another harness, or of unknown state is not resumed here", { skip: posixOnly }, async (t) => {
  const elsewhere = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-other-machine-")));
  const other = await answered(t, { app: elsewhere, state: "unknown" });
  // The computer it ran on says nothing about running sessions, so it counts as offline and the answer goes to the next target.
  assert.notEqual(other.continuation.kind, "resume");
  const cloud = await answered(t, { env: CLOUD_ASKER_ENV, state: "unknown" });
  assert.equal(cloud.continuation.kind, "wake");
  const gemini = await answered(t, { client: { name: "gemini-cli", title: "Gemini CLI", version: "1.0.0" }, env: {}, state: "unknown" });
  assert.equal(gemini.continuation.kind, "new-session");
});

test("clause 19: a resume does not apply while Prism cannot tell whether a Claude Code asker is open", { skip: posixOnly }, async (t) => {
  const s = await askerFixture(t, { dialog: { code: 0 } });
  await s.setAgents({ code: 3, stderr: "agents: not signed in" });
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const id = await askGate(server);
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker?.state, "unknown");
  const response = await answer(review, id);
  assert.equal(response.status, 200);
  assert.equal(response.json.continuation.kind, "new-session");
});

test("clauses 20, 21: a resume continues the Claude Code session under its id in its checkout and lists it as a launched session", { skip: posixOnly }, async (t) => {
  const { s, id, review, continuation } = await answered(t, { plans: { claude: [{ hold: "forever" }] } });
  assert.deepEqual(s.dialogs(), [], "nothing asked outside the page");
  const [run] = await settled(() => s.runs("claude"), (runs) => runs.length === 1);
  assert.equal(run.cwd, s.root);
  assert.equal(run.argv[run.argv.indexOf("--resume") + 1], CLAUDE_SESSION, "the run resumes the asker under its own id");
  assert.equal(run.argv.includes("--session-id"), false);
  const message = await settled(() => s.inputs(run.pid).find((item) => item.type === "user"), Boolean);
  assert.equal(message.message.content, prompt(id));
  const launches = (await (await fetch(`${review.base}/api/launches`)).json()).launches;
  const view = launches.find((item) => item.id === continuation.launch);
  assert.deepEqual([view.initiative, view.host, view.state], [INITIATIVE, "claude-code", "running"]);
  const stop = actionOf(await listing(review.base, `launch:${view.id}`, review.headers), "launch.stop");
  assert.equal(stop.available, true, "the resumed session stops as a launched session");
  const stopped = await apply(review.base, { action: "launch.stop", target: `launch:${view.id}`, input: {}, revision: stop.revision }, review.headers);
  assert.equal(stopped.status, 200, stopped.text);
});

test("clause 20: a resume continues a Codex thread under its id", { skip: posixOnly }, async (t) => {
  const { s, id } = await answered(t, { client: CODEX_CLIENT, env: {}, meta: { sessionId: CODEX_SESSION } });
  const [run] = await settled(() => s.runs("codex"), (runs) => runs.length === 1);
  const resume = await settled(() => s.inputs(run.pid).find((item) => item.method === "thread/resume"), Boolean);
  assert.deepEqual([resume.params.threadId, resume.params.cwd], [CODEX_SESSION, s.root]);
  const turn = await settled(() => s.inputs(run.pid).find((item) => item.method === "turn/start"), Boolean);
  assert.deepEqual(turn.params.input, [{ type: "text", text: prompt(id) }]);
});

test("clause 19: a resume does not apply while a launched session of the initiative runs on this machine", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await asked(t, { plans: { claude: [{ hold: "forever" }] } });
  const launch = actionOf(await listing(review.base, `initiative:${INITIATIVE}`, review.headers), "launch.run");
  assert.equal((await apply(review.base, { action: "launch.run", target: `initiative:${INITIATIVE}`, input: {}, revision: launch.revision }, review.headers)).status, 200);
  await settled(() => s.runs("claude"), (runs) => runs.length === 1);
  const response = await answer(review, id);
  assert.equal(response.status, 200, response.text);
  assert.deepEqual([response.json.continuation.kind, response.json.continuation.state], [null, "none"]);
  assert.equal(s.runs("claude").length, 1, "no second session starts beside the running one");
});
