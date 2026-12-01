import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { log } from "../log.mjs";
import { writeAtomically } from "../workflow/artifact-store.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";

// A grant opens one tab that Prism itself opened: valid once and only for this long after issue.
const GRANT_MS = 120 * 1000;
// The shared app keeps the digests of its newest write sessions, so a handoff successor accepts the tabs the person already has.
const KEPT_TOKENS = 100;
// Grants that were used or expired are remembered this long, and at most this many, so a refused grant can be logged with why it was refused.
const SPENT_MS = 30 * 60 * 1000;
const KEPT_SPENT = 200;
// A read-only tab can ask the app to open a tab that can write; the app opens at most one such tab this often, so no page can flood the browser.
export const WRITE_TAB_GAP_MS = 5 * 1000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const WRITE_SESSIONS_FILE = "write-sessions.json";

const digest = (value: any) => createHash("sha256").update(value).digest("hex");
const credential = () => randomBytes(32).toString("base64url");

/**
 * The write sessions of one review server or app: one-time grants for the URL Prism opens, exchanged for tokens a tab keeps.
 * Only SHA-256 digests of grants and tokens are held, in memory and, with a directory, in its private file, so no file reveals a credential.
 * restore accepts the digests the directory's file holds, which only an app that starts from a handoff does; any other start begins with none and clears the file.
 */
export async function createWriteSessions({ directory = null, restore = false, now = Date.now }: any = {}) {
  const grants = new Map();
  // Each grant digest that can no longer be exchanged, with when it was issued and whether it was used or expired.
  const spent = new Map<string, { issuedAt: number; reason: string; at: number }>();
  function spend(key: string, expiresAt: number, reason: string) {
    spent.set(key, { issuedAt: expiresAt - GRANT_MS, reason, at: now() });
    for (const [old, entry] of spent) if (spent.size > KEPT_SPENT || entry.at + SPENT_MS <= now()) spent.delete(old); else break;
  }
  let tokens: any[] = [];
  const file = directory ? path.join(directory, WRITE_SESSIONS_FILE) : null;
  if (file && restore) {
    const saved = await readFile(file, "utf8").then(parseStoreJson, () => null);
    if (Array.isArray(saved?.tokens)) tokens = saved.tokens.filter((value: any) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)).slice(-KEPT_TOKENS);
  }
  let saving = Promise.resolve();
  function save() {
    if (!file) return saving;
    const text = `${JSON.stringify({ schemaVersion: 1, tokens }, null, 2)}\n`;
    saving = saving.then(() => writeAtomically(file, text, { mode: 0o600 })).catch(() => {});
    return saving;
  }
  await save();

  function sweep() {
    const at = now();
    for (const [key, expiresAt] of grants) {
      if (expiresAt > at) continue;
      grants.delete(key);
      spend(key, expiresAt, "expired");
    }
  }

  return {
    // A new grant for one browser open; the caller adds it to the URL fragment it opens and nowhere else.
    issueGrant() {
      sweep();
      const grant = credential();
      grants.set(digest(grant), now() + GRANT_MS);
      return grant;
    },
    // Consumes a live grant and answers a new token, or null for a used, expired, or unknown grant.
    // A refused grant is logged as write_grant_refused with why: used, expired, malformed, or unknown, which an app that restarted since issuing it also answers.
    async exchange(grant: any) {
      sweep();
      const key = typeof grant === "string" && TOKEN.test(grant) ? digest(grant) : null;
      const expiresAt = key ? grants.get(key) : undefined;
      if (!key || expiresAt === undefined) {
        const known = key ? spent.get(key) : undefined;
        log.warn("write_grant_refused", known ? { reason: known.reason, ageMs: now() - known.issuedAt } : { reason: key ? "unknown" : "malformed" });
        return null;
      }
      grants.delete(key);
      spend(key, expiresAt, "used");
      log.info("write_grant_taken", { ageMs: now() - (expiresAt - GRANT_MS) });
      const token = credential();
      tokens = [...tokens, digest(token)].slice(-KEPT_TOKENS);
      await save();
      return token;
    },
    // Whether a token is a live write session of this server or app.
    valid(token: string) {
      return typeof token === "string" && TOKEN.test(token) && tokens.includes(digest(token));
    }
  };
}

/**
 * Opens a tab that can write for a read-only tab that asks: a new grant in the fragment of the URL it opens in the person's browser, as prism review does.
 * The grant goes only to the browser, never back to the page that asked, so asking gives no write access to whoever asks.
 * It answers { opened } or { tooSoon } when another tab opened less than gapMs ago, and logs each open with the asking tab's read-only reason.
 */
export function createWriteTabOpener({ writeSessions, openBrowser, gapMs = WRITE_TAB_GAP_MS, now = Date.now }: { writeSessions: any; openBrowser: (url: string) => Promise<boolean>; gapMs?: number; now?: () => number }) {
  let last = -Infinity;
  return async (url: string, reason: string | null) => {
    if (now() - last < gapMs) return { opened: false, tooSoon: true };
    last = now();
    const opened = Boolean(await openBrowser(withWriteGrant(url, writeSessions.issueGrant())).catch(() => false));
    log.info("write_tab_opened", { reason: reason ?? "unknown", opened });
    return { opened };
  };
}

/** The URL that Prism opens: the review URL with the grant in its fragment, which never reaches a server. */
export function withWriteGrant(url: string, grant: any) {
  if (!grant) return url;
  const value = new URL(url);
  value.hash = `write=${grant}`;
  return value.href;
}
