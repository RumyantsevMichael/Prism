import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "../workflow/artifact-store.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";
import { compareReleases } from "./plugin-releases.mjs";

// The personal server's record of harness setup, private to the person in its state folder: the release it last started at, the release
// it was updated from, the release whose offer the person dismissed, and each harness that Prism aligned, with its folder, release, and time.

export const SETUP_FILE = "harness-setup.json";

export interface Installed { folder: string; release: string; at: string }
export interface HarnessSetup { release: string | null; updatedFrom: string | null; dismissed: string | null; installed: Record<string, Installed> }

const text = (value: unknown) => (typeof value === "string" && value ? value : null);
const empty = (): HarnessSetup => ({ release: null, updatedFrom: null, dismissed: null, installed: {} });

function normalized(value: any): HarnessSetup | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const installed: Record<string, Installed> = {};
  if (value.installed && typeof value.installed === "object" && !Array.isArray(value.installed)) {
    for (const [id, entry] of Object.entries<any>(value.installed)) {
      if (entry && typeof entry === "object" && text(entry.folder) && text(entry.release) && text(entry.at)) installed[id] = { folder: entry.folder, release: entry.release, at: entry.at };
    }
  }
  return { release: text(value.release), updatedFrom: text(value.updatedFrom), dismissed: text(value.dismissed), installed };
}

/** The record, or the empty record when it is missing or cannot be read. */
export async function readHarnessSetup(directory: string): Promise<HarnessSetup> {
  try {
    return normalized(parseStoreJson(await readFile(path.join(directory, SETUP_FILE), "utf8"))) ?? empty();
  } catch {
    return empty();
  }
}

// The writes of one server run one after another, so no change loses another.
let queue: Promise<unknown> = Promise.resolve();

function change(directory: string, apply: (record: HarnessSetup) => HarnessSetup) {
  const write = queue.then(async () => {
    const next = apply(await readHarnessSetup(directory));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeAtomically(path.join(directory, SETUP_FILE), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    return next;
  });
  queue = write.catch(() => {});
  return write;
}

/**
 * Notes a start at `release`: a start at a newer release than the one held names the held one as the release it was updated from and
 * clears the dismissal, and any other start keeps both.
 */
export function noteStart(directory: string, release: string) {
  return change(directory, (record) => {
    const updated = record.release !== null && compareReleases(record.release, release) === -1;
    return updated ? { ...record, release, updatedFrom: record.release, dismissed: null } : { ...record, release };
  });
}

/** Records that a harness's change ended aligned, in its folder, at the release, now. */
export function recordAligned(directory: string, id: string, folder: string, release: string) {
  return change(directory, (record) => ({ ...record, installed: { ...record.installed, [id]: { folder, release, at: new Date().toISOString() } } }));
}

/** Records the person's dismissal of the offer for a release. */
export function recordDismissed(directory: string, release: string) {
  return change(directory, (record) => ({ ...record, dismissed: release }));
}

/** The record once every write that this server started has finished. */
export const settledHarnessSetup = (directory: string) => queue.then(() => readHarnessSetup(directory));
