// Generated from src/server/workflow/codex-turn-metadata.mts by scripts/native-build/compile.mjs.
import { parseStoreJson } from "./store-json.mjs";
function codexTurnMetadata(meta) {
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
export {
  codexTurnMetadata
};
