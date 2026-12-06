import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { adrFile, eventually, git, isolateGit, networkStore, ok, place, requirementFile, server, startApp, storeCheckout, workspaceId, writeArtifact } from "./fixtures/workspace-view.mjs";
import { launch, playwright, settle, skip } from "./fixtures/kit-browser.mjs";

// Contract clauses 34-40 of the workspace-view design: the app shows every scope's artifacts together, by store location, with a filter and resolved links.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

// The links sit in the requirements file's Problem paragraph, its ninth line, since the file keeps its format.
const BILLING = requirementFile("Billing").replace("Something is missing.", "See [the plan](../plans/reports/slice.md), [the ledger](../ADRs/ledger.md), [shared](shared.md), [gone](missing.md), [the app](../../src/app.js), [old code](../../src/gone.js), and [the site](https://example.com/x.md).");

// One store with artifacts in the workspace scope, two repository scopes, and a component scope; the api checkout holds src/app.js, and the app has it registered.
async function combined(context, { register = true } = {}) {
  const where = await place(context);
  const store = await networkStore(where);
  const apiRoot = await storeCheckout(context, where, "api", store.url, { components: ["- billing: packages/billing"], files: { "src/app.js": "export const app = 1;\n" } });
  const webRoot = await storeCheckout(context, where, "web", store.url);
  const api = await server(context, where, apiRoot);
  const web = await server(context, where, webRoot);
  await writeArtifact(api, "docs/requirements/shared.md", requirementFile("Shared"));
  await writeArtifact(api, "docs/requirements/billing.md", BILLING, { scope: "repository" });
  await writeArtifact(api, "docs/plans/reports/slice.md", "# API reports\n", { scope: "repository" });
  await writeArtifact(api, "docs/ADRs/ledger.md", adrFile("Ledger"), { scope: "repository" });
  await writeArtifact(api, "docs/requirements/totals.md", requirementFile("Totals"), { scope: "component", component: "billing" });
  await writeArtifact(web, "docs/plans/reports/slice.md", "# Web reports\n", { scope: "repository" });
  const prism = await startApp(context, where);
  if (register) await prism.register(apiRoot);
  return { where, store, api, web, apiRoot, prism, id: workspaceId(store.identity) };
}

const STORED = [
  "store:repositories/api/adrs/ledger.md",
  "store:repositories/api/components/billing/requirements/totals.md",
  "store:repositories/api/plans/reports/slice.md",
  "store:repositories/api/requirements/billing.md",
  "store:repositories/web/plans/reports/slice.md",
  "store:requirements/shared.md"
];

