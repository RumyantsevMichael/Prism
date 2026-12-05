import { lstat, open, readFile, rm } from "node:fs/promises";
import { renameWhenFree } from "./artifact-store.mjs";
import { constants } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { pluginVersion } from "../plugin-root.mjs";
import { parseStoreJson } from "./store-json.mjs";

/*
 * A record store records one store format in store-format.json at its root, with the release that raised the store to it.
 * This release understands the formats up to STORE_FORMAT, and a store that records none is of format 0, the stores from before store formats.
 * While a store's format is newer than the process understands, the process changes no file of the store and every read keeps working.
 */
export const STORE_FORMAT_FILE = "store-format.json";
/** The store format of this release. */
export const STORE_FORMAT = 1;
/** The most bytes that store-format.json holds, far above the object it records. */
export const STORE_FORMAT_BYTES_MAX = 64 * 1024;
/** The release that this process is, the version that both plugin manifests carry. */
export const RELEASE = pluginVersion() ?? "0.0.0";

/**
 * The store format that this process understands: this release's, lowered by PRISM_STORE_FORMAT when it holds a decimal integer of at least 0 below it.
 * Any other value, a greater one included, is ignored, so no setting lets a process write a store of a newer format; it is read at each check.
 */
export function understoodFormat(env: NodeJS.ProcessEnv = process.env) {
  const value = env.PRISM_STORE_FORMAT;
  if (typeof value !== "string" || !/^\d{1,9}$/.test(value)) return STORE_FORMAT;
  const format = Number(value);
  return format < STORE_FORMAT ? format : STORE_FORMAT;
}

type Found = { format: number | null; release: string | null };

/** One store-format.json's bytes as { format, release }: format is null when the bytes are not the object a store records, which makes the store's format unknown. */
export function parseStoreFormat(bytes: Buffer | string): Found {
  let value: any;
  try { value = parseStoreJson(bytes); } catch { return { format: null, release: null }; }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { format: null, release: null };
  const release = typeof value.release === "string" && value.release.trim() !== "" && value.release.length <= 200 ? value.release : null;
  const valid = value.schemaVersion === 1 && Number.isSafeInteger(value.format) && value.format >= 1;
  return { format: valid ? value.format : null, release };
}

/**
 * The bytes of store-format.json that the store holds on this machine's disk as a regular file, null when there is none, and a file that is no regular file or is too large as unknown.
 * It looks at the file before it opens it and opens it without blocking, so a FIFO or device there reads as unknown rather than waiting for a writer.
 */
async function diskFormat(base: string): Promise<Found | null> {
  const target = path.join(base, STORE_FORMAT_FILE);
  const unknown = { format: null, release: null };
  try { if (!(await lstat(target)).isFile()) return unknown; }
  catch (error) { return ["ENOENT", "ENOTDIR"].includes(error.code) ? null : unknown; }
  let handle;
  try { handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
    return unknown;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > STORE_FORMAT_BYTES_MAX) return unknown;
    return parseStoreFormat(await handle.readFile());
  } finally { await handle.close(); }
}

/**
 * The store-format.json at the tip of the store's branch and at the upstream tip that its last fetch brought, of those that exist, when the store is a Git repository of its own.
 * Only Git's answer that a tip holds no such file, or that there is no upstream or no commit yet, means no format there: when Git cannot answer, as when it is missing, times out, or refuses the repository, the store's format is unknown.
 */
type GitRun = (base: string, args: string[], options?: { input?: string }) => Promise<{ ok: boolean; code: number; missing: boolean; text: string; stdout: Buffer }>;

// The upstream ref of each store's branch that Git named, kept while the repository's config and HEAD stay as they were, since only they change which ref it is.
// A missing upstream is not kept, as a fetch can create the ref that the config names without changing either.
const upstreams = new Map<string, { key: string; name: string }>();

