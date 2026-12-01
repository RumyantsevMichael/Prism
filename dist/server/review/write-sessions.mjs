// Generated from src/server/review/write-sessions.mts by scripts/native-build/compile.mjs.
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { log } from "../log.mjs";
import { writeAtomically } from "../workflow/artifact-store.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";
const GRANT_MS = 120 * 1e3;
const KEPT_TOKENS = 100;
const SPENT_MS = 30 * 60 * 1e3;
const KEPT_SPENT = 200;
const WRITE_TAB_GAP_MS = 5 * 1e3;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const WRITE_SESSIONS_FILE = "write-sessions.json";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const credential = () => randomBytes(32).toString("base64url");
async function createWriteSessions({ directory = null, restore = false, now = Date.now } = {}) {
  const grants = /* @__PURE__ */ new Map();
  const spent = /* @__PURE__ */ new Map();
  function spend(key, expiresAt, reason) {
    spent.set(key, { issuedAt: expiresAt - GRANT_MS, reason, at: now() });
    for (const [old, entry] of spent) if (spent.size > KEPT_SPENT || entry.at + SPENT_MS <= now()) spent.delete(old);
    else break;
  }
  let tokens = [];
  const file = directory ? path.join(directory, WRITE_SESSIONS_FILE) : null;
  if (file && restore) {
    const saved = await readFile(file, "utf8").then(parseStoreJson, () => null);
    if (Array.isArray(saved?.tokens)) tokens = saved.tokens.filter((value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)).slice(-KEPT_TOKENS);
  }
  let saving = Promise.resolve();
  function save() {
    if (!file) return saving;
    const text = `${JSON.stringify({ schemaVersion: 1, tokens }, null, 2)}
`;
    saving = saving.then(() => writeAtomically(file, text, { mode: 384 })).catch(() => {
    });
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
    async exchange(grant) {
      sweep();
      const key = typeof grant === "string" && TOKEN.test(grant) ? digest(grant) : null;
      const expiresAt = key ? grants.get(key) : void 0;
      if (!key || expiresAt === void 0) {
        const known = key ? spent.get(key) : void 0;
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
    valid(token) {
      return typeof token === "string" && TOKEN.test(token) && tokens.includes(digest(token));
    }
  };
}
function createWriteTabOpener({ writeSessions, openBrowser, gapMs = WRITE_TAB_GAP_MS, now = Date.now }) {
  let last = -Infinity;
  return async (url, reason) => {
    if (now() - last < gapMs) return { opened: false, tooSoon: true };
    last = now();
    const opened = Boolean(await openBrowser(withWriteGrant(url, writeSessions.issueGrant())).catch(() => false));
    log.info("write_tab_opened", { reason: reason ?? "unknown", opened });
    return { opened };
  };
}
function withWriteGrant(url, grant) {
  if (!grant) return url;
  const value = new URL(url);
  value.hash = `write=${grant}`;
  return value.href;
}
export {
  WRITE_SESSIONS_FILE,
  WRITE_TAB_GAP_MS,
  createWriteSessions,
  createWriteTabOpener,
  withWriteGrant
};
