import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { signedInClaudeAccount } from "../../dist/server/session/claude-account.mjs";
import { roadmapEntry } from "../../dist/server/workflow/shipped-history.mjs";

// A page reads the signed-in Claude account and the roadmap entry of each initiative many times a poll, so both keep what they parsed until their file changes.

const ACCOUNT_A = "11111111-2222-3333-4444-555555555555";
const ACCOUNT_B = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

test("the signed-in account follows each change of the Claude config, and a missing config has none", async (context) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "prism-claude-config-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: folder };
  const config = path.join(folder, ".claude.json");
  assert.equal(await signedInClaudeAccount(env), null);
  await writeFile(config, JSON.stringify({ oauthAccount: { accountUuid: ACCOUNT_A }, padding: "x".repeat(1000) }));
  assert.equal(await signedInClaudeAccount(env), ACCOUNT_A);
  assert.equal(await signedInClaudeAccount(env), ACCOUNT_A, "an unchanged config gives the same account");
  await writeFile(config, JSON.stringify({ oauthAccount: { accountUuid: ACCOUNT_B } }));
  assert.equal(await signedInClaudeAccount(env), ACCOUNT_B);
  await writeFile(config, JSON.stringify({}));
  assert.equal(await signedInClaudeAccount(env), null);
  await rm(config);
  assert.equal(await signedInClaudeAccount(env), null);
});

test("a roadmap entry follows each change of the roadmap record, and a caller that changes its entry changes no other caller's", async (context) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-roadmap-entries-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism/workflow.md"), "## Paths\n- Plans: docs/plans/\n- Roadmap: docs/roadmap.md\n");
  const roadmap = path.join(root, ".prism/roadmap.json");
  await writeFile(roadmap, JSON.stringify({ schemaVersion: 1, initiatives: [{ id: "reports", title: "Reports" }, { id: "reports", title: "Second" }] }));
  const { entry } = await roadmapEntry(root, "reports");
  assert.equal(entry.title, "Reports", "the first entry of an id is the entry, as the roadmap lists it");
  entry.title = "Changed by a caller";
  assert.equal((await roadmapEntry(root, "reports")).entry.title, "Reports");
  assert.equal((await roadmapEntry(root, "billing")).entry, undefined);
  await writeFile(roadmap, JSON.stringify({ schemaVersion: 1, initiatives: [{ id: "billing", title: "Billing" }] }));
  assert.equal((await roadmapEntry(root, "billing")).entry.title, "Billing");
  assert.equal((await roadmapEntry(root, "reports")).entry, undefined);
  await writeFile(roadmap, "{ \"initiatives\": [");
  assert.match((await roadmapEntry(root, "billing")).problem, /not valid JSON/);
});
