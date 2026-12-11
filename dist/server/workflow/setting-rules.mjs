// Generated from src/server/workflow/setting-rules.mts by scripts/native-build/compile.mjs.
import path from "node:path";
import { COMPONENT_NAME, ComponentError, componentOf, findComponent, readComponents } from "./components.mjs";
import { credentialsIn } from "./remote-url.mjs";
import { portableRepositoryName } from "./repository-names.mjs";
import { listFromText, TRACKER_KINDS } from "./workflow-config.mjs";
import { schemaViolation } from "./yaml-config.mjs";
const RUNTIME_FIELDS = ["component", "dependsOn", "file", "evidence"];
const EVIDENCE_MAX = 200;
class SettingError extends Error {
  constructor(key, rule, message) {
    super(message);
    this.name = "SettingError";
    this.code = "setting_invalid";
    this.key = key;
    this.rule = rule;
  }
}
const CONTROL = /[\u0000-\u001f\u007f]/;
const refuse = (definition, rule, reason) => new SettingError(definition.key, rule, `${definition.label} (${definition.key}) ${reason} (${rule}).`);
const NAME_RULE = "lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit";
function oneLine(definition, value, what = "must be one line without control characters") {
  if (CONTROL.test(value)) throw refuse(definition, "single_line", what);
}
function relativePath(definition, value) {
  const normalized = path.posix.normalize(value.trim().replaceAll("\\", "/"));
  if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(value.trim())) throw refuse(definition, "path_absolute", `must be relative to the project root, not ${JSON.stringify(value)}`);
  if (normalized === ".." || normalized.startsWith("../")) throw refuse(definition, "path_outside_project", `must stay inside the project, and ${JSON.stringify(value)} leaves it`);
}
const isText = (value) => value === null || typeof value === "string";
function checkList(definition, value) {
  if (value === null) return null;
  const items = typeof value === "string" ? listFromText(value) ?? [] : value;
  if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) throw refuse(definition, "type", "must be a list of strings, a text of items separated by commas, or null");
  const seen = /* @__PURE__ */ new Set();
  for (const item of items) {
    const problem = item.length === 0 || item.length > 100 ? "must hold items of 1 to 100 characters" : CONTROL.test(item) ? "must hold items of one line without control characters" : item.trim() !== item ? "must hold items without a leading or trailing space" : seen.has(item) ? `must hold each item once, and ${JSON.stringify(item)} is listed twice` : null;
    if (problem) throw refuse(definition, "list_item", problem);
    seen.add(item);
  }
  return items.length ? [...items] : null;
}
const JIRA_KEY = "[A-Z][A-Z0-9_]*";
function fitsKind(kind, url) {
  const path2 = url.pathname;
  if (kind === "github") return url.hostname !== "" && /^\/[^/]+\/[^/]+(\/issues)?\/?$/.test(path2);
  if (kind === "gitlab") return /^(\/[^/]+){2,}\/?$/.test(path2.replace(/\/-\/issues\/?$/, "")) && !/\/-(\/|$)/.test(path2.replace(/\/-\/issues\/?$/, ""));
  if (kind === "jira") return new RegExp(`^/(browse|projects|jira/software/projects)/${JIRA_KEY}(/.*)?$`).test(path2);
  if (kind === "linear") return url.hostname === "linear.app" && /^\/[^/]+\/(team\/[A-Z][A-Z0-9_]*|project\/[^/]+)(\/.*)?$/.test(path2);
  return kind === "other";
}
function checkTracker(addressDefinition, kind, address) {
  if (address === null || address === void 0) return;
  const refused = (reason) => refuse(addressDefinition, "tracker_address", reason);
  if (typeof kind !== "string" || !TRACKER_KINDS.includes(kind)) throw refused("needs an issue tracker kind first");
  let url = null;
  try {
    url = typeof address === "string" ? new URL(address) : null;
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || /[?#]/.test(address)) {
    throw refused(`must be an https address without a user name, password, query, or fragment, not ${JSON.stringify(address)}`);
  }
  if (!fitsKind(kind, url)) throw refused(`must be the address of a project in ${kind}, not ${JSON.stringify(address)}`);
}
function checkSetting(definition, value) {
  if (definition.kind === "components") return checkComponents(definition, value);
  if (definition.kind === "runtimeDependencies") return checkRuntimeShape(definition, value);
  if (definition.kind === "sharedPaths") {
    if (value === null) return null;
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw refuse(definition, "type", "must be a list of paths or null");
    for (const item of value) {
      oneLine(definition, item, "must list paths of one line without control characters");
      relativePath(definition, item);
    }
    return [...value];
  }
  if (definition.kind === "list") return checkList(definition, value);
  if (!isText(value)) throw refuse(definition, "type", definition.kind === "text" ? "must be text or null" : "must be a string or null");
  if (value === null) return null;
  if (definition.kind === "choice") {
    if (!definition.options.includes(value)) throw refuse(definition, "enum", `must be one of ${definition.options.join(", ")}, or null, not ${JSON.stringify(value)}`);
    return value;
  }
  if (definition.kind === "text") {
    if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(value)) throw refuse(definition, "single_line", "may hold line breaks but no other control character");
    return value;
  }
  if (definition.kind === "switch") {
    if (value !== "on" && value !== "off") throw refuse(definition, "enum", `must be on or off, not ${JSON.stringify(value)}`);
    return value;
  }
  oneLine(definition, value);
  if (definition.kind === "path") relativePath(definition, value);
  if (definition.key === "repository" && value.trim() !== "" && !portableRepositoryName(value.trim())) throw refuse(definition, "repository_name", `must be ${NAME_RULE}, not ${JSON.stringify(value)}`);
  if (definition.key === "store" && credentialsIn(value)) throw refuse(definition, "store_credentials", "must not carry a user name, password, or token; Git finds the machine's own credentials for the store");
  return value;
}
function checkComponents(definition, value) {
  if (value === null) return null;
  const shape = (item) => item !== null && typeof item === "object" && !Array.isArray(item) && typeof item.name === "string" && typeof item.folder === "string" && (item.testCommand === void 0 || isText(item.testCommand)) && Object.keys(item).every((key) => ["name", "folder", "testCommand", "dependsOn"].includes(key));
  if (!Array.isArray(value) || !value.every(shape)) throw refuse(definition, "type", "must be a list of { name, folder, testCommand } or null");
  const mapping = {};
  for (const item of value) {
    for (const text of [item.name, item.folder, item.testCommand ?? ""]) oneLine(definition, text, "must hold names, folders, and commands of one line without control characters");
    if (!COMPONENT_NAME.test(item.name) || !portableRepositoryName(item.name)) throw refuse(definition, "repository_name", `name each component with ${NAME_RULE}, not ${JSON.stringify(item.name)}`);
    if (Object.hasOwn(mapping, item.name)) throw refuse(definition, "component_invalid", `declare the component ${item.name} only once`);
    relativePath(definition, item.folder);
    const fields = { folder: item.folder };
    if (typeof item.testCommand === "string" && item.testCommand.trim() !== "") fields.testCommand = item.testCommand;
    mapping[item.name] = fields;
  }
  return mapping;
}
function checkRuntimeShape(definition, value) {
  if (value === null) return null;
  const shape = (item) => item !== null && typeof item === "object" && !Array.isArray(item) && RUNTIME_FIELDS.every((key) => typeof item[key] === "string") && Object.keys(item).every((key) => RUNTIME_FIELDS.includes(key));
  if (!Array.isArray(value) || !value.every(shape)) throw refuse(definition, "type", "must be a list of { component, dependsOn, file, evidence } or null");
  const items = [];
  for (const item of value) {
    const entry = JSON.stringify(item);
    const invalid = (reason) => refuse(definition, "runtime_dependency", `holds ${entry}, ${reason}`);
    for (const key of ["component", "dependsOn", "file"]) if (item[key].trim() === "" || CONTROL.test(item[key])) throw invalid(`whose ${key} must be one line that is not empty`);
    const file = item.file.trim().replaceAll("\\", "/");
    const normalized = path.posix.normalize(file);
    if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(file) || normalized === ".." || normalized.startsWith("../") || normalized === ".") throw invalid("whose file must be a path relative to the project root that stays inside it");
    if (item.evidence.trim() === "" || item.evidence.length > EVIDENCE_MAX || CONTROL.test(item.evidence)) throw invalid(`whose evidence must be one line of 1 to ${EVIDENCE_MAX} characters`);
    items.push({ component: item.component, dependsOn: item.dependsOn, file: item.file, evidence: item.evidence });
  }
  return items.length ? items : null;
}
function checkRuntimeDependencies(data, definition) {
  const entries = data.runtimeDependencies;
  if (!Array.isArray(entries) || !entries.length) return;
  let declaration;
  try {
    declaration = readComponents({ format: "yaml", yaml: { data } });
  } catch (error) {
    if (!(error instanceof ComponentError)) throw error;
    throw new SettingError(definition.key, error.code, `${error.message} (${error.code})`);
  }
  for (const item of entries) {
    const invalid = (reason) => refuse(definition, "runtime_dependency", `holds ${JSON.stringify(item)}, ${reason}`);
    const component = findComponent(declaration, item.component);
    const dependsOn = findComponent(declaration, item.dependsOn);
    if (component === null) throw invalid(`whose component ${JSON.stringify(item.component)} names no component of the repository ${declaration.repository}`);
    if (dependsOn === null) throw invalid(`whose dependsOn ${JSON.stringify(item.dependsOn)} names no component of the repository ${declaration.repository}`);
    if (component.identity === dependsOn.identity) throw invalid("whose component and dependsOn name the same component");
    const file = path.posix.normalize(item.file.trim().replaceAll("\\", "/"));
    if (componentOf(declaration, file).identity !== component.identity) throw invalid(`whose file ${JSON.stringify(item.file)} does not belong to the component ${component.identity}`);
  }
}
function checkConfiguration(data, changed) {
  const found = schemaViolation(data);
  if (found) {
    const dotted = found.path.join(".");
    const definition = changed.find((item) => dotted === item.key || dotted.startsWith(`${item.key}.`) || item.key.startsWith(`${dotted}.`)) ?? changed.at(-1);
    throw new SettingError(definition.key, found.rule, `${definition.label} (${definition.key}) would break the configuration schema: ${found.message.replace(/\s*\(\w+\)\.$/, "")} (${found.rule}).`);
  }
  const runtime = changed.find((item) => item.kind === "runtimeDependencies");
  if (runtime) checkRuntimeDependencies(data, runtime);
  const declaring = changed.find((item) => ["components", "sharedPaths", "repository"].includes(item.key));
  if (!declaring) return;
  try {
    readComponents({ format: "yaml", yaml: { data } });
  } catch (error) {
    if (!(error instanceof ComponentError)) throw error;
    const rule = error.code === "component_invalid" && /names the repository/.test(error.message) ? "repository_name" : error.code;
    throw new SettingError(declaring.key, rule, `${error.message} (${rule})`);
  }
}
export {
  SettingError,
  TRACKER_KINDS,
  checkConfiguration,
  checkSetting,
  checkTracker
};
