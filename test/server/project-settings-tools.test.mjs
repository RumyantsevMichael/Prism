import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { eventually, exists, git, isolateGit, ok, refused, server, syncedWorkspace, workspace } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/project-settings.md §3, §5.
// Contract: docs/plans/workspace-management/slice.md clauses 8, 9, 13 to 16; each test names the clauses it checks at the start of its title.
// Project-wide settings are kept once in the workspace's store, and agents change settings through update_project_settings.

await isolateGit();

const revision = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const byKey = (answer) => Object.fromEntries(answer.settings.map((setting) => [setting.key, setting]));
const yamlConfig = (name, store = "../store", extra = "") => `schemaVersion: 1\nrepository: ${name}\nstore: ${store}\nstack:\n  testCommand: node check.mjs\n${extra}`;

/** A committed checkout named name in the machine's folder, holding the given files under .prism/. */
async function checkout(machine, name, files) {
  const root = path.join(machine.parent, name);
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, "check.mjs"), "process.exit(0);\n");
  for (const [file, content] of Object.entries(files)) await writeFile(path.join(root, ".prism", file), content);
  git(root, "init", "-q", "-b", "main");
  git(root, "remote", "add", "origin", `https://github.com/acme/${name}.git`);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "configure Prism");
  return realpath(root);
}

async function read(prism) {
  return ok(await prism.call("get_project_settings", {}));
}

async function set(prism, operations, expectedRevision) {
  const current = expectedRevision ?? (await read(prism)).revision;
  return prism.call("update_project_settings", { expectedRevision: current, operations });
}

test("clauses 13, 14: update_project_settings writes a project-wide setting to the store and a code-bound one to the checkout's file, and answers the new settings", async (context) => {
  const machine = await workspace(context);
  const root = await checkout(machine, "api", { "workflow.yaml": yamlConfig("api") });
  const prism = await server(context, machine, root);
  const before = await read(prism);
  assert.equal(before.revision.store, null, "the store holds no project-wide record yet");
  const answer = ok(await set(prism, [
    { op: "set", key: "project.product.name", value: "Exports" },
    { op: "set", key: "project.constraints", value: "- Never log customer data.\n- Keep one sentence per line." },
    { op: "set", key: "stack.languages", value: "TypeScript" }
  ], before.revision));
  assert.deepEqual(answer.written, { repository: true, store: true });
  const settings = byKey(answer);
  assert.deepEqual([settings["project.product.name"].value, settings["project.product.name"].source, settings["project.product.name"].kept], ["Exports", "store", "store"]);
  assert.equal(settings["project.constraints"].value, "- Never log customer data.\n- Keep one sentence per line.");
  assert.deepEqual([settings["stack.languages"].value, settings["stack.languages"].source], ["TypeScript", "file"]);
  const file = await readFile(path.join(root, ".prism", "workflow.yaml"), "utf8");
  assert.match(file, /languages: TypeScript/);
  assert.equal(file.includes("Exports"), false, "a project-wide setting never reaches the checkout while the workspace has a store");
  assert.equal(answer.revision.repository, revision(file));
  assert.notEqual(answer.revision.store, null);
  assert.equal(git(root, "status", "--porcelain", "--", ".prism/workflow.yaml"), "M .prism/workflow.yaml", "the change stays uncommitted");
  const cleared = ok(await set(prism, [{ op: "set", key: "project.product.name", value: null }], answer.revision));
  assert.deepEqual([byKey(cleared)["project.product.name"].value, byKey(cleared)["project.product.name"].source], [null, "default"]);
  assert.notEqual(cleared.revision.store, answer.revision.store, "every store write changes its revision");
});

test("clauses 8, 9: every repository of the store reads the one project-wide value, a YAML file's own project key is ignored, and a Markdown configuration keeps its own", async (context) => {
  const machine = await workspace(context);
  const api = await checkout(machine, "api", { "workflow.yaml": yamlConfig("api") });
  const web = await checkout(machine, "web", { "workflow.yaml": yamlConfig("web", "../store", "project:\n  tracker:\n    system: Jira\n") });
  const legacy = await checkout(machine, "docs", { "workflow.md": "## Workspace\n- Store: ../store\n- Repository: docs\n\n## Tracker\n- System: Linear\n" });
  ok(await set(await server(context, machine, api), [{ op: "set", key: "project.tracker.kind", value: "github" }]));
  const fromWeb = await read(await server(context, machine, web));
  assert.equal(byKey(fromWeb)["project.tracker.kind"].value, "github");
  assert.equal(byKey(fromWeb)["project.tracker.kind"].source, "store");
  assert.ok(fromWeb.diagnostics.some((item) => item.code === "project_settings_in_store"), JSON.stringify(fromWeb.diagnostics));
  const fromLegacy = await read(await server(context, machine, legacy));
  assert.equal(byKey(fromLegacy)["project.tracker.kind"].value, "linear", "a Markdown configuration reads its own value as before");
  assert.equal(byKey(fromLegacy)["project.tracker.kind"].source, "file");
});

