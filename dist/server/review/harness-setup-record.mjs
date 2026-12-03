// Generated from src/server/review/harness-setup-record.mts by scripts/native-build/compile.mjs.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "../workflow/artifact-store.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";
import { compareReleases } from "./plugin-releases.mjs";
const SETUP_FILE = "harness-setup.json";
const text = (value) => typeof value === "string" && value ? value : null;
const empty = () => ({ release: null, updatedFrom: null, dismissed: null, installed: {} });
function normalized(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const installed = {};
  if (value.installed && typeof value.installed === "object" && !Array.isArray(value.installed)) {
    for (const [id, entry] of Object.entries(value.installed)) {
      if (entry && typeof entry === "object" && text(entry.folder) && text(entry.release) && text(entry.at)) installed[id] = { folder: entry.folder, release: entry.release, at: entry.at };
    }
  }
  return { release: text(value.release), updatedFrom: text(value.updatedFrom), dismissed: text(value.dismissed), installed };
}
async function readHarnessSetup(directory) {
  try {
    return normalized(parseStoreJson(await readFile(path.join(directory, SETUP_FILE), "utf8"))) ?? empty();
  } catch {
    return empty();
  }
}
let queue = Promise.resolve();
function change(directory, apply) {
  const write = queue.then(async () => {
    const next = apply(await readHarnessSetup(directory));
    await mkdir(directory, { recursive: true, mode: 448 });
    await writeAtomically(path.join(directory, SETUP_FILE), `${JSON.stringify(next, null, 2)}
`, { mode: 384 });
    return next;
  });
  queue = write.catch(() => {
  });
  return write;
}
function noteStart(directory, release) {
  return change(directory, (record) => {
    const updated = record.release !== null && compareReleases(record.release, release) === -1;
    return updated ? { ...record, release, updatedFrom: record.release, dismissed: null } : { ...record, release };
  });
}
function recordAligned(directory, id, folder, release) {
  return change(directory, (record) => ({ ...record, installed: { ...record.installed, [id]: { folder, release, at: (/* @__PURE__ */ new Date()).toISOString() } } }));
}
function recordDismissed(directory, release) {
  return change(directory, (record) => ({ ...record, dismissed: release }));
}
const settledHarnessSetup = (directory) => queue.then(() => readHarnessSetup(directory));
export {
  SETUP_FILE,
  noteStart,
  readHarnessSetup,
  recordAligned,
  recordDismissed,
  settledHarnessSetup
};
