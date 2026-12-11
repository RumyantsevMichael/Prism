// Generated from src/server/workflow/components.mts by scripts/native-build/compile.mjs.
import { REPOSITORY_NAME } from "./repository-names.mjs";
const COMPONENT_NAME = REPOSITORY_NAME;
const ROOT_NAME = "root";
class ComponentError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ComponentError";
    this.code = code;
    Object.assign(this, details);
  }
}
const label = (value) => value.replace(/\s*\(.*\)\s*$/, "").trim().toLowerCase();
const unquote = (value) => value.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
const none = (value) => value === "" || /^n\/a$/i.test(value);
const list = (value) => none(value.trim()) ? [] : value.split(",").map((item) => item.trim());
function componentPath(value) {
  const trimmed = value.trim().replace(/\/$/, "");
  if (trimmed === "" || trimmed.startsWith("/") || /[\\:]/.test(trimmed)) return null;
  return trimmed.split("/").some((segment) => segment === "" || segment === "." || segment === "..") ? null : trimmed;
}
const inside = (file, folder) => file === folder || file.startsWith(`${folder}/`);
function repositoryOf(lines) {
  for (const line of lines) {
    const entry = /^\s*-\s+([^:]+):\s*(.*?)\s*$/.exec(line);
    if (!entry || label(entry[1]) !== "repository") continue;
    const value = unquote(entry[2]);
    if (none(value)) return { name: ROOT_NAME };
    return COMPONENT_NAME.test(value) ? { name: value } : { line };
  }
  return { name: ROOT_NAME };
}
const invalid = (entry, reason) => new ComponentError("component_invalid", `The ## Components declaration in .prism/workflow.md is invalid: ${JSON.stringify(entry)} ${reason}`, { entry });
const invalidYaml = (entry, reason) => new ComponentError("component_invalid", `The components declaration in .prism/workflow.yaml is invalid: ${JSON.stringify(entry)} ${reason}`, { entry });
const NAME_RULE = "lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit.";
const yamlData = (config) => config?.format === "yaml" && config?.yaml?.data && typeof config.yaml.data === "object" ? config.yaml.data : null;
function yamlRepositoryOf(data) {
  const value = typeof data.repository === "string" ? data.repository.trim() : "";
  if (none(value)) return { name: ROOT_NAME };
  return COMPONENT_NAME.test(value) ? { name: value } : { entry: `repository: ${value}` };
}
function yamlDeclaration(data) {
  const repository = yamlRepositoryOf(data);
  if (repository.entry !== void 0) throw invalidYaml(repository.entry, `names the repository with a name that is not ${NAME_RULE}`);
  const stack = typeof data.stack?.testCommand === "string" ? data.stack.testCommand.trim() : "";
  const root = { name: repository.name, identity: `${repository.name}/${repository.name}`, folder: "", testCommand: none(stack) ? null : stack };
  const declared = [];
  const ignored = [];
  for (const [name, spec] of Object.entries(data.components ?? {})) {
    const entry = `components.${name}`;
    if (!COMPONENT_NAME.test(name)) throw invalidYaml(entry, `names a component with a name that is not ${NAME_RULE}`);
    const folder = typeof spec?.folder === "string" ? componentPath(spec.folder) : null;
    if (folder === null) throw invalidYaml(entry, "names a folder that is not a project-relative path.");
    if (name === root.name) throw invalidYaml(entry, `declares the name of the root component ${root.name}.`);
    const command = typeof spec?.testCommand === "string" ? spec.testCommand.trim() : "";
    const component = { name, identity: `${repository.name}/${name}`, folder, testCommand: none(command) ? null : command, line: entry, commandSet: true };
    const written = yamlEntries(spec?.dependsOn);
    if (written.length) ignored.push({ component: component.identity, dependsOn: written });
    declared.push(component);
  }
  const sharedPaths = [];
  for (const item of data.sharedPaths ?? []) {
    const shared = componentPath(item);
    if (shared === null) throw invalidYaml(`sharedPaths: ${item}`, "lists a shared path that is not a project-relative path.");
    sharedPaths.push(shared);
  }
  return { repository, root, declared, sharedPaths, ignored };
}
function yamlEntries(value) {
  const text = (item) => typeof item === "string" ? item.trim() : item === null || item === void 0 ? "" : typeof item === "object" ? JSON.stringify(item) : String(item);
  return (Array.isArray(value) ? value : [value]).map(text).filter((item) => item !== "");
}
function readComponents(config) {
  const data = yamlData(config);
  const { repository, root, declared, sharedPaths, ignored } = data ? yamlDeclaration(data) : markdownDeclaration(config);
  const file = data ? ".prism/workflow.yaml" : ".prism/workflow.md";
  return checkedDeclaration(repository.name, root, declared, sharedPaths, ignored, file);
}
function markdownDeclaration(config) {
  const lines = config?.lines ?? {};
  const repository = repositoryOf(lines.Workspace ?? []);
  if (repository.line !== void 0) throw invalid(repository.line, "names the repository with a name that is not lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit.");
  const stack = Object.entries(config?.sections?.Stack ?? {}).find(([key]) => label(key) === "test command")?.[1];
  const root = { name: repository.name, identity: `${repository.name}/${repository.name}`, folder: "", testCommand: stack === void 0 || none(stack) ? null : stack };
  const declared = [];
  const sharedPaths = [];
  const written = /* @__PURE__ */ new Map();
  let current = null;
  for (const line of lines.Components ?? []) {
    const top = /^-\s+(.*?)\s*$/.exec(line);
    const nested = top ? null : /^\s+-\s+(.*?)\s*$/.exec(line);
    if (!top && !nested) continue;
    const [, key = "", value = ""] = /^([^:]*):\s*(.*)$/.exec((top ?? nested)[1]) ?? [null, (top ?? nested)[1], ""];
    if (top) {
      current = null;
      if (label(key) === "shared paths") {
        for (const item of list(unquote(value))) {
          const shared = componentPath(item);
          if (shared === null) throw invalid(line, "lists a shared path that is not a project-relative path.");
          sharedPaths.push(shared);
        }
        current = { line, shared: true };
        continue;
      }
      const name = key.trim();
      if (!COMPONENT_NAME.test(name)) throw invalid(line, "names a component with a name that is not lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit.");
      const folder = componentPath(unquote(value));
      if (folder === null) throw invalid(line, "names a folder that is not a project-relative path.");
      if (name === root.name) throw invalid(line, `declares the name of the root component ${root.name}.`);
      if (declared.some((component) => component.name === name)) throw invalid(line, `declares the component ${name} a second time.`);
      current = { name, identity: `${repository.name}/${name}`, folder, testCommand: null, line, commandSet: false };
      declared.push(current);
      continue;
    }
    if (current === null || current.shared) throw invalid(line, "is a nested item before any component.");
    const nestedLabel = label(key);
    if (nestedLabel === "test command") {
      const command = unquote(value);
      if (!current.commandSet && !none(command)) current.testCommand = command;
      current.commandSet = true;
    } else if (nestedLabel === "depends on") {
      const entries = list(unquote(value)).filter((item) => item !== "");
      if (entries.length) written.set(current, [...written.get(current) ?? [], ...entries]);
    } else {
      throw invalid(line, "uses a label other than Test command or Depends on.");
    }
  }
  const ignored = declared.filter((component) => written.has(component)).map((component) => ({ component: component.identity, dependsOn: written.get(component) }));
  return { repository, root, declared, sharedPaths, ignored };
}
function checkedDeclaration(repositoryName, root, declared, sharedPaths, ignored, file) {
  for (const [index, left] of declared.entries()) {
    const right = declared.slice(index + 1).find((other) => other.folder === left.folder);
    if (right) {
      throw new ComponentError("component_overlap", `The components ${left.name} and ${right.name} declared in ${file} name the same folder ${left.folder}: each component needs a folder of its own.`, { components: [{ name: left.name, folder: left.folder }, { name: right.name, folder: right.folder }] });
    }
  }
  const view = ({ name, identity, folder, testCommand }) => ({ name, identity, folder, testCommand });
  const rootComponent = view(root);
  const components = declared.map(view);
  return { repository: repositoryName, file, root: rootComponent, declared: components, components: [rootComponent, ...components], sharedPaths, ignored: ignored.map((item) => ({ component: item.component, dependsOn: [...item.dependsOn] })) };
}
function configuredCommand(declaration, component) {
  const own = component.identity !== declaration.root.identity && component.testCommand !== null;
  return { command: own ? component.testCommand : declaration.root.testCommand, folder: own ? component.folder : "" };
}
function listsComponents(config) {
  const data = yamlData(config);
  if (data) return data.components !== null && typeof data.components === "object" && Object.keys(data.components).length > 0;
  return (config?.lines?.Components ?? []).some((line) => {
    const top = /^-\s+(.*?)\s*$/.exec(line);
    return top !== null && label(/^([^:]*)/.exec(top[1])[1]) !== "shared paths";
  });
}
function listComponents(config) {
  let declaration;
  try {
    declaration = readComponents(config);
  } catch (error) {
    if (!(error instanceof ComponentError)) throw error;
    const data = yamlData(config);
    return { repository: (data ? yamlRepositoryOf(data) : repositoryOf(config?.lines?.Workspace ?? [])).name ?? null, declared: [], problem: { code: error.code, message: error.message } };
  }
  return {
    repository: declaration.repository,
    declared: declaration.components.map((component) => ({ component: component.identity, folder: component.folder, testCommand: component.testCommand }))
  };
}
function componentOf(declaration, file) {
  const normalized = file.replace(/\/$/, "");
  let owner = null;
  for (const component of declaration.declared) {
    if (inside(normalized, component.folder) && (owner === null || component.folder.length > owner.folder.length)) owner = component;
  }
  return owner ?? declaration.root;
}
function underSharedPath(declaration, file) {
  const normalized = file.replace(/\/$/, "");
  return declaration.sharedPaths.some((shared) => inside(normalized, shared));
}
function findComponent(declaration, given) {
  const parts = given.split("/");
  if (parts.length > 2) return null;
  if (parts.length === 2 && parts[0] !== declaration.repository) return null;
  const name = parts.at(-1);
  return declaration.components.find((component) => component.name === name) ?? null;
}
export {
  COMPONENT_NAME,
  ComponentError,
  componentOf,
  componentPath,
  configuredCommand,
  findComponent,
  listComponents,
  listsComponents,
  readComponents,
  underSharedPath
};
