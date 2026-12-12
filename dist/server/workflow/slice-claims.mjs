// Generated from src/server/workflow/slice-claims.mts by scripts/native-build/compile.mjs.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { codexTurnMetadata } from "./codex-turn-metadata.mjs";
import { runGit } from "./record-store-sync.mjs";
import { hostLabel } from "../review/workspace-identity.mjs";
import { parseStoreJson } from "./store-json.mjs";
import { validUntil } from "./view-validity.mjs";
import { isAgentModel } from "../session/agent-models.mjs";
import { environmentSessionLink, isSessionLink } from "../session/session-links.mjs";
import { harnessLabel, isHarness } from "../session/agent-harnesses.mjs";
const CLAIM_ACTIVITIES = Object.freeze(["design", "implementation"]);
const CLAIM_FIELDS = ["schemaVersion", "slug", "holder", "label", "harness", "client", "model", "session", "activity", "claimedAt", "renewedAt", "expiresAt", "nonce"];
const READ_FIELDS = [...CLAIM_FIELDS.slice(0, 4), "host", ...CLAIM_FIELDS.slice(4)];
const HOST_LIMIT = 64;
const CLIENT_LIMIT = 128;
const renewFromEnv = (value) => /^\d+$/.test(String(value ?? "").trim()) && Number(value) >= 10 && Number(value) <= 6e5 ? Number(value) : null;
const SETTINGS = { leaseMs: 30 * 60 * 1e3, renewMs: renewFromEnv(process.env.PRISM_CLAIM_RENEW_MS) ?? 10 * 60 * 1e3 };
function sessionHolder(env = process.env) {
  return digestHolder(env.CLAUDE_CODE_SESSION_ID);
}
const digestHolder = (value) => {
  const id = typeof value === "string" ? value.trim() : "";
  return id ? `session-${createHash("sha256").update(id).digest("hex").slice(0, 16)}` : null;
};
const identity = { holder: sessionHolder() ?? randomBytes(8).toString("hex"), label: null, client: null, session: environmentSessionLink() };
const holderOf = (sessionId) => digestHolder(sessionId);
function harnessName(clientInfo) {
  for (const value of [clientInfo?.title, clientInfo?.name]) {
    const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, HOST_LIMIT).trim() : "";
    if (name) return name;
  }
  return null;
}
const isClientName = (value) => typeof value === "string" && value.length >= 1 && value.length <= CLIENT_LIMIT && /\S/.test(value) && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
function clientOwnName(clientInfo) {
  const title = clientInfo?.title;
  const value = typeof title === "string" && /\S/.test(title) ? title : clientInfo?.name;
  return isClientName(value) ? value : null;
}
const agentCall = new AsyncLocalStorage();
const withClaimAgent = (main, run) => agentCall.run({ main: main === true }, run);
const callIsMainAgent = () => agentCall.getStore()?.main === true;
const claimClient = () => identity.client;
const callFacts = new AsyncLocalStorage();
const withCallFacts = (facts, run) => callFacts.run(facts, run);
async function callHarness(root, initiative) {
  const facts = callFacts.getStore();
  if (!facts) return null;
  const harness = await facts.harness(root, initiative).catch(() => null);
  return isHarness(harness) ? harness : null;
}
const callSession = new AsyncLocalStorage();
function callSessionId(metadata) {
  for (const value of [metadata?.sessionId, codexTurnMetadata(metadata)?.session_id]) if (typeof value === "string" && value.trim()) return value;
  return null;
}
function withCallSessionHolder(sessionId, run) {
  const holder = typeof sessionId === "string" && sessionId.trim() ? digestHolder(sessionId.trim()) : null;
  return holder ? callSession.run(holder, run) : run();
}
function withCallSession(metadata, run) {
  const holder = digestHolder(callSessionId(metadata));
  return holder ? callSession.run(holder, run) : run();
}
const labels = /* @__PURE__ */ new Map();
const held = /* @__PURE__ */ new Map();
const lost = /* @__PURE__ */ new Map();
let timer = null;
let renewing = null;
function configureClaims(settings = {}) {
  for (const key of ["leaseMs", "renewMs"]) if (Number.isFinite(settings[key])) SETTINGS[key] = settings[key];
  if (typeof settings.holder === "string") identity.holder = settings.holder;
  if (settings.label !== void 0) identity.label = settings.label;
  if (settings.client !== void 0) identity.client = settings.client;
  if (settings.session !== void 0) identity.session = settings.session;
  if (timer) {
    clearInterval(timer);
    timer = null;
    startTimer();
  }
}
const claimHolder = () => callSession.getStore() ?? identity.holder;
const claimSession = () => callSession.getStore() === void 0 ? identity.session : null;
async function claimLabel(folder) {
  if (identity.label) return identity.label;
  if (!labels.has(folder)) {
    const name = (await runGit(folder, ["config", "user.name"])).text.replace(/\s+/g, " ").trim();
    const host = hostLabel();
    labels.set(folder, (name ? `${name} on ${host}` : host).slice(0, 200));
  }
  return labels.get(folder);
}
const isLive = (claim, now = Date.now()) => {
  if (!claim) return false;
  const expires = Date.parse(claim.expiresAt);
  if (!(expires > now)) return false;
  validUntil(expires);
  return true;
};
function shownClaimFacts(claim) {
  const host = harnessLabel(claim.harness);
  const client = isClientName(claim.client) ? claim.client : typeof claim.host === "string" && validHost(claim.host) ? claim.host : null;
  return { ...host ? { host } : {}, ...client ? { client } : {} };
}
const validHost = (host) => typeof host === "string" && Boolean(host.trim()) && host.length <= HOST_LIMIT;
const claimView = (claim) => ({ slug: claim.slug, holder: claim.holder, label: claim.label, ...shownClaimFacts(claim), ...claim.model ? { model: claim.model } : {}, activity: claim.activity, expiresAt: claim.expiresAt });
function serializeClaim(claim) {
  const client = isClientName(claim.client) ? claim.client : validHost(claim.host) && isClientName(claim.host) ? claim.host : void 0;
  return `${JSON.stringify(Object.fromEntries(CLAIM_FIELDS.map((key) => [key, key === "schemaVersion" ? 1 : key === "client" ? client : key === "harness" ? isHarness(claim.harness) ? claim.harness : void 0 : claim[key]])), null, 2)}
`;
}
function parseClaim(slug, bytes) {
  let claim;
  try {
    claim = parseStoreJson(Buffer.isBuffer(bytes) ? bytes.toString("utf8") : bytes);
  } catch {
    return { problem: `${slug}: the claim record must contain valid JSON.` };
  }
  const problems = [];
  if (claim === null || typeof claim !== "object" || Array.isArray(claim)) return { problem: `${slug}: the claim record must be a JSON object.` };
  if (claim.schemaVersion !== 1) problems.push("schemaVersion must be 1");
  if (claim.slug !== slug) problems.push(`slug must be ${slug}`);
  if (claim.host !== void 0 && (typeof claim.host !== "string" || !claim.host.trim() || claim.host.length > HOST_LIMIT)) problems.push(`host must be a non-empty string of at most ${HOST_LIMIT} characters when present`);
  for (const key of ["holder", "label", "nonce"]) if (typeof claim[key] !== "string" || !claim[key].trim() || claim[key].length > 200) problems.push(`${key} must be a non-empty string of at most 200 characters`);
  for (const key of ["claimedAt", "renewedAt", "expiresAt"]) if (typeof claim[key] !== "string" || !Number.isFinite(Date.parse(claim[key]))) problems.push(`${key} must be a date-time`);
  if (!CLAIM_ACTIVITIES.includes(claim.activity)) problems.push(`activity must be ${CLAIM_ACTIVITIES.join(" or ")}`);
  if (problems.length) return { problem: `${slug}: the claim record is invalid: ${problems.join("; ")}.` };
  const kept = (key) => Object.hasOwn(claim, key) && (key !== "harness" || isHarness(claim.harness)) && (key !== "client" || isClientName(claim.client)) && (key !== "model" || isAgentModel(claim.model)) && (key !== "session" || isSessionLink(claim.session));
  return { claim: Object.fromEntries(READ_FIELDS.filter(kept).map((key) => [key, key === "session" ? { kind: claim.session.kind, id: claim.session.id } : claim[key]])) };
}
function newClaim(previous, { slug, holder, label, harness = null, client = null, model = null, session = null, activity, now }) {
  const at = new Date(now).toISOString();
  const kept = previous?.holder === holder && previous.activity === activity && isLive(previous, now);
  return { schemaVersion: 1, slug, holder, label, ...isHarness(harness) ? { harness } : {}, ...isClientName(client) ? { client } : {}, ...isAgentModel(model) ? { model } : {}, ...isSessionLink(session) ? { session: { kind: session.kind, id: session.id } } : {}, activity, claimedAt: kept ? previous.claimedAt : at, renewedAt: at, expiresAt: new Date(now + SETTINGS.leaseMs).toISOString(), nonce: randomBytes(12).toString("hex") };
}
const renewedClaim = (claim, now) => ({ ...claim, renewedAt: new Date(now).toISOString(), expiresAt: new Date(now + SETTINGS.leaseMs).toISOString() });
const ancestors = (slices, slug) => {
  const found = [];
  for (let current = slices[slug]?.parent, depth = 0; current !== null && current !== void 0 && depth < 1e3; current = slices[current]?.parent, depth += 1) found.push(current);
  return found;
};
function blockingClaim(slices, claims, slug, holder, now = Date.now()) {
  const related = [slug, ...ancestors(slices, slug), ...Object.keys(slices).filter((key) => key !== slug && ancestors(slices, key).includes(slug)).sort()];
  for (const key of related) {
    const claim = claims.get(key);
    if (claim && claim.holder !== holder && isLive(claim, now)) return claim;
  }
  return null;
}
function claimedMessage(slug, claim) {
  const through = claim.slug === slug ? "" : ` through its claim on ${claim.slug}`;
  return `The slice ${slug} is claimed by ${claim.label} for ${claim.activity}${through} until ${claim.expiresAt}, so this update was not applied. Work on another slice; the claim ends when its holder finishes or stops renewing it, or when a person releases it with release_claim.`;
}
function startTimer() {
  if (timer || !held.size) return;
  timer = setInterval(() => {
    void renewHeldClaims();
  }, SETTINGS.renewMs);
  timer.unref();
}
const heldKey = (root, initiative, slug) => `${root}\0${initiative}\0${slug}`;
function holdClaim(root, initiative, claim, { main = callIsMainAgent() } = {}) {
  held.set(heldKey(root, initiative, claim.slug), { root, initiative, slug: claim.slug, holder: claim.holder, nonce: claim.nonce, main });
  startTimer();
}
function adoptClaims(root, initiative, claims, now = Date.now()) {
  for (const claim of claims.values()) {
    if (claim.holder === claimHolder() && isLive(claim, now) && !held.has(heldKey(root, initiative, claim.slug))) holdClaim(root, initiative, claim);
  }
}
function pendClaim(root, initiative, slug, nonce) {
  const entry = held.get(heldKey(root, initiative, slug));
  if (entry) entry.pending = nonce;
}
function settleClaim(root, initiative, slug, nonce) {
  const entry = held.get(heldKey(root, initiative, slug));
  if (entry?.pending === nonce) delete entry.pending;
}
function dropClaim(root, initiative, slug) {
  held.delete(heldKey(root, initiative, slug));
  if (!held.size && timer) {
    clearInterval(timer);
    timer = null;
  }
}
const heldClaims = () => [...held.values()].map((entry) => ({ ...entry }));
function lossOf(entry, claim, now) {
  if (!claim) return "released";
  if (claim.holder !== entry.holder || claim.nonce !== entry.nonce && claim.nonce !== entry.pending) return `replaced by ${claim.label}`;
  if (!isLive(claim, now)) return "expired";
  return null;
}
function takeLostClaims(root, initiative, claims, now = Date.now()) {
  for (const entry of [...held.values()].filter((item) => item.root === root && item.initiative === initiative)) {
    const reason = lossOf(entry, claims.get(entry.slug), now);
    if (reason) markLost(entry, reason);
  }
  const key = `${root}\0${initiative}`;
  const found = lost.get(key) ?? [];
  lost.delete(key);
  return found;
}
function markLost(entry, reason) {
  dropClaim(entry.root, entry.initiative, entry.slug);
  const key = `${entry.root}\0${entry.initiative}`;
  if (!lost.has(key)) lost.set(key, []);
  lost.get(key).push({ slug: entry.slug, reason });
}
function renewHeldClaims() {
  if (renewing) return renewing;
  renewing = (async () => {
    const { renewClaim } = await import("./initiative.mjs");
    for (const entry of [...held.values()]) {
      let outcome;
      try {
        outcome = await renewClaim(entry);
      } catch {
        continue;
      }
      if (outcome.lost && held.get(heldKey(entry.root, entry.initiative, entry.slug))?.nonce === entry.nonce) markLost(entry, outcome.lost);
    }
  })().finally(() => {
    renewing = null;
  });
  return renewing;
}
function renewal(entry, claim, now = Date.now(), model = null) {
  const reason = lossOf(entry, claim, now);
  if (reason) return { lost: reason };
  const { model: _previous, ...rest } = renewedClaim(claim, now);
  return { claim: entry.main && isAgentModel(model) ? { ...rest, model } : rest };
}
function stopClaimRenewals() {
  if (timer) clearInterval(timer);
  timer = null;
  held.clear();
  lost.clear();
}
export {
  CLAIM_ACTIVITIES,
  adoptClaims,
  blockingClaim,
  callHarness,
  callIsMainAgent,
  callSessionId,
  claimClient,
  claimHolder,
  claimLabel,
  claimSession,
  claimView,
  claimedMessage,
  clientOwnName,
  configureClaims,
  dropClaim,
  harnessName,
  heldClaims,
  holdClaim,
  holderOf,
  isClientName,
  isLive,
  newClaim,
  parseClaim,
  pendClaim,
  renewHeldClaims,
  renewal,
  renewedClaim,
  serializeClaim,
  sessionHolder,
  settleClaim,
  shownClaimFacts,
  stopClaimRenewals,
  takeLostClaims,
  withCallFacts,
  withCallSession,
  withCallSessionHolder,
  withClaimAgent
};
