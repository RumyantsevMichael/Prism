// Generated from src/server/session/claude-account.mts by scripts/native-build/compile.mjs.
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseStoreJson } from "../workflow/store-json.mjs";
const ACCOUNT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const claudeAccountId = (value) => typeof value === "string" && ACCOUNT.test(value.trim()) ? value.trim().toLowerCase() : null;
const claudeConfigFile = (env = process.env) => path.join(env.CLAUDE_CONFIG_DIR || os.homedir(), ".claude.json");
async function signedInClaudeAccount(env = process.env) {
  const file = claudeConfigFile(env);
  try {
    const info = await stat(file);
    const version = `${info.size}\0${info.mtimeMs}\0${info.ino}`;
    const kept = accounts.get(file);
    if (kept?.version === version) return kept.account;
    const config = parseStoreJson(await readFile(file, "utf8"));
    const account = claudeAccountId(config?.oauthAccount?.accountUuid);
    accounts.set(file, { version, account });
    return account;
  } catch {
    accounts.delete(file);
    return null;
  }
}
const accounts = /* @__PURE__ */ new Map();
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
