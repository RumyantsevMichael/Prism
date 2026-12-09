import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { git, isolateGit, ok, refused, server, workspace } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/project-settings.md §25, §26, §27.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 8 to 13; each test names the clauses it checks at the start of its title.
// Every setting describes itself, tracker labels and commit scopes are lists of separate values, and the tracker is a kind with an address that fits it.

await isolateGit();

const byKey = (answer) => Object.fromEntries(answer.settings.map((setting) => [setting.key, setting]));
const yamlConfig = (extra = "") => `schemaVersion: 1\nrepository: api\nstore: ../store\n${extra}`;

// The labels and descriptions that the settings window shows, as the approved mockup gives them.
const SHOWN = {
  "project.product.name": ["Product name", "The name agents use for what you are building, in plans and in documentation."],
  "project.product.description": ["What it does", "One or two sentences. Agents read it to understand who the product is for."],
  "project.tracker.kind": ["Issue tracker", "Where bugs and follow-ups are filed. Agents open and link issues here."],
  "project.tracker.address": ["Project address", "The address of this project in the issue tracker, such as https://github.com/acme/exports/issues."],
  "project.tracker.labels": ["Issue labels", "Labels agents put on the issues they file. Press Enter to add one."],
  "project.commits.scopes": ["Commit scopes", "The scopes agents may write in commit messages, as in fix(exports): … Leave it empty to let agents choose."],
  "project.commits.notes": ["Commit rules", "Anything else agents must follow when they write a commit message."],
  "project.constraints": ["Constraints", "Rules every agent must keep, one per line. They apply to every repository of the workspace."],
  "project.runStatistics.collection": ["Run statistics", "Whether Prism records how long each agent run took and how many tokens it used, so you can compare runs."],
  verification: ["How to check a change", "Anything an agent should do to check its work beyond the tests, such as a manual step. Prism finds the tests itself."],
  components: ["Components", "The parts of this repository that agents plan and test on their own, such as a service or a package. A repository with none is one component."],
  "stack.languages": ["Languages", "Found by Prism from the repository's files."]
};

/** A committed checkout of api holding the given files under .prism/. */
async function checkout(machine, files) {
  const root = path.join(machine.parent, "api");
  await mkdir(path.join(root, ".prism"), { recursive: true });
  for (const [file, content] of Object.entries(files)) await writeFile(path.join(root, ".prism", file), content);
  git(root, "init", "-q", "-b", "main");
  git(root, "remote", "add", "origin", "https://github.com/acme/api.git");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "configure Prism");
  return realpath(root);
}

async function setup(context, files = { "workflow.yaml": yamlConfig() }) {
  const machine = await workspace(context);
  const root = await checkout(machine, files);
  const prism = await server(context, machine, root);
  const read = async () => ok(await prism.call("get_project_settings", {}));
  const set = async (operations) => prism.call("update_project_settings", { expectedRevision: (await read()).revision, operations });
  return { machine, root, prism, read, set };
}

test("clause 8: every setting carries a description, and the settings the window shows carry the mockup's labels and descriptions", async (context) => {
  const { read } = await setup(context);
  const answer = await read();
  for (const setting of answer.settings) assert.ok(typeof setting.description === "string" && setting.description.trim().length > 20, `${setting.key} describes itself: ${JSON.stringify(setting.description)}`);
  const settings = byKey(answer);
  for (const [key, [label, description]] of Object.entries(SHOWN)) {
    assert.ok(settings[key], `${key} is a setting`);
    assert.deepEqual([settings[key].label, settings[key].description], [label, description], key);
  }
});