/** The full name of the upstream of a store's branch, null when it has none or Git cannot name it, or undefined when Git is missing or stopped. */
async function upstreamOf(base: string, runGit: GitRun): Promise<string | null | undefined> {
  const folder = path.join(base, ".git");
  const [config, head] = await Promise.all([lstat(path.join(folder, "config")).catch(() => null), readFile(path.join(folder, "HEAD"), "utf8").catch(() => null)]);
  const key = config?.isFile() && head !== null ? `${config.mtimeMs}\0${config.size}\0${head}` : null;
  const kept = upstreams.get(base);
  if (key !== null && kept?.key === key) return kept.name;
  const upstream = await runGit(base, ["rev-parse", "--verify", "--quiet", "--symbolic-full-name", "@{upstream}"]);
  // A branch without an upstream, or whose upstream was never fetched, fails with Git's own exit status; a missing or stopped Git leaves the upstream's file unread.
  if (!upstream.ok && (upstream.missing || upstream.code === -1)) return undefined;
  const name = upstream.ok && upstream.text ? upstream.text : null;
  if (name === null || key === null) upstreams.delete(base);
  else upstreams.set(base, { key, name });
  return name;
}

async function branchFormats(base: string): Promise<Found[]> {
  if (!(await lstat(path.join(base, ".git")).catch(() => null))) return [];
  const { runGit } = await import("./record-store-sync.mjs");
  const unknown = [{ format: null, release: null }];
  const upstream = await upstreamOf(base, runGit);
  if (upstream === undefined) return unknown;
  // A folder that is not a repository, or a missing or stopped Git, fails the listing.
  const listed = await runGit(base, ["cat-file", "--batch-check"], { input: ["HEAD", ...(upstream ? [upstream] : [])].map((revision) => `${revision}:${STORE_FORMAT_FILE}\n`).join("") });
  if (!listed.ok) return unknown;
  const found: Found[] = [];
  const wanted: string[] = [];
  for (const line of listed.text.split("\n")) {
    const [object, type, size] = line.split(" ");
    if (type === undefined || size === undefined) continue;
    if (type !== "blob" || Number(size) > STORE_FORMAT_BYTES_MAX) found.push({ format: null, release: null });
    else wanted.push(object);
  }
  for (const object of wanted) {
    const read = await runGit(base, ["cat-file", "blob", object]);
    found.push(read.ok ? parseStoreFormat(read.stdout) : { format: null, release: null });
  }
  return found;
}

const rank = (found: Found) => found.format === null ? Infinity : found.format;

/**
 * A store's format: the greatest format that its store-format.json records on disk, at the tip of its branch, and at the fetched upstream tip, of those that exist,
 * as { storeFormat, release }, where storeFormat is null when one of them is not the object a store records, and 0 when none exists, and release is that file's release, or null.
 */
export async function readStoreFormat(base: string) {
  const found = [await diskFormat(base), ...await branchFormats(base)].filter((item): item is Found => item !== null);
  if (!found.length) return { storeFormat: 0 as number | null, release: null as string | null };
  let best = found[0];
  for (const item of found.slice(1)) if (rank(item) > rank(best) || (rank(item) === rank(best) && best.release === null && item.release !== null)) best = item;
  return { storeFormat: best.format, release: best.release };
}

export type FormatCheck = { refused: boolean; lower: boolean; storeFormat: number | null; format: number; release: string | null; heldChanges: number };

/** Check a store's format against the format this process understands: refused while the store's is newer or unknown, lower while it is older. */
export async function checkStoreFormat(base: string): Promise<FormatCheck> {
  const format = understoodFormat();
  const { storeFormat, release } = await readStoreFormat(base);
  const refused = storeFormat === null || storeFormat > format;
  // A refused store names the local changes that its last sync held for the newer format, which stay held until a release that understands it syncs.
  const heldChanges = refused ? await (await import("./record-store-sync.mjs")).readHeldChanges(base).catch(() => 0) : 0;
  return { refused, lower: !refused && storeFormat < format, storeFormat, format, release, heldChanges };
}

