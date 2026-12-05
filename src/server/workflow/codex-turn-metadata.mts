import { parseStoreJson } from "./store-json.mjs";

/**
 * The turn metadata that Codex sends with a tool call as `x-codex-turn-metadata`, or null when the call carries none that reads as an object.
 * Codex builds it as an object, and its own MCP servers also accept it as JSON text, so Prism reads both forms the same way wherever it reads the metadata.
 */
export function codexTurnMetadata(meta: any): Record<string, any> | null {
  let value = meta?.["x-codex-turn-metadata"];
  if (typeof value === "string") {
    try {
      value = parseStoreJson(value);
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
