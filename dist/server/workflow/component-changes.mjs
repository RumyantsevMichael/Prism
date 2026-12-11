// Generated from src/server/workflow/component-changes.mts by scripts/native-build/compile.mjs.
import path from "node:path";
import { COMPONENT_NAME, componentPath } from "./components.mjs";
import { SLUG_PATTERN } from "./initiative-graph.mjs";
class ComponentChangeError extends Error {
  constructor(message, line) {
    super(message);
    this.name = "ComponentChangeError";
    this.code = "component_changes_invalid";
    this.line = line;
  }
}
const MANIFESTS = /* @__PURE__ */ new Set(["package.json", "Cargo.toml", "go.mod"]);
const NAME = "`([^`]+)`";
const FORMS = [
  ["add", new RegExp(`^-\\s+add\\s+${NAME}\\s+${NAME}\\s+for\\s+${NAME}\\s*:\\s*(\\S.*)$`)],
  ["remove", new RegExp(`^-\\s+remove\\s+${NAME}\\s+for\\s+${NAME}\\s*:\\s*(\\S.*)$`)],
  ["rename", new RegExp(`^-\\s+rename\\s+${NAME}\\s+to\\s+${NAME}\\s+for\\s+${NAME}\\s*:\\s*(\\S.*)$`)]
];
const FORM_TEXT = "- add `<name>` `<folder>` for `<slice>`: <reason>, - remove `<name>` for `<slice>`: <reason>, or - rename `<old>` to `<new>` for `<slice>`: <reason>";
function sectionLines(text, heading) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `## ${heading.toLowerCase()}`);
  if (start < 0) return null;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    body.push(line);
  }
  return body;
}
function parseComponentChanges(text) {
  const lines = sectionLines(text ?? "", "Component changes");
  if (lines === null) return [];
  const changes = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim() === "") continue;
    const form = FORMS.map(([change2, pattern]) => [change2, pattern.exec(line)]).find(([, match2]) => match2 !== null);
    if (!form) throw new ComponentChangeError(`The Component changes line ${JSON.stringify(line)} is not one of ${FORM_TEXT}.`, line);
    const [change, match] = form;
    const parts = match.slice(1).map((item) => item.trim());
    const [names, folder, slice, reason] = change === "add" ? [[parts[0]], parts[1], parts[2], parts[3]] : change === "remove" ? [[parts[0]], null, parts[1], parts[2]] : [[parts[0], parts[1]], null, parts[2], parts[3]];
    const badName = names.find((name) => !COMPONENT_NAME.test(name));
    if (badName !== void 0) throw new ComponentChangeError(`The Component changes line ${JSON.stringify(line)} names ${JSON.stringify(badName)}, which is not lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit.`, line);
    const normalized = folder === null ? null : componentPath(folder);
    if (folder !== null && normalized === null) throw new ComponentChangeError(`The Component changes line ${JSON.stringify(line)} names the folder ${JSON.stringify(folder)}, which is not a project-relative path.`, line);
    if (!SLUG_PATTERN.test(slice)) throw new ComponentChangeError(`The Component changes line ${JSON.stringify(line)} names ${JSON.stringify(slice)}, which is not a slice slug.`, line);
    changes.push({ change, component: names.at(-1), folder: normalized, from: change === "rename" ? names[0] : null, slice, reason, line });
  }
  return changes;
}
const manifestFolder = (file) => {
  const normalized = file.replace(/\/$/, "");
  if (!MANIFESTS.has(path.posix.basename(normalized))) return null;
  const folder = path.posix.dirname(normalized);
  return folder === "." ? "" : folder;
};
function missingComponentChanges(plan, declaration) {
  const added = new Set(plan.changes.filter((item) => item.change === "add").map((item) => item.folder));
  const named = new Set(plan.changes.filter((item) => item.change !== "add").map((item) => item.from ?? item.component));
  const missing = [];
  for (const slice of plan.slices) {
    for (const change of slice.changes) {
      const folder = manifestFolder(change.path);
      if (folder === null) continue;
      const owner = declaration.declared.find((component) => component.folder === folder);
      if (change.action === "add" && folder !== "" && !owner && !added.has(folder)) missing.push({ slice: slice.slug, path: change.path, change: "add" });
      if (change.action === "remove" && owner && !named.has(owner.name)) missing.push({ slice: slice.slug, path: change.path, change: "remove" });
    }
  }
  return missing;
}
function changedItems(items, changes, rootName, make) {
  let next = [...items];
  for (const item of changes) {
    const refuse = (reason) => new ComponentChangeError(`The component change ${item.line ? JSON.stringify(item.line) : `${item.change} ${item.component}`} ${reason}`, item.line ?? null);
    const find = (name) => next.find((component) => component.name === name);
    if (item.change === "add") {
      const existing = find(item.component);
      if (existing && existing.folder === item.folder) continue;
      if (existing || item.component === rootName) throw refuse(`adds ${item.component}, which is already a component of this repository.`);
      const other = next.find((component) => component.folder === item.folder);
      if (other) throw refuse(`adds a component at ${item.folder}, the folder of ${other.name}.`);
      next.push(make({ name: item.component, folder: item.folder, testCommand: null }));
    } else if (item.change === "remove") {
      next = next.filter((component) => component.name !== item.component);
    } else {
      const old = find(item.from);
      if (!old && find(item.component)) continue;
      if (!old) throw refuse(`renames ${item.from}, which is not a declared component of this repository.`);
      if (find(item.component) || item.component === rootName) throw refuse(`renames ${item.from} to ${item.component}, which is already a component of this repository.`);
      next = next.map((component) => component === old ? make({ ...component, name: item.component }) : component);
    }
  }
  return next;
}
function applyComponentChanges(declaration, changes) {
  const make = (item) => ({ name: item.name, identity: `${declaration.repository}/${item.name}`, folder: item.folder, testCommand: item.testCommand });
  for (const item of changes) {
    if (item.change === "remove" && !declaration.declared.some((component) => component.name === item.component)) {
      throw new ComponentChangeError(`The component change ${item.line ? JSON.stringify(item.line) : `remove ${item.component}`} removes ${item.component}, which is not a declared component of this repository.`, item.line ?? null);
    }
  }
  const declared = changedItems(declaration.declared, changes, declaration.root.name, make);
  const recorded = changes.map(({ change, component, folder, from, slice, reason }) => ({
    change,
    component,
    from,
    slice,
    reason,
    folder: folder ?? declaration.declared.find((item) => item.name === (from ?? component))?.folder ?? declared.find((item) => item.name === component)?.folder ?? null
  }));
  return { declaration: { ...declaration, declared, components: [declaration.root, ...declared] }, changes: recorded };
}
function undeclaredChanges(declaration, changes) {
  const named = (name) => declaration.declared.find((component) => component.name === name);
  return changes.filter((item) => {
    if (item.change === "remove") return named(item.component) !== void 0;
    if (item.change === "rename" && named(item.from)) return true;
    const component = named(item.component);
    return !component || item.folder !== null && component.folder !== item.folder;
  });
}
export {
  ComponentChangeError,
  applyComponentChanges,
  changedItems,
  missingComponentChanges,
  parseComponentChanges,
  undeclaredChanges
};
