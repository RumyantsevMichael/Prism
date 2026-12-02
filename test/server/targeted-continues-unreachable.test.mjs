import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { browserRequest, checkout, eventually, isolateGit, ok, remoteFile, reviewBrowser, server, syncedWorkspace } from "./fixtures/workspace-artifacts.mjs";
import { controlledPath } from "./fixtures/launched-sessions.mjs";
import { ACCOUNT, CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_SESSION, IN_CLOUD, claudeConfig } from "./fixtures/answer-continues.mjs";
import { goesTo, machineOf, otherComputer } from "./fixtures/answer-targets.mjs";
import { pause } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §40, §41.
// Contract: docs/plans/answer-continues-work/remote-answer-continues/slice.md clauses 15, 16.
// While the record store's remote cannot be reached, an answer that waits for this computer is claimed and put back once per look,
// and the syncs that the claim and its undo schedule, which fail too, do not start another look, so the store gains no endless commits.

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

test("clause 16: an unreachable remote leaves a waiting answer claimed and put back once per look, not after every failed sync", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const machines = await syncedWorkspace(t);
  const apiA = await checkout(machines.a, "api");
  const apiB = await checkout({ ...machines.b, parent: path.join(machines.parent, "b"), storeSetting: "../../store-b" }, "api");
  const stub = await stubClaude(machines.parent);
  const saved = { PATH: process.env.PATH, PRISM_REVIEW_APP_DIR: process.env.PRISM_REVIEW_APP_DIR, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  process.env.PATH = controlledPath(stub.bin, process.env.PATH);
  process.env.PRISM_REVIEW_APP_DIR = machines.a.app;
  process.env.CLAUDE_CONFIG_DIR = await claudeConfig(machines.parent, ACCOUNT);
  for (const name of ["CLAUDE_CODE_REMOTE", "CLAUDE_CODE_REMOTE_SESSION_ID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ACCOUNT_UUID"]) delete process.env[name];
  const sync = await import("../../dist/server/workflow/record-store-sync.mjs");
  t.after(() => {
    sync.configureRecordSync({ debounceMs: 5000 });
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });
  const asker = await server(t, machines.a, apiA, { client: CLAUDE_CLIENT, env: { PATH: process.env.PATH, CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION, CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_REMOTE_SESSION_ID: CLOUD_SESSION, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT } });
  const asked = ok(await asker.call("update_coordination_state", { initiative: INITIATIVE, expectedRevision: null, changes: { gateOperations: [
    { op: "ask", kind: "decision", question: "Keep the old export layout?", context: "Two scripts read it.", artifacts: [], options: [{ id: "keep", label: "Keep", consequence: "Both layouts." }, { id: "drop", label: "Drop", consequence: "New layout only." }], recommended: { option: "keep", reason: "Both scripts read it." } }
  ] } }));
  const id = asked.openedGates[0].id;
  const review = await reviewBrowser(t, apiA);
  const here = machineOf(machines.a.app);
  await eventually(async () => { await sync.syncRecordStoreNow(machines.storeA); return Boolean(machineOf(machines.a.app) && remoteFile(machines.remote, `computers/${machineOf(machines.a.app)}.json`)); }, 60000, "this computer's record reaching the store's remote");
  await sync.syncRecordStoreNow(machines.storeB);
  const phone = await otherComputer(t, { env: { ...IN_CLOUD, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT, PRISM_REVIEW_APP_DIR: machines.b.app } });
  await phone.answer(apiB, `gate:${INITIATIVE}/${id}`, { choice: "drop", goesTo: goesTo("wake", here ?? machineOf(machines.a.app)) });
  await sync.syncRecordStoreNow(machines.storeB);
  // The answer reaches this computer's clone through a pull that its own look does not follow, and then the remote goes away.
  execFileSync("git", ["-C", machines.storeA, "pull", "-q", "--no-rebase", "origin", "main"]);
  execFileSync("git", ["-C", machines.storeA, "remote", "set-url", "origin", path.join(machines.parent, "gone.git")]);
  sync.configureRecordSync({ debounceMs: 100 });
  const file = `initiatives/${INITIATIVE}/continuations/${id}.json`;
  const commits = () => Number(execFileSync("git", ["-C", machines.storeA, "rev-list", "--count", "HEAD", "--", file], { encoding: "utf8" }).trim());
  const before = commits();
  await browserRequest(review, "/api/entity?ref=attention");
  await pause(4000, "the syncs that a failed claim schedules must not start another claim, which no event signals");
  assert.deepEqual(stub.wakes(), [], "nothing continues while the remote cannot confirm the claim");
  assert.ok(commits() - before <= 2, `one look claims and puts back the answer at most once, but the store gained ${commits() - before} commits of its record`);
  assert.equal(JSON.parse(readFileSync(path.join(machines.storeA, file), "utf8")).state, "pending", "the answer still waits for this computer");
});
