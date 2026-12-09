import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseStoreJson } from "../workflow/store-json.mjs";

// The Claude account that this computer's Claude Code is signed in to, which a wake of a cloud session must match: Claude Code keeps
// it as oauthAccount.accountUuid in its global config, .claude.json in the folder that CLAUDE_CONFIG_DIR names or in the home folder.

const ACCOUNT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An account id in lower case when it is a UUID of the form 8-4-4-4-12 hexadecimal digits, else null. */
export const claudeAccountId = (value: unknown): string | null => (typeof value === "string" && ACCOUNT.test(value.trim()) ? value.trim().toLowerCase() : null);

/** The global config file of this computer's Claude Code. */
export const claudeConfigFile = (env: NodeJS.ProcessEnv = process.env) => path.join(env.CLAUDE_CONFIG_DIR || os.homedir(), ".claude.json");

/** The account this computer's Claude Code is signed in to, in lower case, or null when the config is missing, unreadable, or names none. */
export async function signedInClaudeAccount(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const file = claudeConfigFile(env);
  try {
    // The config holds much more than the account and can be hundreds of kilobytes, so its account is read again only when the file changed.
    const info = await stat(file);
    const version = `${info.size}\0${info.mtimeMs}\0${info.ino}`;
    const kept = accounts.get(file);
    if (kept?.version === version) return kept.account;
    const config: any = parseStoreJson(await readFile(file, "utf8"));
    const account = claudeAccountId(config?.oauthAccount?.accountUuid);
    accounts.set(file, { version, account });
    return account;
  } catch {
    accounts.delete(file);
    return null;
  }
}
const accounts = new Map<string, { version: string; account: string | null }>();

/** Whether this process runs in a Claude Code cloud session. */
export const inCloudSession = (env: NodeJS.ProcessEnv = process.env) => env.CLAUDE_CODE_REMOTE === "true" || Boolean(env.CLAUDE_CODE_REMOTE_SESSION_ID);

/**
 * This computer's Claude account, which tells whose a question or an answer is: in a Claude Code cloud session the session's
 * CLAUDE_CODE_ACCOUNT_UUID, and elsewhere the account that this computer's Claude Code is signed in to; null when it names none.
 * No Git name or email ever stands in for it.
 */
export async function thisClaudeAccount(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return inCloudSession(env) ? claudeAccountId(env.CLAUDE_CODE_ACCOUNT_UUID) : signedInClaudeAccount(env);
}
