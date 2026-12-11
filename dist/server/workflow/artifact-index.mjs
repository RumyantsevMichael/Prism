// Generated from src/server/workflow/artifact-index.mts by scripts/native-build/compile.mjs.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { ARTIFACT_STATUS, artifactLocation, STATUS_RECORD_NAME, wellFormedName } from "./artifact-paths.mjs";
import { hasStatus, parseRecord } from "./artifact-status.mjs";
import { storeReads } from "./store-reads.mjs";
const KINDS = ["requirements", "adrs", "plans", "glossary", "roadmap"];
const HASH_CHUNK = 1024 * 1024;
const READS_AT_ONCE = 32;
const indexes = /* @__PURE__ */ new Map();
const refreshes = /* @__PURE__ */ new Map();
const refreshing = /* @__PURE__ */ new Map();
const fileStamp = (info) => `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`;
async function markArtifactIndexStale(storeBase) {
  storeReads(storeBase).changed([]);
}
async function artifactIndex(seen, scopes) {
  const storeBase = seen.store.base;
  const key = [storeBase, ...scopes.map((scope) => scope.label)].join("\0");
  const revision = await storeReads(storeBase).current();
  let index = indexes.get(key);
  const fresh = index?.list && index.revision === revision;
  if (!fresh) {
    let pending = refreshes.get(key);
    if (pending && refreshing.get(key) !== revision) pending = void 0;
    if (!pending) {
      refreshing.set(key, revision);
      const started = refresh(seen, scopes, index, { revision, key }).finally(() => {
        if (refreshes.get(key) === started) refreshes.delete(key);
      });
      pending = started;
      refreshes.set(key, pending);
    }
    index = await pending;
  }
  return { indexedAt: new Date(index.builtAt).toISOString(), entries: index.list };
}
async function refresh(seen, scopes, previous, { revision, key }) {
  const builtAt = Date.now();
  const files = previous?.files ?? /* @__PURE__ */ new Map();
  const statuses = previous?.statuses ?? /* @__PURE__ */ new Map();
  const next = /* @__PURE__ */ new Map();
  const nextStatuses = /* @__PURE__ */ new Map();
  const reads = limiter(READS_AT_ONCE);
  const jobs = [];
  for (const scope of scopes) {
    for (const kind of KINDS) {
      if (kind === "roadmap" && scope.kind !== "workspace") continue;
      const location = artifactLocation(scope, { kind, rest: kind === "glossary" || kind === "roadmap" ? null : "" });
      const folder = kind === "glossary" || kind === "roadmap" ? null : location;
      const found = [];
      if (!await exactName(seen.base, location)) continue;
      if (folder === null) {
        const info = await lstat(path.join(seen.base, ...location.split("/"))).catch(() => null);
        if (info?.isFile()) found.push({ location, rest: null, info });
      } else await walk(path.join(seen.base, ...folder.split("/")), folder, "", found, null);
      for (const file of found) {
        const stamp = fileStamp(file.info);
        const held = files.get(file.location);
        const entry = { location: file.location, scope, kind, rest: file.rest, stamp, version: held?.stamp === stamp ? held.version : null, bytes: file.info.size, status: null };
        next.set(file.location, entry);
        if (entry.version === null) jobs.push(reads(async () => {
          entry.version = await versionOf(path.join(seen.base, ...file.location.split("/")));
        }));
      }
      if (hasStatus(kind)) {
        const records = [];
        await walk(path.join(seen.store.base, ARTIFACT_STATUS, ...location.split("/")), location, "", records, STATUS_RECORD_NAME);
        for (const record of records) {
          const at = record.location.slice(0, -(STATUS_RECORD_NAME.length + 1));
          const stamp = fileStamp(record.info);
          const held = statuses.get(at);
          const status = { stamp, status: held?.stamp === stamp ? held.status : void 0 };
          nextStatuses.set(at, status);
          if (status.status === void 0) jobs.push(reads(async () => {
            status.status = parseRecord(kind, await readFile(path.join(seen.store.base, ARTIFACT_STATUS, ...record.location.split("/"))).catch(() => null)).status;
          }));
        }
      }
    }
  }
  await Promise.all(jobs);
  const list = [];
  for (const entry of next.values()) {
    if (entry.version === null) continue;
    if (hasStatus(entry.kind)) entry.status = nextStatuses.get(entry.location)?.status ?? parseRecord(entry.kind, null).status;
    list.push(entry);
  }
  const index = { revision, builtAt, files: next, statuses: nextStatuses, list };
  if (refreshing.get(key) === revision) indexes.set(key, index);
  return index;
}
async function exactName(base, location) {
  const names = location.split("/");
  const parent = path.join(base, ...names.slice(0, -1));
  try {
    return (await readdir(parent)).includes(names.at(-1));
  } catch {
    return false;
  }
}
async function walk(directory, location, prefix, found, only = null) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  await Promise.all(entries.map(async (entry) => {
    if (!wellFormedName(entry.name)) return;
    const rest = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return walk(target, location, rest, found, only);
    if (!entry.isFile() || only !== null && entry.name !== only) return;
    const info = await lstat(target).catch(() => null);
    if (info?.isFile()) found.push({ location: `${location}/${rest}`, rest, info });
  }));
}
async function versionOf(target) {
  let handle;
  try {
    handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  } catch {
    return null;
  }
  try {
    if (!(await handle.stat()).isFile()) return null;
    const hash = createHash("sha256");
    const chunk = Buffer.alloc(HASH_CHUNK);
    for (let read; (read = (await handle.read(chunk, 0, HASH_CHUNK, null)).bytesRead) > 0; ) hash.update(chunk.subarray(0, read));
    return `sha256:${hash.digest("hex")}`;
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}
function limiter(count) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active < count && waiting.length) {
      active += 1;
      waiting.shift()();
    }
  };
  return (job) => new Promise((resolve, reject) => {
    waiting.push(() => job().then(resolve, reject).finally(() => {
      active -= 1;
      next();
    }));
    next();
  });
}
export {
  artifactIndex,
  markArtifactIndexStale
};
