// Generated from src/server/review/release-move.mts by scripts/native-build/compile.mjs.
import { lstat, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { errorFields, log } from "../log.mjs";
import { pluginPath } from "../plugin-root.mjs";
import { writeAtomically } from "../workflow/artifact-store.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";
import { releaseProblem } from "../installed-releases.mjs";
import { compareReleases } from "./plugin-releases.mjs";
import { controlRequest, launchReviewApp } from "./review-app-client.mjs";
import { APP_LOCK_STALE_MS, lockPath, readDiscovery } from "./review-app-discovery.mjs";
const MOVE_FILE = "release-move.json";
const MOVE_START_MS = 30 * 1e3;
const MOVE_NOTICE_MS = 60 * 1e3;
const MOVE_RECORD_MS = MOVE_START_MS + MOVE_NOTICE_MS;
const STOP_MS = 10 * 1e3;
const POLL_MS = 50;
const HEALTH_TIMEOUT_MS = 1e3;
const moveFile = (directory) => path.join(directory, MOVE_FILE);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
function validRecord(value) {
  return value !== null && typeof value === "object" && typeof value.from === "string" && typeof value.to === "string" && typeof value.folder === "string" && typeof value.at === "string" && typeof value.arrived === "boolean" && (value.reason === null || typeof value.reason === "string");
}
async function readMoveRecord(directory) {
  try {
    const file = moveFile(directory);
    const info = await lstat(file);
    if (!info.isFile() || process.platform !== "win32" && (info.uid !== process.getuid() || (info.mode & 63) !== 0)) return null;
    const value = parseStoreJson(await readFile(file, "utf8"));
    return validRecord(value) ? value : null;
  } catch {
    return null;
  }
}
async function writeMoveRecord(directory, record) {
  await writeAtomically(moveFile(directory), `${JSON.stringify(record, null, 2)}
`, { mode: 384 });
}
async function readArrival(directory, release, now = Date.now()) {
  const record = await readMoveRecord(directory);
  const at = record ? Date.parse(record.at) : NaN;
  if (!record || record.arrived || !Number.isFinite(at) || now < at || now - at > MOVE_RECORD_MS) return { moved: null, notMoved: null };
  if (record.to === release) return { moved: record, notMoved: null };
  return compareReleases(release, record.to) === -1 ? { moved: null, notMoved: record } : { moved: null, notMoved: null };
}
async function markArrived(directory, record) {
  const current = await readMoveRecord(directory);
  if (!current || current.at !== record.at || current.to !== record.to || current.arrived) return;
  await writeMoveRecord(directory, { ...current, arrived: true });
  log.info("server_move_arrived", { from: record.from, to: record.to });
}
async function answering(directory) {
  const discovery = await readDiscovery(directory);
  if (!discovery || discovery.handoff === true) return void 0;
  const health = await controlRequest(discovery, "GET", "/control/health", void 0, HEALTH_TIMEOUT_MS).catch(() => null);
  if (!health) return void 0;
  return typeof health.pluginVersion === "string" ? health.pluginVersion : null;
}
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
async function lockHeld(directory) {
  const info = await stat(lockPath(directory)).catch(() => null);
  if (info === null || Date.now() - info.mtimeMs > APP_LOCK_STALE_MS) return false;
  const owner = await readFile(lockPath(directory), "utf8").then(parseStoreJson).catch(() => null);
  return !(Number.isSafeInteger(owner?.pid) && owner.pid > 0) || pidAlive(owner.pid);
}
async function endStarted(child, exited) {
  try {
    child.kill("SIGTERM");
  } catch {
  }
  let timer;
  const ended = await Promise.race([exited.then(() => true), new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), STOP_MS);
  })]);
  clearTimeout(timer);
  if (ended) return;
  try {
    child.kill("SIGKILL");
  } catch {
  }
  await Promise.race([exited, sleep(STOP_MS)]);
}
async function completeMove(directory, record, root) {
  const deadline = Date.now() + MOVE_START_MS;
  const finding = releaseProblem(root, record.folder);
  let reason = finding;
  if (finding === null) {
    log.info("server_move_starting", { from: record.from, to: record.to });
    const child = launchReviewApp({ directory, entry: path.join(record.folder, "dist", "server", "review-app.mjs") });
    let exit = child ? null : { code: null, signal: null };
    const exited = child ? new Promise((resolve) => child.once("exit", (code, signal) => {
      exit = { code, signal };
      resolve();
    })) : Promise.resolve();
    reason = `it did not answer within ${MOVE_START_MS / 1e3} seconds`;
    for (; ; ) {
      const release = await answering(directory);
      if (release === record.to) return true;
      const ended = exit;
      if (ended && (release !== void 0 || !await lockHeld(directory))) {
        if (await answering(directory) === record.to) return true;
        reason = ended.signal ? `it ended by signal ${ended.signal} before it answered` : `it exited with code ${ended.code} before it answered`;
        break;
      }
      if (Date.now() >= deadline) {
        if (child && !ended) await endStarted(child, exited);
        break;
      }
      await sleep(POLL_MS);
    }
  }
  log.warn("server_move_failed", { to: record.to, reason });
  const current = await readMoveRecord(directory);
  if (current && current.to === record.to && current.at === record.at) {
    await writeMoveRecord(directory, { ...current, arrived: false, reason }).catch((error) => log.warn("server_move_unrecorded", errorFields(error)));
  }
  if (await answering(directory) !== void 0) return false;
  launchReviewApp({ directory, entry: pluginPath("dist", "server", "review-app.mjs") });
  return false;
}
export {
  MOVE_NOTICE_MS,
  MOVE_RECORD_MS,
  MOVE_START_MS,
  completeMove,
  markArrived,
  readArrival,
  readMoveRecord,
  writeMoveRecord
};
