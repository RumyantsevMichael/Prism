// Generated from src/server/workflow/config-conversion.mts by scripts/native-build/compile.mjs.
import { rm } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeAtomically } from "./artifact-store.mjs";
import { readComponents } from "./components.mjs";
import { adoptPersonalSettings, PERSONAL_SETTINGS, recordedPersonalValue } from "./personal-settings.mjs";
import { restoreProjectRecord, writeProjectRecord } from "./project-settings-store.mjs";
import { parseYamlConfig } from "./yaml-config.mjs";
import { editYamlValue } from "./yaml-edit.mjs";
class ConversionError extends Error {
  constructor(code, message, data = {}) {
    super(message);
    this.name = "ConversionError";
    this.code = code;
    this.data = data;
  }
}
const KEY_ORDER = ["repository", "store", "storeSync", "paths", "stack", "repositoryIntelligence", "verification", "components", "sharedPaths", "interaction", "project", "notes"];
const CONFLICT_SUFFIX = " (this repository's value before conversion)";
const ENTRY = /^\s*-\s+([^:]+):\s*(.*?)\s*$/;
const label = (value) => value.replace(/\s*\(.*\)\s*$/, "").trim().toLowerCase();
const isNone = (value) => value.trim() === "" || /^n\/a$/i.test(value.trim());
const unquote = (value) => value.replace(/^(['"])(.*)\1$/, "$2").trim();
const exactKind = (value) => /^(github|gitlab|jira|linear|other)( issues)?$/i.test(value.trim());
function walk(markdown) {
  const lines = [];
  let section = null;
  let heading = null;
  let fence = null;
  for (const text of markdown.split(/\r?\n/)) {
    const blank = text.trim() === "";
    const fenceMatch = text.trim().match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      fence = fence === null ? fenceMatch[1][0] : fence === fenceMatch[1][0] ? null : fence;
      lines.push({ text, section: null, heading, kind: "content", entry: null });
      continue;
    }
    if (fence) {
      lines.push({ text, section: null, heading, kind: blank ? "blank" : "content", entry: null });
      continue;
    }
    const opened = /^##\s+(.+?)\s*#*\s*$/.exec(text);
    if (opened) {
      section = opened[1].trim();
      heading = section;
      lines.push({ text, section, heading, kind: "heading", entry: null });
      continue;
    }
    if (/^#\s/.test(text)) section = null;
    const entry = section && !/^#\s/.test(text) ? ENTRY.exec(text) : null;
    lines.push({ text, section: /^#\s/.test(text) ? null : section, heading, kind: blank ? "blank" : "content", entry: entry ? { label: entry[1].trim(), value: unquote(entry[2]) } : null });
  }
  return lines;
}
function resolve(headings, name, exact = false) {
  if (headings.includes(name)) return name;
  return exact ? null : headings.find((heading) => heading.toLowerCase() === name.toLowerCase()) ?? null;
}
function supplier(lines, section, matches) {
  if (section === null) return null;
  const order = [];
  const last = /* @__PURE__ */ new Map();
  lines.forEach((line, index) => {
    if (line.section !== section || !line.entry) return;
    if (!last.has(line.entry.label)) order.push(line.entry.label);
    last.set(line.entry.label, index);
  });
  const found = order.find(matches);
  return found === void 0 ? null : last.get(found);
}
function place(data, key, value) {
  const parts = key.split(".");
  let holder = data;
  for (const part of parts.slice(0, -1)) holder = holder[part] ??= {};
  holder[parts.at(-1)] = value;
}
function planConversion({ config, markdown, definitions, settings, record, hasStore, strict }) {
  const lines = walk(markdown);
  const headings = [...new Set(lines.filter((line) => line.kind === "heading").map((line) => line.section))];
  const mapped = /* @__PURE__ */ new Set();
  const conflicting = /* @__PURE__ */ new Set();
  const annotated = /* @__PURE__ */ new Set();
  const data = {};
  const repository = [];
  const store = [];
  const answers = new Map(settings.map((item) => [item.key, item]));
  const sectionLines = (section) => lines.flatMap((line, index) => section !== null && line.section === section && line.kind === "content" ? [index] : []);
  const toStore = (key, value, indexes) => {
    if (record && Object.hasOwn(record.settings, key)) {
      if (!isDeepStrictEqual(record.settings[key], value)) for (const index of indexes) conflicting.add(index);
      return;
    }
    if (value !== null) store.push({ key, value });
  };
  const toFile = (definition, value) => {
    if (value === null && definition.default === null) return;
    place(data, definition.key, value);
    repository.push(definition.key);
  };
  const keep = (definition, value, indexes) => {
    for (const index of indexes) mapped.add(index);
    if (definition.kept === "project" && hasStore) toStore(definition.key, value, indexes);
    else toFile(definition, value);
  };
  const pathsSection = resolve(headings, "Paths", true);
  for (const definition of definitions) {
    const answer = answers.get(definition.key);
    if (definition.kind === "components" || definition.kind === "sharedPaths") continue;
    if (definition.kind === "text") {
      const indexes = sectionLines(resolve(headings, definition.section));
      if (answer?.source === "file" && typeof answer.value === "string") keep(definition, answer.value, indexes);
      continue;
    }
    const first = pathsSection === null ? -1 : lines.findIndex((line) => line.section === pathsSection && line.entry !== null && label(line.entry.label) === definition.line.toLowerCase());
    const index = definition.kind === "path" ? first === -1 ? null : first : supplier(lines, resolve(headings, definition.section), (entryLabel) => label(entryLabel) === definition.line.toLowerCase());
    if (index === null) continue;
    const raw = lines[index].entry;
    if (raw.label.toLowerCase() !== label(raw.label)) annotated.add(index);
    if (definition.kind === "switch") {
      if (isNone(raw.value)) {
        mapped.add(index);
        continue;
      }
      if (!/^(on|off)$/i.test(raw.value.trim())) continue;
      keep(definition, raw.value.trim().toLowerCase(), [index]);
      continue;
    }
    if (definition.kind === "path") {
      const value2 = answer?.source === "file" ? answer.value : null;
      keep(definition, value2, [index]);
      if (value2 === null && !isNone(raw.value)) annotated.add(index);
      continue;
    }
    if (definition.key === "project.tracker.kind" && !isNone(raw.value) && !exactKind(raw.value)) annotated.add(index);
    const value = isNone(raw.value) ? null : definition.key === "store" ? raw.value.trim() : answer?.source === "file" ? answer.value : raw.value.trim();
    keep(definition, value, [index]);
  }
  const components = answers.get("components");
  const shared = answers.get("sharedPaths");
  if (components?.value === null || shared?.value === null) {
    if (strict) readComponents(config);
  } else {
    const declared = components?.value ?? [];
    if (declared.length) {
      data.components = Object.fromEntries(declared.map(({ name, folder, testCommand, dependsOn }) => [name, {
        folder,
        ...testCommand === null ? {} : { testCommand },
        ...dependsOn.length ? { dependsOn: [...dependsOn] } : {}
      }]));
      repository.push("components");
    }
    const paths = shared?.value ?? [];
    if (paths.length) {
      data.sharedPaths = [...paths];
      repository.push("sharedPaths");
    }
    const section = resolve(headings, "Components", true);
    lines.forEach((line, index) => {
      if (section !== null && line.section === section && /^(-|\s+-)\s+/.test(line.text)) mapped.add(index);
    });
  }
  const personal = {};
  const interaction = resolve(headings, "Interaction", true);
  for (const setting of PERSONAL_SETTINGS) {
    const index = supplier(lines, interaction, (entryLabel) => entryLabel.toLowerCase() === setting.label.toLowerCase());
    if (index === null) continue;
    const value = recordedPersonalValue(setting.name, lines[index].entry.value);
    if (value === null) continue;
    personal[setting.name] = value;
    mapped.add(index);
  }
  if (Object.keys(personal).length) data.interaction = { ...personal };
  const entries = /* @__PURE__ */ new Map();
  const note = (section, text) => {
    if (!entries.has(section)) entries.set(section, []);
    entries.get(section).push(text);
  };
  lines.forEach((line, index) => {
    if (line.kind !== "content") return;
    if (conflicting.has(index)) {
      note(`${line.heading}${CONFLICT_SUFFIX}`, line.text);
      return;
    }
    if (!mapped.has(index) || annotated.has(index)) note(line.heading, line.text);
  });
  const notes = [...entries].map(([section, texts]) => ({ section, text: texts.join("\n") }));
  if (notes.length) data.notes = notes;
  const ordered = Object.fromEntries(KEY_ORDER.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]));
  return { repository, data: ordered, store, personal, notes };
}
const unsafe = (code) => code >= 127 && code <= 159 || code === 8232 || code === 8233 || code === 65279 || code >= 55296 && code <= 57343;
const quoted = (value) => [...JSON.stringify(value)].map((character) => {
  const code = character.charCodeAt(0);
  return character.length === 1 && unsafe(code) ? `\\u${code.toString(16).padStart(4, "0")}` : character;
}).join("");
function notesText(notes, safe) {
  const items = notes.map(({ section, text }) => {
    const head = `  - section: ${section === null ? "null" : quoted(section)}
`;
    if (safe) return `${head}    text: ${quoted(text)}
`;
    const indicator = /^\s/.test(text) ? "2" : "";
    return `${head}    text: |${indicator}-
${text.split("\n").map((line) => `      ${line}`).join("\n")}
`;
  });
  return `notes:
${items.join("")}`;
}
function conversionText(plan) {
  const expected = { schemaVersion: 1, ...structuredClone(plan.data) };
  for (const safe of [false, true]) {
    let text = "schemaVersion: 1\n";
    for (const [key, value] of Object.entries(plan.data)) {
      if (key === "notes") continue;
      text = editYamlValue(text, [key], value, { safe });
    }
    if (plan.notes.length) text = `${text}${notesText(plan.notes, safe)}`;
    try {
      if (isDeepStrictEqual(parseYamlConfig(text).data, expected)) return text;
    } catch {
    }
  }
  throw new ConversionError("config_edit_unsupported", "Prism cannot write the converted configuration so that .prism/workflow.yaml reads back as the Markdown file's values, so nothing was written; convert it by hand.", { key: null, line: null });
}
async function convertConfiguration(projectRoot, plan, { expectedStore, via, stale }) {
  const text = conversionText(plan);
  const yamlFile = path.join(projectRoot, ".prism", "workflow.yaml");
  const markdownFile = path.join(projectRoot, ".prism", "workflow.md");
  let previous;
  if (plan.store.length) previous = (await writeProjectRecord(projectRoot, { expectedRevision: expectedStore, changes: plan.store, via, stale })).before;
  const undo = async (yaml) => {
    if (yaml) await rm(yamlFile, { force: true });
    if (previous !== void 0) await restoreProjectRecord(projectRoot, previous);
  };
  try {
    await writeAtomically(yamlFile, text);
  } catch (error) {
    await undo(false);
    throw error;
  }
  try {
    if (Object.keys(plan.personal).length) await adoptPersonalSettings(projectRoot, plan.personal);
    await rm(markdownFile);
  } catch (error) {
    await undo(true);
    throw error;
  }
  return { store: plan.store.length > 0 };
}
export {
  ConversionError,
  conversionText,
  convertConfiguration,
  planConversion
};
