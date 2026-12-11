// Whether this session can reach a review app, read from sources that any harness can give rather than one harness's own variable,
// so that an agent records a person's chat answer only where no review app is reachable.

export type ReviewAppReach = { reachable: "reachable" | "unreachable" | "unknown"; source: "environment" | "claude-code-cloud" | "antigravity-remote" | "launched" | "none" };

const set = (value: unknown) => typeof value === "string" && value.trim() !== "";
const antigravityRemote = (env: NodeJS.ProcessEnv) => (
  env.ANTIGRAVITY_REMOTE === "true"
  || env.ANTIGRAVITY_REMOTE === "1"
  || set(env.JETSKI_REMOTE_AGENT)
  || set(env.DEBOX)
  || set(env.DEVBOX)
  || set(env.JULES_SESSION_ID)
  || (typeof env.ANTIGRAVITY_CONVERSATION_ID === "string" && env.ANTIGRAVITY_CONVERSATION_ID.includes("jetski_remote_agents"))
);

/**
 * The first source that answers, in this order: PRISM_REVIEW_APP_REACHABLE, yes or no, which any harness or ACP agent sets in its MCP server configuration;
 * a Claude Code cloud session or an Antigravity remote sandbox, which no review app reaches; a session that this machine's review app launched,
 * which names its launch in PRISM_LAUNCH; and otherwise unknown.
 */
export function reviewAppReach(env: NodeJS.ProcessEnv = process.env): ReviewAppReach {
  const declared = typeof env.PRISM_REVIEW_APP_REACHABLE === "string" ? env.PRISM_REVIEW_APP_REACHABLE.trim().toLowerCase() : "";
  if (declared === "yes") return { reachable: "reachable", source: "environment" };
  if (declared === "no") return { reachable: "unreachable", source: "environment" };
  if (env.CLAUDE_CODE_REMOTE === "true" || set(env.CLAUDE_CODE_REMOTE_SESSION_ID)) return { reachable: "unreachable", source: "claude-code-cloud" };
  if (antigravityRemote(env)) return { reachable: "unreachable", source: "antigravity-remote" };
  if (set(env.PRISM_LAUNCH)) return { reachable: "reachable", source: "launched" };
  return { reachable: "unknown", source: "none" };
}
