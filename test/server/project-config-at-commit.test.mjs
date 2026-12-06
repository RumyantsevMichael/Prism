import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, git, isolateGit, networkStore, place, startApp, storeCheckout, workspaceId } from "./fixtures/workspace-view.mjs";

// Requirements: docs/requirements/project-settings.md §2.
// Contract: docs/plans/workspace-management/slice.md clause 7; each test names the clause it checks at the start of its title.
// Where Prism reads a repository's configuration at a commit, here each branch's component declarations from the clone it keeps, a commit's own YAML file decides.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const MARKDOWN = "## Components\n- billing: packages/billing\n- web: packages/web\n";
const YAML = "schemaVersion: 1\ncomponents:\n  billing:\n    folder: packages/billing\n  shared:\n    folder: packages/shared\n";
const BROKEN = "schemaVersion: 1\ncomponents: [billing\n";

// A store workspace of the repository api, whose code remote holds main with only a Markdown configuration, yaml with a YAML file beside it, and broken-yaml with a YAML file that cannot be parsed.
async function codeWorkspace(context) {
  const where = await place(context);
  const store = await networkStore(where);
  const code = await bareRemote(where.parent, "api-code.git", {
    files: { ".prism/workflow.md": MARKDOWN, "packages/billing/total.js": "export const total = 0;\n" },
    branches: { yaml: { ".prism/workflow.yaml": YAML, "packages/shared/index.js": "export const shared = 1;\n" }, "broken-yaml": { ".prism/workflow.yaml": BROKEN } }
  });
  alias("https://github.com/acme/api.git", code);
  await storeCheckout(context, where, "api", store.url);
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  const id = workspaceId(store.identity);
  assert.equal((await prism.put(`/w/${id}/api/code/api`, { enabled: true })).status, 200);
  return { prism, id, code, where };
}

test("clause 7: each commit's components come from its own YAML file when it holds one, else from its Markdown file", { timeout: 90000 }, async (context) => {
  const { prism, id } = await codeWorkspace(context);
  const answer = await prism.get(`/w/${id}/api/code/components?repository=api`);
  assert.equal(answer.status, 200, answer.body);
  assert.deepEqual(answer.json.components, [
    { identity: "api/billing", folder: "packages/billing", branches: ["main", "yaml"] },
    { identity: "api/shared", folder: "packages/shared", branches: ["yaml"] },
    { identity: "api/web", folder: "packages/web", branches: ["main"] }
  ], "yaml declares billing and shared and ignores the Markdown file beside it, while main keeps its Markdown declaration");
});

test("clause 7: a commit whose YAML file cannot be read is a problem of that branch and does not fall back to its Markdown file", { timeout: 90000 }, async (context) => {
  const { prism, id } = await codeWorkspace(context);
  const answer = await prism.get(`/w/${id}/api/code/components?repository=api`);
  assert.equal(answer.status, 200, answer.body);
  assert.deepEqual(answer.json.problems.map((problem) => problem.branch), ["broken-yaml"]);
  assert.match(answer.json.problems[0].message, /workflow\.yaml/);
  for (const component of answer.json.components) assert.equal(component.branches.includes("broken-yaml"), false, `${component.identity} is not read from broken-yaml's Markdown file`);
});
