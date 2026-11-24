import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { withArtifactLock, withFileLock, writeAtomically } from "./artifact-store.mjs";
import { ComponentError, readComponents } from "./components.mjs";
import { ConversionError, convertConfiguration, planConversion } from "./config-conversion.mjs";
import { readProjectRecord, restoreProjectRecord, writeProjectRecord, type ProjectRecord } from "./project-settings-store.mjs";
import { addressWithoutCredentials } from "./remote-url.mjs";
import { checkConfiguration, checkSetting } from "./setting-rules.mjs";
import { DEFAULT_PATHS, loadWorkflowConfig, markdownSections, yamlValue, type PathKey, type WorkflowConfig } from "./workflow-config.mjs";
import { parseYamlConfig, YAML_CONFIG_FILE } from "./yaml-config.mjs";
import { editYamlValue, YamlEditError, type EditValue } from "./yaml-edit.mjs";

// A project's settings, whichever file gave them: each setting of the contract's table with its label, where a change of it is kept, the Markdown section and line label that records it, and its default.
// Code-bound settings stay in the repository's configuration; project-wide ones live in the workspace's record store, or under project in the file when the configuration names no store.

export type SettingKind = "line" | "path" | "text" | "switch" | "components" | "sharedPaths";
export interface SettingDefinition {
  readonly key: string;
  readonly label: string;
  readonly kept: "repository" | "project";
  readonly section: string;
  /** The Markdown line label, or null for a setting that a whole section records. */
  readonly line: string | null;
  readonly kind: SettingKind;
  readonly default: string | null | readonly string[];
}

const setting = (key: string, label: string, kept: "repository" | "project", section: string, line: string | null, kind: SettingKind, fallback: string | null | readonly string[] = null): SettingDefinition => Object.freeze({ key, label, kept, section, line, kind, default: fallback });
const pathSetting = (key: PathKey, label: string) => setting(`paths.${key}`, label, "repository", "Paths", label, "path", DEFAULT_PATHS[key]);

/** The settings in their fixed order. storeSync's default depends on the store, so its default here is null and the reader decides. */
export const SETTINGS: readonly SettingDefinition[] = Object.freeze([
  setting("repository", "Repository name", "repository", "Workspace", "Repository", "line"),
  setting("store", "Record store", "repository", "Workspace", "Store", "line"),
  setting("storeSync", "Store sync", "repository", "Workspace", "Store sync", "switch"),
  pathSetting("requirements", "Requirements"),
  pathSetting("adrs", "ADRs"),
  pathSetting("plans", "Plans"),
  pathSetting("features", "Feature files"),
  pathSetting("roadmap", "Roadmap"),
  pathSetting("glossary", "Glossary"),
  pathSetting("userGuide", "User guide"),
  pathSetting("productStrategy", "Product strategy"),
  setting("stack.languages", "Languages", "repository", "Stack", "Languages", "line"),
  setting("stack.testCommand", "Test command", "repository", "Stack", "Test command", "line"),
  setting("stack.bddHarness", "BDD harness", "repository", "Stack", "BDD harness", "line"),
  setting("stack.typecheck", "Typecheck", "repository", "Stack", "Typecheck", "line"),
  setting("stack.lint", "Lint/format", "repository", "Stack", "Lint/format", "line"),
  setting("repositoryIntelligence.codenibCommand", "CodeNib command", "repository", "Repository intelligence", "CodeNib command", "line"),
  setting("verification", "Verification", "repository", "Verification", null, "text"),
  setting("components", "Components", "repository", "Components", null, "components", Object.freeze([])),
  setting("sharedPaths", "Shared paths", "repository", "Components", "Shared paths", "sharedPaths", Object.freeze([])),
  setting("project.product.name", "Product name", "project", "Product", "Name", "line"),
  setting("project.product.description", "One-line description", "project", "Product", "One-line description", "line"),
  setting("project.tracker.system", "Tracker", "project", "Tracker", "System", "line"),
  setting("project.tracker.labels", "Tracker labels", "project", "Tracker", "Labels", "line"),
  setting("project.commits.scopes", "Commit scopes", "project", "Commits", "Scopes", "line"),
  setting("project.commits.notes", "Commit notes", "project", "Commits", "Notes", "line"),
  setting("project.constraints", "Constraints", "project", "Constraints", null, "text"),
  setting("project.runStatistics.collection", "Run statistics", "project", "Run statistics", "Collection", "switch", "on")
]);

