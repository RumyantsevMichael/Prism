// Generated from src/server/workflow/yaml-config.mts by scripts/native-build/compile.mjs.
import { readFileSync } from "node:fs";
import { LineCounter, parseDocument } from "../../../vendor/yaml/index.js";
import { parseStoreJson } from "./store-json.mjs";
const YAML_CONFIG_FILE = ".prism/workflow.yaml";
const YAML_SCHEMA_VERSION = 1;
const CONFIG_SCHEMA = parseStoreJson(readFileSync(new URL("./workflow-config.schema.json", import.meta.url)));
class ConfigError extends Error {
  constructor(code, message, { file = YAML_CONFIG_FILE, line = null, column = null } = {}) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
    Object.assign(this, { file, line, column });
  }
}
const typeOf = (value) => value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
const matchesType = (value, type) => type === typeOf(value) || type === "number" && typeof value === "number" || type === "integer" && Number.isInteger(value);
const shown = (value) => JSON.stringify(value);
function violation(value, schema, at) {
  const where = at.length ? at.join(".") : "the configuration";
  if (schema.type !== void 0) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(value, type))) return { path: at, message: `${where} must be ${types.map((type) => type === "object" ? "a mapping" : type === "array" ? "a list" : type).join(" or ")}, not ${typeOf(value) === "object" ? "a mapping" : typeOf(value) === "array" ? "a list" : shown(value)} (type).`, rule: "type" };
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const) return { path: at, message: `${where} must be ${shown(schema.const)} (const).`, rule: "const" };
  if (schema.enum && !schema.enum.includes(value)) return { path: at, message: `${where} must be one of ${schema.enum.map(shown).join(", ")} (enum).`, rule: "enum" };
  if (typeOf(value) === "object") {
    const object = value;
    for (const key of schema.required ?? []) if (!Object.hasOwn(object, key)) return { path: at, message: `${where} must hold ${key} (required).`, rule: "required" };
    for (const [key, item] of Object.entries(object)) {
      const named = schema.properties?.[key];
      if (named) {
        const found = violation(item, named, [...at, key]);
        if (found) return found;
      } else if (schema.additionalProperties === false) {
        return { path: [...at, key], message: `${[...at, key].join(".")} is not a key of ${where} (additionalProperties).`, rule: "additionalProperties" };
      } else if (typeof schema.additionalProperties === "object") {
        const found = violation(item, schema.additionalProperties, [...at, key]);
        if (found) return found;
      }
    }
  }
  if (typeOf(value) === "array" && schema.items) {
    for (const [index, item] of value.entries()) {
      const found = violation(item, schema.items, [...at, index]);
      if (found) return found;
    }
  }
  return null;
}
function schemaViolation(data) {
  return violation(data, CONFIG_SCHEMA, []);
}
function parseYamlConfig(text, file = YAML_CONFIG_FILE) {
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter, prettyErrors: true, uniqueKeys: true });
  const position = (offset) => {
    if (typeof offset !== "number") return { line: null, column: null };
    const { line, col } = lineCounter.linePos(offset);
    return { line, column: col };
  };
  const problem = document.errors[0];
  if (problem) {
    let offset = problem.pos?.[0];
    if (typeof offset === "number" && text.slice(offset).trim() === "") offset = text.slice(0, offset).trimEnd().length;
    const { line, column } = position(offset);
    throw new ConfigError("config_invalid", `${file} is not valid YAML:${problem.message.split("\n")[0]}`, { file, line, column });
  }
  let data;
  try {
    data = document.toJS({ maxAliasCount: 100 });
  } catch (error) {
    throw new ConfigError("config_invalid", `${file} cannot be read: ${error.message}`, { file });
  }
  if (typeOf(data) !== "object") {
    const { line, column } = position(document.contents?.range?.[0]);
    throw new ConfigError("config_invalid", `${file} must hold one YAML mapping of settings (type).`, { file, line, column });
  }
  const object = data;
  if (!Object.hasOwn(object, "schemaVersion")) throw new ConfigError("config_invalid", `${file} must hold schemaVersion: ${YAML_SCHEMA_VERSION} (required).`, { file });
  if (typeof object.schemaVersion === "number" && object.schemaVersion !== YAML_SCHEMA_VERSION) {
    const { line, column } = position(document.get("schemaVersion", true)?.range?.[0]);
    throw new ConfigError("config_unsupported", `${file} has schemaVersion ${object.schemaVersion}, which this Prism does not know; it reads schemaVersion ${YAML_SCHEMA_VERSION}.`, { file, line, column });
  }
  const found = violation(object, CONFIG_SCHEMA, []);
  if (found) {
    let node = null;
    for (let depth = found.path.length; depth > 0 && !node; depth -= 1) node = document.getIn(found.path.slice(0, depth), true);
    const { line, column } = position(node?.range?.[0]);
    throw new ConfigError("config_invalid", `${file} breaks the configuration schema: ${found.message}`, { file, line, column });
  }
  const named = new Set(Object.keys(CONFIG_SCHEMA.properties ?? {}));
  return {
    data: object,
    unknownKeys: Object.keys(object).filter((key) => !named.has(key)),
    notes: (object.notes ?? []).map((note) => ({ section: note.section ?? null, text: note.text }))
  };
}
export {
  CONFIG_SCHEMA,
  ConfigError,
  YAML_CONFIG_FILE,
  YAML_SCHEMA_VERSION,
  parseYamlConfig,
  schemaViolation
};
