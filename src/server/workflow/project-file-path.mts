import { mkdir, realpath, lstat } from "node:fs/promises";
import path from "node:path";
import { normalizeRepositorySourcePath } from "../repository-intelligence/repository-source-path.mjs";

export class ProjectFilePathError extends Error {
  declare code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ProjectFilePathError";
    this.code = code;
  }
}
const failure = (message: string) => new ProjectFilePathError("invalid_path", message);
// Files that belong to a slice, such as its review projection, sit in its folder, so a bare name is refused for them.
const SLICE_FILES = new Set(["review.json", "review.md"]);

function isInside(root: string, target: string) {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Resolve a project-relative path to a regular file named fileName inside the project, following no link out of it:
 * { root, target, relative }, where root is the real project root and target the absolute path, which may not exist yet.
 * With createParent, the missing parent folders are made.
 */
export async function resolveProjectFile(projectRoot: string, file: string, createParent: boolean, fileName: string) {
  if (!path.isAbsolute(projectRoot)) throw failure("The project root must be absolute.");
  const root = await realpath(projectRoot);
  let relative: string;
  try { relative = normalizeRepositorySourcePath(file); }
  catch { throw failure("Use a safe project-relative path."); }
  if (path.posix.basename(relative) !== fileName || (SLICE_FILES.has(fileName) && !relative.includes("/"))) throw failure(`The path must name a slice ${fileName} file.`);
  const target = path.resolve(root, relative);
  let ancestor = path.dirname(target);
  while (true) {
    try {
      if (!isInside(root, await realpath(ancestor))) throw failure("The artifact parent resolves outside the project root.");
      break;
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
      ancestor = path.dirname(ancestor);
    }
  }
  if (createParent) await mkdir(path.dirname(target), { recursive: true });
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw failure(`${relative} must be a regular file.`);
  } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  return { root, target, relative };
}
