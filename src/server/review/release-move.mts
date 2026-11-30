import { lstat, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { errorFields, log } from "../log.mjs";
import { pluginPath } from "../plugin-root.mjs";
import { writeAtomically } from "../workflow/artifact-store.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";
import { releaseProblem } from "../installed-releases.mjs";
import { controlRequest, launchReviewApp } from "./review-app-client.mjs";
import { APP_LOCK_STALE_MS, lockPath, readDiscovery } from "./review-app-discovery.mjs";

// A personal server that a plugin started moves itself between calls to a newer release that its harness installs. The stopping server
// records the move in release-move.json in its state folder before it releases its lock; once the lock is released, its process starts the
// newer release's server and watches it, and when that server does not answer, records why and starts the server of its own release
// again. The server of the newer release marks the move arrived once it holds the lock, and a server of another release that starts while
// the move has not arrived never takes that release again in its process.

const MOVE_FILE = "release-move.json";
/** How long the stopping server's process waits for the newer release's server to answer. */
export const MOVE_START_MS = 30 * 1000;
/** How long after its start a server tells each session context that it opens what moved. */
export const MOVE_NOTICE_MS = 60 * 1000;
const POLL_MS = 50;
const HEALTH_TIMEOUT_MS = 1000;

/** The record of a move: from the stopping server's release to the newer release in its folder, whether it arrived, and why not. */
export type MoveRecord = { from: string; to: string; folder: string; at: string; arrived: boolean; reason: string | null };

const moveFile = (directory: string) => path.join(directory, MOVE_FILE);
const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function validRecord(value: any): value is MoveRecord {
  return value !== null && typeof value === "object" && typeof value.from === "string" && typeof value.to === "string" && typeof value.folder === "string"
    && typeof value.at === "string" && typeof value.arrived === "boolean" && (value.reason === null || typeof value.reason === "string");
}

/** The move record of the state folder, or null when there is none or it is not one this server trusts. */
export async function readMoveRecord(directory: string): Promise<MoveRecord | null> {
  try {
    const file = moveFile(directory);
    const info = await lstat(file);
    if (!info.isFile() || (process.platform !== "win32" && (info.uid !== process.getuid!() || (info.mode & 0o077) !== 0))) return null;
    const value = parseStoreJson(await readFile(file, "utf8"));
    return validRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** Writes the move record, private to the person. */
export async function writeMoveRecord(directory: string, record: MoveRecord) {
  await writeAtomically(moveFile(directory), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
}

/**
 * What a server of `release` that now holds the lock finds of a move: `moved`, the move to its release, which it marks arrived; or
 * `notMoved`, a move to another release that has not arrived, whose folder and release it never takes; or neither.
 */
export async function arriveAt(directory: string, release: string): Promise<{ moved: MoveRecord | null; notMoved: MoveRecord | null }> {
  const record = await readMoveRecord(directory);
  if (!record || record.arrived) return { moved: null, notMoved: null };
  if (record.to !== release) return { moved: null, notMoved: record };
  const arrived = { ...record, arrived: true };
  await writeMoveRecord(directory, arrived);
  log.info("server_move_arrived", { from: record.from, to: record.to });
  return { moved: arrived, notMoved: null };
}

// The release of the server that answers health now, or undefined when none answers.
async function answering(directory: string): Promise<string | null | undefined> {
  const discovery = await readDiscovery(directory);
  if (!discovery || discovery.handoff === true) return undefined;
  const health = await controlRequest(discovery, "GET", "/control/health", undefined, HEALTH_TIMEOUT_MS).catch(() => null);
  if (!health) return undefined;
  return typeof health.pluginVersion === "string" ? health.pluginVersion : null;
}

// A server that starts holds a lock that it renews, so a started server that exited may have lost the start to one that still starts.
const lockHeld = async (directory: string) => {
  const info = await stat(lockPath(directory)).catch(() => null);
  return info !== null && Date.now() - info.mtimeMs <= APP_LOCK_STALE_MS;
};

/**
 * Starts the newer release's server of the move with the environment a relay gives a server it starts and waits up to MOVE_START_MS
 * for a server of that release to answer; when none does, writes why, and unless some server answers by then, starts the server of this
 * process's own release the same way. `root` is the real folder of the plugin that stops, whose harness installed the newer release.
 */
export async function completeMove(directory: string, record: MoveRecord, root: string) {
  const deadline = Date.now() + MOVE_START_MS;
  // The folder is checked again right before its code starts, as the stop may have taken the person's drain time.
  const finding = releaseProblem(root, record.folder);
  let reason: string | null = finding;
  if (finding === null) {
    log.info("server_move_starting", { from: record.from, to: record.to });
    const child = launchReviewApp({ directory, entry: path.join(record.folder, "dist", "server", "review-app.mjs") });
    let exit: { code: number | null; signal: string | null } | null = child ? null : { code: null, signal: null };
    child?.once("exit", (code, signal) => { exit = { code, signal }; });
    reason = `it did not answer within ${MOVE_START_MS / 1000} seconds`;
    while (Date.now() < deadline) {
      if (await answering(directory) === record.to) return true;
      const ended = exit as { code: number | null; signal: string | null } | null;
      if (ended && !(await lockHeld(directory))) {
        // Its last moment may have been the answer itself, so the server is asked once more.
        if (await answering(directory) === record.to) return true;
        reason = ended.signal ? `it ended by signal ${ended.signal} before it answered` : `it exited with code ${ended.code} before it answered`;
        break;
      }
      await sleep(POLL_MS);
    }
  }
  log.warn("server_move_failed", { to: record.to, reason });
  const current = await readMoveRecord(directory);
  if (current && current.to === record.to && current.at === record.at && !current.arrived) {
    await writeMoveRecord(directory, { ...current, reason }).catch((error) => log.warn("server_move_unrecorded", errorFields(error)));
  }
  if (await answering(directory) !== undefined) return false;
  launchReviewApp({ directory, entry: pluginPath("dist", "server", "review-app.mjs") });
  return false;
}
