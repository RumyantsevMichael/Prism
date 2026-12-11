// Generated from src/server/repository-intelligence/commit-source.mts by scripts/native-build/compile.mjs.
import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { execGitAsync } from "../git.mjs";
import { contentFingerprint } from "./native-repository-intelligence.mjs";
import { privateDirectory } from "./native-semantic-runtime.mjs";
const BATCH_BYTES_MAX = 48 * 1024 * 1024;
const FILE_BYTES_MAX = 2 * 1024 * 1024;
const KEPT_FILE_MS = 7 * 24 * 60 * 60 * 1e3;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function treeEntries(root, commit) {
  const { stdout } = await execGitAsync(["ls-tree", "-r", "-z", "-l", "--full-tree", "--end-of-options", commit], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
  return stdout.split("\0").filter(Boolean).map((line) => {
    const tab = line.indexOf("	");
    const [mode, type, object, size] = line.slice(0, tab).split(/\s+/);
    return { mode, type, object, size: Number(size), path: line.slice(tab + 1) };
  });
}
async function forEachBlobBatch(root, entries, each) {
  const objects = [...new Map(entries.map((entry) => [entry.object, entry.size])).entries()];
  for (let first = 0; first < objects.length; ) {
    let last = first;
    let bytes = 0;
    while (last < objects.length && (last === first || bytes + objects[last][1] <= BATCH_BYTES_MAX)) bytes += objects[last++][1];
    const batch = objects.slice(first, last);
    const { stdout } = await execGitAsync(["cat-file", "--batch"], { cwd: root, encoding: "buffer", input: batch.map(([object]) => `${object}
`).join(""), maxBuffer: bytes + batch.length * 128 + 1024 });
    const found = /* @__PURE__ */ new Map();
    for (let at = 0; at < stdout.length; ) {
      const end = stdout.indexOf(10, at);
      if (end === -1) break;
      const header = /^([0-9a-f]{40,64}) (\S+) (\d+)$/.exec(stdout.subarray(at, end).toString("latin1"));
      if (!header) {
        at = end + 1;
        continue;
      }
      const size = Number(header[3]);
      if (header[2] === "blob") found.set(header[1], stdout.subarray(end + 1, end + 1 + size));
      at = end + 1 + size + 1;
    }
    await each(found);
    first = last;
  }
}
async function blobBytes(root, entries) {
  const found = /* @__PURE__ */ new Map();
  await forEachBlobBatch(root, entries, (blobs) => {
    for (const [object, bytes] of blobs) found.set(object, bytes);
  });
  return found;
}
const regular = (entry) => entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755");
const isBinary = (bytes) => bytes.subarray(0, Math.min(bytes.length, 8192)).includes(0);
function decodeUtf8(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
const lineCount = (content) => content.length === 0 ? 1 : (content.match(/[^\n]*\n|[^\n]+$/g) || [""]).length;
let pruned = false;
async function keep(directory, bytes, hash) {
  const target = path.join(directory, hash);
  const now = /* @__PURE__ */ new Date();
  try {
    const info = await lstat(target);
    if (info.isFile() && info.size === bytes.length) {
      await utimes(target, now, now).catch(() => {
      });
      return target;
    }
    await rm(target, { force: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temporary = `${target}.${randomUUID()}.tmp`;
  await writeFile(temporary, bytes, { mode: 256, flag: "wx" });
  await rename(temporary, target);
  return target;
}
async function prune(directory) {
  if (pruned) return;
  pruned = true;
  const cutoff = Date.now() - KEPT_FILE_MS;
  for (const name of await readdir(directory).catch(() => [])) {
    const file = path.join(directory, name);
    const info = await lstat(file).catch(() => null);
    if (info?.isFile() && info.mtimeMs < cutoff) await rm(file, { force: true }).catch(() => {
    });
  }
}
async function commitSources(root, commit, groups, directory, entries) {
  const tree = entries ?? await treeEntries(root, commit);
  const kept = await privateDirectory(directory);
  await prune(kept);
  const wanted = tree.filter((entry) => regular(entry) && entry.size <= FILE_BYTES_MAX && [...groups.values()].some((accepts) => accepts(entry.path)));
  const files = /* @__PURE__ */ new Map();
  await forEachBlobBatch(root, wanted, async (blobs) => {
    for (const entry of wanted) {
      const bytes = blobs.get(entry.object);
      if (bytes === void 0 || files.has(entry.path)) continue;
      const content = isBinary(bytes) ? null : decodeUtf8(bytes);
      if (content === null) continue;
      const hash = sha256(bytes);
      files.set(entry.path, { file: entry.path, absolutePath: await keep(kept, bytes, hash), content, hash, bytes: bytes.length, kind: "source", lineCount: lineCount(content) });
    }
  });
  const ordered = [...files.values()].sort((left, right) => left.file < right.file ? -1 : left.file > right.file ? 1 : 0);
  const sources = /* @__PURE__ */ new Map();
  for (const [key, accepts] of groups) sources.set(key, commitSource(root, commit, ordered.filter((file) => accepts(file.file))));
  return sources;
}
function commitSource(root, commit, files) {
  const snapshot = { root, commit, sourceFingerprint: contentFingerprint(files), files, filesByPath: new Map(files.map((file) => [file.file, file])), complete: true };
  Object.assign(snapshot, { enumerator: "commit", diagnostics: [], totalBytes: files.reduce((sum, file) => sum + file.bytes, 0) });
  const unsupported = async () => {
    throw Object.assign(new Error("A commit's source answers only its snapshot and ranges."), { code: "validation_failed" });
  };
  const read = async ({ file, range }) => {
    const source = snapshot.filesByPath.get(file);
    if (!source) throw Object.assign(new Error(`The commit ${commit} holds no source file ${file}.`), { code: "invalid_path" });
    const lines = source.content.match(/[^\n]*\n|[^\n]+$/g) || [""];
    if (!Number.isInteger(range.startLine) || !Number.isInteger(range.endLine) || range.startLine < 1 || range.endLine < range.startLine || range.endLine > lines.length) {
      throw Object.assign(new Error("The source range is invalid."), { code: "validation_failed" });
    }
    const content = lines.slice(range.startLine - 1, range.endLine).join("");
    return { content, rendered: content, range, rangeComplete: true };
  };
  return {
    snapshot: async () => snapshot,
    describe: async () => ({ name: "commit", commit, sourceFingerprint: snapshot.sourceFingerprint, snapshotIdentity: { scheme: "prism-commit-sha256-v1", commit, fingerprint: snapshot.sourceFingerprint }, capabilities: {} }),
    search: unsupported,
    neighbors: unsupported,
    read,
    validateSourceRange: async (input) => {
      await read(input);
      return input;
    },
    verifySnapshot: async () => void 0
  };
}
export {
  blobBytes,
  commitSources,
  forEachBlobBatch,
  treeEntries
};