type Value = string | null | string[] | { name: string; folder: string; testCommand: string | null; dependsOn: string[] }[];
export interface SettingAnswer { key: string; label: string; value: Value; kept: "repository" | "store"; source: "file" | "store" | "default" }
export interface ProjectSettingsAnswer {
  format: "yaml" | "markdown" | "none";
  file: string | null;
  branch: string | null;
  revision: { repository: string | null; store: string | null };
  settings: SettingAnswer[];
  notes: { section: string | null; text: string }[];
  unknownKeys: string[];
  diagnostics: { code: string; message: string }[];
  conversion: { offered: true; repository: string[]; store: string[]; personal: string[]; notes: number } | null;
}

/** The project-wide settings as the store's record gives them, whatever any checkout's file holds: the record's value with source store, or the default where it holds none, each kept store. */
export function storeProjectSettings(record: ProjectRecord | null): SettingAnswer[] {
  return SETTINGS.filter((definition) => definition.kept === "project").map((definition) => {
    const value = record && Object.hasOwn(record.settings, definition.key) ? record.settings[definition.key] : null;
    return { key: definition.key, label: definition.label, value: value ?? (definition.default as string | null), kept: "store", source: value === null ? "default" : "store" };
  });
}

const revisionOf = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const label = (value: string) => value.replace(/\s*\(.*\)\s*$/, "").trim().toLowerCase();
const isNone = (value: string) => value.trim() === "" || /^n\/a$/i.test(value.trim());

// A text setting's lines from the first non-blank line to the last, as written, or null when it holds none.
function textValue(lines: string[]) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return start === end ? null : lines.slice(start, end).join("\n");
}

// The section of a parsed Markdown configuration by its heading, matched without case.
function sectionOf<T>(sections: Map<string, T> | Record<string, T>, name: string): T | undefined {
  const entries = sections instanceof Map ? [...sections] : Object.entries(sections);
  return entries.find(([heading]) => heading === name)?.[1] ?? entries.find(([heading]) => heading.toLowerCase() === name.toLowerCase())?.[1];
}

// The value a Markdown line records, or undefined when the configuration has no such line.
function markdownLine(config: WorkflowConfig, definition: SettingDefinition): string | undefined {
  const entries = sectionOf(config.sections, definition.section) ?? {};
  const found = Object.entries(entries).find(([name]) => label(name) === definition.line!.toLowerCase());
  return found?.[1];
}

