import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { ComponentError, readComponents } from "./components.mjs";
import { PERSONAL_SETTINGS } from "./personal-settings.mjs";
import { addressWithoutCredentials } from "./remote-url.mjs";
import { DEFAULT_PATHS, loadWorkflowConfig, markdownSections, yamlValue, type PathKey, type WorkflowConfig } from "./workflow-config.mjs";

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
  const diagnostics = config.diagnostics.map(({ code, message }) => ({ code, message }));
  const hasStore = config.workspace.store !== null;
  const { components, sharedPaths } = componentValues(config, diagnostics);
  const markdownText = config.format === "markdown" && bytes ? markdownSections(bytes.toString("utf8")).lines : null;
  const settings: SettingAnswer[] = SETTINGS.map((definition) => {
    const kept = definition.kept === "project" && hasStore ? "store" : "repository";
    const answer = (value: Value, source: "file" | "default"): SettingAnswer => ({ key: definition.key, label: definition.label, value, kept, source });
    const fallback = (): Value => definition.key === "storeSync" ? (config.workspace.sync ? "on" : "off") : Array.isArray(definition.default) ? [...definition.default] : definition.default as string | null;
    // With a store, project-wide settings come from the store, which the file's project key never overrides.
    if (definition.kept === "project" && hasStore && config.format === "yaml") return answer(fallback(), "default");
    if (definition.kind === "components") return declaresComponents(config, "components") || components === null ? answer(components, "file") : answer([], "default");
    if (definition.kind === "sharedPaths") return declaresComponents(config, "sharedPaths") || sharedPaths === null ? answer(sharedPaths, "file") : answer([], "default");
    if (definition.kind === "path") {
      const key = definition.key.slice("paths.".length) as PathKey;
      return config.configured.includes(key) ? answer(config.paths[key], "file") : answer(fallback(), "default");
    }
    let given: string | null | undefined;
    if (config.format === "yaml") {
      const value = yamlValue(config.yaml!.data, definition.key);
      given = value === undefined ? undefined : typeof value === "string" ? value : null;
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
  const conversion = config.format === "markdown" ? conversionPreview(config, settings, bytes!.toString("utf8"), hasStore) : null;
  return {
    format: config.format,
    file: config.file,
    branch: await currentBranch(projectRoot),
    revision: { repository: bytes ? revisionOf(bytes) : null, store: null },
    settings,
    notes: config.format === "yaml" ? config.yaml!.notes : [],
    unknownKeys: config.format === "yaml" ? config.yaml!.unknownKeys : [],
    diagnostics,
    conversion
  };
}

// What converting a Markdown configuration would write: the keys for the file, the keys for the store, the personal settings it would adopt, and the number of notes entries,
// one per section, or the lines before the first section, that holds a non-blank line that no setting maps.
function conversionPreview(config: WorkflowConfig, settings: SettingAnswer[], markdown: string, hasStore: boolean) {
  const given = settings.filter((item) => item.source === "file" && item.value !== null);
  const interaction = Object.entries(sectionOf(config.sections, "Interaction") ?? {}).map(([name]) => label(name));
  const personal = PERSONAL_SETTINGS.filter((item) => interaction.includes(item.label.toLowerCase())).map((item) => item.name);
  const mapped = (section: string, line: string) => {
    const entry = /^\s*-\s+([^:]+):/.exec(line);
    if (section.toLowerCase() === "components" || ["verification", "constraints"].includes(section.toLowerCase())) return true;
    if (!entry) return false;
    if (section.toLowerCase() === "interaction") return PERSONAL_SETTINGS.some((item) => item.label.toLowerCase() === label(entry[1]));
    return SETTINGS.some((item) => item.line !== null && item.section.toLowerCase() === section.toLowerCase() && item.line.toLowerCase() === label(entry[1]));
  };
  let notes = 0;
  let section: string | null = null;
  let unmapped = false;
  const close = () => { if (unmapped) notes += 1; unmapped = false; };
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) { close(); section = heading[1].trim(); continue; }
    if (/^#\s/.test(line) || line.trim() === "") continue;
    if (section === null || !mapped(section, line)) unmapped = true;
  }
  close();
  return {
    offered: true as const,
    repository: given.filter((item) => !(hasStore && item.key.startsWith("project."))).map((item) => item.key),
    store: hasStore ? given.filter((item) => item.key.startsWith("project.")).map((item) => item.key) : [],
    personal,
    notes
  };
}
