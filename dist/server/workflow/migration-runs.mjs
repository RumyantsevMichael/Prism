// Generated from src/server/workflow/migration-runs.mts by scripts/native-build/compile.mjs.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "./artifact-store.mjs";
import { listFormatMigrationRecords, locateRecord, readRecord, removeRecord, storeWritesRefused, withRecordLock, writeRecord } from "./record-store.mjs";
import { syncRecordStoreNow } from "./record-store-sync.mjs";
import { parseStoreJson } from "./store-json.mjs";
import { artifactAddress, artifactLocation, artifactPathOf, locationArtifact } from "./artifact-paths.mjs";
import { artifactKinds, readWorkflowConfig } from "./workflow-config.mjs";
import { execGit } from "../git.mjs";
const RUN_ID = /^run-[0-9a-f]{16}$/;
const RUN_STATUSES = Object.freeze(["starting", "running", "waiting-for-host", "asking", "continuing", "applied", "failed", "partly-applied"]);
const OPEN_STATUSES = /* @__PURE__ */ new Set(["starting", "running", "continuing"]);
const ENDED_STATUSES = /* @__PURE__ */ new Set(["applied", "failed", "partly-applied"]);
const ENDED = ENDED_STATUSES;
const REASON_MAX = 500;
const MIGRATED_TYPES = /* @__PURE__ */ new Set(["requirements", "adr", "glossary"]);
const ASKED_AGAIN = "The run asked again after the person answered.";
const START_LOCK = { kind: "format-migration", id: "run-0000000000000000" };
const LOCAL_SYNC = /* @__PURE__ */ new Set(["no_upstream", "not_a_repository"]);
class MigrationRunError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "FormatMigrationError";
    this.code = code;
    Object.assign(this, details);
  }
}
const fail = (code, message, details) => new MigrationRunError(code, message, details);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const labelOf = (scope) => scope?.label ?? null;
const runKey = (id) => ({ kind: "format-migration", id });
const serialize = (record) => `${JSON.stringify(record, null, 2)}
`;
const placeOf = (entry) => typeof entry.location === "string" ? entry.location : entry.path;
const sameArtifact = (left, right) => placeOf(left) === placeOf(right) && labelOf(left.scope) === labelOf(right.scope);
const artifactName = (entry) => entry.scope === null || entry.scope === void 0 ? entry.path : `${entry.path} in scope ${entry.scope.label}`;
async function storeRefusing(action) {
  try {
    return await action();
  } catch (error) {
    if (error?.name === "FormatMigrationError") throw error;
    if (["ArtifactError", "RecordStoreError", "ComponentError", "ArtifactCheckError"].includes(error?.name) && typeof error.code === "string") {
      throw fail(error.code, error.message, Object.fromEntries(["store", "scopes", "path", "component", "components"].filter((key) => error[key] !== void 0).map((key) => [key, error[key]])));
    }
    throw error;
  }
}
const SCOPE_KINDS = /* @__PURE__ */ new Set(["workspace", "repository", "component"]);
const isStoreEntry = (value) => isRecord(value) && typeof value.path === "string" && isRecord(value.scope) && typeof value.scope.label === "string" && SCOPE_KINDS.has(value.scope.kind);
async function kindsOf(root) {
  try {
    return artifactKinds(await readWorkflowConfig(root));
  } catch {
    return null;
  }
}
function storeLocationOf(kinds, entry) {
  if (!kinds || !isStoreEntry(entry)) return null;
  const address = artifactAddress(kinds, entry.path);
  return address ? artifactLocation(entry.scope, address) : null;
}
function mapStoreEntries(value, map) {
  if (Array.isArray(value)) return value.map((item) => mapStoreEntries(item, map));
  if (!isRecord(value)) return value;
  const mapped = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStoreEntries(item, map)]));
  return isStoreEntry(mapped) ? map(mapped) : mapped;
}
function localized(kinds, record) {
  if (!kinds) return record;
  return mapStoreEntries(record, (entry) => {
    if (typeof entry.location !== "string") {
      const location = storeLocationOf(kinds, entry);
      return location === null ? entry : { ...entry, location };
    }
    const named = locationArtifact(entry.location);
    const own = named && named.scope.label === entry.scope.label ? artifactPathOf(kinds, named.kind, named.rest ?? "") : null;
    return own === null || own === entry.path ? entry : { ...entry, path: own };
  });
}
function located(kinds, record) {
  if (!kinds) return record;
  return mapStoreEntries(record, (entry) => {
    if (typeof entry.location === "string") return entry;
    const location = storeLocationOf(kinds, entry);
    return location === null ? entry : { ...entry, location };
  });
}
async function locatedArtifacts(projectRoot, checked) {
  const kinds = await kindsOf(projectRoot);
  return checked.map((artifact) => {
    const location = storeLocationOf(kinds, artifact);
    return location === null ? artifact : { ...artifact, location };
  });
}
async function checkoutRunFile(root, id) {
  const located2 = await locateRecord(root, runKey(id));
  if (!located2.target.startsWith(`${path.join(root, ".prism")}${path.sep}`)) return null;
  const folder = path.dirname(located2.target);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, ".gitignore"), "# Prism's format migration runs of this checkout, which stay on this machine.\n*\n", { flag: "wx" }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  return located2.target;
}
async function readRun(root, id) {
  if (typeof id !== "string" || !RUN_ID.test(id)) return null;
  const read = await readRecord(root, runKey(id));
  if (read.bytes === null) return null;
  try {
    const record = parseStoreJson(read.bytes.toString("utf8"));
    return wellFormed(record) && record.id === id ? localized(await kindsOf(root), record) : null;
  } catch {
    return null;
  }
}
const wellFormed = (record) => isRecord(record) && typeof record.id === "string" && RUN_ID.test(record.id) && isRecord(record.set) && Array.isArray(record.set.artifacts) && RUN_STATUSES.includes(record.status);
async function writeRun(root, record) {
  const file = await checkoutRunFile(root, record.id);
  if (file) await writeAtomically(file, serialize(record));
  else await writeRecord(root, runKey(record.id), serialize(located(await kindsOf(root), record)));
}
const withRunLock = (root, id, action) => withRecordLock(root, runKey(id), action, fail);
const PROPOSAL_LOCK = "run-ffffffffffffffff";
const withProposalLock = (root, action) => withRunLock(root, PROPOSAL_LOCK, action);
async function storedRun(root, id) {
  const record = await storeRefusing(() => readRun(root, id));
  if (!record) throw fail("migration_run_unknown", `No format migration run has the id ${JSON.stringify(String(id ?? ""))}.`, { run: id ?? null });
  return record;
}
async function allRuns(root) {
  const found = [];
  const kinds = await kindsOf(root);
  for (const { id, bytes } of await listFormatMigrationRecords(root)) {
    if (!RUN_ID.test(id)) continue;
    try {
      const record = parseStoreJson(bytes.toString("utf8"));
      if (wellFormed(record) && record.id === id) found.push(localized(kinds, record));
    } catch {
    }
  }
  return found.sort((left, right) => String(left.startedAt).localeCompare(String(right.startedAt)));
}
const setKey = (type, scope, formatVersion) => JSON.stringify([type, labelOf(scope), formatVersion]);
function findMigrationSets(runs, checked) {
  const held = /* @__PURE__ */ new Set();
  for (const run of runs) for (const artifact of run.set.artifacts) held.add(JSON.stringify([run.set.type, run.set.formatVersion, placeOf(artifact), labelOf(artifact.scope), artifact.version]));
  const sets = /* @__PURE__ */ new Map();
  for (const artifact of checked) {
    if (artifact.conforms || !MIGRATED_TYPES.has(artifact.type)) continue;
    if (held.has(JSON.stringify([artifact.type, artifact.formatVersion, placeOf(artifact), labelOf(artifact.scope), artifact.version]))) continue;
    const key = setKey(artifact.type, artifact.scope, artifact.formatVersion);
    if (!sets.has(key)) sets.set(key, { type: artifact.type, scope: artifact.scope, formatVersion: artifact.formatVersion, artifacts: [], earlier: true });
    const set = sets.get(key);
    if (set.artifacts.some((entry) => sameArtifact(entry, artifact))) continue;
    set.artifacts.push({ path: artifact.path, scope: artifact.scope, ...typeof artifact.location === "string" ? { location: artifact.location } : {}, version: artifact.version });
    if (!artifact.earlierFormat) set.earlier = false;
  }
  return [...sets.values()].map(({ earlier, ...set }) => ({ ...set, artifacts: set.artifacts.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0), cause: earlier ? "format-update" : "findings" }));
}
const runIdOf = (set) => `run-${createHash("sha256").update(JSON.stringify([set.type, labelOf(set.scope), set.formatVersion, set.artifacts.map((artifact) => [placeOf(artifact), labelOf(artifact.scope), artifact.version])])).digest("hex").slice(0, 16)}`;
let launcher = null;
function setRunLauncher(value) {
  launcher = typeof value === "function" ? value : null;
}
const LAUNCH_ENDED = "The run's session ended before the run finished: ";
const REFUSED = "Prism refused the session's last proposal: ";
async function recordRefusal(projectRoot, id, error) {
  if (["migration_run_unknown", "migration_run_closed"].includes(error.code)) return;
  const root = await realpath(projectRoot);
  await withRunLock(root, id, async () => {
    const record = await readRun(root, id);
    if (!record || !OPEN_STATUSES.has(record.status)) return;
    await writeRun(root, { ...record, refusal: { code: error.code, message: String(error.message), at: (/* @__PURE__ */ new Date()).toISOString() } });
  });
}
const LAUNCHED_FROM = /* @__PURE__ */ new Set(["starting", "waiting-for-host"]);
async function migrationRunHost(env = process.env, { checkout = null, models = true } = {}) {
  const { prismRunLaunch, readPrismRunsChoice, AUTOMATIC } = await import("../session/prism-runs.mjs");
  const { hostAvailability, HOST_DEFAULT_COORDINATOR } = await import("../session/launch-hosts.mjs");
  const stored = await readPrismRunsChoice(env);
  const unchosen = stored.state === "none" || stored.state === "chosen" && stored.choice?.host === AUTOMATIC;
  const run = (host, model, reason = null, coordinator = { ...HOST_DEFAULT_COORDINATOR, model }) => ({ host, coordinator, model: coordinator.model, access: "read-only", reason });
  if (!unchosen) {
    const chosen = await prismRunLaunch({ checkout, env });
    if (chosen) return run(chosen.host, null, typeof chosen.reason === "string" && chosen.reason ? chosen.reason : null, chosen.coordinator);
  }
  const hosts = (await hostAvailability({ env })).filter((entry) => entry.host !== "antigravity");
  const found = hosts.find((entry) => entry.available);
  if (!found) return { host: null, coordinator: { ...HOST_DEFAULT_COORDINATOR }, model: null, access: "read-only", reason: `No host is available on this machine: ${hosts.map((entry) => entry.reason).join(" ")}` };
  const codex = hosts.some((entry) => entry.host === "codex" && entry.available);
  const listed = codex && models ? await codexModels(checkout, env) : [];
  if (listed.includes(DEFAULT_CODEX_MODEL)) return run("codex", DEFAULT_CODEX_MODEL);
  if (found.host === "claude-code") return run("claude-code", CLAUDE_SMALL_MODEL);
  return run(found.host, listed.find((value) => CODEX_SMALL_ENDINGS.some((ending) => value.endsWith(ending))) ?? null);
}
const DEFAULT_CODEX_MODEL = "gpt-6-luna";
const CLAUDE_SMALL_MODEL = "haiku";
const CODEX_SMALL_ENDINGS = Object.freeze(["-luna", "-mini"]);
async function codexModels(checkout, env) {
  const { readRunOptions } = await import("../session/run-options.mjs");
  try {
    const report = await readRunOptions({ host: "codex", purpose: "coordinator", checkout: checkout ?? process.cwd(), env });
    if (report?.state !== "ready" || report.reason) return [];
    const options = report.options.find((option) => option.id === "model");
    return (options?.values ?? []).map((entry) => entry.value).filter((value) => typeof value === "string" && value.length > 0);
  } catch {
    return [];
  }
}
async function recordLaunch(root, id, { launch, status = null, reason = null, from = LAUNCHED_FROM }) {
  return withRunLock(root, id, async () => {
    const record = await readRun(root, id);
    if (!record || ENDED.has(record.status)) return record;
    const next = { ...record, ...launch === void 0 ? {} : { launch } };
    if (status !== null && from.has(record.status)) Object.assign(next, { status, reason });
    await writeRun(root, next);
    return next;
  });
}
async function failOpenRun(root, id, reason, { launch = null, endedAt = null, finish = false, seen = void 0 } = {}) {
  return withRunLock(root, id, async () => {
    const record = await readRun(root, id);
    if (!record || !OPEN_STATUSES.has(record.status)) return record;
    if (launch !== null && record.launch?.id && record.launch.id !== launch) return record;
    if (seen !== void 0 && (record.continuingAt ?? null) !== seen) return record;
    if (typeof endedAt === "string" && typeof record.continuingAt === "string" && Date.parse(record.continuingAt) >= Date.parse(endedAt)) return record;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (finish) {
      const unproposed = record.set.artifacts.filter((artifact) => !artifact.outcome && !proposalOf(record, artifact));
      let own = reason;
      if (unproposed.length && record.refusal?.message) {
        const refusal = failureReason(record.refusal.message);
        const room = Math.max(80, REASON_MAX - REFUSED.length - failureReason(reason).length - 1);
        own = `${REFUSED}${refusal.length <= room ? refusal : `${refusal.slice(0, room - 1)}\u2026`} ${reason}`;
      }
      const failed = failArtifacts(record, unproposed, failureReason(own), now);
      try {
        const finished = await finishedRecord(root, failed, { ended: failureReason(reason) });
        await writeRun(root, finished);
        return finished;
      } catch (error) {
        const progress = await readRun(root, id) ?? failed;
        const next2 = failKeepingAsked(failArtifacts(progress, unproposed, failureReason(own), now), failureReason(`${reason} Prism could not finish the run: ${error?.message ?? error}`), now);
        await writeRun(root, next2);
        return next2;
      }
    }
    const next = failKeepingAsked(record, failureReason(reason), now);
    await writeRun(root, next);
    return next;
  });
}
async function launchMigrationRun(projectRoot, id, { env = process.env, status = "running" } = {}) {
  const root = await realpath(projectRoot);
  const from = status === "running" ? LAUNCHED_FROM : /* @__PURE__ */ new Set([status]);
  const choice = await migrationRunHost(env, { checkout: root });
  if (!choice.host) return recordLaunch(root, id, { status: "waiting-for-host", reason: choice.reason, from: /* @__PURE__ */ new Set([...from, "starting"]) });
  const { startMigrationLaunch } = await import("../session/launched-sessions.mjs");
  let started;
  try {
    started = await startMigrationLaunch({ projectRoot: root, migrationRun: id, host: choice.host, coordinator: choice.coordinator, access: choice.access, env });
  } catch (error) {
    if (error?.code === "launch_running") return readRun(root, id);
    if (error?.code === "host_unavailable") return recordLaunch(root, id, { status: "waiting-for-host", reason: `No host is available on this machine: ${error.message}`, from: /* @__PURE__ */ new Set([...from, "starting"]) });
    if (typeof error?.code === "string") return failOpenRun(root, id, `${LAUNCH_ENDED}${error.message}`);
    throw error;
  }
  return recordLaunch(root, id, { launch: { id: started.launch.id, host: choice.host }, status, reason: choice.reason, from });
}
const launchRunSession = ({ projectRoot, run }) => launchMigrationRun(projectRoot, run.id);
async function sessionEnded(projectRoot, id, { launch = null, reason, endedAt = null }) {
  const root = await realpath(projectRoot);
  return failOpenRun(root, id, `${LAUNCH_ENDED}${reason}`, { launch, endedAt, finish: true });
}
async function continueMigrationRun(projectRoot, id, { env = process.env } = {}) {
  const root = await realpath(projectRoot);
  await storedRun(root, id);
  const record = await storeRefusing(() => withRunLock(root, id, async () => {
    const current = await storedRun(root, id);
    if (ENDED.has(current.status)) throw closed(current);
    const next = { ...current, status: "continuing", reason: null, refusal: null, continuingAt: (/* @__PURE__ */ new Date()).toISOString() };
    await writeRun(root, next);
    return next;
  }));
  const { resumeLaunch } = await import("../session/launched-sessions.mjs");
  let resumed = false;
  if (record.launch?.id) {
    try {
      await resumeLaunch({ id: record.launch.id, env, cause: "person" });
      resumed = true;
    } catch (error) {
      if (error?.code === "launch_running") resumed = true;
      else if (typeof error?.code !== "string") throw error;
    }
  }
  if (!resumed) await launchMigrationRun(root, id, { env, status: "continuing" });
  return { run: await storeRefusing(async () => shownRun(root, await storedRun(root, id))) };
}
async function rerunMigration(projectRoot, id, by = null, { env = process.env } = {}) {
  const root = await realpath(projectRoot);
  const { checkTargets, contentVersion, resolveArtifacts, targetBytes } = await import("./artifact-check.mjs");
  const record = await storeRefusing(() => withRecordLock(root, START_LOCK, async () => {
    const failed = await storedRun(root, id);
    const followed = (await allRuns(root)).some((run) => run.rerunOf === id);
    const rerunnable = RERUNNABLE.has(failed.status);
    if (!rerunnable || followed) {
      throw fail("run_not_failed", `The format migration run ${id} ${!rerunnable ? `is ${failed.status}, and only a failed or partly applied run runs again` : "already runs again in a later run"}.`, { run: id, status: failed.status });
    }
    const artifacts = [];
    let formatVersion = failed.set.formatVersion;
    for (const artifact of failed.set.artifacts) {
      const entry = artifact.scope === null || artifact.scope === void 0 ? artifact.path : { path: artifact.path, ...scopeInputOf(artifact.scope) };
      let resolved;
      try {
        resolved = await resolveArtifacts({ projectRoot: root, paths: [entry] });
      } catch (error) {
        if (["artifact_missing", "artifact_ambiguous", "artifact_type_unknown"].includes(error?.code)) continue;
        throw error;
      }
      const [checked] = await checkTargets(resolved.root, resolved.store, resolved.targets, { startRuns: false });
      if (!checked || checked.conforms || checked.type !== failed.set.type) continue;
      formatVersion = checked.version;
      artifacts.push({ path: checked.path, scope: checked.scope, version: contentVersion(await targetBytes(resolved.root, resolved.targets[0])) });
    }
    if (!artifacts.length) throw fail("migration_run_conforming", `Every artifact of the format migration run ${id} now conforms to its format, so no run starts again.`, { run: id });
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const next = {
      id: `run-${randomBytes(8).toString("hex")}`,
      set: { type: failed.set.type, scope: failed.set.scope, formatVersion, artifacts },
      cause: "rerun",
      rerunOf: id,
      by: by && typeof by === "object" ? { name: String(by.name ?? ""), email: String(by.email ?? "") } : null,
      status: "starting",
      startedAt: now,
      endedAt: null,
      nonce: randomBytes(8).toString("hex"),
      migrations: [],
      question: null,
      answers: null,
      result: null,
      failure: null,
      nextPoint: 1
    };
    await writeRun(root, next);
    return next;
  }, fail));
  trackLaunches(root, confirmRuns(root, [record], ({ projectRoot: base, run }) => launchMigrationRun(base, run.id, { env }))).catch(() => {
  });
  return { run: await storeRefusing(() => shownRun(root, record)) };
}
const RERUNNABLE = /* @__PURE__ */ new Set(["failed", "partly-applied"]);
const followedRun = (runs, record) => followingRun(runs, record) !== null;
function followingRun(runs, record) {
  return runs.find((run) => run.id !== record.id && (run.rerunOf === record.id || run.set.type === record.set.type && String(run.startedAt) > String(record.startedAt) && run.set.artifacts.some((artifact) => record.set.artifacts.some((held) => sameArtifact(artifact, held))))) ?? null;
}
const ANSWERING = /* @__PURE__ */ new Set(["asking", "continuing"]);
const takesAnswers = (record) => ANSWERING.has(record?.status);
const hasAnswer = (record, id) => isRecord(record.answers?.[id]);
const askedPointsOf = (migrations) => migrations.flatMap((migration) => (migration.points ?? []).filter((point) => point.asked !== null && point.asked !== void 0).map((point) => ({ migration, point })));
const continuingAtOf = (migrations) => migrations.map((migration) => migration.continuingAt).filter((at) => typeof at === "string").sort()[0] ?? null;
function groupStates(record) {
  return runGroups(record.migrations ?? []).map((group) => {
    const outcome = group.migrations.every((migration) => migration.outcome) ? group.migrations[0].outcome.status : null;
    const continuingAt = continuingAtOf(group.migrations);
    const asked = askedPointsOf(group.migrations);
    const continuing = outcome === null && (continuingAt !== null || isRecord(record.question) && asked.length > 0 && asked.every(({ point }) => hasAnswer(record, point.id)));
    return { ...group, outcome, continuingAt, continuing };
  });
}
function questionPoints(record) {
  const points = (record.question?.points ?? []).filter((point) => isRecord(point) && typeof point.id === "string");
  const groups = new Map(groupStates(record).flatMap((group) => group.migrations.map((migration) => [migration.id, group])));
  return points.map((point, index) => {
    const group = groups.get(point.migration) ?? null;
    const answer = hasAnswer(record, point.id) ? record.answers[point.id] : null;
    const closed2 = group === null || group.outcome !== null || group.continuing;
    return { point, number: index + 1, group, answer, closed: closed2, open: !closed2 && answer === null, outcome: group?.outcome ?? null };
  });
}
function closedReason(entry) {
  if (entry.outcome) return `Point ${entry.number} takes no answer: its file already ${entry.outcome}.`;
  if (entry.answer) return `Point ${entry.number} keeps the answer ${entry.answer.by?.name || "someone"} gave at ${entry.answer.at}: Prism already continues its file with it.`;
  return `Point ${entry.number} takes no answer: Prism already continues its file.`;
}
function askingMigrations(record) {
  const held = /* @__PURE__ */ new Map();
  for (const entry of questionPoints(record)) if (entry.open) for (const migration of entry.group.migrations) held.set(migration.id, migration);
  return [...held.values()];
}
function answerRevision(record) {
  const state = [record.status, record.question?.askedAt ?? null, record.answers ?? null, (record.migrations ?? []).map((migration) => [migration.id, migration.continuingAt ?? null, migration.outcome?.status ?? null])];
  return `answers-${createHash("sha256").update(JSON.stringify(state)).digest("hex").slice(0, 16)}`;
}
async function answerMigrationRun(projectRoot, id, answers, { revision = void 0 } = {}) {
  const root = await realpath(projectRoot);
  await storedRun(root, id);
  return storeRefusing(() => withRunLock(root, id, async () => {
    const current = await storedRun(root, id);
    if (!takesAnswers(current)) throw fail("run_not_asking", `The format migration run ${id} is ${current.status}, so it asks nothing to answer.`, { run: id, status: current.status });
    const entries = new Map(questionPoints(current).map((entry) => [entry.point.id, entry]));
    const named = Object.keys(answers ?? {});
    if (!named.length) throw fail("invalid_input", "Name at least one point of the run's question to answer.", { run: id });
    for (const point of named) {
      const entry = entries.get(point);
      if (!entry) throw fail("invalid_input", `The format migration run ${id} asks no point ${point}.`, { run: id, point });
      if (entry.closed) throw fail("answer_closed", closedReason(entry), { run: id, point });
    }
    if (revision !== void 0 && revision !== answerRevision(current)) throw fail("stale_revision", `The answers of the format migration run ${id} changed since the page read them.`, { run: id });
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const history = [...Array.isArray(current.answerHistory) ? current.answerHistory : []];
    for (const point of named) {
      const replaced = entries.get(point).answer;
      if (replaced) history.push({ point, choice: replaced.choice ?? null, value: replaced.value ?? null, by: replaced.by ?? null, at: replaced.at ?? null, accepted: replaced.accepted === true, replacedAt: now });
    }
    const given = Object.fromEntries(named.map((point) => [point, { ...answers[point], accepted: answers[point].accepted === true }]));
    let next = { ...current, answers: { ...current.answers ?? {}, ...given }, answerHistory: history };
    const starting2 = /* @__PURE__ */ new Set();
    for (const group of runGroups(next.migrations)) {
      if (group.migrations.some((migration) => migration.outcome || typeof migration.continuingAt === "string")) continue;
      const asked = askedPointsOf(group.migrations);
      if (asked.length && asked.every(({ point }) => hasAnswer(next, point.id)) && asked.some(({ point }) => named.includes(point.id))) for (const migration of group.migrations) starting2.add(migration.id);
    }
    if (starting2.size) {
      next = { ...next, status: "continuing", reason: null, continuingAt: now, migrations: next.migrations.map((migration) => starting2.has(migration.id) ? { ...migration, continuingAt: now } : migration) };
    }
    await writeRun(root, next);
    return { run: next, continued: starting2.size > 0 };
  }));
}
async function failContinuation(projectRoot, id, reason) {
  const root = await realpath(projectRoot);
  return failOpenRun(root, id, `${CONTINUATION_FAILED}${reason}`);
}
const starting = /* @__PURE__ */ new Map();
const launching = /* @__PURE__ */ new Map();
function trackLaunches(root, work) {
  const next = Promise.allSettled([launching.get(root), work]).then(() => {
  });
  launching.set(root, next);
  next.finally(() => {
    if (launching.get(root) === next) launching.delete(root);
  });
  return work;
}
async function settledRunLaunches(projectRoot) {
  await launching.get(projectRoot)?.catch(() => {
  });
}
function startMigrationRuns(projectRoot, checked) {
  const candidates = checked.filter((artifact) => !artifact.conforms && MIGRATED_TYPES.has(artifact.type));
  if (!candidates.length) return Promise.resolve([]);
  const previous = starting.get(projectRoot) ?? Promise.resolve();
  const next = previous.then(() => startRuns(projectRoot, candidates)).catch(() => []);
  starting.set(projectRoot, next);
  next.finally(() => {
    if (starting.get(projectRoot) === next) starting.delete(projectRoot);
  });
  return next;
}
async function startRuns(projectRoot, checked) {
  const root = await realpath(projectRoot);
  if (await storeWritesRefused(root)) return [];
  let waiting = [];
  let superseded = [];
  const started = await withRecordLock(root, START_LOCK, async () => {
    let runs = await allRuns(root);
    superseded = await supersedeRuns(root, runs, checked);
    const ended = new Set(superseded.map((run) => run.id));
    runs = (await failOrphanedRuns(root, runs.filter((run) => !ended.has(run.id)))).filter((run) => !ended.has(run.id));
    waiting = runs.filter((run) => run.status === "waiting-for-host");
    const sets = findMigrationSets(runs, checked);
    const written = [];
    for (const set of sets) {
      const id = runIdOf(set);
      if (await readRun(root, id)) continue;
      const record = { id, set, cause: set.cause, status: "starting", startedAt: (/* @__PURE__ */ new Date()).toISOString(), endedAt: null, nonce: randomBytes(8).toString("hex"), migrations: [], question: null, answers: null, result: null, failure: null, nextPoint: 1 };
      delete record.set.cause;
      await writeRun(root, record);
      written.push(record);
    }
    return written;
  }, fail);
  for (const run of superseded) if (run.launch?.id) stopRunSession(run.launch.id).catch(() => {
  });
  if (started.length) trackLaunches(root, confirmRuns(root, started)).catch(() => {
  });
  if (waiting.length && launcher) trackLaunches(root, relaunchWaiting(root, waiting)).catch(() => {
  });
  return started;
}
const LIVE_STATUSES = /* @__PURE__ */ new Set(["starting", "running", "waiting-for-host", "asking", "continuing"]);
const SUPERSEDED = "An artifact of the run changed into a newer version that breaks its format, so a new run migrates that version: ";
const NEWER_FORMAT = "Prism's format for the run's artifacts moved on, so a new run migrates them to format version ";
const START_LEASE_MS = 5 * 60 * 1e3;
const STARTER_GONE = "The run's session never started: the process that started the run ended before it launched the session.";
const CONTINUATION_FAILED = "The run could not continue after the answer: ";
const CONTINUATION_GONE = `${CONTINUATION_FAILED}the process that recorded the answer ended before it continued the run.`;
async function endRun(root, id, reason, statuses = LIVE_STATUSES, { keepAsked = false, seen = void 0 } = {}) {
  return withRunLock(root, id, async () => {
    const record = await readRun(root, id);
    if (!record || !statuses.has(record.status)) return null;
    if (seen !== void 0 && (record.continuingAt ?? null) !== seen) return null;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const next = keepAsked ? failKeepingAsked(record, failureReason(reason), now) : concluded(failUnsettled(record, failureReason(reason), now), now);
    await writeRun(root, next);
    return next;
  });
}
async function supersedeRuns(root, runs, checked) {
  const current = /* @__PURE__ */ new Map();
  for (const artifact of checked) if (!artifact.conforms && MIGRATED_TYPES.has(artifact.type)) current.set(JSON.stringify([artifact.type, placeOf(artifact), labelOf(artifact.scope)]), artifact);
  const ending = [];
  for (const run of runs) {
    if (!LIVE_STATUSES.has(run.status)) continue;
    const newer = (artifact) => Number(artifact.formatVersion) > Number(run.set.formatVersion);
    const changed = run.set.artifacts.filter((held) => !held.outcome).map((held) => ({ held, artifact: current.get(JSON.stringify([run.set.type, placeOf(held), labelOf(held.scope)])) })).filter(({ held, artifact }) => artifact && (newer(artifact) || artifact.formatVersion === run.set.formatVersion && artifact.version !== held.version)).map(({ artifact }) => artifact);
    if (changed.length) ending.push({ run, changed, format: changed.some(newer) });
  }
  if (!ending.length) return [];
  const ids = new Set(ending.map(({ run }) => run.id));
  const staying = runs.filter((run) => !ids.has(run.id));
  const sets = [...findMigrationSets(staying, checked).map((set) => ({ set, id: runIdOf(set) })), ...staying.filter((run) => LIVE_STATUSES.has(run.status)).map((run) => ({ set: run.set, id: run.id }))];
  const holds = (set, artifact) => set.formatVersion === artifact.formatVersion && set.artifacts.some((entry) => sameArtifact(entry, artifact) && entry.version === artifact.version);
  const ended = [];
  for (const { run, changed, format } of ending) {
    const names = changed.map(artifactName).join(", ");
    const next = [...new Set(sets.filter(({ set }) => set.type === run.set.type && changed.some((artifact) => holds(set, artifact))).map(({ id }) => id))];
    const by = next.length ? ` The run ${next.join(", ")} migrates ${changed.length === 1 ? "it" : "them"} now.` : "";
    const reason = format ? `${NEWER_FORMAT}${changed[0].formatVersion}: ${names}.${by}` : `${SUPERSEDED}${names}.${by}`;
    const record = await endRun(root, run.id, reason);
    if (record) ended.push(record);
  }
  return ended;
}
async function failOrphanedRuns(root, runs) {
  const { launchEndReason } = await import("../session/launched-sessions.mjs");
  const now = Date.now();
  const standing = [];
  for (const run of runs) {
    let reason = null;
    const resuming = run.status === "continuing" && now - Date.parse(run.continuingAt ?? "") <= START_LEASE_MS;
    if (OPEN_STATUSES.has(run.status) && run.launch?.id && !resuming) {
      const ended = await launchEndReason({ id: run.launch.id }).catch(() => null);
      if (ended) reason = `${LAUNCH_ENDED}${ended}`;
    } else if (run.status === "starting" && !run.launch && now - Date.parse(run.startingAt ?? run.startedAt) > START_LEASE_MS) {
      reason = STARTER_GONE;
    } else if (run.status === "continuing" && !run.launch?.id && !resuming) {
      reason = CONTINUATION_GONE;
    }
    const seen = run.continuingAt ?? null;
    const record = reason && run.status === "continuing" && reason.startsWith(LAUNCH_ENDED) ? await failOpenRun(root, run.id, reason, { finish: true, seen }) : reason ? await endRun(root, run.id, reason, reason === STARTER_GONE ? /* @__PURE__ */ new Set(["starting"]) : reason === CONTINUATION_GONE ? /* @__PURE__ */ new Set(["continuing"]) : OPEN_STATUSES, { keepAsked: true, seen }) : null;
    standing.push(record ?? run);
  }
  return standing;
}
async function stopRunSession(id) {
  const { stopLaunch } = await import("../session/launched-sessions.mjs");
  await stopLaunch({ id });
}
async function relaunchWaiting(root, waiting) {
  const claimed = [];
  for (const run of waiting) {
    const claim = await withRunLock(root, run.id, async () => {
      const current = await readRun(root, run.id);
      if (current?.status !== "waiting-for-host") return null;
      const choice = await migrationRunHost(process.env, { checkout: root, models: false });
      if (!choice.host) return null;
      const next = { ...current, status: "starting", reason: null, waitedFor: current.reason ?? null, startingAt: (/* @__PURE__ */ new Date()).toISOString(), nonce: randomBytes(8).toString("hex") };
      await writeRun(root, next);
      return next;
    });
    if (claim) claimed.push(claim);
  }
  if (claimed.length) await confirmRuns(root, claimed, launcher, { withdraw: backToWaiting });
}
async function backToWaiting(root, record) {
  await withRunLock(root, record.id, async () => {
    const current = await readRun(root, record.id);
    if (current?.nonce === record.nonce && current.status === "starting" && !current.launch) await writeRun(root, { ...current, status: "waiting-for-host", reason: record.waitedFor ?? "No host is available on this machine." });
  });
}
async function withdrawRun(root, record) {
  await withRunLock(root, record.id, async () => {
    const current = await readRun(root, record.id);
    if (current?.nonce === record.nonce && current.status === "starting" && !current.migrations.length) await removeRecord(root, runKey(record.id));
  });
}
async function confirmRuns(root, started, launch = launcher, { withdraw = withdrawRun } = {}) {
  const { storeSyncBase } = await import("./store-artifacts.mjs");
  const store = await storeSyncBase(root).catch(() => null);
  let confirmed = started;
  if (store?.sync) {
    const status = await syncRecordStoreNow(store.base);
    if (!LOCAL_SYNC.has(status.state) && status.state !== "ok" && status.state !== "conflicts") {
      for (const record of started) await withdraw(root, record);
      return [];
    }
    confirmed = [];
    for (const record of started) if ((await readRun(root, record.id))?.nonce === record.nonce) confirmed.push(record);
  }
  if (launch) await Promise.all(confirmed.map((record) => Promise.resolve().then(() => launch({ projectRoot: root, run: record })).catch(() => {
  })));
  return confirmed;
}
async function settledRunStarts(projectRoot) {
  await starting.get(projectRoot)?.catch(() => {
  });
}
function migrationStates(runs, checked) {
  return checked.map((artifact) => {
    const holding = runs.filter((run) => run.set.type === artifact.type && run.set.formatVersion === artifact.formatVersion && run.set.artifacts.some((entry) => sameArtifact(entry, artifact) && entry.version === artifact.version));
    const latest = holding.at(-1);
    if (!latest) return null;
    const own = latest.set.artifacts.find((entry) => sameArtifact(entry, artifact) && entry.version === artifact.version)?.outcome;
    if (own?.status === "failed") return { run: latest.id, status: "failed", reason: typeof own.reason === "string" ? own.reason : null };
    return { run: latest.id, status: latest.status, reason: latest.failure?.reason ?? (typeof latest.reason === "string" ? latest.reason : null) };
  });
}
function shownMigration(migration) {
  const { content, sourceText, versions, sourceStore, targetStore, digest, ...rest } = migration;
  return rest;
}
async function shownRun(root, record) {
  const { checkArtifacts } = await import("./artifact-check.mjs");
  const artifacts = [];
  for (const artifact of record.set.artifacts) {
    let findings = null;
    try {
      const entry = artifact.scope === null ? artifact.path : { path: artifact.path, ...scopeInputOf(artifact.scope) };
      const checked = await checkArtifacts({ projectRoot: root, paths: [entry], startRuns: false });
      findings = checked.artifacts[0]?.findings ?? null;
    } catch (error) {
      if (!["artifact_missing", "artifact_ambiguous", "artifact_type_unknown"].includes(error?.code)) throw error;
    }
    artifacts.push({ ...artifact, outcome: artifact.outcome ?? null, findings });
  }
  const groups = groupIds(record.migrations);
  return {
    id: record.id,
    set: { ...record.set, artifacts },
    format: await runFormat(record.set.type),
    cause: record.cause,
    status: record.status,
    startedAt: record.startedAt,
    endedAt: record.endedAt ?? null,
    launch: record.launch ?? null,
    migrations: record.migrations.map((migration) => ({ ...shownMigration(migration), group: groups.get(migration.id) ?? migration.id, continuingAt: migration.continuingAt ?? null, outcome: migration.outcome ?? null })),
    question: record.question ?? null,
    answers: record.answers ?? null,
    answerHistory: Array.isArray(record.answerHistory) ? record.answerHistory : [],
    result: record.result ?? null,
    failure: record.failure ?? null
  };
}
async function runFormat(type) {
  const { ARTIFACT_FORMATS } = await import("./artifact-formats.mjs");
  const { PLUGIN_ROOT } = await import("../plugin-root.mjs");
  const format = ARTIFACT_FORMATS.find((entry) => entry.type === type);
  if (!format) throw new Error(`No format of the type ${type}.`);
  const content = await readFile(path.join(PLUGIN_ROOT, ...format.reference.split("/")), "utf8");
  return { type: format.type, version: format.version, reference: { path: format.reference, content } };
}
const scopeInputOf = (scope) => scope === null || scope === void 0 ? {} : scope.kind === "component" ? { scope: "component", component: scope.component } : { scope: scope.kind };
function runInput(input, name, allowed) {
  if (!isRecord(input)) throw fail("invalid_input", `${name} takes an object of arguments.`);
  const extra = Object.keys(input).filter((key) => !["projectRoot", ...allowed].includes(key));
  if (extra.length) throw fail("invalid_input", `${name} takes no ${extra.join(", ")}.`);
  if (typeof input.run !== "string" || !input.run) throw fail("invalid_input", "run must be a format migration run's id, run- and 16 hexadecimal digits.");
}
async function getMigrationRun(input) {
  runInput(input, "get_migration_run", ["run"]);
  const root = await realpath(input.projectRoot);
  const record = await storedRun(root, input.run);
  const shown = await storeRefusing(() => shownRun(root, record));
  const config = await readWorkflowConfig(root);
  const { requirements, adrs, glossary, features } = config.paths;
  const artifacts = await Promise.all(shown.set.artifacts.map(async (artifact) => ({ ...artifact, history: await artifactHistory(root, artifact) })));
  return { run: { ...shown, set: { ...shown.set, artifacts }, settings: { paths: { requirements, adrs, glossary, features }, store: (config.workspace?.store ?? null) !== null } } };
}
const HISTORY_MAX = 100;
async function artifactHistory(root, artifact) {
  let file = null;
  try {
    if (artifact.scope === null || artifact.scope === void 0) file = path.join(root, ...String(artifact.path).split("/"));
    else {
      const { storeArtifactFile } = await import("./store-artifacts.mjs");
      file = await storeArtifactFile(root, artifact.path, scopeInputOf(artifact.scope));
    }
  } catch {
    file = null;
  }
  if (!file) return [];
  const output = await new Promise((resolve) => {
    execGit(["-C", path.dirname(file), "log", "--follow", `--max-count=${HISTORY_MAX}`, "--format=%aI%x1f%s", "--", path.basename(file)], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => resolve(error ? "" : stdout));
  });
  return output.split("\n").filter(Boolean).slice(0, HISTORY_MAX).map((line) => {
    const [date, ...subject] = line.split("");
    return { date, subject: subject.join("") };
  }).filter((commit) => Number.isFinite(Date.parse(commit.date)));
}
async function setRunStatus(projectRoot, id, status, { reason = null } = {}) {
  if (!RUN_STATUSES.includes(status) || ENDED.has(status)) throw new Error(`A run's status is set to one of ${RUN_STATUSES.filter((value) => !ENDED.has(value)).join(", ")} here.`);
  const root = await realpath(projectRoot);
  return withRunLock(root, id, async () => {
    const record = await readRun(root, id);
    if (!record || ENDED.has(record.status)) return record;
    const next = { ...record, status, reason: reason ?? null };
    await writeRun(root, next);
    return next;
  });
}
const closed = (record) => fail("migration_run_closed", `The format migration run ${record.id} is ${record.status}, so it takes no ${record.status === "asking" ? "call until the person answers its question" : "further call"}.`, { run: record.id, status: record.status });
function requireOpen(record) {
  if (!OPEN_STATUSES.has(record.status)) throw closed(record);
}
const touched = (migration) => [migration.source, migration.target].map((artifact) => JSON.stringify([labelOf(artifact.scope), artifact.path]));
const proposalOrder = (left, right) => String(left.proposedAt).localeCompare(String(right.proposedAt)) || String(left.id).localeCompare(String(right.id));
function runGroups(migrations) {
  const ordered = [...migrations].sort(proposalOrder);
  const parent = ordered.map((_, index) => index);
  const find = (index) => parent[index] === index ? index : parent[index] = find(parent[index]);
  const owner = /* @__PURE__ */ new Map();
  for (const [index, migration] of ordered.entries()) {
    for (const key of touched(migration)) {
      if (owner.has(key)) {
        const [left, right] = [find(owner.get(key)), find(index)];
        if (left !== right) parent[Math.max(left, right)] = Math.min(left, right);
      } else owner.set(key, index);
    }
  }
  const groups = /* @__PURE__ */ new Map();
  for (const [index, migration] of ordered.entries()) {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, { id: ordered[root].id, migrations: [] });
    groups.get(root).migrations.push(migration);
  }
  return [...groups.values()];
}
const groupIds = (migrations) => new Map(runGroups(migrations).flatMap((group) => group.migrations.map((migration) => [migration.id, group.id])));
const proposalOf = (record, artifact) => record.migrations.find((migration) => sameArtifact(migration.source, artifact)) ?? null;
function withOutcome(record, migrations, outcome) {
  if (!migrations.length) return record;
  const ids = new Set(migrations.map((migration) => migration.id));
  return {
    ...record,
    result: record.result ?? [],
    migrations: record.migrations.map((migration) => ids.has(migration.id) ? { ...migration, outcome } : migration),
    set: {
      ...record.set,
      artifacts: record.set.artifacts.map((artifact) => {
        const migration = migrations.find((item) => sameArtifact(item.source, artifact));
        return migration && !artifact.outcome ? { ...artifact, outcome: { status: outcome.status, migration: migration.id, reason: outcome.reason ?? null, at: outcome.at } } : artifact;
      })
    }
  };
}
const appliedOutcome = (at) => ({ status: "applied", at });
const failedOutcome = (reason, at) => ({ status: "failed", reason, at });
function failArtifacts(record, artifacts, reason, at) {
  let next = record;
  for (const artifact of artifacts) {
    const key = JSON.stringify([labelOf(artifact.scope), artifact.path]);
    for (const group of runGroups(next.migrations)) {
      const open = group.migrations.filter((member) => !member.outcome);
      if (open.some((member) => touched(member).includes(key))) next = withOutcome(next, open, failedOutcome(reason, at));
    }
    next = { ...next, set: { ...next.set, artifacts: next.set.artifacts.map((held) => sameArtifact(held, artifact) && !held.outcome ? { ...held, outcome: { status: "failed", migration: null, reason, at } } : held) } };
  }
  return next;
}
function failUnsettled(record, reason, at) {
  const failed = withOutcome(record, record.migrations.filter((migration) => !migration.outcome), failedOutcome(reason, at));
  return failArtifacts(failed, failed.set.artifacts.filter((artifact) => !artifact.outcome), reason, at);
}
function failKeepingAsked(record, reason, at) {
  const asking = new Set(askingMigrations(record).map((migration) => migration.id));
  if (!asking.size) return concluded(failUnsettled(record, reason, at), at);
  const failed = withOutcome(record, record.migrations.filter((migration) => !migration.outcome && !asking.has(migration.id)), failedOutcome(reason, at));
  const next = failArtifacts(failed, failed.set.artifacts.filter((artifact) => !artifact.outcome && !asking.has(proposalOf(failed, artifact)?.id)), reason, at);
  return { ...next, status: "asking", reason: null };
}
function concluded(record, at) {
  const artifacts = record.set.artifacts;
  if (!artifacts.every((artifact) => artifact.outcome)) return record;
  const failed = artifacts.filter((artifact) => artifact.outcome.status === "failed");
  const status = !failed.length ? "applied" : failed.length === artifacts.length ? "failed" : "partly-applied";
  const reasons = new Set(failed.map((artifact) => artifact.outcome.reason));
  const reason = reasons.size === 1 ? failed[0].outcome.reason : failed.map((artifact) => `${artifactName(artifact)}: ${artifact.outcome.reason}`).join(" ");
  return { ...record, status, failure: failed.length ? { reason: failureReason(reason), at } : null, endedAt: at, reason: null };
}
async function finishedRecord(root, current, { ended = null } = {}) {
  let record = current;
  const answers = record.answers ?? {};
  const answered = (point) => isRecord(answers[point.id]);
  const asked = isRecord(record.question);
  const questionIds = new Set((record.question?.points ?? []).map((point) => point?.id));
  const pending = runGroups(record.migrations).map((group) => ({ ...group, migrations: group.migrations.filter((migration) => !migration.outcome) })).filter((group) => group.migrations.length);
  const ready = [];
  const waiting = [];
  const held = [];
  const failing = [];
  for (const group of pending) {
    const points = askedPointsOf(group.migrations);
    const continuingAt = continuingAtOf(group.migrations);
    const continuing = continuingAt !== null || asked && points.length > 0 && points.every(({ point }) => answered(point));
    if (continuing) {
      if (points.some(({ point }) => !answered(point))) failing.push({ group, reason: ASKED_AGAIN });
      else if (continuingAt !== null && group.migrations.some((migration) => String(migration.proposedAt) <= continuingAt && askedPointsOf([migration]).some(({ point }) => point.kind === "leftover"))) {
        if (ended) failing.push({ group, reason: ended });
        else held.push(group);
      } else ready.push(group);
    } else if (points.every(({ point }) => answered(point))) ready.push(group);
    else if (!asked || points.some(({ point }) => !answered(point) && questionIds.has(point.id))) waiting.push(group);
    else failing.push({ group, reason: ASKED_AGAIN });
  }
  const { applyGroup, checkGroupRecords } = await import("./format-migrations.mjs");
  await checkGroupRecords(root, record, ready.flatMap((group) => group.migrations));
  const applied = new Set(record.migrations.filter((migration) => migration.outcome?.status === "applied").map((migration) => migration.id));
  for (const group of ready) {
    const at = (/* @__PURE__ */ new Date()).toISOString();
    try {
      const entries = await applyGroup(root, record, group.migrations, at, applied);
      const applying = withOutcome(record, group.migrations, appliedOutcome(at));
      record = { ...applying, result: [...applying.result, ...entries] };
      for (const migration of group.migrations) applied.add(migration.id);
    } catch (error) {
      if (!runFailure(error)) throw error;
      record = withOutcome(record, group.migrations, failedOutcome(failureReason(error.message), at));
    }
    await writeRun(root, record);
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  for (const { group, reason } of failing) record = withOutcome(record, group.migrations, failedOutcome(reason, now));
  if (waiting.length && !asked) {
    const points = waiting.flatMap((group) => askedPointsOf(group.migrations)).map(({ migration, point }) => {
      const { id, kind, settled, asked: question, ...detail } = point;
      return { id, migration: migration.id, artifact: { path: migration.source.path, scope: migration.source.scope }, kind, ...detail, recommendation: question.recommendation };
    });
    return { ...record, status: "asking", question: { points, askedAt: now }, reason: null };
  }
  record = concluded(record, now);
  if (ENDED.has(record.status) || held.length) return record;
  return waiting.length ? { ...record, status: "asking", reason: null } : record;
}
const unsettledArtifacts = (record) => record.set.artifacts.filter((artifact) => !artifact.outcome && !proposalOf(record, artifact));
async function finishMigrationRun(input) {
  runInput(input, "finish_migration_run", ["run"]);
  const root = await realpath(input.projectRoot);
  await settledRunLaunches(root);
  await storedRun(root, input.run);
  const record = await storeRefusing(() => withRunLock(root, input.run, async () => {
    const current = await storedRun(root, input.run);
    requireOpen(current);
    const missing = unsettledArtifacts(current);
    if (missing.length) {
      throw fail("migration_run_incomplete", `The format migration run ${current.id} has no proposal yet for ${missing.map(artifactName).join(", ")}: propose a format migration of each artifact of its set before finishing it.`, { run: current.id, artifacts: missing.map(({ path: file, scope }) => ({ path: file, scope })) });
    }
    const next = await finishedRecord(root, current);
    await writeRun(root, next);
    return next;
  }));
  return { run: await storeRefusing(() => shownRun(root, record)) };
}
const RUN_FAILURES = /* @__PURE__ */ new Set(["migration_stale", "artifact_nonconforming", "version_conflict", "target_unwritable", "invalid_path", "artifact_outside", "artifact_exists", "artifact_not_found"]);
const runFailure = (error) => typeof error?.code === "string" && RUN_FAILURES.has(error.code);
const failureReason = (message) => {
  const text = String(message ?? "").replace(/\s+/g, " ").trim();
  return text.length <= REASON_MAX ? text : `${text.slice(0, REASON_MAX - 1)}\u2026`;
};
const FAILED_MAX = 200;
function namedArtifacts(record, entries) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > FAILED_MAX) throw fail("invalid_input", `artifacts must be a list of 1 to ${FAILED_MAX} artifacts of the run's set, each a project-relative path or { path, scope, component }.`);
  const found = [];
  for (const [index, entry] of entries.entries()) {
    const given = typeof entry === "string" ? { path: entry } : entry;
    if (!isRecord(given) || typeof given.path !== "string" || !given.path || Object.keys(given).some((key) => !["path", "scope", "component"].includes(key)) || given.scope !== void 0 && typeof given.scope !== "string" || given.component !== void 0 && typeof given.component !== "string") {
      throw fail("invalid_input", `artifacts[${index}] must be a project-relative path or { path, scope, component }.`);
    }
    const file = path.posix.normalize(given.path.replaceAll("\\", "/"));
    const artifact = record.set.artifacts.find((held) => held.path === file && (given.scope === void 0 || (held.scope?.kind ?? null) === given.scope) && (given.component === void 0 || held.scope?.component === given.component));
    if (!artifact) throw fail("invalid_input", `artifacts[${index}] ${given.path} is no artifact of the format migration run ${record.id}, whose set holds ${record.set.artifacts.map(artifactName).join(", ")}.`, { path: given.path });
    if (artifact.outcome) throw fail("invalid_input", `artifacts[${index}] ${artifactName(artifact)} already ${artifact.outcome.status === "applied" ? "applied" : "failed"} in the format migration run ${record.id}.`, { path: given.path });
    if (!found.includes(artifact)) found.push(artifact);
  }
  return found;
}
async function failMigrationRun(input) {
  runInput(input, "fail_migration_run", ["run", "reason", "artifacts"]);
  if (typeof input.reason !== "string" || input.reason.trim().length < 1 || input.reason.length > REASON_MAX) throw fail("invalid_input", `reason must be plain text of 1 to ${REASON_MAX} characters on why the run fails.`);
  const root = await realpath(input.projectRoot);
  await settledRunLaunches(root);
  await storedRun(root, input.run);
  const record = await storeRefusing(() => withRunLock(root, input.run, async () => {
    const current = await storedRun(root, input.run);
    if (ENDED.has(current.status)) throw closed(current);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let next;
    if (input.artifacts === void 0) next = concluded(failUnsettled(current, input.reason, now), now);
    else {
      const failed = failArtifacts(current, namedArtifacts(current, input.artifacts), input.reason, now);
      next = OPEN_STATUSES.has(failed.status) && !unsettledArtifacts(failed).length ? await finishedRecord(root, failed) : concluded(failed, now);
    }
    await writeRun(root, next);
    return next;
  }));
  return { run: await storeRefusing(() => shownRun(root, record)) };
}
async function appliedMigrationIds(projectRoot) {
  const ids = /* @__PURE__ */ new Set();
  for (const { id, bytes } of await listFormatMigrationRecords(projectRoot)) {
    let record;
    try {
      record = parseStoreJson(bytes.toString("utf8"));
    } catch {
      continue;
    }
    if (!isRecord(record)) continue;
    if (RUN_ID.test(id)) {
      if (!Array.isArray(record.migrations)) continue;
      for (const migration of record.migrations) {
        if (typeof migration?.id !== "string") continue;
        if (isRecord(migration.outcome) ? migration.outcome.status === "applied" : record.status === "applied") ids.add(migration.id);
      }
    } else if (typeof record.id === "string" && typeof record.appliedAt === "string") ids.add(record.id);
  }
  return ids;
}
export {
  CLAUDE_SMALL_MODEL,
  CODEX_SMALL_ENDINGS,
  DEFAULT_CODEX_MODEL,
  ENDED_STATUSES,
  MigrationRunError,
  OPEN_STATUSES,
  RERUNNABLE,
  RUN_ID,
  RUN_STATUSES,
  allRuns,
  answerMigrationRun,
  answerRevision,
  appliedMigrationIds,
  artifactName,
  askingMigrations,
  closedReason,
  continueMigrationRun,
  failContinuation,
  failMigrationRun,
  failOrphanedRuns,
  findMigrationSets,
  finishMigrationRun,
  followedRun,
  followingRun,
  getMigrationRun,
  groupStates,
  launchMigrationRun,
  launchRunSession,
  locatedArtifacts,
  migrationRunHost,
  migrationStates,
  questionPoints,
  readRun,
  recordRefusal,
  requireOpen,
  rerunMigration,
  runGroups,
  scopeInputOf,
  sessionEnded,
  setRunLauncher,
  setRunStatus,
  settledRunLaunches,
  settledRunStarts,
  shownMigration,
  shownRun,
  startMigrationRuns,
  storeLocationOf,
  storeRefusing,
  storedRun,
  takesAnswers,
  withProposalLock,
  withRunLock,
  writeRun
};