test("clause 34: a workspace lists every scope's artifacts by store location, each with its scope", async (context) => {
  const { prism, id } = await combined(context);
  const index = (await prism.get(`/w/${id}/api/index`)).json;
  assert.deepEqual(index.artifacts.filter((ref) => ref.startsWith("store:")).sort(), STORED);
  assert.deepEqual(index.artifacts.filter((ref) => /^docs\/(requirements|plans|ADRs)\//.test(ref)), [], "no store artifact is listed by a checkout path");
  assert.equal(index.artifactScopes["store:repositories/web/plans/reports/slice.md"], "web");
  assert.equal(index.artifactScopes["store:repositories/api/components/billing/requirements/totals.md"], "api/billing");
  assert.deepEqual(index.scopes, [
    { kind: "workspace", label: "workspace", repository: null, component: null, artifacts: 1 },
    { kind: "repository", label: "api", repository: "api", component: null, artifacts: 3 },
    { kind: "component", label: "api/billing", repository: "api", component: "billing", artifacts: 1 },
    { kind: "repository", label: "web", repository: "web", component: null, artifacts: 1 }
  ]);
});

test("clause 35: a scope filter narrows the artifacts and keeps the workspace", async (context) => {
  const { prism, id } = await combined(context);
  const index = (await prism.get(`/w/${id}/api/index?scopes=web,workspace,mobile`)).json;
  assert.deepEqual(index.artifacts.filter((ref) => ref.startsWith("store:")).sort(), ["store:repositories/web/plans/reports/slice.md", "store:requirements/shared.md"]);
  assert.deepEqual(index.scopeFilter, ["web", "workspace"]);
  assert.deepEqual(index.unknownScopes, ["mobile"]);
  assert.equal(index.workspace.id, id);
});

// A second app that adds the same store from its URL alone, so the workspace has no registered checkout.
async function storeOnly(context) {
  const { store, where, id } = await combined(context, { register: false });
  // Checkout servers push store writes only after the record-sync debounce, so the add waits until the remote holds the artifacts it reads.
  const pushed = () => { try { for (const file of ["repositories/web/plans/reports/slice.md", "repositories/api/requirements/billing.md"]) git(store.bare, "cat-file", "-e", `main:artifacts/${file}`); return true; } catch { return false; } };
  await eventually(pushed, 15000, "the artifacts reaching the remote");
  const prism = await startApp(context, { ...where, app: `${where.app}-b` });
  await prism.grant();
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  return { prism, id };
}

test("clause 36: an artifact is read by its store identity, also in a workspace with no registered checkout", async (context) => {
  const { prism, id } = await storeOnly(context);
  const read = await prism.get(`/w/${id}/api/artifact?ref=${encodeURIComponent("store:repositories/web/plans/reports/slice.md")}`);
  assert.equal(read.status, 200, read.body);
  assert.equal(read.json.ref, "store:repositories/web/plans/reports/slice.md");
  assert.equal(read.json.location, "repositories/web/plans/reports/slice.md");
  assert.equal(read.json.scope.label, "web");
  assert.equal(read.json.content, "# Web reports\n");
  assert.equal((await prism.get(`/w/${id}/api/artifact?ref=${encodeURIComponent("store:requirements/none.md")}`)).status, 404);
});

test("clause 37: relative links resolve against the store location, then through checkout paths, and unresolved ones are counted", async (context) => {
  const { prism, id } = await combined(context);
  const read = (await prism.get(`/w/${id}/api/artifact?ref=${encodeURIComponent("store:repositories/api/requirements/billing.md")}`)).json;
  assert.deepEqual(read.links, [
    { line: 9, href: "../plans/reports/slice.md", target: "store:repositories/api/plans/reports/slice.md", resolved: true },
    { line: 9, href: "../ADRs/ledger.md", target: "store:repositories/api/adrs/ledger.md", resolved: true },
    { line: 9, href: "shared.md", target: "store:requirements/shared.md", resolved: true },
    { line: 9, href: "missing.md", target: null, resolved: false },
    { line: 9, href: "../../src/app.js", target: "code:api:src/app.js", resolved: true },
    { line: 9, href: "../../src/gone.js", target: null, resolved: false }
  ]);
  assert.equal(read.unresolvedLinks, 2);
});

test("clause 37: a link to a code file opens it from a registered checkout of the artifact's repository", async (context) => {
  const { prism, id } = await combined(context);
  const file = await prism.get(`/w/${id}/api/artifact?ref=${encodeURIComponent("code:api:src/app.js")}`);
  assert.equal(file.status, 200, file.body);
  assert.equal(file.json.ref, "code:api:src/app.js");
  assert.equal(file.json.repository, "api");
  assert.equal(file.json.content, "export const app = 1;\n");
  assert.equal((await prism.get(`/w/${id}/api/artifact?ref=${encodeURIComponent("code:api:src/gone.js")}`)).status, 404);
  assert.equal((await prism.get(`/w/${id}/api/artifact?ref=${encodeURIComponent("code:web:src/app.js")}`)).status, 404, "no registered checkout of web holds it");
});

test("clause 37: without a checkout of the artifact's repository, a link to a code file is not available on this machine and is not counted", async (context) => {
  const { prism, id } = await storeOnly(context);
  const read = (await prism.get(`/w/${id}/api/artifact?ref=${encodeURIComponent("store:repositories/api/requirements/billing.md")}`)).json;
  assert.deepEqual(read.links.filter((link) => link.href.startsWith("../../src/")), [
    { line: 9, href: "../../src/app.js", target: "code:api:src/app.js", resolved: null, reason: "code_not_available" },
    { line: 9, href: "../../src/gone.js", target: "code:api:src/gone.js", resolved: null, reason: "code_not_available" }
  ]);
  assert.deepEqual(read.links.find((link) => link.href === "missing.md"), { line: 9, href: "missing.md", target: null, resolved: false });
  assert.equal(read.unresolvedLinks, 1);
});

// Code content for every repository, settings clauses 3 and 7 of docs/plans/workspace-management/project-settings-screen/slice.md: the Code place opens a file only from the repository's clone,
// so a link to a file of api, whose registered remote no alias makes reachable, opens the file view's Unreachable notice with the message of api's code state, never the checkout's copy.
test("clause 38 and settings clause 7: the page labels each artifact with its scope, offers the scope filter, marks unresolved links, and a code link of a repository that cannot be cloned opens the Unreachable notice", { skip }, async (context) => {
  const { prism, id } = await combined(context);
  const browser = await launch(context);
  const page = await (await browser.newContext()).newPage();
  await page.goto(`${prism.viewer}/w/${id}/review?artifact=${encodeURIComponent("store:repositories/api/requirements/billing.md")}`);
  await settle(page);
  assert.ok(await page.locator("[data-scope-filter]").count() > 0, "the scope filter is shown");
  assert.ok((await page.locator("[data-scope-label]").allTextContents()).some((label) => label.includes("api")), "the artifact shows its scope label");
  const unresolved = page.locator('[data-link="unresolved"]');
  assert.equal(await unresolved.count(), 2);
  assert.match(await page.locator("body").innerText(), /link not found/);
  const code = page.locator('a[data-doc-link="code:api:src/app.js"]');
  assert.equal(await code.count(), 1, "the link to a checkout's code file opens it");
  assert.equal(await page.locator('[data-link="unavailable"]').count(), 0);
  const unreachable = await eventually(async () => (await prism.get(`/w/${id}/api/index`)).json?.repositories?.find((entry) => entry.name === "api" && entry.code?.state === "unreachable"), 30000, "api's clone failing");
  const flat = (text) => text.replace(/\s+/g, " ").trim();
  const reason = flat(unreachable.code.message);
  await code.click();
  await settle(page);
  const view = page.locator("#artifact");
  const shown = async () => flat(await view.innerText());
  await eventually(async () => (await shown()).includes(reason), 30000, "the file view gives the reason that api has no clone");
  assert.match(await shown(), /Unreachable/, "the file view names the state");
  assert.doesNotMatch(await shown(), /export const app = 1;|code content is off/i, "the file view shows no checkout copy or note about code content");
  assert.equal(await view.locator("prism-spinner").count(), 0, "the file view shows no spinner that never ends");
  assert.ok(playwright);
});

test("clause 38: in a workspace with no checkout of its repository, the page marks code links as not available on this machine", { skip }, async (context) => {
  const { prism, id } = await storeOnly(context);
  const browser = await launch(context);
  const page = await (await browser.newContext()).newPage();
  await page.goto(`${prism.viewer}/w/${id}/review?artifact=${encodeURIComponent("store:repositories/api/requirements/billing.md")}`);
  await settle(page);
  assert.equal(await page.locator('[data-link="unavailable"]').count(), 2);
  assert.match(await page.locator("body").innerText(), /not available on this machine/);
  assert.equal(await page.locator('[data-link="unresolved"]').count(), 1);
});

test("clause 39: a store without artifacts says that the repositories keep them in their checkouts", async (context) => {
  const where = await place(context);
  const store = await networkStore(where);
  const root = await storeCheckout(context, where, "api", store.url);
  const prism = await startApp(context, where);
  await prism.register(root);
  const index = (await prism.get(`/w/${workspaceId(store.identity)}/api/index`)).json;
  assert.equal(index.notes.length, 1);
  assert.match(index.notes[0].message ?? index.notes[0], /api/);
  assert.match(index.notes[0].message ?? index.notes[0], /checkouts/);
});

test("clause 40: a note on a store artifact from the workspace page targets its scope label and location", async (context) => {
  const { api, prism, id } = await combined(context);
  git(process.cwd(), "config", "--global", "user.name", "Ada Reviewer");
  git(process.cwd(), "config", "--global", "user.email", "ada@example.invalid");
  context.after(() => { git(process.cwd(), "config", "--global", "--unset", "user.name"); git(process.cwd(), "config", "--global", "--unset", "user.email"); });
  await prism.grant();
  const target = "artifact:api:requirements/billing.md";
  const listed = await prism.get(`/w/${id}/api/actions?target=${encodeURIComponent(target)}`);
  assert.equal(listed.status, 200, listed.body);
  const action = listed.json.actions.find((item) => item.id === "note.write");
  const applied = await prism.post(`/w/${id}/api/actions/apply`, { action: "note.write", target, input: { block: "0", text: "Looks right", mentions: "[]" }, revision: action.revision });
  assert.equal(applied.status, 200, applied.body);
  const read = ok(await api.call("get_artifact", { path: "docs/requirements/billing.md", scope: "repository" }));
  assert.deepEqual(read.notes.map((note) => [note.text, note.author.name, note.block.index]), [["Looks right", "Ada Reviewer", 0]]);
});
