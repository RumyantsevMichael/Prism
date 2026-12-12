// Generated from src/server/installed-releases.mts by scripts/native-build/compile.mjs.
import { existsSync as exists, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { compareReleases } from "./review/plugin-releases.mjs";
import { checkSuccessor, folderProblem } from "./review/successor.mjs";
const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ENTRIES = [["dist", "server", "review-app.mjs"], ["dist", "server", "mcp.mjs"]];
const samePath = (left, right) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
function harnessOf(root) {
  const resolved = path.resolve(root);
  const pluginFolder = path.dirname(resolved);
  const marketplaceFolder = path.dirname(pluginFolder);
  const cache = path.dirname(marketplaceFolder);
  const plugins = path.dirname(cache);
  if (path.basename(cache) === "cache" && path.basename(plugins) === "plugins") {
    const home = path.dirname(plugins);
    if (!samePath(home, plugins)) {
      return { home, pluginFolder, marketplace: path.basename(marketplaceFolder), plugin: path.basename(pluginFolder), layout: "cache" };
    }
  }
  if (path.basename(pluginFolder) === "plugins" && !samePath(path.dirname(pluginFolder), pluginFolder) && exists(path.join(resolved, ".antigravity-plugin", "plugin.json"))) {
    return { home: path.dirname(pluginFolder), pluginFolder, marketplace: null, plugin: path.basename(resolved), layout: "antigravity" };
  }
  return null;
}
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}
function claudeCandidates(record, key, projectDir) {
  const entries = record?.plugins?.[key];
  if (!Array.isArray(entries)) return [];
  const objects = entries.filter((entry) => entry && typeof entry === "object");
  const project = projectDir === null ? null : path.resolve(projectDir);
  const chosen = (project === null ? void 0 : objects.find((entry) => typeof entry.projectPath === "string" && samePath(path.resolve(entry.projectPath), project))) ?? objects.find((entry) => entry.scope === "user");
  if (!chosen || typeof chosen.installPath !== "string" || !path.isAbsolute(chosen.installPath) || typeof chosen.version !== "string") return [];
  return [{ folder: path.resolve(chosen.installPath), release: chosen.version }];
}
function codexCandidates(pluginFolder, answering) {
  try {
    return readdirSync(pluginFolder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => ({ folder: path.join(pluginFolder, entry.name), release: entry.name })).filter((candidate) => !samePath(candidate.folder, path.resolve(answering)));
  } catch {
    return [];
  }
}
function newerInstalledRelease({ root, answering, projectDir, skip = /* @__PURE__ */ new Set() }) {
  const harness = harnessOf(root);
  if (!harness) return null;
  let candidates;
  if (harness.layout === "antigravity") {
    const resolved = path.resolve(root);
    const release = readJson(path.join(resolved, ".antigravity-plugin", "plugin.json"))?.version;
    candidates = typeof release === "string" ? [{ folder: resolved, release }] : [];
  } else {
    const record = path.join(harness.home, "plugins", "installed_plugins.json");
    if (exists(record)) candidates = claudeCandidates(readJson(record), `${harness.plugin}@${harness.marketplace}`, projectDir);
    else if (exists(path.join(harness.home, "config.toml"))) candidates = codexCandidates(harness.pluginFolder, answering.folder);
    else return null;
  }
  let newest = null;
  for (const candidate of candidates) {
    if (!RELEASE.test(candidate.release) || compareReleases(candidate.release, answering.release) !== 1) continue;
    if (skip.has(releaseKey(candidate))) continue;
    const manifestVersion = harness.layout === "antigravity" ? readJson(path.join(candidate.folder, ".antigravity-plugin", "plugin.json"))?.version : readJson(path.join(candidate.folder, ".claude-plugin", "plugin.json"))?.version ?? readJson(path.join(candidate.folder, ".antigravity-plugin", "plugin.json"))?.version;
    if (manifestVersion !== candidate.release) continue;
    if (!newest || compareReleases(candidate.release, newest.release) === 1) newest = candidate;
  }
  if (!newest) return null;
  return { ...newest, finding: releaseProblem(root, newest.folder) };
}
function releaseProblem(root, folder) {
  const checked = checkSuccessor(folder, ENTRIES, { whole: true });
  if (checked.finding !== void 0) return checked.finding;
  const harness = harnessOf(root);
  const cache = harness ? path.join(harness.home, "plugins", "cache") : null;
  const resolved = path.resolve(folder);
  const relative = cache === null ? null : path.relative(cache, resolved);
  const inside = relative !== null && relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  const ancestors = [];
  if (inside) {
    for (let current = path.dirname(resolved); ; current = path.dirname(current)) {
      ancestors.push(current);
      if (samePath(current, cache) || path.dirname(current) === current) break;
    }
  } else {
    ancestors.push(path.dirname(resolved));
  }
  for (const ancestor of ancestors) {
    const problem = folderProblem(ancestor);
    if (problem) return problem;
  }
  return null;
}
const releaseKey = ({ folder, release }) => `${folder}\0${release}`;
export {
  harnessOf,
  newerInstalledRelease,
  releaseKey,
  releaseProblem
};
