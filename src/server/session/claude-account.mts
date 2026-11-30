import { readFile } from "node:fs/promises";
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
  try {
    const config: any = parseStoreJson(await readFile(claudeConfigFile(env), "utf8"));
    return claudeAccountId(config?.oauthAccount?.accountUuid);
  } catch {
    return null;
  }
}
