// Generated from src/server/session/prism-call-target.mts by scripts/native-build/compile.mjs.
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { SLUG_PATTERN } from "../workflow/initiative-graph.mjs";
import { initiativeDirectory, parseWorkflowConfig, parseYamlWorkflowConfig, runStatisticsCollection, withProjectValues } from "../workflow/workflow-config.mjs";
import { isRemoteStore, managedStoreId, managedStoresDirectory } from "../workflow/remote-url.mjs";
const CONFIG_MAX_BYTES = 256 * 1024;
const RECORD_MAX_BYTES = 8 * 1024 * 1024;
const MAX_SLUG_LENGTH = 120;
const MAX_ACTIVE_SLICES = 32;
const WAVE_ID_PATTERN = /^[A-Za-z0-9._-]{1,120}$/;
const ROLES = /* @__PURE__ */ new Set(["coordinator", "delivery", "reviewer"]);
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validSlug(value) {
  return typeof value === "string" && value.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(value);
}
function nonemptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
const PRISM_SERVER_NAMES = ["prism-review", "prism_review"];
function isPrismTool(toolName) {
  if (typeof toolName !== "string" || !toolName.startsWith("mcp__")) return false;
  const rest = toolName.slice("mcp__".length);
  const separator = rest.indexOf("__");
  if (separator <= 0 || separator + 2 >= rest.length) return false;
  const server = rest.slice(0, separator);
  return PRISM_SERVER_NAMES.some((name) => server === name || server.endsWith(`_${name}`));
}
async function readBoundedRecord(filePath, maxBytes, deadline) {
  if (performance.now() > deadline) return { status: "late" };
  let handle;
  try {
    handle = await open(filePath, OPEN_FLAGS);
  } catch (error) {
    return { status: error?.code === "ENOENT" ? "absent" : "unreadable" };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { status: "unreadable" };
    if (info.size > maxBytes) return { status: "oversized" };
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxBytes) return { status: "oversized" };
    if (performance.now() > deadline) return { status: "late" };
    return { status: "read", text: buffer.subarray(0, length).toString("utf8") };
  } catch {
    return { status: "unreadable" };
  } finally {
    await handle.close().catch(() => {
    });
  }
}
async function readJsonRecord(filePath, deadline) {
  const record = await readBoundedRecord(filePath, RECORD_MAX_BYTES, deadline);
  if (record.status === "absent") return { status: "absent", value: null };
  if (record.status !== "read") return { status: "partial", value: null };
  try {
    const value = JSON.parse(record.text);
    return isObject(value) ? { status: "read", value } : { status: "partial", value: null };
  } catch {
    return { status: "partial", value: null };
  }
}
async function recordRoot(toolInput, hookProjectRoot) {
  const argument = nonemptyString(toolInput.projectRoot);
  if (argument && path.isAbsolute(argument)) {
    try {
      if ((await stat(argument)).isDirectory()) return await realpath(argument);
    } catch {
    }
  }
  return hookProjectRoot;
}
async function readProjectConfig(root, deadline) {
  if (typeof root !== "string" || !path.isAbsolute(root)) return { collection: "unknown", config: null };
  const yamlRecord = await readBoundedRecord(path.join(root, ".prism", "workflow.yaml"), CONFIG_MAX_BYTES, deadline);
  if (yamlRecord.status !== "read" && yamlRecord.status !== "absent") return { collection: "unknown", config: null };
  if (yamlRecord.status === "read") {
    let config2;
    try {
      config2 = parseYamlWorkflowConfig(yamlRecord.text ?? "");
    } catch {
      return { collection: "unknown", config: null };
    }
    if (config2.workspace.store !== null) {
      const base = await recordBase(root, config2);
      const stored = base === null ? { status: "partial", value: null } : await readJsonRecord(path.join(base, "project-settings.json"), deadline);
      if (stored.status === "partial") return { collection: "unknown", config: config2 };
      config2 = withProjectValues(config2, stored.value?.settings);
    }
    return { collection: runStatisticsCollection(config2), config: config2 };
  }
  const configRecord = await readBoundedRecord(path.join(root, ".prism", "workflow.md"), CONFIG_MAX_BYTES, deadline);
  if (configRecord.status !== "read" && configRecord.status !== "absent") return { collection: "unknown", config: null };
  const config = parseWorkflowConfig(configRecord.status === "read" ? configRecord.text : "");
  return { collection: runStatisticsCollection(config), config };
}
async function readRunStatisticsCollection(projectRoot, { deadline = Number.POSITIVE_INFINITY } = {}) {
  try {
    return (await readProjectConfig(projectRoot, deadline)).collection;
  } catch {
    return "unknown";
  }
}
async function recordBase(root, config) {
  const configured = config.workspace?.store ?? null;
  if (configured === null) return path.join(root, ".prism");
  const remote = isRemoteStore(configured);
  const directory = remote ? managedStoresDirectory() : null;
  const id = remote ? await managedStoreId(configured) : null;
  if (remote && !(directory && id)) return null;
  try {
    const base = await realpath(remote ? path.join(directory, id) : path.resolve(root, configured));
    const within = (outer, inner) => !path.relative(outer, inner).startsWith("..") && !path.isAbsolute(path.relative(outer, inner));
    return (await stat(base)).isDirectory() && !within(root, base) && !within(base, root) ? base : null;
  } catch {
    return null;
  }
}
const recordFolder = (base, initiative) => base && path.join(base, "initiatives", initiative);
async function readCurrentOrLegacy(root, current, legacy, deadline) {
  const record = current ? await readJsonRecord(current, deadline) : { status: "partial", value: null };
  return record.status !== "absent" || !legacy ? record : readJsonRecord(path.join(root, legacy), deadline);
}
function legacyInitiativeFolder(config, initiative) {
  const plans = config.paths.plans === null ? null : path.posix.normalize(config.paths.plans).replace(/\/+$/, "");
  if (!plans || plans === "." || plans.startsWith("../") || path.posix.isAbsolute(plans)) return null;
  return initiativeDirectory(config, initiative);
}
async function rootSlice(root, base, initiative, legacyFolder, deadline) {
  const folder = recordFolder(base, initiative);
  const record = await readCurrentOrLegacy(root, folder && path.join(folder, "initiative.json"), legacyFolder && path.join(legacyFolder, "initiative.json"), deadline);
  const slices = isObject(record.value?.slices) ? Object.entries(record.value.slices) : [];
  const roots = slices.filter(([, slice]) => isObject(slice) && slice.parent === null).map(([slug]) => slug);
  return roots.length === 1 && validSlug(roots[0]) ? roots[0] : initiative;
}
function resolveRecordPath(value, root) {
  const raw = nonemptyString(value);
  if (!raw) return null;
  return path.isAbsolute(raw) ? path.normalize(raw) : path.join(root, raw);
}
async function namedTarget(toolInput, root, base, legacyFolder, deadline) {
  const initiative = nonemptyString(toolInput.initiative);
  if (!initiative || !validSlug(initiative)) return null;
  const explicitSlice = nonemptyString(toolInput.slice) ?? nonemptyString(toolInput.activeSlice);
  if (explicitSlice) return { initiative, slice: explicitSlice, namesSlice: true };
  return { initiative, slice: await rootSlice(root, base, initiative, legacyFolder, deadline), namesSlice: false };
}
async function readPrismCallTarget({ toolName, toolInput, projectRoot, deadline = Number.POSITIVE_INFINITY } = {}) {
  if (!isPrismTool(toolName) || !isObject(toolInput)) return null;
  if (typeof projectRoot !== "string" || !path.isAbsolute(projectRoot)) return null;
  if (!nonemptyString(toolInput.initiative)) return null;
  const root = await recordRoot(toolInput, projectRoot);
  const { collection, config } = await readProjectConfig(root, deadline);
  if (collection === "unknown") return { collected: false };
  if (collection !== "on") return null;
  const legacyFolder = legacyInitiativeFolder(config, nonemptyString(toolInput.initiative));
  const base = await recordBase(root, config);
  const target = await namedTarget(toolInput, root, base, legacyFolder, deadline);
  if (!target || !validSlug(target.initiative) || !validSlug(target.slice)) return null;
  const role = isObject(toolInput.actor) && ROLES.has(toolInput.actor.role) ? toolInput.actor.role : null;
  const folder = recordFolder(base, target.initiative);
  let facts = "exact";
  let activeSlices = null;
  let entry = null;
  const state = await readCurrentOrLegacy(root, folder && path.join(folder, "state.json"), legacyFolder && path.join(legacyFolder, "state.json"), deadline);
  if (state.status === "partial" || state.status === "read" && !Array.isArray(state.value.active ?? [])) {
    facts = "partial";
  } else {
    const active = (state.value?.active ?? []).filter(isObject);
    entry = active.find((candidate) => candidate.slice === target.slice) ?? null;
    const slugs = [...new Set(active.map((candidate) => candidate.slice).filter(validSlug))].sort();
    activeSlices = active.length > MAX_ACTIVE_SLICES ? null : slugs;
  }
  let openWave = null;
  let designRun = null;
  if (facts === "exact") {
    const legacySliceFolder = legacyFolder && (!target.namesSlice || target.slice === target.initiative ? legacyFolder : path.join(legacyFolder, target.slice));
    const legacyLedger = resolveRecordPath(entry?.reviewPath, root) ?? (legacySliceFolder && path.join(root, legacySliceFolder, "review.json"));
    const ledger = await readCurrentOrLegacy(root, folder && path.join(folder, "slices", target.slice, "review.json"), legacyLedger && path.relative(root, legacyLedger), deadline);
    const waves = ledger.value?.waves ?? [];
    if (ledger.status === "partial" || !Array.isArray(waves) || !waves.every(isObject)) {
      facts = "partial";
    } else {
      const latest = waves.at(-1);
      if (latest && (latest.accepted === void 0 || latest.accepted === null)) {
        if (typeof latest.id === "string" && WAVE_ID_PATTERN.test(latest.id)) openWave = latest.id;
        else facts = "partial";
      }
      if (facts === "exact" && entry?.activity === "design") {
        designRun = waves.filter((wave) => wave.mode === "design-audit").length + 1;
      }
    }
  }
  if (facts === "partial") {
    openWave = null;
    designRun = null;
  }
  return {
    projectRoot: root,
    initiative: target.initiative,
    slice: target.slice,
    role,
    namesSlice: target.namesSlice,
    openWave,
    designRun,
    activeSlices,
    facts
  };
}
export {
  readPrismCallTarget,
  readRunStatisticsCollection
};
