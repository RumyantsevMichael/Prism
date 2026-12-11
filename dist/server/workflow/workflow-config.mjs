// Generated from src/server/workflow/workflow-config.mts by scripts/native-build/compile.mjs.
import { open, stat } from "node:fs/promises";
import path from "node:path";
import { isRemoteStore } from "./remote-url.mjs";
import { ConfigError, parseYamlConfig, YAML_CONFIG_FILE } from "./yaml-config.mjs";
const MARKDOWN_CONFIG_FILE = ".prism/workflow.md";
const CONFIG_PATH = path.join(".prism", "workflow.md");
const YAML_PATH = path.join(".prism", "workflow.yaml");
const CONFIG_MAX_BYTES = 256 * 1024;
const PATH_KEYS = /* @__PURE__ */ new Map([
  ["requirements", "requirements"],
  ["adrs", "adrs"],
  ["plans", "plans"],
  ["feature files", "features"],
  ["roadmap", "roadmap"],
  ["glossary", "glossary"],
  ["user guide", "userGuide"],
  ["product strategy", "productStrategy"]
]);
const DEFAULT_PATHS = Object.freeze({
  requirements: "docs/requirements",
  adrs: "docs/ADRs",
  plans: "docs/plans",
  features: "docs/Features",
  roadmap: "docs/roadmap.md",
  glossary: "docs/Glossary.md",
  userGuide: "docs/user-guide",
  productStrategy: null
});
const TRACKER_KINDS = Object.freeze(["github", "gitlab", "jira", "linear", "other"]);
function trackerKind(text) {
  const trimmed = text.trim();
  if (trimmed === "" || /^n\/a$/i.test(trimmed)) return null;
  const first = trimmed.split(/\s+/)[0].toLowerCase();
  return ["github", "gitlab", "jira", "linear"].includes(first) ? first : "other";
}
function listFromText(text) {
  if (/^\s*(n\/a|free-form)\s*$/i.test(text)) return null;
  const items = text.split(/[,\r\n]/).map((item) => item.trim()).filter((item) => item !== "");
  return items.length ? items : null;
}
function markdownSections(markdown) {
  const result = /* @__PURE__ */ new Map();
  const lines = /* @__PURE__ */ new Map();
  let current = null;
  let fence = null;
  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = line.trim().match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      fence = fence === null ? fenceMatch[1][0] : fence === fenceMatch[1][0] ? null : fence;
      continue;
    }
    if (fence) {
      continue;
    }
    const heading = line.match(/^##\s+(.+?)\s*#*\s*$/);
    if (heading) {
      current = heading[1].trim();
      if (!result.has(current)) {
        result.set(current, []);
        lines.set(current, []);
      }
      continue;
    }
    if (/^#\s/.test(line)) {
      current = null;
      continue;
    }
    if (current) {
      lines.get(current).push(line);
    }
    const entry = line.match(/^\s*-\s+([^:]+):\s*(.*?)\s*$/);
    if (current && entry) {
      result.get(current).push({ label: entry[1].trim(), value: entry[2].replace(/^(['"])(.*)\1$/, "$2").trim() });
    }
  }
  return { entries: result, lines };
}
function normalizePath(value, label, diagnostics) {
  if (!value || /^n\/a$/i.test(value)) {
    return null;
  }
  const normalized = path.posix.normalize(value.replaceAll("\\", "/")).replace(/\/$/, "");
  if (path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(value)) {
    diagnostics.push({ code: "path_absolute", label, message: `${label} must be relative to the project root.` });
    return null;
  }
  if (normalized === ".." || normalized.startsWith("../")) {
    diagnostics.push({ code: "path_outside_project", label, message: `${label} leaves the project root.` });
    return null;
  }
  return normalized === "." ? "" : normalized;
}
function workspaceValue(parsed, key) {
  const entry = (parsed.get("Workspace") ?? []).find(({ label }) => label.replace(/\s*\(.*\)\s*$/, "").trim().toLowerCase() === key);
  return !entry?.value || /^n\/a$/i.test(entry.value) ? null : entry.value;
}
function parseWorkflowConfig(markdown) {
  const diagnostics = [];
  const { entries: parsed, lines } = markdownSections(markdown ?? "");
  const paths = { ...DEFAULT_PATHS };
  const configured = /* @__PURE__ */ new Set();
  if (!parsed.has("Paths")) {
    diagnostics.push({ code: "paths_missing", message: "The workflow config has no Paths section, so defaults apply." });
  }
  for (const { label, value } of parsed.get("Paths") ?? []) {
    const key = PATH_KEYS.get(label.replace(/\s*\(.*\)\s*$/, "").trim().toLowerCase());
    if (!key) {
      diagnostics.push({ code: "path_unknown", label, message: `${label} is not a known path key.` });
      continue;
    }
    if (configured.has(key)) {
      diagnostics.push({ code: "path_duplicate", label, message: `${label} is configured more than once; the first value applies.` });
      continue;
    }
    configured.add(key);
    paths[key] = normalizePath(value, label, diagnostics);
  }
  const values = Object.fromEntries([...parsed].map(([name, entries]) => [name, Object.fromEntries(entries.map((entry) => [entry.label, entry.value]))]));
  const store = workspaceValue(parsed, "store");
  const sync = workspaceValue(parsed, "store sync") ?? "";
  const repository = store === null ? null : workspaceValue(parsed, "repository");
  const raw = Object.fromEntries(["Components", "Workspace"].filter((name) => lines.has(name)).map((name) => [name, lines.get(name)]));
  return { paths, configured: [...configured].sort(), sections: values, lines: raw, workspace: { store, repository, sync: isRemoteStore(store) ? !/^off$/i.test(sync) : /^on$/i.test(sync) }, diagnostics, format: "markdown" };
}
const YAML_SECTIONS = Object.freeze([
  ["stack.languages", "Stack", "Languages"],
  ["stack.testCommand", "Stack", "Test command"],
  ["stack.bddHarness", "Stack", "BDD harness"],
  ["stack.typecheck", "Stack", "Typecheck"],
  ["stack.lint", "Stack", "Lint/format"],
  ["repositoryIntelligence.codenibCommand", "Repository intelligence", "CodeNib command"],
  ["project.product.name", "Product", "Name"],
  ["project.product.description", "Product", "One-line description"],
  ["project.tracker.kind", "Tracker", "System"],
  ["project.tracker.address", "Tracker", "Address"],
  ["project.tracker.labels", "Tracker", "Labels"],
  ["project.commits.scopes", "Commits", "Scopes"],
  ["project.commits.notes", "Commits", "Notes"],
  ["project.runStatistics.collection", "Run statistics", "Collection"]
]);
const YAML_PATH_KEYS = Object.freeze(["requirements", "adrs", "plans", "features", "roadmap", "glossary", "userGuide", "productStrategy"]);
function yamlValue(data, key) {
  let value = data;
  for (const part of key.split(".")) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return void 0;
    value = value[part];
  }
  return value;
}
function parseYamlWorkflowConfig(text) {
  const yaml = parseYamlConfig(text);
  const { data } = yaml;
  const diagnostics = [];
  const paths = { ...DEFAULT_PATHS };
  const configured = [];
  for (const key of YAML_PATH_KEYS) {
    const value = yamlValue(data, `paths.${key}`);
    if (value === void 0) continue;
    configured.push(key);
    paths[key] = typeof value === "string" ? normalizePath(value, `paths.${key}`, diagnostics) : null;
  }
  const given = (value) => typeof value === "string" && value.trim() !== "" && !/^n\/a$/i.test(value.trim()) ? value.trim() : null;
  const lineOf = (value) => Array.isArray(value) ? given(value.filter((item) => typeof item === "string").join(", ")) : given(value);
  const store = given(data.store);
  if (store !== null && data.project !== void 0 && data.project !== null) {
    diagnostics.push({ code: "project_settings_in_store", message: `${YAML_CONFIG_FILE} names a record store, so its project key is ignored and the project-wide settings are read from the store.` });
  }
  const values = {};
  for (const [key, section, label] of YAML_SECTIONS) {
    if (store !== null && key.startsWith("project.")) continue;
    const value = lineOf(yamlValue(data, key)) ?? (key === "project.tracker.kind" ? given(yamlValue(data, "project.tracker.system")) : null);
    if (value === null) continue;
    (values[section] ??= {})[label] = value;
  }
  const workspace = {};
  if (store !== null) workspace.Store = store;
  if (given(data.storeSync) !== null) workspace["Store sync"] = data.storeSync;
  if (given(data.repository) !== null) workspace.Repository = data.repository.trim();
  if (Object.keys(workspace).length) values.Workspace = workspace;
  const sync = given(data.storeSync) ?? "";
  const repository = store === null ? null : given(data.repository);
  return {
    paths,
    configured: configured.sort(),
    sections: values,
    lines: {},
    workspace: { store, repository, sync: isRemoteStore(store) ? !/^off$/i.test(sync) : /^on$/i.test(sync) },
    diagnostics,
    format: "yaml",
    yaml
  };
}
function withProjectValues(config, settings) {
  if (config.format !== "yaml" || config.workspace.store === null || !settings || typeof settings !== "object") return config;
  const sections = structuredClone(config.sections);
  for (const [key, section, label] of YAML_SECTIONS) {
    if (!key.startsWith("project.")) continue;
    const held = settings[key] ?? (key === "project.tracker.kind" ? settings["project.tracker.system"] : void 0);
    const value = Array.isArray(held) ? held.filter((item) => typeof item === "string").join(", ") : held;
    if (typeof value !== "string" || value.trim() === "" || /^n\/a$/i.test(value.trim())) continue;
    (sections[section] ??= {})[label] = value.trim();
  }
  return { ...config, sections };
}
function parseConfigFile(file, text) {
  return file === YAML_CONFIG_FILE ? parseYamlWorkflowConfig(text) : parseWorkflowConfig(text);
}
const tooLarge = (relative) => Object.assign(new Error(`The workflow config ${relative.split(path.sep).join("/")} exceeds 256 KiB.`), { code: "config_too_large" });
const stampOf = (stats) => ({ size: stats.size, mtime: stats.mtimeNs, dev: stats.dev, ino: stats.ino });
const sameStamp = (left, right) => left === right || left !== null && right !== null && left.size === right.size && left.mtime === right.mtime && left.dev === right.dev && left.ino === right.ino;
async function configStamp(file) {
  try {
    return stampOf(await stat(file, { bigint: true }));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}
async function readConfigFile(projectRoot, relative) {
  let handle;
  try {
    handle = await open(path.join(projectRoot, relative), "r");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return { stamp: null, bytes: null };
    throw error;
  }
  try {
    const stamp = stampOf(await handle.stat({ bigint: true }));
    if (stamp.size > BigInt(CONFIG_MAX_BYTES)) throw tooLarge(relative);
    const bytes = await handle.readFile();
    if (bytes.length > CONFIG_MAX_BYTES) throw tooLarge(relative);
    return { stamp, bytes };
  } finally {
    await handle.close();
  }
}
const CONFIG_FILE_MAX_BYTES = CONFIG_MAX_BYTES;
function workflowConfigOf(yaml, markdown, { markdownPresent = markdown !== null } = {}) {
  if (yaml !== null) {
    const result2 = parseYamlWorkflowConfig(yaml.toString("utf8"));
    if (markdownPresent) {
      result2.diagnostics.unshift({ code: "config_markdown_ignored", message: `The project has both ${YAML_CONFIG_FILE} and ${MARKDOWN_CONFIG_FILE}; Prism reads only ${YAML_CONFIG_FILE}.` });
    }
    return { config: { exists: true, ...result2, format: "yaml", file: YAML_CONFIG_FILE }, bytes: yaml };
  }
  const result = parseWorkflowConfig(markdown === null ? "" : markdown.toString("utf8"));
  if (markdown === null) {
    result.diagnostics.unshift({ code: "config_missing", message: "The project has no .prism/workflow.md, so defaults apply." });
  }
  return { config: { exists: markdown !== null, ...result, format: markdown === null ? "none" : "markdown", file: markdown === null ? null : MARKDOWN_CONFIG_FILE }, bytes: markdown };
}
async function loadWorkflowConfig(projectRoot) {
  const key = path.resolve(projectRoot);
  const [yamlStamp, markdownStamp] = await Promise.all([configStamp(path.join(key, YAML_PATH)), configStamp(path.join(key, CONFIG_PATH)).catch(() => void 0)]);
  const known = keptConfigs.get(key);
  if (known && sameStamp(known.yaml, yamlStamp) && markdownStamp !== void 0 && sameStamp(known.markdown, markdownStamp)) return copyOf(known.loaded);
  const kept = await readCheckoutConfig(key);
  keptConfigs.set(key, kept);
  return copyOf(kept.loaded);
}
const keptConfigs = /* @__PURE__ */ new Map();
async function readCheckoutConfig(root) {
  const yaml = await readConfigFile(root, YAML_PATH);
  if (yaml.bytes !== null) {
    const markdown2 = await configStamp(path.join(root, CONFIG_PATH)).then((stamp) => ({ stamp, present: stamp !== null }), () => ({ stamp: void 0, present: true }));
    return { yaml: yaml.stamp, markdown: markdown2.stamp === void 0 ? { size: -1n, mtime: -1n, dev: -1n, ino: -1n } : markdown2.stamp, loaded: workflowConfigOf(yaml.bytes, null, { markdownPresent: markdown2.present }) };
  }
  const markdown = await readConfigFile(root, CONFIG_PATH);
  return { yaml: null, markdown: markdown.stamp, loaded: workflowConfigOf(null, markdown.bytes) };
}
function copyOf({ config, bytes }) {
  return { config: structuredClone(config), bytes: bytes === null ? null : Buffer.from(bytes) };
}
async function readWorkflowConfig(projectRoot) {
  return (await loadWorkflowConfig(projectRoot)).config;
}
function runStatisticsCollection(config) {
  if (!config || typeof config !== "object" || !config.sections || typeof config.sections !== "object") {
    return "unknown";
  }
  const sectionName = Object.keys(config.sections).find((name) => name.toLowerCase() === "run statistics");
  const entries = sectionName ? config.sections[sectionName] ?? {} : {};
  const label = Object.keys(entries).find((name) => name.trim().toLowerCase() === "collection");
  return label !== void 0 && String(entries[label]).trim().toLowerCase() === "off" ? "off" : "on";
}
function roadmapPaths(config) {
  const projection = config.paths.roadmap;
  if (!projection) {
    return null;
  }
  const base = projection.endsWith(".md") ? projection.slice(0, -3) : projection;
  return { record: `${base}.json`, projection: projection.endsWith(".md") ? projection : `${base}.md` };
}
function initiativeDirectory(config, initiative) {
  return config.paths.plans === null ? null : path.posix.join(config.paths.plans, initiative);
}
const ARTIFACT_KIND_SHAPES = Object.freeze([["requirements", true], ["adrs", true], ["plans", true], ["glossary", false], ["roadmap", false]]);
function artifactKinds(config) {
  const kinds = ARTIFACT_KIND_SHAPES.filter(([kind]) => typeof config?.paths?.[kind] === "string").map(([kind, folder]) => ({ kind, path: config.paths[kind], folder })).sort((left, right) => right.path.length - left.path.length);
  const excluded = [config?.paths?.features, config?.paths?.userGuide].filter((value) => typeof value === "string");
  return { kinds, excluded };
}
export {
  CONFIG_FILE_MAX_BYTES,
  ConfigError,
  DEFAULT_PATHS,
  MARKDOWN_CONFIG_FILE,
  TRACKER_KINDS,
  YAML_CONFIG_FILE,
  artifactKinds,
  initiativeDirectory,
  listFromText,
  loadWorkflowConfig,
  markdownSections,
  parseConfigFile,
  parseWorkflowConfig,
  parseYamlConfig,
  parseYamlWorkflowConfig,
  readWorkflowConfig,
  roadmapPaths,
  runStatisticsCollection,
  trackerKind,
  withProjectValues,
  workflowConfigOf,
  yamlValue
};
