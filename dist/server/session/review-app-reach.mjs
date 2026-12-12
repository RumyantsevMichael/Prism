// Generated from src/server/session/review-app-reach.mts by scripts/native-build/compile.mjs.
const set = (value) => typeof value === "string" && value.trim() !== "";
const antigravitySession = (env) => set(env.ANTIGRAVITY_APP_DATA_DIR) || set(env.ANTIGRAVITY_CONFIG_DIR) || set(env.ANTIGRAVITY_CONVERSATION_ID) || set(env.ANTIGRAVITY_SESSION_ID);
const antigravityRemote = (env) => env.ANTIGRAVITY_REMOTE === "true" || env.ANTIGRAVITY_REMOTE === "1" || set(env.JETSKI_REMOTE_AGENT) || set(env.JULES_SESSION_ID) || antigravitySession(env) && (set(env.DEBOX) || set(env.DEVBOX)) || typeof env.ANTIGRAVITY_CONVERSATION_ID === "string" && env.ANTIGRAVITY_CONVERSATION_ID.includes("jetski_remote_agents");
function reviewAppReach(env = process.env) {
  const declared = typeof env.PRISM_REVIEW_APP_REACHABLE === "string" ? env.PRISM_REVIEW_APP_REACHABLE.trim().toLowerCase() : "";
  if (declared === "yes") return { reachable: "reachable", source: "environment" };
  if (declared === "no") return { reachable: "unreachable", source: "environment" };
  if (set(env.PRISM_LAUNCH)) return { reachable: "reachable", source: "launched" };
  if (env.CLAUDE_CODE_REMOTE === "true" || set(env.CLAUDE_CODE_REMOTE_SESSION_ID)) return { reachable: "unreachable", source: "claude-code-cloud" };
  if (antigravityRemote(env)) return { reachable: "unreachable", source: "antigravity-remote" };
  return { reachable: "unknown", source: "none" };
}
export {
  reviewAppReach
};
