import path from "node:path";
import { COMPONENT_NAME, ComponentError, readComponents } from "./components.mjs";
import { credentialsIn } from "./remote-url.mjs";
import { portableRepositoryName } from "./repository-names.mjs";
import type { EditValue } from "./yaml-edit.mjs";
import { listFromText, TRACKER_KINDS } from "./workflow-config.mjs";
import { schemaViolation } from "./yaml-config.mjs";

// The rules a setting's new value must follow before anything is written: its type and allowed values, one line for a single-line setting,
// a project-relative path, the repository name form, no credential in a store address, a list's distinct one-line items, a tracker address that fits its kind, and a valid component declaration.

/** The parts of a setting's definition that its rules read. */
export interface RuleDefinition { readonly key: string; readonly label: string; readonly kind: "line" | "path" | "text" | "switch" | "choice" | "list" | "components" | "sharedPaths"; readonly options?: readonly string[] }
export interface ComponentValue { name: string; folder: string; testCommand: string | null; dependsOn: string[] }

export class SettingError extends Error {
  declare code: string;
  declare key: string;
  declare rule: string;
  constructor(key: string, rule: string, message: string) {
    super(message);
    this.name = "SettingError";
    this.code = "setting_invalid";
    this.key = key;
    this.rule = rule;
  }
}

const CONTROL = /[\u0000-\u001f\u007f]/;
const refuse = (definition: RuleDefinition, rule: string, reason: string) => new SettingError(definition.key, rule, `${definition.label} (${definition.key}) ${reason} (${rule}).`);
const NAME_RULE = "lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit";

// A single-line text holds no line break and no control character.
function oneLine(definition: RuleDefinition, value: string, what = "must be one line without control characters") {
  if (CONTROL.test(value)) throw refuse(definition, "single_line", what);
}

// A path that the configuration reads relative to the checkout's root, as the configuration reader checks it.
function relativePath(definition: RuleDefinition, value: string) {
  const normalized = path.posix.normalize(value.trim().replaceAll("\\", "/"));
  if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(value.trim())) throw refuse(definition, "path_absolute", `must be relative to the project root, not ${JSON.stringify(value)}`);
  if (normalized === ".." || normalized.startsWith("../")) throw refuse(definition, "path_outside_project", `must stay inside the project, and ${JSON.stringify(value)} leaves it`);
}

const isText = (value: unknown): value is string | null => value === null || typeof value === "string";

// A list holds distinct items of 1 to 100 characters on one line, without a control character or a leading or trailing space, in the order given; the empty list reads as null.
function checkList(definition: RuleDefinition, value: unknown): EditValue {
  if (value === null) return null;
  const items = typeof value === "string" ? listFromText(value) ?? [] : value;
  if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) throw refuse(definition, "type", "must be a list of strings, a text of items separated by commas, or null");
  const seen = new Set<string>();
  for (const item of items as string[]) {
    const problem = item.length === 0 || item.length > 100 ? "must hold items of 1 to 100 characters"
      : CONTROL.test(item) ? "must hold items of one line without control characters"
      : item.trim() !== item ? "must hold items without a leading or trailing space"
      : seen.has(item) ? `must hold each item once, and ${JSON.stringify(item)} is listed twice` : null;
    if (problem) throw refuse(definition, "list_item", problem);
    seen.add(item);
  }
  return items.length ? [...items as string[]] : null;
}

export { TRACKER_KINDS };
const JIRA_KEY = "[A-Z][A-Z0-9_]*";

// Whether an https URL's path fits a tracker kind's project address.
function fitsKind(kind: string, url: URL) {
  const path = url.pathname;
  if (kind === "github") return url.hostname !== "" && /^\/[^/]+\/[^/]+(\/issues)?\/?$/.test(path);
  if (kind === "gitlab") return /^(\/[^/]+){2,}\/?$/.test(path.replace(/\/-\/issues\/?$/, "")) && !/\/-(\/|$)/.test(path.replace(/\/-\/issues\/?$/, ""));
  if (kind === "jira") return new RegExp(`^/(browse|projects|jira/software/projects)/${JIRA_KEY}(/.*)?$`).test(path);
  if (kind === "linear") return url.hostname === "linear.app" && /^\/[^/]+\/(team\/[A-Z][A-Z0-9_]*|project\/[^/]+)(\/.*)?$/.test(path);
  return kind === "other";
}

/**
 * Check a tracker's kind and address together: an address is an https URL without user name, password, query, or fragment that fits its kind,
 * and an address without a kind is refused. Throws SettingError setting_invalid with the rule tracker_address on the address's definition.
 */