/** The refusal's message for a store whose format this process does not understand. */
export function storeFormatMessage({ storeFormat, format, release }: { storeFormat: number | null; format: number; release: string | null }) {
  const holds = storeFormat === null ? "holds records of a format this Prism cannot read" : `holds records of format ${storeFormat}`;
  const wrote = release === null ? "which a newer Prism wrote" : `which Prism ${release} wrote`;
  const until = release === null ? "until you update Prism" : `until you update Prism to ${release} or later`;
  return `This record store ${holds}, ${wrote}, and this Prism ${RELEASE} understands format ${format} and older, so it changes nothing in the store ${until}. Reads keep working.`;
}

/** The refusal of a change to a store whose format this process does not understand. */
export class StoreFormatError extends Error {
  declare code: string;
  declare storeFormat: number | null;
  declare format: number;
  declare release: string | null;
  declare heldChanges: number;
  constructor(check: FormatCheck) {
    super(storeFormatMessage(check));
    this.name = "StoreFormatError";
    this.code = "store_format_newer";
    this.storeFormat = check.storeFormat;
    this.format = check.format;
    this.release = check.release;
    this.heldChanges = check.heldChanges;
  }
}

/** The JSON-RPC error data of a refusal. */
export const storeFormatErrorData = (error: StoreFormatError) => ({ code: error.code, storeFormat: error.storeFormat, format: error.format, release: error.release, heldChanges: error.heldChanges });

// The stores whose last check found an older format, by their folder, with the format the check understood: the next write of a store file there writes store-format.json first.
const pendingMarkers = new Map<string, { format: number; writing: Promise<void> | null }>();

/** Note what a check of a store found, so a write that follows an older format's check records this process's format first, and one that follows any other check writes no marker. */
export function noteStoreFormat(base: string, check: FormatCheck) {
  if (!check.lower) { pendingMarkers.delete(base); return; }
  const pending = pendingMarkers.get(base);
  if (!pending || pending.format !== check.format) pendingMarkers.set(base, { format: check.format, writing: null });
}

/** The bytes of the store-format.json that records a format with this release. */
export const storeFormatText = (format: number) => `${JSON.stringify({ schemaVersion: 1, format, release: RELEASE })}\n`;

/**
 * Before Prism writes a file of a store whose last check found an older format, write store-format.json with this process's format and release,
 * unless the disk already holds one, so the sync that commits the write commits both.
 */
export async function beforeStoreWrite(base: string, { renameFile }: { renameFile?: (from: string, to: string) => Promise<void> } = {}) {
  const pending = pendingMarkers.get(base);
  if (!pending) return;
  pending.writing ??= (async () => {
    const marker = path.join(base, STORE_FORMAT_FILE);
    const markerExists = async () => Boolean(await lstat(marker).catch(() => null));
    if (await markerExists()) return;
    // The temporary name matches the store's ignore rule for temporary files, so no sync takes it.
    const temporary = path.join(base, `.${STORE_FORMAT_FILE}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
    try {
      const handle = await open(temporary, "wx", 0o644);
      try { await handle.writeFile(storeFormatText(pending.format), "utf8"); await handle.sync(); } finally { await handle.close(); }
      if (await markerExists()) return;
      // Another process of this store, possibly of another release and format, can write a marker in the meantime, and Windows then refuses this rename while that one holds the file.
      // A marker that is on disk before a retry or after the refusal stands, as one found before the rename does, so a retry never replaces it.
      try { await renameWhenFree(temporary, marker, { renameFile, stopRetry: markerExists }); }
      catch (error) { if (!(await markerExists())) throw error; }
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  })().finally(() => { if (pendingMarkers.get(base) === pending) pendingMarkers.delete(base); });
  await pending.writing;
}
