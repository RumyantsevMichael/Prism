// Generated from src/server/review/successor.mts by scripts/native-build/compile.mjs.
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { parseStoreJson } from "../workflow/store-json.mjs";
const SUCCESSOR_MS = 10 * 1e3;
const SUCCESSOR_INVALID = "The successor must be the absolute folder of a Prism plugin.";
const ENTRY = ["dist", "server", "review-app.mjs"];
const DIST_FOLDER_LIMIT = 5e3;
const DIST_ENTRY_LIMIT = 2e4;
let privateGroup = null;
function ownPrivateGroup() {
  if (privateGroup !== null) return privateGroup;
  privateGroup = false;
  try {
    const gid = process.getgid();
    const name = userInfo().username;
    const othersPrimary = readFileSync("/etc/passwd", "utf8").split("\n").some((line) => {
      const fields = line.split(":");
      return fields.length >= 4 && fields[0] !== name && Number(fields[3]) === gid;
    });
    const group = readFileSync("/etc/group", "utf8").split("\n").map((line) => line.split(":")).find((fields) => fields.length >= 4 && Number(fields[2]) === gid);
    const othersMember = !group || group[3].split(",").map((member) => member.trim()).some((member) => member && member !== name);
    privateGroup = !othersPrimary && !othersMember;
  } catch {
    privateGroup = false;
  }
  return privateGroup;
}
function untrusted(file, info, kind, { privateMode = false } = {}) {
  if (info.isSymbolicLink()) return `${file} is a link`;
  if (kind === "directory" ? !info.isDirectory() : !info.isFile()) return `${file} is not a ${kind === "directory" ? "folder" : "file"}`;
  if (process.platform === "win32") return null;
  if (info.uid !== process.getuid()) return `${file} belongs to another user`;
  if (privateMode) return (info.mode & 63) === 0 ? null : `${file} is not private to this user`;
  if (info.mode & 2) return `other users can write to ${file}`;
  if (info.mode & 16 && !(info.gid === process.getgid() && ownPrivateGroup())) return `the group of ${file}, which other users share, can write to it`;
  return null;
}
const samePath = (left, right) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
function check(file, kind) {
  let info;
  try {
    info = lstatSync(file);
  } catch {
    return `${file} does not exist`;
  }
  return untrusted(file, info, kind);
}
function distProblem(dist) {
  const queue = [dist];
  let seen = 0;
  for (let index = 0; index < queue.length; index += 1) {
    if (index >= DIST_FOLDER_LIMIT) return `${dist} holds more than ${DIST_FOLDER_LIMIT} folders`;
    const folder = queue[index];
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return `${folder} cannot be read`;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) return `${path.join(folder, entry.name)} is a link`;
      const child = path.join(folder, entry.name);
      if (++seen > DIST_ENTRY_LIMIT) return `${dist} holds more than ${DIST_ENTRY_LIMIT} entries`;
      const problem = check(child, entry.isDirectory() ? "directory" : "file");
      if (problem) return problem;
      if (entry.isDirectory()) queue.push(child);
    }
  }
  return null;
}
const failed = (finding) => ({ reason: `${finding[0].toUpperCase()}${finding.slice(1)}.`, finding });
function checkSuccessor(folder, entries = [ENTRY], { whole = false } = {}) {
  if (typeof folder !== "string") return failed("the successor is not a string");
  if (!path.isAbsolute(folder)) return failed(`${folder} is a relative path`);
  const root = path.resolve(folder);
  let real;
  try {
    real = realpathSync.native(root);
  } catch {
    return failed(`${root} does not exist`);
  }
  if (!samePath(real, root)) return failed(`${root} is reached through a link, to ${real}`);
  let problem = check(root, "directory");
  const files = [];
  for (const entry of entries) {
    let current = root;
    for (const [index, part] of entry.entries()) {
      if (problem) break;
      current = path.join(current, part);
      problem = check(current, index === entry.length - 1 ? "file" : "directory");
    }
    files.push(current);
  }
  problem ??= distProblem(whole ? root : path.join(root, "dist"));
  return problem ? failed(problem) : { entry: files[0] };
}
const folderProblem = (folder) => check(folder, "directory");
function successorEntry(folder) {
  return checkSuccessor(folder).entry ?? null;
}
const successorRefusal = (reason) => `${SUCCESSOR_INVALID} ${reason}`;
function handedOffEntry(directory, now = Date.now()) {
  try {
    if (untrusted(directory, lstatSync(directory), "directory", { privateMode: true })) return null;
    const file = path.join(directory, "review-app.json");
    if (untrusted(file, lstatSync(file), "file", { privateMode: true })) return null;
    const value = parseStoreJson(readFileSync(file, "utf8"));
    if (value?.handoff !== true || typeof value.successor !== "string") return null;
    const at = Date.parse(value.handedOffAt);
    if (!Number.isFinite(at) || now < at || now - at > SUCCESSOR_MS) return null;
    return successorEntry(value.successor);
  } catch {
    return null;
  }
}
export {
  SUCCESSOR_INVALID,
  SUCCESSOR_MS,
  checkSuccessor,
  folderProblem,
  handedOffEntry,
  successorEntry,
  successorRefusal
};
