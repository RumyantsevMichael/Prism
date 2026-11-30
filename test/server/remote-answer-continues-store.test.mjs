import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { browserRequest, checkout, eventually, isolateGit, ok, remoteFile, reviewBrowser, server, syncedWorkspace } from "./fixtures/workspace-artifacts.mjs";
import { otherComputer } from "./fixtures/other-computer.mjs";
import { controlledPath } from "./fixtures/launched-sessions.mjs";
import { ACCOUNT, CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_SESSION, IN_CLOUD, claudeConfig } from "./fixtures/answer-continues.mjs";
import { pause } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §30.
// Contract: docs/plans/answer-continues-work/slice.md clauses 17 to 19.
// Across a record store that two computers share, the person's own answer that a cloud review app could not continue reaches the
// other computer through the store, which claims it through the store's remote and wakes the cloud session exactly once.

const posixOnly = process.platform === "win32" ? "the stub claude is a POSIX script" : false;
const INITIATIVE = "reports";
const environment = await isolateGit();
test.after(() => import("node:fs/promises").then(({ rm }) => rm(environment, { recursive: true, force: true })));

// A claude that lists no open agents and logs each wake it is asked to send.
async function stubClaude(folder) {
  const bin = path.join(folder, "stub-bin");
  await mkdir(bin, { recursive: true });
  const log = path.join(folder, "wakes.jsonl");
  await writeFile(path.join(bin, "claude"), `#!${process.execPath}\nconst argv = process.argv.slice(2);\nif (argv[0] === "agents") { process.stdout.write("[]\\n"); process.exit(0); }\nif (argv.includes("--version")) { process.stdout.write("2.1.330\\n"); process.exit(0); }\nrequire("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + "\\n");\n`);
  chmodSync(path.join(bin, "claude"), 0o755);
  return { bin, wakes: () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [] };
}

async function shared(t) {
  const machines = await syncedWorkspace(t);
  const apiA = await checkout(machines.a, "api");
  const apiB = await checkout({ ...machines.b, parent: path.join(machines.parent, "b"), storeSetting: "../../store-b" }, "api");
  const stub = await stubClaude(machines.parent);
  const saved = { PATH: process.env.PATH, PRISM_REVIEW_APP_DIR: process.env.PRISM_REVIEW_APP_DIR, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  process.env.PATH = controlledPath(stub.bin, process.env.PATH);
  process.env.PRISM_REVIEW_APP_DIR = machines.a.app;
  // This computer's Claude Code is signed in to the account that started the asking cloud session.
  process.env.CLAUDE_CONFIG_DIR = await claudeConfig(machines.parent, ACCOUNT);
  for (const name of ["CLAUDE_CODE_REMOTE", "CLAUDE_CODE_REMOTE_SESSION_ID", "CLAUDE_CODE_SESSION_ID"]) delete process.env[name];
  t.after(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  const asker = await server(t, machines.a, apiA, { client: CLAUDE_CLIENT, env: { PATH: process.env.PATH, CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION, CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_REMOTE_SESSION_ID: CLOUD_SESSION, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT } });
  const asked = ok(await asker.call("update_coordination_state", { initiative: INITIATIVE, expectedRevision: null, changes: { gateOperations: [
    { op: "ask", kind: "decision", question: "Keep the old export layout?", context: "Two scripts read it.", artifacts: [], options: [{ id: "keep", label: "Keep", consequence: "Both layouts." }, { id: "drop", label: "Drop", consequence: "New layout only." }], recommended: { option: "keep", reason: "Both scripts read it." } }
  ] } }));
  const id = asked.openedGates[0].id;
  const { syncRecordStoreNow } = await import("../../dist/server/workflow/record-store-sync.mjs");
  await syncRecordStoreNow(machines.storeA);
  await syncRecordStoreNow(machines.storeB);
  const review = await reviewBrowser(t, apiA);
  return { machines, apiA, apiB, stub, id, review, syncA: () => syncRecordStoreNow(machines.storeA), syncB: () => syncRecordStoreNow(machines.storeB) };
}

const record = (machines, id) => {
  const text = remoteFile(machines.remote, `initiatives/${INITIATIVE}/continuations/${id}.json`);
  return text ? JSON.parse(text) : null;
};

test("clauses 17, 18: the other computer of the person continues an answer that arrived through the store, once", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const { machines, apiB, stub, id, review, syncA, syncB } = await shared(t);
  const phone = await otherComputer(t, { env: { ...IN_CLOUD, PRISM_REVIEW_APP_DIR: machines.b.app } });
  const answered = await phone.answer(apiB, `gate:${INITIATIVE}/${id}`, { choice: "drop" });
  assert.equal(answered.continuation.state, "pending");
  await syncB();
  await syncA();
  await eventually(async () => { await browserRequest(review, "/api/entity?ref=attention"); return stub.wakes().length === 1; }, 60000, "this computer wakes the cloud session");
  assert.deepEqual(stub.wakes()[0].slice(-2), ["--cloud", CLOUD_SESSION]);
  await eventually(() => record(machines, id)?.state === "delivered", 60000, "the delivered continuation reaching the store's remote");
  await syncB();
  await browserRequest(review, "/api/entity?ref=attention");
  await pause(800, "a continued answer must not be continued again, which no event signals");
  assert.equal(stub.wakes().length, 1, "exactly one wake was sent");
});

test("clauses 18, 19: a claim of another computer that reached the store first keeps this computer from continuing", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const { machines, apiB, stub, id, review, syncA, syncB } = await shared(t);
  const phone = await otherComputer(t, { env: { ...IN_CLOUD, PRISM_REVIEW_APP_DIR: machines.b.app } });
  await phone.answer(apiB, `gate:${INITIATIVE}/${id}`, { choice: "drop" });
  const file = path.join(machines.storeB, "initiatives", INITIATIVE, "continuations", `${id}.json`);
  const pending = JSON.parse(readFileSync(file, "utf8"));
  await writeFile(file, `${JSON.stringify({ ...pending, state: "claimed", kind: "wake", at: new Date().toISOString(), machine: { id: "machine-fedcba9876543210", host: "studio" }, nonce: "fedcba9876543210fedcba9876543210" }, null, 2)}\n`);
  await syncB();
  await syncA();
  await browserRequest(review, "/api/entity?ref=attention");
  await pause(1500, "a claimed answer must start nothing here, which no event signals");
  assert.deepEqual(stub.wakes(), []);
  assert.equal(record(machines, id).machine.id, "machine-fedcba9876543210");
});
