// Generated from src/server/workflow/store-format.mts by scripts/native-build/compile.mjs.
import { lstat, open, readFile, rm } from "node:fs/promises";
import { renameWhenFree } from "./artifact-store.mjs";
import { constants } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { pluginVersion } from "../plugin-root.mjs";
import { parseStoreJson } from "./store-json.mjs";
const STORE_FORMAT_FILE = "store-format.json";
const STORE_FORMAT = 1;
const STORE_FORMAT_BYTES_MAX = 64 * 1024;
const RELEASE = pluginVersion() ?? "0.0.0";
function understoodFormat(env = process.env) {
  const value = env.PRISM_STORE_FORMAT;
  if (typeof value !== "string" || !/^\d{1,9}$/.test(value)) return STORE_FORMAT;
  const format = Number(value);
  return format < STORE_FORMAT ? format : STORE_FORMAT;
}
function parseStoreFormat(bytes) {
  let value;
  try {
    value = parseStoreJson(bytes);
  } catch {
    return { format: null, release: null };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { format: null, release: null };
  const release = typeof value.release === "string" && value.release.trim() !== "" && value.release.length <= 200 ? value.release : null;
  const valid = value.schemaVersion === 1 && Number.isSafeInteger(value.format) && value.format >= 1;
  return { format: valid ? value.format : null, release };
}
async function diskFormat(base) {
  const target = path.join(base, STORE_FORMAT_FILE);
  const unknown = { format: null, release: null };
  try {
    if (!(await lstat(target)).isFile()) return unknown;
  } catch (error) {
    return ["ENOENT", "ENOTDIR"].includes(error.code) ? null : unknown;
  }
  let handle;
  try {
    handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
    return unknown;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > STORE_FORMAT_BYTES_MAX) return unknown;
    return parseStoreFormat(await handle.readFile());
  } finally {
    await handle.close();
  }
}
const upstreams = /* @__PURE__ */ new Map();
async function upstreamOf(base, runGit) {
  const folder = path.join(base, ".git");
  const [config, head] = await Promise.all([lstat(path.join(folder, "config")).catch(() => null), readFile(path.join(folder, "HEAD"), "utf8").catch(() => null)]);
  const key = config?.isFile() && head !== null ? `${config.mtimeMs}\0${config.size}\0${head}` : null;
  const kept = upstreams.get(base);
  if (key !== null && kept?.key === key) return kept.name;
  const upstream = await runGit(base, ["rev-parse", "--verify", "--quiet", "--symbolic-full-name", "@{upstream}"]);
  if (!upstream.ok && (upstream.missing || upstream.code === -1)) return void 0;
  const name = upstream.ok && upstream.text ? upstream.text : null;
  if (name === null || key === null) upstreams.delete(base);
  else upstreams.set(base, { key, name });
  return name;
}
async function branchFormats(base) {
  if (!await lstat(path.join(base, ".git")).catch(() => null)) return [];
  const { runGit } = await import("./record-store-sync.mjs");
  const unknown = [{ format: null, release: null }];
  const upstream = await upstreamOf(base, runGit);
  if (upstream === void 0) return unknown;
  const listed = await runGit(base, ["cat-file", "--batch-check"], { input: ["HEAD", ...upstream ? [upstream] : []].map((revision) => `${revision}:${STORE_FORMAT_FILE}
`).join("") });
  if (!listed.ok) return unknown;
  const found = [];
  const wanted = [];
  for (const line of listed.text.split("\n")) {
    const [object, type, size] = line.split(" ");
    if (type === void 0 || size === void 0) continue;
    if (type !== "blob" || Number(size) > STORE_FORMAT_BYTES_MAX) found.push({ format: null, release: null });
    else wanted.push(object);
  }
  for (const object of wanted) {
    const read = await runGit(base, ["cat-file", "blob", object]);
    found.push(read.ok ? parseStoreFormat(read.stdout) : { format: null, release: null });
  }
  return found;
}
const rank = (found) => found.format === null ? Infinity : found.format;
async function readStoreFormat(base) {
  const found = [await diskFormat(base), ...await branchFormats(base)].filter((item) => item !== null);
  if (!found.length) return { storeFormat: 0, release: null };
  let best = found[0];
  for (const item of found.slice(1)) if (rank(item) > rank(best) || rank(item) === rank(best) && best.release === null && item.release !== null) best = item;
  return { storeFormat: best.format, release: best.release };
}
async function checkStoreFormat(base) {
  const format = understoodFormat();
  const { storeFormat, release } = await readStoreFormat(base);
  const refused = storeFormat === null || storeFormat > format;
  const heldChanges = refused ? await (await import("./record-store-sync.mjs")).readHeldChanges(base).catch(() => 0) : 0;
  return { refused, lower: !refused && storeFormat < format, storeFormat, format, release, heldChanges };
}
function storeFormatMessage({ storeFormat, format, release }) {
  const holds = storeFormat === null ? "holds records of a format this Prism cannot read" : `holds records of format ${storeFormat}`;
  const wrote = release === null ? "which a newer Prism wrote" : `which Prism ${release} wrote`;
  const until = release === null ? "until you update Prism" : `until you update Prism to ${release} or later`;
  return `This record store ${holds}, ${wrote}, and this Prism ${RELEASE} understands format ${format} and older, so it changes nothing in the store ${until}. Reads keep working.`;
}
class StoreFormatError extends Error {
  constructor(check) {
    super(storeFormatMessage(check));
    this.name = "StoreFormatError";
    this.code = "store_format_newer";
    this.storeFormat = check.storeFormat;
    this.format = check.format;
    this.release = check.release;
    this.heldChanges = check.heldChanges;
  }
}
const storeFormatErrorData = (error) => ({ code: error.code, storeFormat: error.storeFormat, format: error.format, release: error.release, heldChanges: error.heldChanges });
const pendingMarkers = /* @__PURE__ */ new Map();
function noteStoreFormat(base, check) {
  if (!check.lower) {
    pendingMarkers.delete(base);
    return;
  }
  const pending = pendingMarkers.get(base);
  if (!pending || pending.format !== check.format) pendingMarkers.set(base, { format: check.format, writing: null });
}
const storeFormatText = (format) => `${JSON.stringify({ schemaVersion: 1, format, release: RELEASE })}
`;
async function beforeStoreWrite(base, { renameFile } = {}) {
  const pending = pendingMarkers.get(base);
  if (!pending) return;
  pending.writing ??= (async () => {
    const marker = path.join(base, STORE_FORMAT_FILE);
    const markerExists = async () => Boolean(await lstat(marker).catch(() => null));
    if (await markerExists()) return;
    const temporary = path.join(base, `.${STORE_FORMAT_FILE}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
    try {
      const handle = await open(temporary, "wx", 420);
      try {
        await handle.writeFile(storeFormatText(pending.format), "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (await markerExists()) return;
      try {
        await renameWhenFree(temporary, marker, { renameFile, stopRetry: markerExists });
      } catch (error) {
        if (!await markerExists()) throw error;
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => {
      });
    }
  })().finally(() => {
    if (pendingMarkers.get(base) === pending) pendingMarkers.delete(base);
  });
  await pending.writing;
}
export {
  RELEASE,
  STORE_FORMAT,
  STORE_FORMAT_BYTES_MAX,
  STORE_FORMAT_FILE,
  StoreFormatError,
  beforeStoreWrite,
  checkStoreFormat,
  noteStoreFormat,
  parseStoreFormat,
  readStoreFormat,
  storeFormatErrorData,
  storeFormatMessage,
  storeFormatText,
  understoodFormat
};
