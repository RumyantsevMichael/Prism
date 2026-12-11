// Generated from src/server/workflow/settings-writes.mts by scripts/native-build/compile.mjs.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ComponentError, readComponents } from "./components.mjs";
import { changedItems } from "./component-changes.mjs";
import { convertedConfigurationText, editedYamlText, ProjectSettingsError, readProjectSettings, readSettingsOfFiles, SETTINGS, updateProjectSettings } from "./project-settings.mjs";
import { checkSetting, SettingError } from "./setting-rules.mjs";
import { markdownSections, parseWorkflowConfig, parseYamlConfig } from "./workflow-config.mjs";
const CONFIG_FILES = Object.freeze({ yaml: ".prism/workflow.yaml", markdown: ".prism/workflow.md" });
const checkoutId = (root) => createHash("sha256").update(root).digest("hex").slice(0, 16);
const REPOSITORY_KEYS = Object.freeze(["verification", "components"]);
const definitionOf = (key) => SETTINGS.find((item) => item.key === key);
function trimmedText(value) {
  if (value === null) return null;
  const lines = value.split(/\r?\n/);
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return start === end ? null : lines.slice(start, end).join("\n");
}
function answerValue(key, value) {
  if (key === "components") return value === null ? [] : value.map((item) => ({ name: item.name, folder: item.folder, testCommand: typeof item.testCommand === "string" && item.testCommand.trim() !== "" ? item.testCommand : null }));
  return trimmedText(value);
}
function markdownLines(markdown) {
  let fence = null;
  return markdown.split("\n").map((text) => {
    const marker = text.replace(/\r$/, "").trim().match(/^(`{3,}|~{3,})/);
    const inFence = fence !== null || marker !== null;
    if (marker) fence = fence === null ? marker[1][0] : fence === marker[1][0] ? null : fence;
    const bare = text.replace(/\r$/, "");
    const heading = !inFence ? /^##\s+(.+?)\s*#*\s*$/.exec(bare)?.[1].trim() ?? null : null;
    return { text, heading, closes: !inFence && (heading !== null || /^#\s/.test(bare)) };
  });
}
function sectionRange(lines, name) {
  const headings = lines.map((line, index) => ({ heading: line.heading, index })).filter((item) => item.heading !== null);
  const found = headings.find((item) => item.heading === name) ?? headings.find((item) => item.heading.toLowerCase() === name.toLowerCase());
  if (!found) return null;
  let end = found.index + 1;
  while (end < lines.length && !lines[end].closes) end += 1;
  return { heading: found.index, start: found.index + 1, end };
}
const componentLines = (item) => [
  `- ${item.name}: ${item.folder}`,
  ...item.testCommand ? [`  - Test command: ${item.testCommand}`] : []
];
function replaceSection(markdown, name, body) {
  const lines = markdownLines(markdown);
  const range = sectionRange(lines, name);
  const texts = lines.map((line) => line.text);
  const cr = /^[^\n]*\r\n/.test(markdown) ? "\r" : "";
  const ended = (line) => cr && !line.endsWith("\r") ? `${line}${cr}` : line;
  if (!range) {
    const added = body([]);
    if (!added.length) return markdown;
    const eol = `${cr}
`;
    const base = markdown.replace(/(\r?\n)*$/, "");
    return `${base}${base ? eol + eol : ""}## ${name}${eol}${added.join(eol)}${eol}`;
  }
  const old = texts.slice(range.start, range.end);
  let blank = old.length;
  while (blank > 0 && old[blank - 1].trim() === "") blank -= 1;
  let trailing = old.slice(blank);
  const next = body(old).map(ended);
  if (next.length && range.end < texts.length && !trailing.length) trailing = [cr];
  return [...texts.slice(0, range.start), ...next, ...trailing, ...texts.slice(range.end)].join("\n");
}
function editedMarkdownText(markdown, changes) {
  let text = markdown;
  for (const { key, value } of changes) {
    if (key === "verification") {
      const lines = value === null ? [] : String(value).replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
      text = replaceSection(text, "Verification", () => lines);
    } else if (key === "components") {
      const items = answerValue("components", value);
      text = replaceSection(text, "Components", (old) => {
        const kept = [];
        let at = -1;
        let inComponent = false;
        for (const line of old) {
          const top = /^-\s+(.*?)\s*$/.exec(line);
          if (top) {
            inComponent = !/^shared paths\s*(\(.*\))?\s*:/i.test(top[1]);
            if (inComponent) {
              if (at < 0) at = kept.length;
              continue;
            }
          } else if (inComponent && /^\s+-\s+/.test(line)) continue;
          else if (line.trim() !== "") inComponent = false;
          kept.push(line);
        }
        while (kept.length && kept.at(-1).trim() === "") kept.pop();
        const declared = items.flatMap(componentLines);
        if (at < 0) at = kept.length;
        return [...kept.slice(0, at), ...declared, ...kept.slice(at)];
      });
    }
  }
  const config = parseWorkflowConfig(text);
  const sections = [...markdownSections(text).lines];
  const section = (name) => (sections.find(([heading]) => heading === name) ?? sections.find(([heading]) => heading.toLowerCase() === name.toLowerCase()))?.[1] ?? null;
  for (const { key, value } of changes) {
    const expected = answerValue(key, value);
    let read;
    try {
      read = key === "components" ? answerValue("components", readComponents(config).declared) : trimmedText(section("Verification")?.join("\n") ?? null);
    } catch (error) {
      if (!(error instanceof ComponentError)) throw error;
      throw new SettingError(key, error.code, `${error.message} (${error.code})`);
    }
    if (!isDeepStrictEqual(read, expected)) throw new ProjectSettingsError("config_edit_unsupported", `Prism cannot write ${key} into .prism/workflow.md so that the file reads back as the change; change it by hand (config_edit_unsupported).`, { key, line: null });
  }
  return text;
}
function checkedRepositoryValues(settings) {
  return REPOSITORY_KEYS.filter((key) => Object.hasOwn(settings, key)).map((key) => ({ definition: definitionOf(key), value: checkSetting(definitionOf(key), settings[key]), given: settings[key] }));
}
async function plannedSave({ name, address, yaml, markdown, record, settings, convert }) {
  const values = checkedRepositoryValues(settings);
  const current = await readSettingsOfFiles({ yaml, markdown, record });
  const changed = values.filter(({ definition, given }) => !isDeepStrictEqual(answerValue(definition.key, given), answerValue(definition.key, current.settings.find((item) => item.key === definition.key)?.value ?? null)));
  const keys = changed.map(({ definition }) => definition.key).join(", ");
  if (current.format === "yaml") {
    if (!changed.length) return null;
    const before = yaml.toString("utf8");
    const text2 = editedYamlText(before, parseYamlConfig(before).data, changed.map(({ definition, value }) => ({ definition, value })));
    return text2 === before ? null : { files: [{ path: CONFIG_FILES.yaml, content: text2 }], message: `Change Prism settings: ${keys}`, store: [] };
  }
  if (current.format === "markdown" && convert) {
    const converted = await convertedConfigurationText({ markdown, record });
    const text2 = changed.length ? editedYamlText(converted.text, parseYamlConfig(converted.text).data, changed.map(({ definition, value }) => ({ definition, value }))) : converted.text;
    return { files: [{ path: CONFIG_FILES.yaml, content: text2 }, { path: CONFIG_FILES.markdown, content: null }], message: "Convert Prism settings to YAML", store: converted.store };
  }
  if (current.format === "markdown") {
    if (!changed.length) return null;
    const before = markdown.toString("utf8");
    const text2 = editedMarkdownText(before, changed.map(({ definition, given }) => ({ key: definition.key, value: given })));
    return text2 === before ? null : { files: [{ path: CONFIG_FILES.markdown, content: text2 }], message: `Change Prism settings: ${keys}`, store: [] };
  }
  const named = [{ definition: definitionOf("repository"), value: name }, ...address ? [{ definition: definitionOf("store"), value: address }] : []];
  const text = editedYamlText("schemaVersion: 1\n", { schemaVersion: 1 }, [...named, ...changed.map(({ definition, value }) => ({ definition, value }))]);
  return { files: [{ path: CONFIG_FILES.yaml, content: text }], message: "Add Prism settings", store: [] };
}
async function writeComponentChanges(projectRoot, slice, changes) {
  const current = await readProjectSettings(projectRoot);
  if (current.format === "markdown") throw new ProjectSettingsError("conversion_required", `The slice ${slice} changes the components, which Prism writes into ${CONFIG_FILES.yaml} when it starts, and the configuration is ${CONFIG_FILES.markdown}, which Prism does not edit; convert it to ${CONFIG_FILES.yaml} first with update_project_settings { op: "convert" }, then start the slice again.`);
  const items = answerValue("components", current.settings.find((item) => item.key === "components")?.value ?? null);
  const repository = current.settings.find((item) => item.key === "repository")?.value;
  const next = changedItems(items, changes, typeof repository === "string" ? repository : "", (item) => item);
  if (isDeepStrictEqual(next, items)) return false;
  await updateProjectSettings(projectRoot, { expectedRevision: current.revision, operations: [{ op: "set", key: "components", value: next }] });
  return true;
}
export {
  CONFIG_FILES,
  REPOSITORY_KEYS,
  checkedRepositoryValues,
  checkoutId,
  editedMarkdownText,
  plannedSave,
  writeComponentChanges
};
