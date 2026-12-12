// Generated from src/server/workflow/store-reads.mts by scripts/native-build/compile.mjs.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { constants, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { lstat, open, rm } from "node:fs/promises";
import path from "node:path";
import { observeAtomicWrites, writeAtomically } from "./artifact-store.mjs";
import { reviewAppDirectory } from "../review/review-app-discovery.mjs";
class StoreReadError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "StoreReadError";
    this.code = code;
  }
}
const OUTSIDE = [".git", ".prism-sync"];
const HASH_CHUNK = 1024 * 1024;
const PROCESS = randomBytes(4).toString("hex");
const TOKENS = "artifact-index";
const writeTokenFile = (base) => path.join(reviewAppDirectory(), TOKENS, createHash("sha256").update(path.resolve(base)).digest("hex").slice(0, 16));
let storeGit = null;
function configureStoreGit(git) {
  storeGit = git;
}
const scopes = new AsyncLocalStorage();
function withStoreReadScope(action) {
  return scopes.getStore() ? action() : scopes.run(/* @__PURE__ */ new Map(), action);
}
const dropListeners = /* @__PURE__ */ new Set();
function onStoreEntriesDropped(listener) {
  dropListeners.add(listener);
  return () => {
    dropListeners.delete(listener);
  };
}
const bigStamp = (info) => info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}` : "missing";
const statOf = (target) => lstat(target, { bigint: true }).catch(() => null);
const portable = (relative) => relative.split(path.sep).join("/");
const stampOf = (info) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
const affected = (folder, target) => folder === target || target.startsWith(`${folder}${path.sep}`) || folder.startsWith(`${target}${path.sep}`);
class Layer {
  base;
  folders = { folders: /* @__PURE__ */ new Set(), reals: /* @__PURE__ */ new Map(), epoch: { n: 0 } };
  #n = 0;
  #files = /* @__PURE__ */ new Map();
  #values = /* @__PURE__ */ new Map();
  #inFlight = /* @__PURE__ */ new Map();
  // The stamp of HEAD and the write token last seen, null before the first check; the HEAD last seen, undefined while unknown; and the HEAD file's last reading.
  #seen = null;
  #head = void 0;
  #headFile = null;
  // The stamp of the write token this process last wrote.
  #ownToken = null;
  #serial = Promise.resolve();
  constructor(base) {
    this.base = base;
  }
  get revision() {
    return `${PROCESS}-${this.#n}`;
  }
  current() {
    const scope = scopes.getStore();
    if (!scope) return this.#check();
    let checked = scope.get(this);
    if (!checked) scope.set(this, checked = this.#check());
    return checked;
  }
  // Runs step after every step queued before it, so checks and syncs apply their drops one at a time.
  #queue(step) {
    const next = this.#serial.then(step, step);
    this.#serial = next.catch(() => {
    });
    return next;
  }
  // The stamp of the store's HEAD, its branch's ref, and the packed refs, by lstat, reading the HEAD file only when it changed,
  // in the Git directory that .git is or that a gitdir file there names, as in a worktree or submodule;
  // unknown while HEAD cannot be read safely, such as a link, a special file, or a file too large to be Git's, which is never opened;
  // with a known HEAD, the path of the branch's loose ref file in the common Git directory, or null when HEAD is detached.
  // A repository whose refs live in a reftable keeps HEAD naming no branch and moves its refs by replacing tables.list, so that file is stamped too.
  async #gitStamp() {
    const looked = [];
    const lookAt = async (target) => {
      const info = await statOf(target);
      looked.push(`${target}:${bigStamp(info)}`);
      return info;
    };
    const unknown = () => ({ git: `unknown|${looked.join("|")}`, known: false, refFile: null });
    const dot = path.join(this.base, ".git");
    const dotInfo = await lookAt(dot);
    if (!dotInfo) return { git: "missing", known: true, refFile: null };
    const dir = dotInfo.isDirectory() ? dot : dotInfo.isFile() ? await gitDirOf(this.base, dot, "gitdir") : null;
    if (dir === null) return unknown();
    const commondir = path.join(dir, "commondir");
    const common = dir === dot ? dot : await lookAt(commondir) ? await gitDirOf(dir, commondir, null) : dir;
    if (common === null) return unknown();
    const headInfo = await lookAt(path.join(dir, "HEAD"));
    if (!headInfo) return { git: "missing", known: true, refFile: null };
    if (!headInfo.isFile() || headInfo.size > BigInt(GIT_FILE_BOUND)) return unknown();
    const headStamp = `${dir}:${bigStamp(headInfo)}`;
    if (this.#headFile?.stamp !== headStamp) {
      const text = await readGitFile(path.join(dir, "HEAD"));
      if (text === null) return unknown();
      const ref2 = /^ref: (refs\/[^\s]+)\s*$/.exec(text)?.[1] ?? null;
      this.#headFile = { stamp: headStamp, ref: ref2 && !ref2.split("/").includes("..") ? ref2 : null };
    }
    const ref = this.#headFile.ref;
    const refPath = ref ? path.join(common, ...ref.split("/")) : null;
    const refStamp = refPath ? bigStamp(await statOf(refPath)) : "detached";
    const refFile = ref?.startsWith("refs/heads/") ? refPath : null;
    const tables = [common, ...dir === common ? [] : [dir]].map((folder) => statOf(path.join(folder, "reftable", "tables.list")).then(bigStamp));
    const reftable = (await Promise.all(tables)).join("|");
    return { git: `${headStamp}|${ref}|${refStamp}|${bigStamp(await statOf(path.join(common, "packed-refs")))}|${reftable}`, known: true, refFile };
  }
  async #stamp() {
    const [git, token] = await Promise.all([this.#gitStamp(), statOf(writeTokenFile(this.base)).then(bigStamp)]);
    return { ...git, token };
  }
  // The commit that HEAD names: read from the branch's loose ref file when it holds one object id, which Git replaces whole by a rename,
  // so a moved HEAD starts no Git process and sends no request to a running reader; Git is asked for a packed, reftable, or detached HEAD, or a ref file that is not one object id.
  async #headNow(refFile) {
    if (refFile !== null) {
      const text = await readGitFile(refFile);
      const id = text === null ? null : /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?=(?:\r?\n)?$)/.exec(text)?.[0];
      if (id) return id;
    }
    if (!storeGit) return null;
    return storeGit.head(this.base).catch(() => null);
  }
  // The store-relative paths changed between two HEADs, or null when Git cannot list them.
  async #changes(from, to) {
    if (!storeGit || !from || !to) return null;
    return storeGit.changes(this.base, from, to).catch(() => null);
  }
  async #check() {
    const stamp = await this.#stamp();
    const seen = this.#seen;
    if (seen && seen.git === stamp.git && seen.token === stamp.token) return this.revision;
    return this.#queue(async () => {
      const stamp2 = await this.#stamp();
      const seen2 = this.#seen;
      if (seen2 && seen2.git === stamp2.git && seen2.token === stamp2.token) return this.revision;
      let moved = seen2 !== null && seen2.token !== stamp2.token && stamp2.token !== this.#ownToken;
      if (!stamp2.known) {
        if (seen2 === null || seen2.git !== stamp2.git || moved) {
          if (this.#head !== void 0 || this.#kept()) {
            this.#drop(null);
            for (const listener of dropListeners) {
              try {
                listener(this.base, null);
              } catch {
              }
            }
            moved = true;
          }
          this.#head = null;
        }
      } else if (seen2 === null || seen2.git !== stamp2.git) {
        const head = await this.#headNow(stamp2.refFile);
        if (head !== this.#head || head === null) {
          if (this.#head !== void 0 || this.#kept()) {
            const relatives = head === null ? null : await this.#changes(this.#head, head);
            this.#drop(relatives);
            for (const listener of dropListeners) {
              try {
                listener(this.base, relatives);
              } catch {
              }
            }
            moved = true;
          }
          this.#head = head;
        }
      }
      this.#seen = stamp2;
      if (moved) this.#bump();
      return this.revision;
    });
  }
  #kept() {
    return this.#files.size > 0 || this.folders.folders.size > 0 || this.folders.reals.size > 0 || this.#values.size > 0;
  }
  /** A sync of this process moved HEAD from before to after, changing relatives, or null when Git could not list them. */
  synced(relatives, before = void 0, after = void 0) {
    if (relatives === null || after === void 0) {
      this.#drop(null);
      this.#bump();
      this.#head = void 0;
      this.#seen = null;
      this.#replaceToken();
      return Promise.resolve();
    }
    return this.#queue(async () => {
      const dropped = this.#head === before ? relatives : this.#head === void 0 && !this.#kept() ? [] : await this.#changes(this.#head, after);
      this.#drop(dropped);
      this.#bump();
      this.#head = after;
      this.#replaceToken();
      const git = await this.#gitStamp();
      if (this.#seen) this.#seen = { ...this.#seen, ...git };
    });
  }
  async file(relative, max, { hash = false } = {}) {
    await this.current();
    const name = portable(relative);
    const target = path.join(this.base, ...name.split("/"));
    let info;
    try {
      info = await lstat(target);
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) {
        this.#files.delete(name);
        return null;
      }
      throw error;
    }
    if (info.isSymbolicLink()) {
      this.#files.delete(name);
      throw new StoreReadError("invalid_path", `The store file ${name} is a symbolic link, which Prism does not follow.`);
    }
    if (!info.isFile()) throw notRegular(name);
    const kept = this.#files.get(name);
    if (kept && kept.stamp === stampOf(info)) {
      if (kept.bytes !== null && kept.size <= max) return { bytes: Buffer.from(kept.bytes), size: kept.size, version: kept.version };
      if (kept.size > max && (kept.version !== null || !hash)) return { bytes: null, size: kept.size, version: kept.version };
    }
    const read = await readFile(target, name, max, hash);
    if (read === null) {
      this.#files.delete(name);
      return null;
    }
    if (read.bytes !== null || read.version !== null) this.#files.set(name, read);
    return { bytes: read.bytes === null ? null : Buffer.from(read.bytes), size: read.size, version: read.version };
  }
  async write(relative, bytes) {
    const name = portable(relative);
    try {
      await writeAtomically(path.join(this.base, ...name.split("/")), bytes);
    } finally {
      this.changed([name]);
    }
  }
  async remove(relative) {
    const name = portable(relative);
    try {
      await rm(path.join(this.base, ...name.split("/")), { force: true });
    } finally {
      this.changed([name]);
    }
  }
  changed(relatives) {
    this.#drop(relatives);
    this.#bump();
    this.#replaceToken();
  }
  // Replaces the write token, so every other Prism process on the machine moves its revision at its next check; it never fails.
  // It is written synchronously, so a process that ends right after a write has left its token.
  #replaceToken() {
    const written = replaceWriteToken(this.base);
    if (written === null) return;
    this.#ownToken = written;
    if (this.#seen) this.#seen = { ...this.#seen, token: written };
  }
  #bump() {
    this.#n += 1;
    this.#values.clear();
    this.#inFlight.clear();
  }
  #drop(relatives) {
    this.folders.epoch.n += 1;
    if (relatives === null) {
      this.#files.clear();
      this.folders.folders.clear();
      this.folders.reals.clear();
      return;
    }
    for (const relative of relatives) {
      const name = portable(relative);
      const target = path.join(this.base, ...name.split("/"));
      for (const kept of this.#files.keys()) if (kept === name || kept.startsWith(`${name}/`)) this.#files.delete(kept);
      for (const folder of this.folders.folders) if (affected(folder, target)) this.folders.folders.delete(folder);
      for (const folder of this.folders.reals.keys()) if (affected(folder, target)) this.folders.reals.delete(folder);
    }
  }
  async derived(key, compute) {
    await this.current();
    const revision = this.revision;
    const found = this.#values.get(key);
    if (found && found.revision === revision) return found.value;
    const value = Promise.resolve().then(compute);
    const entry = { revision, value };
    this.#values.set(key, entry);
    value.catch(() => {
      if (this.#values.get(key) === entry) this.#values.delete(key);
    });
    return value;
  }
  async shared(key, compute) {
    await this.current();
    const at = `${this.revision}\0${key}`;
    const found = this.#inFlight.get(at);
    if (found) return found;
    const running = Promise.resolve().then(compute).finally(() => {
      if (this.#inFlight.get(at) === running) this.#inFlight.delete(at);
    });
    this.#inFlight.set(at, running);
    return running;
  }
}
const notRegular = (name) => new StoreReadError("invalid_path", `The store file ${name} is not a regular file, such as a folder, pipe, or device, which Prism does not open as a file.`);
const GIT_FILE_BOUND = 4096;
async function readGitFile(target) {
  const info = await statOf(target);
  if (!info?.isFile() || info.size > BigInt(GIT_FILE_BOUND)) return null;
  let handle;
  try {
    handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  } catch {
    return null;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > GIT_FILE_BOUND) return null;
    const buffer = Buffer.alloc(GIT_FILE_BOUND + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return bytesRead > GIT_FILE_BOUND ? null : buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {
    });
  }
}
async function gitDirOf(from, file, prefix) {
  const text = await readGitFile(file);
  if (text === null) return null;
  const line = text.replace(/\r?\n$/, "");
  if (/[\r\n\0]/.test(line)) return null;
  const named = prefix === null ? line : /^gitdir: (.+)$/.exec(line)?.[1];
  if (!named) return null;
  const dir = path.resolve(from, named);
  return (await statOf(dir))?.isDirectory() ? dir : null;
}
async function readFile(target, name, max, hash) {
  let handle;
  try {
    handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
    if (error.code === "ELOOP") throw new StoreReadError("invalid_path", `The store file ${name} is a symbolic link, which Prism does not follow.`);
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw notRegular(name);
    const stamp = stampOf(info);
    if (info.size <= max) {
      const bytes = await handle.readFile();
      return { bytes, size: bytes.length, version: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, stamp };
    }
    if (!hash) return { bytes: null, size: info.size, version: null, stamp };
    const digest = createHash("sha256");
    const chunk = Buffer.alloc(HASH_CHUNK);
    let size = 0;
    for (let read; (read = (await handle.read(chunk, 0, HASH_CHUNK, null)).bytesRead) > 0; ) {
      digest.update(chunk.subarray(0, read));
      size += read;
    }
    return { bytes: null, size, version: `sha256:${digest.digest("hex")}`, stamp };
  } finally {
    await handle.close();
  }
}
function replaceWriteToken(base) {
  const token = writeTokenFile(base);
  const temporary = `${token}.${PROCESS}.${randomBytes(4).toString("hex")}`;
  try {
    mkdirSync(path.dirname(token), { recursive: true });
    writeFileSync(temporary, `${randomBytes(16).toString("hex")}
`);
    const written = bigStamp(lstatSync(temporary, { bigint: true }));
    renameSync(temporary, token);
    return written;
  } catch {
    try {
      rmSync(temporary, { force: true });
    } catch {
    }
    return null;
  }
}
const layers = /* @__PURE__ */ new Map();
function storeReads(base) {
  const key = path.resolve(base);
  let layer = layers.get(key);
  if (!layer) layers.set(key, layer = new Layer(key));
  return layer;
}
const storeLayers = () => [...layers.values()];
function storeFileOf(target) {
  const resolved = path.resolve(target);
  let found = null;
  for (const layer of layers.values()) {
    if (resolved.startsWith(`${layer.base}${path.sep}`) && (found === null || layer.base.length > found.base.length)) found = layer;
  }
  if (found === null) return null;
  const relative = portable(path.relative(found.base, resolved));
  if (OUTSIDE.some((folder) => relative === folder || relative.startsWith(`${folder}/`))) return null;
  return { layer: found, relative };
}
function storeSynced(base, relatives, heads = {}) {
  const layer = layers.get(path.resolve(base));
  if (!layer) {
    replaceWriteToken(base);
    return Promise.resolve();
  }
  return layer.synced(relatives, heads.before, heads.after);
}
const knownStoreReads = (base) => layers.get(path.resolve(base)) ?? null;
function storePathsWritten(targets) {
  for (const target of targets) {
    const found = storeFileOf(target);
    if (found) found.layer.changed([found.relative]);
  }
}
observeAtomicWrites((target) => storePathsWritten([target]));
export {
  StoreReadError,
  configureStoreGit,
  knownStoreReads,
  onStoreEntriesDropped,
  storeFileOf,
  storeLayers,
  storePathsWritten,
  storeReads,
  storeSynced,
  withStoreReadScope,
  writeTokenFile
};
