// Generated from src/server/session/claude-account.mts by scripts/native-build/compile.mjs.
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseStoreJson } from "../workflow/store-json.mjs";
const ACCOUNT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const claudeAccountId = (value) => typeof value === "string" && ACCOUNT.test(value.trim()) ? value.trim().toLowerCase() : null;
const claudeConfigFile = (env = process.env) => path.join(env.CLAUDE_CONFIG_DIR || os.homedir(), ".claude.json");
async function signedInClaudeAccount(env = process.env) {
  try {
    const config = parseStoreJson(await readFile(claudeConfigFile(env), "utf8"));
    return claudeAccountId(config?.oauthAccount?.accountUuid);
  } catch {
    return null;
  }
}
const inCloudSession = (env = process.env) => env.CLAUDE_CODE_REMOTE === "true" || Boolean(env.CLAUDE_CODE_REMOTE_SESSION_ID);
async function thisClaudeAccount(env = process.env) {
  return inCloudSession(env) ? claudeAccountId(env.CLAUDE_CODE_ACCOUNT_UUID) : signedInClaudeAccount(env);
}
export {
  claudeAccountId,
  claudeConfigFile,
  inCloudSession,
  signedInClaudeAccount,
  thisClaudeAccount
};
