import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseStoreJson } from "./store-json.mjs";

// Before Prism writes, removes, or renames a file that a record store shares, it writes a record of that write in the store's sync folder,
// so a sync commits, as this machine's change, only a difference between the disk and the branch that such a record explains, and sets every other one aside.
export const OWN_WRITES = ".prism-sync/own-writes";
export const OWN_WRITES_SCHEMA = 1;
const HASH = /^[0-9a-f]{64}$/;

// The stores whose shared files this process writes, by their real path, which the record store registers as it resolves each one.
const stores = new Set<string>();
// A sync writes the branch's or the upstream's files to disk, which are no change of this machine's, so a sync runs without recording.
const unrecorded = new AsyncLocalStorage<boolean>();

let sharing: Promise<(file: string) => boolean> | null = null;
// The record store module, which owns the store's layout, imports this one through the atomic writer, so it loads when a record first needs that layout.
const sharedPath = () => sharing ??= import("./record-store.mjs").then(({ INERT_FILES, isStoreFile }) => (file: string) => isStoreFile(file) || INERT_FILES.has(file));

/** Record the writes of Prism to the shared files of the store whose folder is base. */
export function registerOwnWriteStore(base: string) {
  if (typeof base === "string" && path.isAbsolute(base)) stores.add(path.resolve(base));
}

/** Run action without recording its writes, as a sync does when it writes the branch's version of a file. */
export function withoutOwnWrites<T>(action: () => T): T {
  return unrecorded.run(true, action);
}

/** Run action with its writes recorded again, as a caller's step inside a sync, such as a test's hook, is. */
export function withOwnWrites<T>(action: () => T): T {
  return unrecorded.run(false, action);
}

const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes).digest("hex");

/** The SHA-256 of a file's bytes, read as a stream so a large file never enters memory, or null for a path that holds no regular file. */
export async function fileSha256(target: string) {
  const info = await lstat(target).catch(() => null);
  if (!info?.isFile()) return null;
  return new Promise<string | null>((resolve) => {
    const hash = createHash("sha256");
    createReadStream(target).on("data", (chunk) => hash.update(chunk)).on("error", () => resolve(null)).on("end", () => resolve(hash.digest("hex")));
  });
}

// The registered store that holds target, and target's store-relative path, or null for a path in no registered store or one that no store shares.
async function placeOf(target: string) {
  if (!stores.size || unrecorded.getStore() === true) return null;
  const resolved = path.resolve(target);
  for (const base of stores) {
    const relative = path.relative(base, resolved);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    const file = relative.split(path.sep).join("/");
    if (!(await sharedPath())(file)) return null;
    return { base, file };
  }
  return null;
}

/** Write one record of own writes in the store at base: files lists { path, sha256 }, with sha256 null for a removal. */
export async function writeOwnWriteRecord(base: string, files: { path: string; sha256: string | null }[]): Promise<string | null> {
  if (!files.length) return null;
  const folder = path.join(base, ...OWN_WRITES.split("/"));
  await mkdir(folder, { recursive: true });
  const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.json`;
  const temporary = path.join(folder, `.${name}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: OWN_WRITES_SCHEMA, files })}\n`, { flag: "wx" });
    await rename(temporary, path.join(folder, name));
    return `${OWN_WRITES}/${name}`;
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

/** Record, before Prism writes contents at target, that the write is this machine's own when target is a file that a registered store shares. */
export async function recordOwnWrite(target: string, contents: string | Uint8Array | null) {
  const place = await placeOf(target);
  if (place) await writeOwnWriteRecord(place.base, [{ path: place.file, sha256: contents === null ? null : sha256(contents) }]);
}

/** Record, before Prism removes target, a removal of every shared file at or below it, in one record per store. */
export async function recordOwnRemoval(target: string) {
  if (!stores.size || unrecorded.getStore() === true) return;
  const found: string[] = [];
  const visit = async (current: string) => {
    const info = await lstat(current).catch(() => null);
    if (!info) return;
    if (info.isDirectory()) {
      for (const name of await readdir(current).catch(() => [])) await visit(path.join(current, name));
      return;
    }
    found.push(current);
  };
  await visit(target);
  const byStore = new Map<string, { path: string; sha256: null }[]>();
  for (const file of found) {
    const place = await placeOf(file);
    if (place) byStore.set(place.base, [...(byStore.get(place.base) ?? []), { path: place.file, sha256: null }]);
  }
  for (const [base, files] of byStore) await writeOwnWriteRecord(base, files);
}

/** Remove target, a file or a folder, after recording the removal of each shared file it holds. */
export async function removeOwnFiles(target: string, options: { recursive?: boolean; force?: boolean; maxRetries?: number; retryDelay?: number } = { force: true }) {
  await recordOwnRemoval(target);
  await rm(target, options);
}

/** Record, before Prism moves a file from source to target, the removal of source and the bytes that target takes. */
export async function recordOwnRename(source: string, target: string) {
  const [from, to] = await Promise.all([placeOf(source), placeOf(target)]);
  if (!from && !to) return;
  const bytes = to ? await fileSha256(source) : null;
  const byStore = new Map<string, { path: string; sha256: string | null }[]>();
  if (from) byStore.set(from.base, [{ path: from.file, sha256: null }]);
  if (to) byStore.set(to.base, [...(byStore.get(to.base) ?? []), { path: to.file, sha256: bytes }]);
  for (const [base, files] of byStore) await writeOwnWriteRecord(base, files);
}

/**
 * The records of own writes in the store at base: names, the record files read, store-relative; explains, Map(path, Set of sha256 or null);
 * and unreadable, the store-relative paths of record files whose name ends in .json and that are no record of schema version 1. Other names are ignored.
 */
export async function readOwnWrites(base: string) {
  const folder = path.join(base, ...OWN_WRITES.split("/"));
  const names = (await readdir(folder).catch(() => [] as string[])).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort();
  const explains = new Map<string, Set<string | null>>();
  const read: string[] = [];
  const unreadable: string[] = [];
  for (const name of names) {
    const relative = `${OWN_WRITES}/${name}`;
    let value: any = null;
    try { value = parseStoreJson(await readFile(path.join(folder, name), "utf8")); }
    catch (error) { if (error.code === "ENOENT") continue; value = null; }
    const files = value !== null && typeof value === "object" && !Array.isArray(value) && value.schemaVersion === OWN_WRITES_SCHEMA && Array.isArray(value.files) ? value.files : null;
    const valid = files !== null && files.every((entry: any) => entry !== null && typeof entry === "object" && typeof entry.path === "string" && entry.path.length > 0 && (entry.sha256 === null || (typeof entry.sha256 === "string" && HASH.test(entry.sha256))));
    if (!valid) { unreadable.push(relative); continue; }
    read.push(relative);
    for (const entry of files) explains.set(entry.path, new Set([...(explains.get(entry.path) ?? []), entry.sha256]));
  }
  return { names: read, explains, unreadable };
}

/** Remove the record files that a sync read, by their store-relative paths, and leave every one written since. */
export async function removeOwnWriteRecords(base: string, names: Iterable<string>) {
  for (const name of names) await rm(path.join(base, ...name.split("/")), { force: true }).catch(() => {});
}
