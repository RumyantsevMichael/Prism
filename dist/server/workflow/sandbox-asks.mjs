// Generated from src/server/workflow/sandbox-asks.mts by scripts/native-build/compile.mjs.
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { reviewAppDirectory } from "../review/review-app-discovery.mjs";
import { hostLabel } from "../review/workspace-identity.mjs";
import { withArtifactLock, withFileLock, writeAtomically } from "./artifact-store.mjs";
import { askingName, gateResolution, LOWEST_STRENGTH, resolutionTarget, withWords } from "./gate-resolutions.mjs";
import { RECORD_DIRECTORY, readRecord, withRecordLock, writeRecord } from "./record-store.mjs";
import { readCoordinationState } from "./state.mjs";
import { parseStoreJson } from "./store-json.mjs";
const ASKS_FILE = "sandbox-asks.json";
const EARLIER_APPROVALS_FILE = "verification-approvals.json";
const SCHEMA_VERSION = 1;
const SANDBOX_EXIT = "sandbox-exit";
const ALLOW = "allow";
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const textOrNull = (value) => typeof value === "string" ? value : null;
const optionOf = (item) => ({ id: textOrNull(item?.id), label: textOrNull(item?.label), consequence: textOrNull(item?.consequence) });
function shownQuestion(gate) {
  const recommended = isRecord(gate?.recommended) ? { option: textOrNull(gate.recommended.option), reason: textOrNull(gate.recommended.reason) } : null;
  return { kind: textOrNull(gate?.kind), question: textOrNull(gate?.question), context: textOrNull(gate?.context), options: Array.isArray(gate?.options) ? gate.options.map(optionOf) : [], recommended };
}
function chosenOption(shown, choice) {
  return typeof choice === "string" ? shown.options.find((item) => item.id === choice) ?? null : null;
}
const canonical = (value) => JSON.stringify(value, (_key, item) => isRecord(item) ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]])) : item);
const sameShown = (left, right) => left != null && right != null && canonical(left) === canonical(right);
async function recordShownAnswer(initiative, gate, choice, env = process.env) {
  await withSandboxAsks((asks) => {
    const position = asks.findIndex((ask) => ask.initiative === initiative && ask.gate === gate?.id && ask.askedAt === gate?.askedAt && !ask.allowedBy);
    if (position === -1) return;
    const shown = shownQuestion(gate);
    asks.splice(position, 1, { ...asks[position], answered: { shown, chosen: chosenOption(shown, choice) } });
  }, void 0, env);
}
function dataDirectoryOf(dataDirectory) {
  return dataDirectory || process.env.PLUGIN_DATA || process.env.CLAUDE_PLUGIN_DATA || path.join(os.homedir(), RECORD_DIRECTORY);
}
async function withSandboxAsks(action, makeError, env = process.env) {
  const directory = reviewAppDirectory(env);
  await mkdir(directory, { recursive: true });
  const target = path.join(directory, ASKS_FILE);
  return withArtifactLock(target, () => withFileLock(target, async () => {
    let stored;
    try {
      stored = parseStoreJson(await readFile(target, "utf8"));
    } catch {
      stored = null;
    }
    const read = isRecord(stored) && stored.schemaVersion === SCHEMA_VERSION && Array.isArray(stored.asks) ? stored.asks.filter(isAsk) : [];
    const asks = [...read];
    const before = JSON.stringify(read);
    const result = await action(asks);
    if (JSON.stringify(asks) !== before) await writeAtomically(target, `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, asks }, null, 2)}
`, { mode: 384 });
    return result;
  }, makeError));
}
function isAsk(value) {
  return isRecord(value) && typeof value.gate === "string" && typeof value.initiative === "string" && typeof value.askedAt === "string" && typeof value.root === "string" && (value.asked === void 0 || isRecord(value.asked)) && (value.answered === void 0 || isRecord(value.answered) && isRecord(value.answered.shown)) && Array.isArray(value.commands) && value.commands.length > 0 && value.commands.every((item) => isRecord(item) && typeof item.key === "string" && typeof item.command === "string" && typeof item.cwd === "string" && typeof item.folder === "string");
}
async function readEarlierApprovals(dataDirectory) {
  try {
    const stored = parseStoreJson(await readFile(path.join(dataDirectoryOf(dataDirectory), EARLIER_APPROVALS_FILE), "utf8"));
    if (isRecord(stored) && stored.schemaVersion === 1 && isRecord(stored.approved) && isRecord(stored.requests)) return { approved: stored.approved, requests: stored.requests };
  } catch {
  }
  return { approved: {}, requests: {} };
}
const EARLIER_ANSWERS = "gate-answers";
const EARLIER_ANSWER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
async function readEarlierAnswer(initiative, gate) {
  const file = path.join(reviewAppDirectory(), EARLIER_ANSWERS, sha256(initiative).slice(0, 32), `${EARLIER_ANSWER_NAME.test(gate) ? gate : sha256(gate)}.json`);
  let value;
  try {
    value = parseStoreJson(await readFile(file, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(value) || value.schemaVersion !== 2 || value.gate !== gate || value.initiative !== initiative || !isRecord(value.shown)) return null;
  const shown = shownQuestion(value.shown);
  return { shown, chosen: isRecord(value.chosen) ? optionOf(value.chosen) : null };
}
function earlierResolution(entry) {
  const gate = typeof entry?.gate === "string" ? entry.gate : null;
  const quoted = entry?.via === "chat";
  return withWords({
    gate,
    askedAt: null,
    target: null,
    kind: SANDBOX_EXIT,
    outcome: "answered",
    choice: ALLOW,
    note: null,
    resolver: quoted ? "quoted-answer" : "review-app",
    evidence: quoted ? { quote: typeof entry.quote === "string" ? entry.quote : "" } : { entry: null, by: null },
    strength: LOWEST_STRENGTH,
    identity: null,
    recordedBy: { machine: hostLabel(), harness: null, checkout: null },
    at: typeof entry?.approvedAt === "string" ? entry.approvedAt : null
  }, false);
}
function allowedResolution(asks, earlier, key) {
  const counted = asks.find((ask) => ask.allowedBy && ask.commands.some((item) => item.key === key));
  if (counted) return counted.allowedBy;
  const approved = earlier.approved[key];
  return isRecord(approved) ? earlierResolution(approved) : null;
}
async function recordSandboxAsk(root, initiative, gate, allows2) {
  const key = { kind: "resolution", initiative, gate: gate.id, asking: askingName(gate.askedAt) };
  await withRecordLock(root, key, async () => {
    const { bytes } = await readRecord(root, key);
    if (bytes !== null) return;
    const record = { schemaVersion: SCHEMA_VERSION, gate: gate.id, askedAt: gate.askedAt, target: resolutionTarget({ initiative, gate: gate.id }), kind: SANDBOX_EXIT, allows: allows2.map(({ command, folder }) => ({ command, folder })) };
    await writeRecord(root, key, `${JSON.stringify(record, null, 2)}
`);
  });
}
async function stateGate(root, initiative, id) {
  const state = (await readCoordinationState({ projectRoot: root, initiative }).catch(() => null))?.state;
  const pending = (state?.pending ?? []).find((item) => isRecord(item) && item.id === id);
  if (pending) return { gate: pending, pending: true, history: state?.history ?? [] };
  const closed = [...state?.closed ?? []].reverse().find((item) => isRecord(item) && item.id === id);
  return closed ? { gate: closed, pending: false, history: state?.history ?? [] } : null;
}
async function askResolution(root, ask) {
  const found = await stateGate(root, ask.initiative, ask.gate);
  const gate = found && found.gate.askedAt === ask.askedAt ? found.gate : null;
  return gateResolution(root, { initiative: ask.initiative, gate: ask.gate, askedAt: ask.askedAt }, gate, { kind: SANDBOX_EXIT, history: gate ? found.history : [] });
}
const allows = (resolution, { ownAsk = false } = {}) => resolution?.outcome === "answered" && resolution.choice === ALLOW && (resolution.resolver === "review-app" || ownAsk && resolution.resolver === "quoted-answer" && resolution.recorded === true && resolution.recordedBy?.machine === hostLabel());
export {
  SANDBOX_EXIT,
  allowedResolution,
  allows,
  askResolution,
  chosenOption,
  dataDirectoryOf,
  earlierResolution,
  readEarlierAnswer,
  readEarlierApprovals,
  recordSandboxAsk,
  recordShownAnswer,
  sameShown,
  shownQuestion,
  stateGate,
  withSandboxAsks
};
