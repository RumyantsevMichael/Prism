import { createHash } from "node:crypto";
import { lstat, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { reviewAppDirectory } from "../review/review-app-discovery.mjs";
import { withArtifactLock, withFileLock, writeAtomically } from "./artifact-store.mjs";
import { parseStoreJson } from "./store-json.mjs";

// What the review app last wrote and committed in each checkout, kept in Prism's application folder beside the machine's checkout list.
// It tells the app's own uncommitted change from anyone else's, and the commits the app made from the person's other work, so a commit or a push carries only the app's change.
// The record holds local paths, so it stays on this machine and never reaches a record store.

const WRITES_FILE = "settings-writes.json";
const SCHEMA_VERSION = 1;
const LOCK_TIMEOUT_MS = 5000;

/** The configuration files that the app writes, commits, and removes, relative to the checkout root, and no other. */
export const CONFIG_FILES = Object.freeze({ yaml: ".prism/workflow.yaml", markdown: ".prism/workflow.md" });
const KNOWN_FILES: readonly string[] = Object.values(CONFIG_FILES);

export interface CheckoutWrites {
  /** The revision of the configuration file as the app last wrote it, or null when nothing it wrote waits to be committed. */
  written: string | null;
  /** The configuration files the app changed since its last commit there. */
  files: string[];
  /** The commits the app made in the checkout that may still wait for a push, oldest first, with no limit on how many: one is forgotten only once the upstream or no longer the branch holds it. */
  commits: string[];
}

/** A checkout's id: the first 16 hexadecimal digits of the SHA-256 of its real path, which is how a page names a checkout. */
export const checkoutId = (root: string) => createHash("sha256").update(root).digest("hex").slice(0, 16);

const writesFile = (env: NodeJS.ProcessEnv) => path.join(reviewAppDirectory(env), WRITES_FILE);
const EMPTY: CheckoutWrites = Object.freeze({ written: null, files: [], commits: [] }) as CheckoutWrites;
const REVISION = /^sha256:[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

// One checkout's entry as the file holds it, keeping only well-formed values, so a damaged entry reads as nothing written.
function entryOf(value: any, root: string): CheckoutWrites {
  if (value === null || typeof value !== "object" || value.path !== root) return { ...EMPTY, files: [], commits: [] };
  return {
    written: typeof value.written === "string" && REVISION.test(value.written) ? value.written : null,
    files: Array.isArray(value.files) ? value.files.filter((file: unknown) => typeof file === "string" && KNOWN_FILES.includes(file)) : [],
    commits: Array.isArray(value.commits) ? value.commits.filter((commit: unknown) => typeof commit === "string" && COMMIT.test(commit)) : []
  };
}

// The whole record, {} for a missing or unreadable one; a record that is no regular file, or of another schemaVersion, is null and left alone.
async function readAll(file: string): Promise<Record<string, any> | null> {
  let info;
  try { info = await lstat(file); }
  catch (error) { if (error.code === "ENOENT") return {}; throw error; }
  if (info.isSymbolicLink() || !info.isFile()) return null;
  let parsed;
  try { parsed = parseStoreJson(await readFile(file, "utf8")); } catch { return {}; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  if (parsed.schemaVersion !== SCHEMA_VERSION) return null;
  return parsed.checkouts !== null && typeof parsed.checkouts === "object" && !Array.isArray(parsed.checkouts) ? parsed.checkouts : {};
}

/** What the app last wrote and committed in the checkout at root, a real path. */
export async function readCheckoutWrites(root: string, env = process.env): Promise<CheckoutWrites> {
  const all = await readAll(writesFile(env)).catch(() => null);
  return entryOf(all?.[checkoutId(root)], root);
}

// Change one checkout's entry under the record's lock and write the record atomically; a record Prism must leave alone refuses the change.
async function change(root: string, env: NodeJS.ProcessEnv, update: (entry: CheckoutWrites) => CheckoutWrites) {
  const file = writesFile(env);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withArtifactLock(file, () => withFileLock(file, async () => {
    const all = await readAll(file);
    if (all === null) throw new Error(`Prism cannot record its settings change, because ${WRITES_FILE} in its application folder is no file it wrote.`);
    const id = checkoutId(root);
    const next = update(entryOf(all[id], root));
    all[id] = { path: root, written: next.written, files: [...new Set(next.files)].filter((item) => KNOWN_FILES.includes(item)), commits: [...new Set(next.commits)] };
    await writeAtomically(file, `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, checkouts: all }, null, 2)}\n`, { mode: 0o600 });
    return next;
  }, undefined, { timeoutMs: LOCK_TIMEOUT_MS }));
}

/** Record that the app wrote the configuration file with the given revision, changing the given files. */
export function recordWrite(root: string, { revision, files }: { revision: string; files: string[] }, env = process.env) {
  return change(root, env, (entry) => ({ written: revision, files: [...entry.files, ...files], commits: entry.commits }));
}

/** Record a commit the app made, which leaves nothing it wrote waiting to be committed. */
export function recordCommit(root: string, commit: string, env = process.env) {
  return change(root, env, (entry) => ({ written: null, files: [], commits: [...entry.commits.filter((item) => item !== commit), commit] }));
}

/** Forget commits the app made that no longer wait for a push, because the upstream holds them or the branch no longer does; a commit recorded meanwhile stays. */
export function forgetCommits(root: string, commits: Iterable<string>, env = process.env) {
  const gone = new Set(commits);
  if (!gone.size) return readCheckoutWrites(root, env);
  return change(root, env, (entry) => ({ ...entry, commits: entry.commits.filter((item) => !gone.has(item)) }));
}