test("clause 9: store sync carries a project-wide change to another machine that shares the store", { timeout: 120000 }, async (context) => {
  const shared = await syncedWorkspace(context);
  const a = await checkout(shared.a, "api", { "workflow.yaml": yamlConfig("api", "../store-a", "storeSync: on\n") });
  const b = await checkout({ ...shared.b, parent: path.join(shared.parent, "machine-b") }, "api", { "workflow.yaml": yamlConfig("api", "../../store-b", "storeSync: on\n") });
  const first = await server(context, shared.a, a);
  ok(await set(first, [{ op: "set", key: "project.commits.scopes", value: "api, web, docs" }]));
  const second = await server(context, shared.b, b);
  const value = await eventually(async () => JSON.stringify(byKey(await read(second))["project.commits.scopes"].value) === JSON.stringify(["api", "web", "docs"]), 90000, "the other machine reads the change");
  assert.ok(value);
});

test("clause 15: a stale revision, an unknown key, an invalid value, and a set on a Markdown configuration are refused and change nothing", async (context) => {
  const machine = await workspace(context);
  const root = await checkout(machine, "api", { "workflow.yaml": yamlConfig("api") });
  const prism = await server(context, machine, root);
  const before = await read(prism);
  const file = path.join(root, ".prism", "workflow.yaml");
  const bytes = await readFile(file, "utf8");
  await writeFile(file, `${bytes}# a teammate's note\n`);
  const stale = refused(await set(prism, [{ op: "set", key: "stack.languages", value: "Go" }], before.revision), "settings_changed");
  assert.equal(stale.data.revision.repository, revision(`${bytes}# a teammate's note\n`));
  await writeFile(file, bytes);
  const unknown = refused(await set(prism, [{ op: "set", key: "stack.compiler", value: "tsc" }]), "setting_unknown");
  assert.equal(unknown.data.key, "stack.compiler");
  const invalid = refused(await set(prism, [{ op: "set", key: "stack.languages", value: "Go" }, { op: "set", key: "paths.plans", value: "/etc/plans" }]), "setting_invalid");
  assert.deepEqual([invalid.data.key, invalid.data.rule], ["paths.plans", "path_absolute"]);
  assert.equal(await readFile(file, "utf8"), bytes, "a refused update writes none of its operations");
  const notNeeded = refused(await set(prism, [{ op: "convert" }]), "conversion_not_needed");
  assert.ok(notNeeded);
  const legacy = await checkout(machine, "docs", { "workflow.md": "## Paths\n- Plans: docs/plans\n" });
  const markdown = await server(context, machine, legacy);
  refused(await set(markdown, [{ op: "set", key: "stack.languages", value: "Go" }]), "conversion_required");
  assert.equal(await exists(path.join(legacy, ".prism", "workflow.yaml")), false);
});

test("clause 14: a set in a checkout without a configuration creates the YAML file with schemaVersion 1", async (context) => {
  const machine = await workspace(context);
  const root = await checkout(machine, "api", {});
  const prism = await server(context, machine, root);
  const answer = ok(await set(prism, [{ op: "set", key: "stack.testCommand", value: "node check.mjs" }, { op: "set", key: "project.product.name", value: "Exports" }]));
  assert.deepEqual(answer.written, { repository: true, store: false });
  assert.equal(answer.format, "yaml");
  const file = await readFile(path.join(root, ".prism", "workflow.yaml"), "utf8");
  assert.match(file, /^schemaVersion: 1\n/);
  assert.match(file, /testCommand: node check\.mjs/);
  assert.match(file, /name: Exports/, "without a store the project-wide setting is written under project in the file");
  assert.equal(byKey(answer)["project.product.name"].kept, "repository");
});

test("clause 13: an empty operation list and a convert beside a set are refused", async (context) => {
  const machine = await workspace(context);
  const root = await checkout(machine, "api", { "workflow.yaml": yamlConfig("api") });
  const prism = await server(context, machine, root);
  const listed = ok(await prism.call("get_project_settings", {}));
  assert.ok(listed);
  const empty = await prism.call("update_project_settings", { expectedRevision: listed.revision, operations: [] });
  assert.ok(empty.error, "an empty operation list is refused");
  const mixed = await prism.call("update_project_settings", { expectedRevision: listed.revision, operations: [{ op: "convert" }, { op: "set", key: "stack.languages", value: "Go" }] });
  assert.ok(mixed.error, "a convert stands alone");
});
