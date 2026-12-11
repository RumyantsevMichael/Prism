// Generated from src/server/workflow/project-settings.mts by scripts/native-build/compile.mjs.
import { execGitAsync } from "../git.mjs";
import { createHash } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { withArtifactLock, withFileLock, writeAtomically } from "./artifact-store.mjs";
import { ComponentError, readComponents } from "./components.mjs";
import { ConversionError, conversionText, convertConfiguration, planConversion } from "./config-conversion.mjs";
import { readProjectRecord, restoreProjectRecord, writeProjectRecord } from "./project-settings-store.mjs";
import { addressWithoutCredentials } from "./remote-url.mjs";
import { checkConfiguration, checkSetting, checkTracker } from "./setting-rules.mjs";
import { DEFAULT_PATHS, listFromText, loadWorkflowConfig, workflowConfigOf, markdownSections, TRACKER_KINDS, trackerKind, yamlValue } from "./workflow-config.mjs";
import { parseYamlConfig, YAML_CONFIG_FILE } from "./yaml-config.mjs";
import { editYamlValue, YamlEditError } from "./yaml-edit.mjs";
const setting = (key, label2, description, kept, section, line, kind, fallback = null, options) => Object.freeze({ key, label: label2, description, kept, section, line, kind, default: fallback, ...options ? { options } : {} });
const pathSetting = (key, label2, what) => setting(`paths.${key}`, label2, `The folder or file, relative to the repository's root, where agents keep ${what}.`, "repository", "Paths", label2, "path", DEFAULT_PATHS[key]);
const SETTINGS = Object.freeze([
  setting("repository", "Repository name", "The name this repository has in the workspace. Agents and plans name its code by it.", "repository", "Workspace", "Repository", "line"),
  setting("store", "Record store", "The repository or folder where Prism keeps the workspace's plans and records, shared by every repository of the workspace.", "repository", "Workspace", "Store", "line"),
  setting("storeSync", "Store sync", "Whether Prism pulls and pushes the record store on its own, so every computer that shares it sees the same plans.", "repository", "Workspace", "Store sync", "switch"),
  pathSetting("requirements", "Requirements", "the requirements that say what the product must do"),
  pathSetting("adrs", "ADRs", "the decision records that explain how the product is built"),
  pathSetting("plans", "Plans", "the plans of the work under way"),
  pathSetting("features", "Feature files", "the feature files that describe behavior as examples"),
  pathSetting("roadmap", "Roadmap", "the roadmap that orders the work"),
  pathSetting("glossary", "Glossary", "the glossary of the project's terms"),
  pathSetting("userGuide", "User guide", "the guide that tells people how to use the product"),
  pathSetting("productStrategy", "Product strategy", "the product strategy that the roadmap follows"),
  setting("stack.languages", "Languages", "Found by Prism from the repository's files.", "repository", "Stack", "Languages", "line"),
  setting("stack.testCommand", "Test command", "The command that runs the repository's tests. Agents run it to check their work.", "repository", "Stack", "Test command", "line"),
  setting("stack.bddHarness", "BDD harness", "The tool that runs the repository's feature files as tests, if it has one.", "repository", "Stack", "BDD harness", "line"),
  setting("stack.typecheck", "Typecheck", "The command that checks the code's types, which agents run before they finish a change.", "repository", "Stack", "Typecheck", "line"),
  setting("stack.lint", "Lint/format", "The command that checks or formats the code's style, which agents run before they finish a change.", "repository", "Stack", "Lint/format", "line"),
  setting("repositoryIntelligence.codenibCommand", "CodeNib command", "The absolute path of a CodeNib program that Prism uses to understand the code, if you have one.", "repository", "Repository intelligence", "CodeNib command", "line"),
  setting("verification", "How to check a change", "Anything an agent should do to check its work beyond the tests, such as a manual step. Prism finds the tests itself.", "repository", "Verification", null, "text"),
  setting("components", "Components", "The parts of this repository that agents plan and test on their own, such as a service or a package. A repository with none is one component.", "repository", "Components", null, "components", Object.freeze([])),
  setting("sharedPaths", "Shared paths", "Files that belong to every component, such as a lock file, so a change to them checks every component.", "repository", "Components", "Shared paths", "sharedPaths", Object.freeze([])),
  setting("runtimeDependencies", "Runtime dependencies", "Calls between components that no manifest or import shows, such as an HTTP request or a queued message, each with the file of the calling component that holds its evidence as text. A dependents' run counts one while that file holds the evidence at the tested commit.", "repository", "Components", null, "runtimeDependencies", Object.freeze([])),
  setting("project.product.name", "Product name", "The name agents use for what you are building, in plans and in documentation.", "project", "Product", "Name", "line"),
  setting("project.product.description", "What it does", "One or two sentences. Agents read it to understand who the product is for.", "project", "Product", "One-line description", "line"),
  setting("project.tracker.kind", "Issue tracker", "Where bugs and follow-ups are filed. Agents open and link issues here.", "project", "Tracker", "System", "choice", null, TRACKER_KINDS),
  setting("project.tracker.address", "Project address", "The address of this project in the issue tracker, such as https://github.com/acme/exports/issues.", "project", "Tracker", "Address", "line"),
  setting("project.tracker.labels", "Issue labels", "Labels agents put on the issues they file. Press Enter to add one.", "project", "Tracker", "Labels", "list"),
  setting("project.commits.scopes", "Commit scopes", "The scopes agents may write in commit messages, as in fix(exports): \u2026 Leave it empty to let agents choose.", "project", "Commits", "Scopes", "list"),
  setting("project.commits.notes", "Commit rules", "Anything else agents must follow when they write a commit message.", "project", "Commits", "Notes", "line"),
  setting("project.constraints", "Constraints", "Rules every agent must keep, one per line. They apply to every repository of the workspace.", "project", "Constraints", null, "text"),
  setting("project.runStatistics.collection", "Run statistics", "Whether Prism records how long each agent run took and how many tokens it used, so you can compare runs.", "project", "Run statistics", "Collection", "switch", "on")
]);
const LEGACY_SYSTEM = Object.freeze({ key: "project.tracker.system", label: "Issue tracker", description: "", kept: "project", section: "Tracker", line: "System", kind: "line", default: null });
function heldValue(definition, read) {
  const value = read(definition.key);
  if (definition.kind === "list") {
    if (Array.isArray(value)) return !value.every((item) => typeof item === "string") ? void 0 : value.length ? [...value] : null;
    return typeof value === "string" ? listFromText(value) : value === null ? null : void 0;
  }
  if (definition.key === "project.tracker.kind" && (value === void 0 || value === null)) {
    const legacy = read("project.tracker.system");
    return typeof legacy === "string" ? trackerKind(legacy) : value;
  }
  return value;
}
function storeProjectSettings(record) {
  return SETTINGS.filter((definition) => definition.kept === "project").map((definition) => {
    const value = record ? heldValue(definition, (key) => Object.hasOwn(record.settings, key) ? record.settings[key] : void 0) ?? null : null;
    return { key: definition.key, label: definition.label, description: definition.description, value: value ?? definition.default, kept: "store", source: value === null ? "default" : "store" };
  });
}
const revisionOf = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const label = (value) => value.replace(/\s*\(.*\)\s*$/, "").trim().toLowerCase();
const isNone = (value) => value.trim() === "" || /^n\/a$/i.test(value.trim());
function textValue(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return start === end ? null : lines.slice(start, end).join("\n");
}
function sectionOf(sections, name) {
  const entries = sections instanceof Map ? [...sections] : Object.entries(sections);
  return entries.find(([heading]) => heading === name)?.[1] ?? entries.find(([heading]) => heading.toLowerCase() === name.toLowerCase())?.[1];
}
function markdownLine(config, definition) {
  const entries = sectionOf(config.sections, definition.section) ?? {};
  const found = Object.entries(entries).find(([name]) => label(name) === definition.line.toLowerCase());
  return found?.[1];
}
async function currentBranch(projectRoot) {
  try {
    const { stdout } = await execGitAsync(["-c", "core.hooksPath=/dev/null", "symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: projectRoot, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout: 1e4 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}
function componentValues(config, diagnostics) {
  try {
    const declaration = readComponents(config);
    return {
      components: declaration.declared.map(({ name, folder, testCommand }) => ({ name, folder, testCommand })),
      sharedPaths: [...declaration.sharedPaths]
    };
  } catch (error) {
    if (!(error instanceof ComponentError)) throw error;
    diagnostics.push({ code: error.code, message: error.message });
    return { components: null, sharedPaths: null };
  }
}
function declaresComponents(config, kind) {
  if (config.format === "yaml") return yamlValue(config.yaml.data, kind) !== void 0 && yamlValue(config.yaml.data, kind) !== null;
  const lines = (config.lines.Components ?? []).filter((line) => /^-\s+/.test(line));
  return lines.some((line) => label(/^-\s+([^:]*)/.exec(line)[1]) === "shared paths" === (kind === "sharedPaths"));
}
async function readProjectSettings(projectRoot) {
  const { config, bytes } = await loadWorkflowConfig(projectRoot);
  return answerSettings(projectRoot, config, bytes, await storedSettings(projectRoot, config));
}
async function readSettingsOfFiles({ yaml, markdown, record }) {
  const { config, bytes } = workflowConfigOf(yaml, markdown);
  return answerSettings(null, config, bytes, { record: config.workspace.store === null ? null : record, revision: null });
}
async function convertedConfigurationText({ markdown, record }) {
  const { config, bytes } = workflowConfigOf(null, markdown);
  const hasStore = config.workspace.store !== null;
  const held = hasStore ? record : null;
  const { settings } = await answerSettings(null, config, bytes, { record: held, revision: null });
  try {
    const plan = planConversion({ config, markdown: markdown.toString("utf8"), definitions: SETTINGS, settings, record: held, hasStore, strict: true });
    return { text: conversionText(plan), store: plan.store };
  } catch (error) {
    if (error instanceof ConversionError) throw new ProjectSettingsError(error.code, error.message, error.data);
    throw error;
  }
}
async function storedSettings(projectRoot, config) {
  if (config.workspace.store === null) return { record: null, revision: null };
  if (config.format === "yaml") return readProjectRecord(projectRoot);
  return readProjectRecord(projectRoot).catch(() => ({ record: null, revision: null }));
}
async function answerSettings(projectRoot, config, bytes, stored) {
  const diagnostics = config.diagnostics.map(({ code, message }) => ({ code, message }));
  const hasStore = config.workspace.store !== null;
  const { components, sharedPaths } = componentValues(config, diagnostics);
  const markdownText = config.format === "markdown" && bytes ? markdownSections(bytes.toString("utf8")).lines : null;
  const settings = SETTINGS.map((definition) => {
    const kept = definition.kept === "project" && hasStore ? "store" : "repository";
    const answer = (value, source) => ({ key: definition.key, label: definition.label, description: definition.description, value, kept, source });
    const fallback = () => definition.key === "storeSync" ? config.workspace.sync ? "on" : "off" : Array.isArray(definition.default) ? [...definition.default] : definition.default;
    if (definition.kept === "project" && hasStore && config.format === "yaml") {
      const record = stored.record;
      const value = record ? heldValue(definition, (key) => Object.hasOwn(record.settings, key) ? record.settings[key] : void 0) ?? null : null;
      return value === null ? answer(fallback(), "default") : { ...answer(value, "file"), source: "store" };
    }
    if (definition.kind === "components") return declaresComponents(config, "components") || components === null ? answer(components, "file") : answer([], "default");
    if (definition.kind === "runtimeDependencies") {
      const held = config.format === "yaml" ? yamlValue(config.yaml.data, definition.key) : void 0;
      if (!Array.isArray(held) || !held.length) return answer([], held === void 0 || held === null ? "default" : "file");
      return answer(held.map(({ component, dependsOn, file, evidence }) => ({ component, dependsOn, file, evidence })), "file");
    }
    if (definition.kind === "sharedPaths") return declaresComponents(config, "sharedPaths") || sharedPaths === null ? answer(sharedPaths, "file") : answer([], "default");
    if (definition.kind === "path") {
      const key = definition.key.slice("paths.".length);
      return config.configured.includes(key) ? answer(config.paths[key], "file") : answer(fallback(), "default");
    }
    if (definition.kind === "list" || definition.kind === "choice") {
      let given2;
      if (config.format === "yaml") {
        given2 = heldValue(definition, (key) => yamlValue(config.yaml.data, key)) ?? void 0;
        if (definition.kind === "choice" && typeof given2 === "string" && !definition.options.includes(given2)) given2 = void 0;
      } else if (config.format === "markdown") {
        const value = markdownLine(config, definition);
        given2 = value === void 0 ? void 0 : definition.kind === "list" ? listFromText(value) : trackerKind(value);
      }
      return given2 === void 0 || given2 === null ? answer(fallback(), given2 === null ? "file" : "default") : answer(given2, "file");
    }
    let given;
    if (config.format === "yaml") {
      const value = yamlValue(config.yaml.data, definition.key);
      given = value === void 0 || value === null ? void 0 : typeof value === "string" ? value : null;
      if (typeof given === "string") given = definition.kind === "text" ? textValue(given.split(/\r?\n/)) : isNone(given) ? null : given.trim();
    } else if (config.format === "markdown") {
      if (definition.kind === "text") {
        const lines = markdownText ? sectionOf(markdownText, definition.section) : void 0;
        given = lines === void 0 ? void 0 : textValue(lines);
      } else {
        const value = markdownLine(config, definition);
        given = value === void 0 ? void 0 : isNone(value) ? null : value.trim();
      }
    }
    if (definition.kind === "switch") {
      if (typeof given !== "string" || !/^(on|off)$/i.test(given)) return answer(fallback(), "default");
      return answer(definition.key === "storeSync" ? config.workspace.sync ? "on" : "off" : given.toLowerCase(), "file");
    }
    if (given === void 0) return answer(fallback(), "default");
    if (definition.key === "store" && typeof given === "string") given = addressWithoutCredentials(given);
    return answer(given, "file");
  });
  const conversion = config.format === "markdown" ? conversionPreview(config, settings, bytes.toString("utf8"), hasStore, stored.record) : null;
  return {
    format: config.format,
    file: config.file,
    branch: projectRoot === null ? null : await currentBranch(projectRoot),
    revision: { repository: bytes ? revisionOf(bytes) : null, store: stored.revision },
    settings,
    notes: config.format === "yaml" ? config.yaml.notes : [],
    unknownKeys: config.format === "yaml" ? config.yaml.unknownKeys : [],
    diagnostics,
    conversion
  };
}
function conversionPreview(config, settings, markdown, hasStore, record) {
  const plan = planConversion({ config, markdown, definitions: SETTINGS, settings, record, hasStore, strict: false });
  return {
    offered: true,
    repository: plan.repository,
    store: plan.store.map((change) => change.key),
    personal: Object.keys(plan.personal),
    notes: plan.notes.length
  };
}
class ProjectSettingsError extends Error {
  constructor(code, message, data = {}) {
    super(message);
    this.name = "ProjectSettingsError";
    this.code = code;
    this.data = data;
  }
}
const isRevision = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key) => key === "repository" || key === "store") && ["repository", "store"].every((key) => value[key] === null || typeof value[key] === "string");
function checkedRequest(expectedRevision, operations) {
  const invalid = (message) => new ProjectSettingsError("validation_failed", message);
  if (!isRevision(expectedRevision)) throw invalid("expectedRevision must be { repository, store } as get_project_settings last answered it.");
  if (!Array.isArray(operations) || operations.length === 0) throw invalid("operations must list one or more set operations, or exactly one convert.");
  for (const operation of operations) {
    const keys = operation !== null && typeof operation === "object" ? Object.keys(operation) : [];
    const set = operation?.op === "set" && typeof operation.key === "string" && Object.hasOwn(operation, "value") && keys.every((key) => ["op", "key", "value"].includes(key));
    const convert2 = operation?.op === "convert" && keys.length === 1;
    if (!set && !convert2) throw invalid('Each operation is { op: "set", key, value } or { op: "convert" }.');
  }
  if (operations.some((operation) => operation.op === "convert") && operations.length > 1) throw invalid("A convert stands alone in its update.");
  return { expected: { repository: expectedRevision.repository ?? null, store: expectedRevision.store ?? null }, operations };
}
async function checkFileSafe(projectRoot) {
  const unsafe = () => new ProjectSettingsError("config_file_unsafe", `Prism writes ${YAML_CONFIG_FILE} only as a regular file in a regular .prism folder of the checkout.`);
  const folder = await lstat(path.join(projectRoot, ".prism")).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (folder && (folder.isSymbolicLink() || !folder.isDirectory())) throw unsafe();
  const file = await lstat(path.join(projectRoot, ".prism", "workflow.yaml")).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (file && (file.isSymbolicLink() || !file.isFile())) throw unsafe();
}
function withValue(data, keyPath, value) {
  let holder = data;
  for (const [index, part] of keyPath.entries()) {
    const last = index === keyPath.length - 1;
    if (last) {
      if (value === null && !Object.hasOwn(holder, part)) return;
      holder[part] = structuredClone(value);
      return;
    }
    if (!Object.hasOwn(holder, part) || holder[part] === null || typeof holder[part] !== "object") {
      if (value === null) return;
      holder[part] = {};
    }
    holder = holder[part];
  }
}
function editedYamlText(before, data, fileChanges) {
  const expected = structuredClone(data);
  for (const { definition, value } of fileChanges) withValue(expected, definition.key.split("."), value);
  checkConfiguration(expected, fileChanges.map(({ definition }) => definition));
  const edit = (safe) => {
    let edited = before;
    for (const { definition, value } of fileChanges) edited = editYamlValue(edited, definition.key.split("."), value, { key: definition.key, safe });
    return edited;
  };
  const readsBack = (edited) => {
    try {
      return isDeepStrictEqual(parseYamlConfig(edited).data, expected);
    } catch {
      return false;
    }
  };
  let text;
  try {
    text = edit(false);
    if (!readsBack(text)) text = edit(true);
  } catch (error) {
    if (error instanceof YamlEditError) throw new ProjectSettingsError(error.code, error.message, { key: error.key, line: error.line });
    throw error;
  }
  if (!readsBack(text)) {
    const key = fileChanges[0].definition.key;
    throw new ProjectSettingsError("config_edit_unsupported", `Prism cannot write ${key} into ${YAML_CONFIG_FILE} so that the file reads back as the change; change it by hand (config_edit_unsupported).`, { key, line: null });
  }
  return text;
}
async function updateProjectSettings(projectRoot, { expectedRevision, operations }, { via = "agent" } = {}) {
  const request = checkedRequest(expectedRevision, operations);
  await checkFileSafe(projectRoot);
  const target = path.join(projectRoot, ".prism", "workflow.yaml");
  await mkdir(path.dirname(target), { recursive: true });
  const makeError = (code, message) => new ProjectSettingsError(code, message);
  return withArtifactLock(target, () => withFileLock(target, async () => {
    const { config, bytes } = await loadWorkflowConfig(projectRoot);
    const stored = await storedSettings(projectRoot, config);
    const current = { repository: bytes ? revisionOf(bytes) : null, store: stored.revision };
    const changed = (revision) => new ProjectSettingsError("settings_changed", "The settings changed since get_project_settings answered them; read them again and repeat the change.", { revision });
    if (current.repository !== request.expected.repository || current.store !== request.expected.store) throw changed(current);
    if (request.operations[0].op === "convert") {
      if (config.format !== "markdown") throw new ProjectSettingsError("conversion_not_needed", `The configuration is not Markdown, so there is nothing to convert${config.format === "yaml" ? `; it is already ${YAML_CONFIG_FILE}` : ""}.`);
      return convert(projectRoot, config, bytes, current, via, changed);
    }
    const sets = request.operations;
    for (const operation of sets) {
      if (!SETTINGS.some((definition) => definition.key === operation.key)) throw new ProjectSettingsError("setting_unknown", `${operation.key} is not a Prism setting; get_project_settings lists every setting by its key.`, { key: operation.key });
    }
    if (config.format === "markdown") throw new ProjectSettingsError("conversion_required", `The configuration is ${config.file}, which Prism does not edit; convert it to ${YAML_CONFIG_FILE} first with { op: "convert" }.`);
    const hasStore = config.workspace.store !== null;
    const fileChanges = [];
    const storeChanges = [];
    const checked = /* @__PURE__ */ new Map();
    for (const operation of sets) {
      const definition = SETTINGS.find((item) => item.key === operation.key);
      const value = checkSetting(definition, operation.value);
      checked.set(definition.key, value);
      if (definition.kept === "project" && hasStore) storeChanges.push({ key: definition.key, value });
      else fileChanges.push({ definition, value });
    }
    if (checked.has("project.tracker.kind") || checked.has("project.tracker.address")) {
      const held = (key) => {
        if (checked.has(key)) return checked.get(key);
        const definition = SETTINGS.find((item) => item.key === key);
        const record = stored.record;
        if (hasStore && config.format === "yaml") return record ? heldValue(definition, (name) => Object.hasOwn(record.settings, name) ? record.settings[name] : void 0) ?? null : null;
        return heldValue(definition, (name) => yamlValue(config.format === "yaml" ? config.yaml.data : {}, name)) ?? null;
      };
      checkTracker(SETTINGS.find((item) => item.key === "project.tracker.address"), held("project.tracker.kind"), held("project.tracker.address"));
    }
    if (checked.has("project.tracker.kind")) {
      if (hasStore && config.format === "yaml") {
        if (stored.record && Object.hasOwn(stored.record.settings, LEGACY_SYSTEM.key)) storeChanges.push({ key: LEGACY_SYSTEM.key, value: null });
      } else if (config.format === "yaml" && yamlValue(config.yaml.data, LEGACY_SYSTEM.key) !== void 0) {
        fileChanges.push({ definition: LEGACY_SYSTEM, value: null });
      }
    }
    const before = bytes ? bytes.toString("utf8") : `schemaVersion: 1
`;
    const text = fileChanges.length ? editedYamlText(before, config.format === "yaml" ? config.yaml.data : { schemaVersion: 1 }, fileChanges) : before;
    const repositoryWritten = fileChanges.length > 0 && (bytes === null || text !== before);
    let previous;
    if (storeChanges.length) {
      previous = (await writeProjectRecord(projectRoot, { expectedRevision: current.store, changes: storeChanges, via, stale: (revision) => changed({ repository: current.repository, store: revision }) })).before;
    }
    if (repositoryWritten) {
      try {
        await writeAtomically(target, text);
      } catch (error) {
        if (previous !== void 0) await restoreProjectRecord(projectRoot, previous);
        throw error;
      }
    }
    return { ...await readProjectSettings(projectRoot), written: { repository: repositoryWritten, store: storeChanges.length > 0 } };
  }, makeError));
}
async function convert(projectRoot, config, bytes, current, via, changed) {
  const markdown = bytes.toString("utf8");
  const hasStore = config.workspace.store !== null;
  const record = hasStore ? (await readProjectRecord(projectRoot)).record : null;
  const before = await answerSettings(projectRoot, config, bytes, { record, revision: current.store });
  const plan = planConversion({ config, markdown, definitions: SETTINGS, settings: before.settings, record, hasStore, strict: true });
  try {
    const { store } = await convertConfiguration(projectRoot, plan, { expectedStore: current.store, via, stale: (revision) => changed({ repository: current.repository, store: revision }) });
    return { ...await readProjectSettings(projectRoot), written: { repository: true, store } };
  } catch (error) {
    if (error instanceof ConversionError) throw new ProjectSettingsError(error.code, error.message, error.data);
    throw error;
  }
}
export {
  ProjectSettingsError,
  SETTINGS,
  convertedConfigurationText,
  editedYamlText,
  readProjectSettings,
  readSettingsOfFiles,
  storeProjectSettings,
  updateProjectSettings
};
