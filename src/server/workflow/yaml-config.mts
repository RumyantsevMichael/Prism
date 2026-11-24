import { readFileSync } from "node:fs";
import { LineCounter, parseDocument } from "../../../vendor/yaml/index.js";
import { parseStoreJson } from "./store-json.mjs";

// A repository's YAML configuration, .prism/workflow.yaml: one YAML 1.2 mapping that holds schemaVersion 1 and the settings that the shipped JSON Schema names.
// Prism checks the file against that schema itself, with the few rules the schema uses, so the shipped schema stays the one statement of the format.

export const YAML_CONFIG_FILE = ".prism/workflow.yaml";
export const YAML_SCHEMA_VERSION = 1;

type Schema = { type?: string | string[]; const?: unknown; enum?: unknown[]; required?: string[]; properties?: Record<string, Schema>; additionalProperties?: boolean | Schema; items?: Schema };

/** The JSON Schema of the YAML configuration, shipped beside this module. */
export const CONFIG_SCHEMA: Schema & { title: string } = parseStoreJson(readFileSync(new URL("./workflow-config.schema.json", import.meta.url)));

export class ConfigError extends Error {
  declare code: string;
  declare file: string;
  declare line: number | null;
  declare column: number | null;
  constructor(code: string, message: string, { file = YAML_CONFIG_FILE, line = null, column = null }: { file?: string; line?: number | null; column?: number | null } = {}) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
    Object.assign(this, { file, line, column });
  }
}

/** The parsed YAML configuration: its plain data, the top-level keys the schema does not name, and its notes. */
export interface YamlConfig {
  data: Record<string, any>;
  unknownKeys: string[];
  notes: { section: string | null; text: string }[];
}

const typeOf = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
const matchesType = (value: unknown, type: string) => type === typeOf(value) || (type === "number" && typeof value === "number") || (type === "integer" && Number.isInteger(value));
const shown = (value: unknown) => JSON.stringify(value);

// The first rule a value breaks, as { path, message, rule }, or null; path lists the keys and indexes from the document's root.
type Violation = { path: (string | number)[]; message: string; rule: string };
function violation(value: unknown, schema: Schema, at: (string | number)[]): Violation | null {
  const where = at.length ? at.join(".") : "the configuration";
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(value, type))) return { path: at, message: `${where} must be ${types.map((type) => type === "object" ? "a mapping" : type === "array" ? "a list" : type).join(" or ")}, not ${typeOf(value) === "object" ? "a mapping" : typeOf(value) === "array" ? "a list" : shown(value)} (type).`, rule: "type" };
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const) return { path: at, message: `${where} must be ${shown(schema.const)} (const).`, rule: "const" };
  if (schema.enum && !schema.enum.includes(value)) return { path: at, message: `${where} must be one of ${schema.enum.map(shown).join(", ")} (enum).`, rule: "enum" };
  if (typeOf(value) === "object") {
    const object = value as Record<string, unknown>;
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
    for (const [index, item] of (value as unknown[]).entries()) {
      const found = violation(item, schema.items, [...at, index]);
      if (found) return found;
    }
  }
  return null;
}

/** The first rule of the schema that a configuration's plain data breaks, as { path, message, rule }, or null when it follows the schema. */
export function schemaViolation(data: unknown): Violation | null {
  return violation(data, CONFIG_SCHEMA, []);
}

/**
 * Parse the text of .prism/workflow.yaml and check it against the schema: { data, unknownKeys, notes }.
 * A file that is not YAML, not a mapping, has no schemaVersion, or breaks the schema throws ConfigError config_invalid, and another schemaVersion number config_unsupported,
 * each with the file, line, and column of the first problem, or null.
 */
export function parseYamlConfig(text: string, file = YAML_CONFIG_FILE): YamlConfig {
  const lineCounter = new LineCounter();
  // The vendored library ships no type declarations, so its document is typed by use here.
  const document: any = parseDocument(text, { lineCounter, prettyErrors: true, uniqueKeys: true });
  const position = (offset: number | undefined) => {
    if (typeof offset !== "number") return { line: null, column: null };
    const { line, col } = lineCounter.linePos(offset);
    return { line, column: col };
  };
  const problem = document.errors[0];
  if (problem) {
    // A problem found only where the text ends, such as an unclosed flow collection, is named on the last line that holds text before it.
    let offset = problem.pos?.[0];
    if (typeof offset === "number" && text.slice(offset).trim() === "") offset = text.slice(0, offset).trimEnd().length;
    const { line, column } = position(offset);
    throw new ConfigError("config_invalid", `${file} is not valid YAML:${problem.message.split("\n")[0]}`, { file, line, column });
  }
  let data: unknown;
  try { data = document.toJS({ maxAliasCount: 100 }); }
  catch (error: any) { throw new ConfigError("config_invalid", `${file} cannot be read: ${error.message}`, { file }); }
  if (typeOf(data) !== "object") {
    const { line, column } = position(document.contents?.range?.[0]);
    throw new ConfigError("config_invalid", `${file} must hold one YAML mapping of settings (type).`, { file, line, column });
  }
  const object = data as Record<string, any>;
  if (!Object.hasOwn(object, "schemaVersion")) throw new ConfigError("config_invalid", `${file} must hold schemaVersion: ${YAML_SCHEMA_VERSION} (required).`, { file });
  if (typeof object.schemaVersion === "number" && object.schemaVersion !== YAML_SCHEMA_VERSION) {
    const { line, column } = position((document.get("schemaVersion", true) as any)?.range?.[0]);
    throw new ConfigError("config_unsupported", `${file} has schemaVersion ${object.schemaVersion}, which this Prism does not know; it reads schemaVersion ${YAML_SCHEMA_VERSION}.`, { file, line, column });
  }
  const found = violation(object, CONFIG_SCHEMA, []);
  if (found) {
    // The node of the broken value, or of the nearest mapping above it that the file holds, gives the line.
    let node: any = null;
    for (let depth = found.path.length; depth > 0 && !node; depth -= 1) node = document.getIn(found.path.slice(0, depth), true);
    const { line, column } = position(node?.range?.[0]);
    throw new ConfigError("config_invalid", `${file} breaks the configuration schema: ${found.message}`, { file, line, column });
  }
  const named = new Set(Object.keys(CONFIG_SCHEMA.properties ?? {}));
  return {
    data: object,
    unknownKeys: Object.keys(object).filter((key) => !named.has(key)),
    notes: (object.notes ?? []).map((note: any) => ({ section: note.section ?? null, text: note.text }))
  };
}
