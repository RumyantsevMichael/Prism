// Generated from src/server/session/review-app-reach.mts by scripts/native-build/compile.mjs.
const set = (value) => typeof value === "string" && value.trim() !== "";
function reviewAppReach(env = process.env) {
  const declared = typeof env.PRISM_REVIEW_APP_REACHABLE === "string" ? env.PRISM_REVIEW_APP_REACHABLE.trim().toLowerCase() : "";
  if (declared === "yes") return { reachable: "reachable", source: "environment" };
  if (declared === "no") return { reachable: "unreachable", source: "environment" };
  if (env.CLAUDE_CODE_REMOTE === "true" || set(env.CLAUDE_CODE_REMOTE_SESSION_ID)) return { reachable: "unreachable", source: "claude-code-cloud" };
  if (set(env.PRISM_LAUNCH)) return { reachable: "reachable", source: "launched" };
  return { reachable: "unknown", source: "none" };
}
export {
  reviewAppReach
};
