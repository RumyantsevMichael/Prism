import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// Requirements: docs/requirements/project-settings.md §15.
// Contract: docs/plans/workspace-management/slice.md clause 44; each test names the clauses it checks at the start of its title.
// Skills read and change project settings only through Prism's tools, and setup shares the screen's schema and locations through them.

const SKILLS = fileURLToPath(new URL("../../skills/", import.meta.url));
// The skills that read the project's settings before they work today.
const READERS = ["design", "implement", "review", "triage", "orchestrate", "ideate", "refactor", "write-adr", "write-contracts", "write-feature", "write-requirements", "write-step-definitions", "write-user-docs", "workflow"];

async function markdownFiles(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) found.push(...await markdownFiles(full));
    else if (entry.name.endsWith(".md")) found.push(full);
  }
  return found;
}

const skill = (name) => readFile(path.join(SKILLS, name, "SKILL.md"), "utf8");

test("clause 44: no skill names a configuration file or tells an agent where Prism keeps a setting", async () => {
  const offenders = [];
  for (const file of await markdownFiles(SKILLS)) {
    const text = await readFile(file, "utf8");
    text.split("\n").forEach((line, index) => {
      if (/\.prism\/workflow\.(md|ya?ml)|\bworkflow\.ya?ml\b|\bworkflow\.md\b/.test(line)) offenders.push(`${path.relative(SKILLS, file)}:${index + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], "skills name no Prism configuration file");
});

test("clause 44: every skill that reads the project's settings reads them with get_project_settings", async () => {
  for (const name of READERS) assert.match(await skill(name), /`get_project_settings`/, `${name} reads the settings through the tool`);
});

test("clause 44: setup writes settings only through the tools and offers a Markdown configuration's conversion", async () => {
  const setup = await skill("setup");
  assert.match(setup, /`update_project_settings`/);
  assert.match(setup, /`update_personal_settings`/);
  assert.match(setup, /convert/i, "setup offers the conversion");
  assert.match(setup, /preview|conversion/, "setup shows what the conversion moves before it converts");
  assert.doesNotMatch(setup, /```markdown\s*\n# Workflow config/, "setup carries no configuration file template to write by hand");
  assert.doesNotMatch(setup, /^\s*## (Paths|Stack|Workspace|Components)\s*$/m, "setup writes no configuration section itself");
  const description = /^description: "(.*)"$/m.exec(setup)?.[1] ?? "";
  assert.match(description, /Use when/, "the description keeps its trigger");
});

test("clause 44: the workflow skill's Common terms define project settings and their two kinds", async () => {
  const workflow = await skill("workflow");
  for (const term of ["Project setting", "Code-bound setting", "Project-wide setting"]) assert.match(workflow, new RegExp(`^\\| ${term} \\|`, "m"), `Common terms define ${term}`);
});
