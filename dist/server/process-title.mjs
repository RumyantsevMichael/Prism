// Generated from src/server/process-title.mts by scripts/native-build/compile.mjs.
import { pluginVersion } from "./plugin-root.mjs";
const PROCESS_NAME = "prism";
function nameProcess(role, detail = null, version = pluginVersion()) {
  try {
    process.title = [PROCESS_NAME, role, detail, version].filter(Boolean).join(" ");
  } catch {
  }
}
export {
  PROCESS_NAME,
  nameProcess
};
