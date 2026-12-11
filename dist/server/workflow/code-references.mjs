// Generated from src/server/workflow/code-references.mts by scripts/native-build/compile.mjs.
import path from "node:path";
const JAVASCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const PYTHON_PROJECTS = /* @__PURE__ */ new Set(["pyproject.toml", "setup.py", "setup.cfg"]);
function importLanguage(file) {
  if (JAVASCRIPT.test(file)) return "javascript";
  if (file.endsWith(".go")) return "go";
  if (file.endsWith(".rs")) return "rust";
  if (file.endsWith(".py")) return "python";
  return null;
}
function pythonRoots(files) {
  const projects = [...new Set([...files].filter((file) => PYTHON_PROJECTS.has(path.posix.basename(file))).map((file) => folderOf(file)))].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  return [.../* @__PURE__ */ new Set(["", ...projects.flatMap((folder) => [folder, joined(folder, "src")])])];
}
const folderOf = (file) => path.posix.dirname(file) === "." ? "" : path.posix.dirname(file);
const joined = (folder, rest) => folder === "" ? rest : rest === "" ? folder : `${folder}/${rest}`;
function within(folder, relative) {
  const value = path.posix.normalize(joined(folder, relative)).replace(/\/+$/, "");
  return value === "." || value === "" || value === ".." || value.startsWith("../") || value.startsWith("/") ? null : value;
}
function resolveImport(file, specifier, repository) {
  if (typeof specifier !== "string" || specifier === "") return null;
  const folder = folderOf(file);
  switch (importLanguage(file)) {
    case "javascript": {
      if (specifier.startsWith("./") || specifier.startsWith("../")) return within(folder, specifier);
      const found = repository.packages.filter((item) => specifier === item.name || specifier.startsWith(`${item.name}/`)).sort((left, right) => right.name.length - left.name.length)[0];
      return found ? found.file : null;
    }
    case "go": {
      const found = repository.modules.filter((item) => specifier === item.module || specifier.startsWith(`${item.module}/`)).sort((left, right) => right.module.length - left.module.length)[0];
      if (!found) return null;
      const rest = specifier.slice(found.module.length).replace(/^\//, "");
      return rest === "" ? found.file : within(found.folder, rest);
    }
    case "rust": {
      const first = specifier.split("::")[0].trim();
      const found = repository.crates.find((item) => item.name.replaceAll("-", "_") === first);
      return found ? found.file : null;
    }
    case "python": {
      const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
      const rest = specifier.slice(dots).split(".").filter(Boolean);
      if (dots) {
        let base = folder;
        for (let climb = 1; climb < dots; climb += 1) {
          if (base === "") {
            base = null;
            break;
          }
          base = folderOf(base);
        }
        return base === null ? null : within(base, rest.join("/"));
      }
      for (let length = rest.length; length > 0; length -= 1) {
        const relative = rest.slice(0, length).join("/");
        for (const root of repository.pythonRoots) {
          const candidate = joined(root, relative);
          if (repository.files.has(`${candidate}.py`)) return `${candidate}.py`;
          if (repository.files.has(`${candidate}/__init__.py`)) return `${candidate}/__init__.py`;
        }
      }
      return null;
    }
    default:
      return null;
  }
}
export {
  importLanguage,
  pythonRoots,
  resolveImport
};
