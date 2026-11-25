import { lstatSync, readFileSync, realpathSync, type Stats } from "node:fs";
import path from "node:path";
import { parseStoreJson } from "../workflow/store-json.mjs";

// A server stopped by `prism restart-server` names the plugin folder whose server starts next, its successor, so a relay or command of
// the stopping release that must start a server in the gap starts the successor's code rather than its own. That folder is code a
// later process runs, so it is used only while every part of it on the way to the server's entry point is a real folder or file of
// this user's that nobody else can write, reached through no link, and only for a short time after the handoff.

/** How long after a handoff a start uses the successor that the discovery file names. */
export const SUCCESSOR_MS = 10 * 1000;
export const SUCCESSOR_INVALID = "The successor must be the absolute folder of a Prism plugin.";
const ENTRY = ["dist", "server", "review-app.mjs"];

// Windows protects the user's folders with ACLs; elsewhere the owner and mode keep other users out, and `mask` names the mode bits that must be clear.
function trusted(info: Stats, kind: "directory" | "file", mask = 0o022) {
  if (info.isSymbolicLink() || (kind === "directory" ? !info.isDirectory() : !info.isFile())) return false;
  if (process.platform === "win32") return true;
  return info.uid === process.getuid!() && (info.mode & mask) === 0;
}

const samePath = (left: string, right: string) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;

/** The successor's server entry point, or null when `folder` is not the absolute, link-free folder of a Prism plugin that only this user can change. */
export function successorEntry(folder: unknown): string | null {
  if (typeof folder !== "string" || !path.isAbsolute(folder)) return null;
  try {
    const root = path.resolve(folder);
    if (!samePath(realpathSync.native(root), root)) return null;
    let current = root;
    if (!trusted(lstatSync(current), "directory")) return null;
    for (const [index, part] of ENTRY.entries()) {
      current = path.join(current, part);
      if (!trusted(lstatSync(current), index === ENTRY.length - 1 ? "file" : "directory")) return null;
    }
    return current;
  } catch {
    return null;
  }
}

/** The entry point of the successor that a recent handoff in the state folder's discovery file names, or null. */
export function handedOffEntry(directory: string, now = Date.now()): string | null {
  try {
    // The discovery file is trusted as a session trusts it: a private file in the private state folder.
    if (!trusted(lstatSync(directory), "directory", 0o077)) return null;
    const file = path.join(directory, "review-app.json");
    if (!trusted(lstatSync(file), "file", 0o077)) return null;
    const value = parseStoreJson(readFileSync(file, "utf8"));
    if (value?.handoff !== true || typeof value.successor !== "string") return null;
    const at = Date.parse(value.handedOffAt);
    if (!Number.isFinite(at) || now < at || now - at > SUCCESSOR_MS) return null;
    return successorEntry(value.successor);
  } catch {
    return null;
  }
}