test("clause 9: the tracker is a kind followed by an address in place of the system, and labels and scopes hold lists", async (context) => {
  const { read, set } = await setup(context);
  const keys = (await read()).settings.map((setting) => setting.key);
  assert.equal(keys.includes("project.tracker.system"), false);
  const kind = keys.indexOf("project.tracker.kind");
  assert.ok(kind > keys.indexOf("project.product.description"), "the kind keeps the tracker's place");
  assert.deepEqual(keys.slice(kind, kind + 3), ["project.tracker.kind", "project.tracker.address", "project.tracker.labels"]);
  const answer = ok(await set([
    { op: "set", key: "project.tracker.kind", value: "github" },
    { op: "set", key: "project.tracker.address", value: "https://github.com/acme/exports/issues" },
    { op: "set", key: "project.tracker.labels", value: ["type:bug", "type:enhancement", "area:exports"] },
    { op: "set", key: "project.commits.scopes", value: ["exports", "signing"] }
  ]));
  const settings = byKey(answer);
  assert.deepEqual(settings["project.tracker.labels"].value, ["type:bug", "type:enhancement", "area:exports"], "the order is kept");
  assert.deepEqual(settings["project.commits.scopes"].value, ["exports", "signing"]);
  assert.deepEqual([settings["project.tracker.kind"].value, settings["project.tracker.address"].value], ["github", "https://github.com/acme/exports/issues"]);
  const empty = ok(await set([{ op: "set", key: "project.commits.scopes", value: [] }]));
  assert.equal(byKey(empty)["project.commits.scopes"].value, null, "the empty list reads as null");
  for (const kindValue of ["bitbucket", "GitHub"]) {
    const bad = refused(await set([{ op: "set", key: "project.tracker.kind", value: kindValue }]), "setting_invalid");
    assert.equal(bad.data?.key ?? bad.key, "project.tracker.kind", kindValue);
  }
});

test("clauses 9, 10: a list item and a tracker address that break their rules are refused with the rule", async (context) => {
  const { set } = await setup(context);
  for (const items of [["type:bug", "type:bug"], [" padded"], ["two\nlines"], [""], ["x".repeat(101)]]) {
    const answer = refused(await set([{ op: "set", key: "project.tracker.labels", value: items }]), "setting_invalid");
    assert.equal((answer.data ?? answer).rule, "list_item", JSON.stringify(items));
  }
  const accepted = [
    ["github", "https://github.com/acme/exports"], ["github", "https://github.com/acme/exports/issues"],
    ["gitlab", "https://gitlab.com/acme/tools/exports"], ["gitlab", "https://gitlab.example.com/acme/exports/-/issues"],
    ["jira", "https://acme.atlassian.net/browse/EXP"], ["jira", "https://jira.acme.example/projects/EXP_2/summary"], ["jira", "https://acme.atlassian.net/jira/software/projects/EXP/boards/1"],
    ["linear", "https://linear.app/acme/team/EXP/active"], ["linear", "https://linear.app/acme/project/exports-1a2b"],
    ["other", "https://tracker.acme.example/anything"]
  ];
  for (const [kind, address] of accepted) ok(await set([{ op: "set", key: "project.tracker.kind", value: kind }, { op: "set", key: "project.tracker.address", value: address }]));
  const rejected = [
    ["github", "https://github.com/acme"], ["github", "http://github.com/acme/exports"], ["github", "https://github.com/acme/exports/pulls"], ["github", "https://user:token@github.com/acme/exports"],
    ["gitlab", "https://gitlab.com/exports"], ["jira", "https://acme.atlassian.net/browse/exp"], ["jira", "https://acme.atlassian.net/issues"],
    ["linear", "https://linear.example/acme/team/EXP"], ["other", "https://tracker.acme.example/x?token=1"], ["other", "ftp://tracker.acme.example/"]
  ];
  for (const [kind, address] of rejected) {
    const answer = refused(await set([{ op: "set", key: "project.tracker.kind", value: kind }, { op: "set", key: "project.tracker.address", value: address }]), "setting_invalid");
    assert.equal((answer.data ?? answer).rule, "tracker_address", `${kind} ${address}`);
  }
  ok(await set([{ op: "set", key: "project.tracker.kind", value: null }, { op: "set", key: "project.tracker.address", value: null }]));
  const orphan = refused(await set([{ op: "set", key: "project.tracker.address", value: "https://github.com/acme/exports" }]), "setting_invalid");
  assert.equal((orphan.data ?? orphan).rule, "tracker_address", "an address without a kind is refused");
});

