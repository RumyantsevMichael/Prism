// Generated from src/hooks/run-hooks.mts by scripts/native-build/compile.mjs.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runHookGroup } from "../server/hook-relay.mjs";
const HOOKS = /* @__PURE__ */ new Set([
  "deliver-gate-answers",
  "keep-orchestrator-role",
  "offer-prism",
  "record-session-facts",
  "record-session-trace",
  "withdraw-launch-questions"
]);
const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] && modulePath === path.resolve(process.argv[1])) {
  const hooks = process.argv.slice(2).filter((hook) => HOOKS.has(hook));
  await runHookGroup(hooks, async (hook, input) => (await import(`./${hook}.mjs`)).hookText(input));
}