export function checkTracker(addressDefinition: RuleDefinition, kind: unknown, address: unknown) {
  if (address === null || address === undefined) return;
  const refused = (reason: string) => refuse(addressDefinition, "tracker_address", reason);
  if (typeof kind !== "string" || !TRACKER_KINDS.includes(kind)) throw refused("needs an issue tracker kind first");
  let url: URL | null = null;
  try { url = typeof address === "string" ? new URL(address) : null; } catch { url = null; }
  if (!url || url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || /[?#]/.test(address as string)) {
    throw refused(`must be an https address without a user name, password, query, or fragment, not ${JSON.stringify(address)}`);
  }
  if (!fitsKind(kind, url)) throw refused(`must be the address of a project in ${kind}, not ${JSON.stringify(address)}`);
}

/**
 * Check one setting's new value by its own rules and answer the value as the YAML configuration holds it: a string, null, a list of strings,
 * or for components a mapping of each component's name to its folder, its test command when it has one, and its dependencies when it has any.
 * A value that breaks a rule throws SettingError setting_invalid with the key and the rule.
 */
export function checkSetting(definition: RuleDefinition, value: unknown): EditValue {
  if (definition.kind === "components") return checkComponents(definition, value);
  if (definition.kind === "sharedPaths") {
    if (value === null) return null;
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw refuse(definition, "type", "must be a list of paths or null");
    for (const item of value) { oneLine(definition, item, "must list paths of one line without control characters"); relativePath(definition, item); }
    return [...value];
  }
  if (definition.kind === "list") return checkList(definition, value);
  if (!isText(value)) throw refuse(definition, "type", definition.kind === "text" ? "must be text or null" : "must be a string or null");
  if (value === null) return null;
  if (definition.kind === "choice") {
    if (!definition.options!.includes(value)) throw refuse(definition, "enum", `must be one of ${definition.options!.join(", ")}, or null, not ${JSON.stringify(value)}`);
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

// The components setting is a list of { name, folder, testCommand, dependsOn }, written as the mapping of each name to its fields.
function checkComponents(definition: RuleDefinition, value: unknown): EditValue {
  if (value === null) return null;
  const shape = (item: any) => item !== null && typeof item === "object" && !Array.isArray(item) && typeof item.name === "string" && typeof item.folder === "string"
    && (item.testCommand === undefined || isText(item.testCommand)) && (item.dependsOn === undefined || item.dependsOn === null || (Array.isArray(item.dependsOn) && item.dependsOn.every((entry: unknown) => typeof entry === "string")))
    && Object.keys(item).every((key) => ["name", "folder", "testCommand", "dependsOn"].includes(key));
  if (!Array.isArray(value) || !value.every(shape)) throw refuse(definition, "type", "must be a list of { name, folder, testCommand, dependsOn } or null");
  const mapping: Record<string, EditValue> = {};
  for (const item of value as ComponentValue[]) {
    for (const text of [item.name, item.folder, item.testCommand ?? "", ...(item.dependsOn ?? [])]) oneLine(definition, text, "must hold names, folders, and commands of one line without control characters");
    if (!COMPONENT_NAME.test(item.name) || !portableRepositoryName(item.name)) throw refuse(definition, "repository_name", `name each component with ${NAME_RULE}, not ${JSON.stringify(item.name)}`);
    if (Object.hasOwn(mapping, item.name)) throw refuse(definition, "component_invalid", `declare the component ${item.name} only once`);
    relativePath(definition, item.folder);
    const fields: Record<string, EditValue> = { folder: item.folder };
    if (typeof item.testCommand === "string" && item.testCommand.trim() !== "") fields.testCommand = item.testCommand;
    if (item.dependsOn?.length) fields.dependsOn = [...item.dependsOn];
    mapping[item.name] = fields;
  }
  return mapping;
}

/**
 * Check the YAML configuration a change would produce: its data against the schema, and, when the change touches the components, the shared paths,
 * the repository name, or the test command, its component declaration. changed maps each changed key to the setting it belongs to, in operation order.
 */
export function checkConfiguration(data: Record<string, unknown>, changed: readonly RuleDefinition[]) {
  const found = schemaViolation(data);
  if (found) {
    const dotted = found.path.join(".");
    const definition = changed.find((item) => dotted === item.key || dotted.startsWith(`${item.key}.`) || item.key.startsWith(`${dotted}.`)) ?? changed.at(-1)!;
    throw new SettingError(definition.key, found.rule, `${definition.label} (${definition.key}) would break the configuration schema: ${found.message.replace(/\s*\(\w+\)\.$/, "")} (${found.rule}).`);
  }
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
