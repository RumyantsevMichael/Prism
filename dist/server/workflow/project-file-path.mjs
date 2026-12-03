// Generated from src/server/workflow/project-file-path.mts by scripts/native-build/compile.mjs.
import { mkdir, realpath, lstat } from "node:fs/promises";
import path from "node:path";
import { normalizeRepositorySourcePath } from "../repository-intelligence/repository-source-path.mjs";
class ProjectFilePathError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ProjectFilePathError";
    this.code = code;
  }
}
const failure = (message) => new ProjectFilePathError("invalid_path", message);
const SLICE_FILES = /* @__PURE__ */ new Set(["review.json", "review.md"]);
function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
async function resolveProjectFile(projectRoot, file, createParent, fileName) {
  if (!path.isAbsolute(projectRoot)) throw failure("The project root must be absolute.");
  const root = await realpath(projectRoot);
  let relative;
  try {
    relative = normalizeRepositorySourcePath(file);
  } catch {
    throw failure("Use a safe project-relative path.");
  }
  if (path.posix.basename(relative) !== fileName || SLICE_FILES.has(fileName) && !relative.includes("/")) throw failure(`The path must name a slice ${fileName} file.`);
  const target = path.resolve(root, relative);
  let ancestor = path.dirname(target);
  while (true) {
    try {
      if (!isInside(root, await realpath(ancestor))) throw failure("The artifact parent resolves outside the project root.");
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      ancestor = path.dirname(ancestor);
    }
  }
  if (createParent) await mkdir(path.dirname(target), { recursive: true });
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw failure(`${relative} must be a regular file.`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { root, target, relative };
}
export {
  ProjectFilePathError,
  resolveProjectFile
};