test("clause 11: a Markdown configuration's tracker, labels, and scopes read as a kind, an address, and lists", async (context) => {
  const markdown = "# Workflow config\n\n## Workspace\n- Store: ../store\n- Repository: api\n\n## Tracker\n- System: GitHub issues\n- Address: https://github.com/acme/exports/issues\n- Labels: type:bug, area:exports ,, type:enhancement\n\n## Commits\n- Scopes: free-form\n";
  const { read } = await setup(context, { "workflow.md": markdown });
  const settings = byKey(await read());
  assert.equal(settings["project.tracker.kind"].value, "github");
  assert.equal(settings["project.tracker.address"].value, "https://github.com/acme/exports/issues");
  assert.deepEqual(settings["project.tracker.labels"].value, ["type:bug", "area:exports", "type:enhancement"]);
  assert.equal(settings["project.commits.scopes"].value, null, "free-form reads as no list");
  for (const [system, kind] of [["Jira", "jira"], ["linear", "linear"], ["GitLab issues", "gitlab"], ["Our own board", "other"]]) {
    const other = await setup(context, { "workflow.md": markdown.replace("GitHub issues", system).replace("- Address: https://github.com/acme/exports/issues\n", "") });
    assert.equal(byKey(await other.read())["project.tracker.kind"].value, kind, system);
  }
});

test("clause 11: a YAML file's legacy tracker system reads as a kind while the file holds no kind", async (context) => {
  const { read } = await setup(context, { "workflow.yaml": "schemaVersion: 1\nrepository: api\nproject:\n  tracker:\n    system: Linear\n    labels: [bug, chore]\n" });
  const settings = byKey(await read());
  assert.deepEqual([settings["project.tracker.kind"].value, settings["project.tracker.address"].value], ["linear", null]);
  assert.deepEqual(settings["project.tracker.labels"].value, ["bug", "chore"]);
});

test("clause 12: a conversion writes the kind, address, and lists, and keeps a system line that names no kind exactly in the notes", async (context) => {
  const markdown = "# Workflow config\n\n## Workspace\n- Repository: api\n\n## Tracker\n- System: GitHub issues plus a spreadsheet\n- Labels: bug, chore\n\n## Commits\n- Scopes: api, web\n";
  const { root, read, prism } = await setup(context, { "workflow.md": markdown });
  const before = await read();
  ok(await prism.call("update_project_settings", { expectedRevision: before.revision, operations: [{ op: "convert" }] }));
  const after = await read();
  const settings = byKey(after);
  assert.equal(settings["project.tracker.kind"].value, "github");
  assert.deepEqual(settings["project.tracker.labels"].value, ["bug", "chore"]);
  assert.deepEqual(settings["project.commits.scopes"].value, ["api", "web"]);
  const tracker = after.notes.find((note) => note.section === "Tracker");
  assert.ok(tracker && tracker.text.includes("System: GitHub issues plus a spreadsheet"), `the system line is kept: ${JSON.stringify(after.notes)}`);
  const file = await readFile(path.join(root, ".prism", "workflow.yaml"), "utf8");
  assert.equal(file.includes("system:"), false, "the converted file holds no legacy system key");
});

test("clause 13: a list setting given as a string is split as a Markdown line is", async (context) => {
  const { set } = await setup(context);
  const answer = ok(await set([{ op: "set", key: "project.commits.scopes", value: "api, web\ndocs" }]));
  assert.deepEqual(byKey(answer)["project.commits.scopes"].value, ["api", "web", "docs"]);
});