// The branch the checkout is on, or null on a detached HEAD or outside Git.
async function currentBranch(projectRoot: string) {
  try {
    const { stdout } = await promisify(execFile)("git", ["-c", "core.hooksPath=/dev/null", "symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: projectRoot, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout: 10000, windowsHide: true });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

// The components and shared paths a configuration declares, or null for both with the refusal as a diagnostic when the declaration is invalid.
function componentValues(config: WorkflowConfig, diagnostics: { code: string; message: string }[]) {
  try {
    const declaration = readComponents(config);
    return {
      components: declaration.declared.map(({ name, folder, testCommand, dependsOn }) => ({ name, folder, testCommand, dependsOn: [...dependsOn] })),
      sharedPaths: [...declaration.sharedPaths]
    };
  } catch (error) {
    if (!(error instanceof ComponentError)) throw error;
    diagnostics.push({ code: error.code, message: error.message });
    return { components: null, sharedPaths: null };
  }
}

/** Whether a configuration gives a component or shared path, so its components setting comes from the file. */
function declaresComponents(config: WorkflowConfig, kind: "components" | "sharedPaths") {
  if (config.format === "yaml") return yamlValue(config.yaml!.data, kind) !== undefined && yamlValue(config.yaml!.data, kind) !== null;
  const lines = (config.lines.Components ?? []).filter((line) => /^-\s+/.test(line));
  return lines.some((line) => (label(/^-\s+([^:]*)/.exec(line)![1]) === "shared paths") === (kind === "sharedPaths"));
}

/**
 * The get_project_settings answer for a checkout, read from its configuration file alone: every setting of SETTINGS in order with its effective value,
 * where a change of it is kept, and where the value came from, and the file's notes, unknown keys, diagnostics, and, for a Markdown configuration, the conversion preview.
 * A configuration that cannot be read throws its ConfigError, as every tool that reads the configuration refuses.
 */
export async function readProjectSettings(projectRoot: string): Promise<ProjectSettingsAnswer> {
  const { config, bytes } = await loadWorkflowConfig(projectRoot);
  return answerSettings(projectRoot, config, bytes, await storedSettings(projectRoot, config));
}

// The store's project-wide record of a configuration that names a store: a YAML configuration reads its project-wide settings from it, so a store that cannot be read refuses,
// while a Markdown configuration keeps its own and only reports the record's revision.
async function storedSettings(projectRoot: string, config: WorkflowConfig): Promise<{ record: ProjectRecord | null; revision: string | null }> {
  if (config.workspace.store === null) return { record: null, revision: null };
  if (config.format === "yaml") return readProjectRecord(projectRoot);
  return readProjectRecord(projectRoot).catch(() => ({ record: null, revision: null }));
}

// The answer for a configuration read with its bytes and the store's record.
async function answerSettings(projectRoot: string, config: Awaited<ReturnType<typeof loadWorkflowConfig>>["config"], bytes: Buffer | null, stored: { record: ProjectRecord | null; revision: string | null }): Promise<ProjectSettingsAnswer> {
  const diagnostics = config.diagnostics.map(({ code, message }) => ({ code, message }));
  const hasStore = config.workspace.store !== null;
  const { components, sharedPaths } = componentValues(config, diagnostics);
  const markdownText = config.format === "markdown" && bytes ? markdownSections(bytes.toString("utf8")).lines : null;
  const settings: SettingAnswer[] = SETTINGS.map((definition) => {
    const kept = definition.kept === "project" && hasStore ? "store" : "repository";
    const answer = (value: Value, source: "file" | "default"): SettingAnswer => ({ key: definition.key, label: definition.label, value, kept, source });
    const fallback = (): Value => definition.key === "storeSync" ? (config.workspace.sync ? "on" : "off") : Array.isArray(definition.default) ? [...definition.default] : definition.default as string | null;
    // With a store, project-wide settings come from the store, which the file's project key never overrides.
    if (definition.kept === "project" && hasStore && config.format === "yaml") {
      const value = stored.record && Object.hasOwn(stored.record.settings, definition.key) ? stored.record.settings[definition.key] : null;
      return value === null ? answer(fallback(), "default") : { ...answer(value, "file"), source: "store" };
    }
    if (definition.kind === "components") return declaresComponents(config, "components") || components === null ? answer(components, "file") : answer([], "default");
    if (definition.kind === "sharedPaths") return declaresComponents(config, "sharedPaths") || sharedPaths === null ? answer(sharedPaths, "file") : answer([], "default");
    if (definition.kind === "path") {
      const key = definition.key.slice("paths.".length) as PathKey;
      return config.configured.includes(key) ? answer(config.paths[key], "file") : answer(fallback(), "default");
    }
    let given: string | null | undefined;
    if (config.format === "yaml") {
      const value = yamlValue(config.yaml!.data, definition.key);
      // A YAML null clears the setting, so its default applies.
      given = value === undefined || value === null ? undefined : typeof value === "string" ? value : null;
      if (typeof given === "string") given = definition.kind === "text" ? textValue(given.split(/\r?\n/)) : isNone(given) ? null : given.trim();
    } else if (config.format === "markdown") {
      if (definition.kind === "text") {
        const lines = markdownText ? sectionOf(markdownText, definition.section) : undefined;
        given = lines === undefined ? undefined : textValue(lines);
      } else {
        const value = markdownLine(config, definition);
        given = value === undefined ? undefined : isNone(value) ? null : value.trim();
      }
    }
    if (definition.kind === "switch") {
      if (typeof given !== "string" || !/^(on|off)$/i.test(given)) return answer(fallback(), "default");
      return answer(definition.key === "storeSync" ? (config.workspace.sync ? "on" : "off") : given.toLowerCase(), "file");
    }
    if (given === undefined) return answer(fallback(), "default");
    if (definition.key === "store" && typeof given === "string") given = addressWithoutCredentials(given);
    return answer(given, "file");
  });
  const conversion = config.format === "markdown" ? conversionPreview(config, settings, bytes!.toString("utf8"), hasStore, stored.record) : null;
  return {
    format: config.format,
    file: config.file,
    branch: await currentBranch(projectRoot),
    revision: { repository: bytes ? revisionOf(bytes) : null, store: stored.revision },
    settings,
    notes: config.format === "yaml" ? config.yaml!.notes : [],
    unknownKeys: config.format === "yaml" ? config.yaml!.unknownKeys : [],
    diagnostics,
    conversion
  };
}

// What converting a Markdown configuration would write, as planConversion plans it without writing anything: the keys for the file, the keys for the store,
// the personal settings it would adopt, and the number of notes entries. The preview leaves out components that a convert would refuse.
function conversionPreview(config: WorkflowConfig, settings: SettingAnswer[], markdown: string, hasStore: boolean, record: ProjectRecord | null) {
  const plan = planConversion({ config, markdown, definitions: SETTINGS, settings, record, hasStore, strict: false });
  return {
    offered: true as const,
    repository: plan.repository,
    store: plan.store.map((change) => change.key),
    personal: Object.keys(plan.personal),
    notes: plan.notes.length
  };
}

export class ProjectSettingsError extends Error {
  declare code: string;
  declare data: Record<string, unknown>;
  constructor(code: string, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.name = "ProjectSettingsError";
    this.code = code;
    this.data = data;
  }
}

type Revision = { repository: string | null; store: string | null };
type Operation = { op: "set"; key: string; value: unknown } | { op: "convert" };

const isRevision = (value: any): value is Revision => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).every((key) => key === "repository" || key === "store")
  && ["repository", "store"].every((key) => value[key] === null || typeof value[key] === "string");

// The update's own form: an expected revision, and either set operations or one convert standing alone.
function checkedRequest(expectedRevision: unknown, operations: unknown): { expected: Revision; operations: Operation[] } {
  const invalid = (message: string) => new ProjectSettingsError("validation_failed", message);
  if (!isRevision(expectedRevision)) throw invalid("expectedRevision must be { repository, store } as get_project_settings last answered it.");
  if (!Array.isArray(operations) || operations.length === 0) throw invalid("operations must list one or more set operations, or exactly one convert.");
  for (const operation of operations) {
    const keys = operation !== null && typeof operation === "object" ? Object.keys(operation) : [];
    const set = operation?.op === "set" && typeof operation.key === "string" && Object.hasOwn(operation, "value") && keys.every((key) => ["op", "key", "value"].includes(key));
    const convert = operation?.op === "convert" && keys.length === 1;
    if (!set && !convert) throw invalid("Each operation is { op: \"set\", key, value } or { op: \"convert\" }.");
  }
  if (operations.some((operation) => operation.op === "convert") && operations.length > 1) throw invalid("A convert stands alone in its update.");
  return { expected: { repository: expectedRevision.repository ?? null, store: expectedRevision.store ?? null }, operations };
}

// A configuration file or its folder that is a symbolic link, or not a regular file or folder, is never written through.
async function checkFileSafe(projectRoot: string) {
  const unsafe = () => new ProjectSettingsError("config_file_unsafe", `Prism writes ${YAML_CONFIG_FILE} only as a regular file in a regular .prism folder of the checkout.`);
  const folder = await lstat(path.join(projectRoot, ".prism")).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  if (folder && (folder.isSymbolicLink() || !folder.isDirectory())) throw unsafe();
  const file = await lstat(path.join(projectRoot, ".prism", "workflow.yaml")).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  if (file && (file.isSymbolicLink() || !file.isFile())) throw unsafe();
}

// The YAML data with a value set at a dotted key, creating the mappings above it, as the edit writes it; a null value for a key the data lacks changes nothing.
function withValue(data: Record<string, any>, keyPath: readonly string[], value: EditValue) {
  let holder: Record<string, any> = data;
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

/**
 * Apply update_project_settings operations to a checkout, all or none: { op: "set", key, value } operations, or one { op: "convert" }.
 * Each set writes a code-bound setting, or a project-wide one in a project without a store, into .prism/workflow.yaml by replacing only the changed value's bytes,
 * creating the file with schemaVersion 1 when the checkout has no configuration, and a project-wide setting of a project with a store into the store's record, with via in its history.
 * Answers the get_project_settings answer after the change, plus written { repository, store }.
 * Refusals, which change nothing: settings_changed with data.revision, setting_unknown with data.key, setting_invalid with data.key and data.rule, conversion_required,
 * conversion_not_needed, and config_edit_unsupported with data.key and data.line.
 */
export async function updateProjectSettings(projectRoot: string, { expectedRevision, operations }: { expectedRevision: unknown; operations: unknown }, { via = "agent" }: { via?: "agent" | "review-app" } = {}) {
  const request = checkedRequest(expectedRevision, operations);
  await checkFileSafe(projectRoot);
  const target = path.join(projectRoot, ".prism", "workflow.yaml");
  await mkdir(path.dirname(target), { recursive: true });
  const makeError = (code: string, message: string) => new ProjectSettingsError(code, message);
  return withArtifactLock(target, () => withFileLock(target, async () => {
    const { config, bytes } = await loadWorkflowConfig(projectRoot);
    const stored = await storedSettings(projectRoot, config);
    const current: Revision = { repository: bytes ? revisionOf(bytes) : null, store: stored.revision };
    const changed = (revision: Revision) => new ProjectSettingsError("settings_changed", "The settings changed since get_project_settings answered them; read them again and repeat the change.", { revision });
    if (current.repository !== request.expected.repository || current.store !== request.expected.store) throw changed(current);
    if (request.operations[0].op === "convert") {
      if (config.format !== "markdown") throw new ProjectSettingsError("conversion_not_needed", `The configuration is not Markdown, so there is nothing to convert${config.format === "yaml" ? `; it is already ${YAML_CONFIG_FILE}` : ""}.`);
      return convert(projectRoot, config, bytes!, current, via, changed);
    }
    const sets = request.operations as { op: "set"; key: string; value: unknown }[];
    for (const operation of sets) {
      if (!SETTINGS.some((definition) => definition.key === operation.key)) throw new ProjectSettingsError("setting_unknown", `${operation.key} is not a Prism setting; get_project_settings lists every setting by its key.`, { key: operation.key });
    }
    if (config.format === "markdown") throw new ProjectSettingsError("conversion_required", `The configuration is ${config.file}, which Prism does not edit; convert it to ${YAML_CONFIG_FILE} first with { op: "convert" }.`);
    const hasStore = config.workspace.store !== null;
    const fileChanges: { definition: SettingDefinition; value: EditValue }[] = [];
    const storeChanges: { key: string; value: string | null }[] = [];
    for (const operation of sets) {
      const definition = SETTINGS.find((item) => item.key === operation.key)!;
      const value = checkSetting(definition, operation.value);
      if (definition.kept === "project" && hasStore) storeChanges.push({ key: definition.key, value: value as string | null });
      else fileChanges.push({ definition, value });
    }
    const before = bytes ? bytes.toString("utf8") : `schemaVersion: 1\n`;
    let text = before;
    if (fileChanges.length) {
      const expected: Record<string, any> = structuredClone(config.format === "yaml" ? config.yaml!.data : { schemaVersion: 1 });
      for (const { definition, value } of fileChanges) withValue(expected, definition.key.split("."), value);
      checkConfiguration(expected, fileChanges.map(({ definition }) => definition));
      const edit = (safe: boolean) => {
        let edited = before;
        for (const { definition, value } of fileChanges) edited = editYamlValue(edited, definition.key.split("."), value, { key: definition.key, safe });
        return edited;
      };
      const readsBack = (edited: string) => { try { return isDeepStrictEqual(parseYamlConfig(edited).data, expected); } catch { return false; } };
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
    }
    const repositoryWritten = fileChanges.length > 0 && (bytes === null || text !== before);
    let previous: Buffer | null | undefined;
    if (storeChanges.length) {
      previous = (await writeProjectRecord(projectRoot, { expectedRevision: current.store, changes: storeChanges, via, stale: (revision) => changed({ repository: current.repository, store: revision }) })).before;
    }
    if (repositoryWritten) {
      try { await writeAtomically(target, text); }
      catch (error) {
        if (previous !== undefined) await restoreProjectRecord(projectRoot, previous);
        throw error;
      }
    }
    return { ...await readProjectSettings(projectRoot), written: { repository: repositoryWritten, store: storeChanges.length > 0 } };
  }, makeError));
}

// A convert of a Markdown configuration: the plan reads the store's record itself, so a store that cannot be read refuses rather than overwrite what it holds,
// and an invalid component declaration refuses with its component refusal before anything is written.
async function convert(projectRoot: string, config: WorkflowConfig, bytes: Buffer, current: Revision, via: "agent" | "review-app", changed: (revision: Revision) => Error) {
  const markdown = bytes.toString("utf8");
  const hasStore = config.workspace.store !== null;
  const record = hasStore ? (await readProjectRecord(projectRoot)).record : null;
  const before = await answerSettings(projectRoot, config as Awaited<ReturnType<typeof loadWorkflowConfig>>["config"], bytes, { record, revision: current.store });
  const plan = planConversion({ config, markdown, definitions: SETTINGS, settings: before.settings, record, hasStore, strict: true });
  try {
    const { store } = await convertConfiguration(projectRoot, plan, { expectedStore: current.store, via, stale: (revision) => changed({ repository: current.repository, store: revision }) });
    return { ...await readProjectSettings(projectRoot), written: { repository: true, store } };
  } catch (error) {
    if (error instanceof ConversionError) throw new ProjectSettingsError(error.code, error.message, error.data);
    throw error;
  }
}
