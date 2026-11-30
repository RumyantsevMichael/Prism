import { existsSync as exists, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { compareReleases } from "./review/plugin-releases.mjs";
import { checkSuccessor } from "./review/successor.mjs";

// The newer Prism release that a harness installed while a session runs. The harness is found from the real path of the plugin folder
// that answers, never from the environment: a folder <H>/plugins/cache/<marketplace>/<plugin>/<folder> belongs to the harness whose
// folder is H, and that harness's own record names the candidates. Claude Code keeps an install record that names one folder per scope,
// and Codex keeps only its release folders, so a folder that cannot be read or parsed gives no candidate and nothing is said of it.

const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// A newer release runs the server entry of a session apart, and its folder is also one a personal server could hand off to.
const ENTRIES = [["dist", "server", "review-app.mjs"], ["dist", "server", "mcp.mjs"]];

type Candidate = { folder: string; release: string };

/** A newer installed release that may run, one whose folder fails the successor check, or null when there is none. */
export type NewerRelease = { release: string; folder: string; finding: null } | { release: string; folder: string; finding: string };

const samePath = (left: string, right: string) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;

/** The harness that installed the plugin at the real path `root`, by its place in a harness's plugin cache, or null. */
export function harnessOf(root: string) {
  const pluginFolder = path.dirname(path.resolve(root));
  const marketplaceFolder = path.dirname(pluginFolder);
  const cache = path.dirname(marketplaceFolder);
  const plugins = path.dirname(cache);
  if (path.basename(cache) !== "cache" || path.basename(plugins) !== "plugins") return null;
  const home = path.dirname(plugins);
  if (samePath(home, plugins)) return null;
  return { home, pluginFolder, marketplace: path.basename(marketplaceFolder), plugin: path.basename(pluginFolder) };
}

function readJson(file: string): any {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

// Claude Code's record names an entry per scope: the entry of the session's project when one names it, and otherwise the user's.
function claudeCandidates(record: any, key: string, projectDir: string): Candidate[] {
  const entries = record?.plugins?.[key];
  if (!Array.isArray(entries)) return [];
  const usable = entries.filter((entry: any) => entry && typeof entry === "object" && typeof entry.installPath === "string" && path.isAbsolute(entry.installPath) && typeof entry.version === "string");
  const project = path.resolve(projectDir);
  const chosen = usable.find((entry: any) => typeof entry.projectPath === "string" && samePath(path.resolve(entry.projectPath), project))
    ?? usable.find((entry: any) => entry.scope === "user");
  return chosen ? [{ folder: path.resolve(chosen.installPath), release: chosen.version }] : [];
}

// Codex keeps one folder per installed release, named by its release, and no record of which one is installed.
function codexCandidates(pluginFolder: string, answering: string): Candidate[] {
  try {
    return readdirSync(pluginFolder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ folder: path.join(pluginFolder, entry.name), release: entry.name }))
      .filter((candidate) => !samePath(candidate.folder, path.resolve(answering)));
  } catch {
    return [];
  }
}

/**
 * The newest release that the harness of the plugin at the real path `root` installed and that is newer than `answering`, the release
 * whose folder answers the session now; `skip` holds `<folder>\0<release>` keys that are never taken again.
 */
export function newerInstalledRelease({ root, answering, projectDir, skip = new Set() }: { root: string; answering: Candidate; projectDir: string; skip?: Set<string> }): NewerRelease | null {
  const harness = harnessOf(root);
  if (!harness) return null;
  const record = path.join(harness.home, "plugins", "installed_plugins.json");
  let candidates: Candidate[];
  if (exists(record)) candidates = claudeCandidates(readJson(record), `${harness.plugin}@${harness.marketplace}`, projectDir);
  else if (exists(path.join(harness.home, "config.toml"))) candidates = codexCandidates(harness.pluginFolder, answering.folder);
  else return null;
  let newest: Candidate | null = null;
  for (const candidate of candidates) {
    if (!RELEASE.test(candidate.release) || compareReleases(candidate.release, answering.release) !== 1) continue;
    if (skip.has(releaseKey(candidate))) continue;
    if (readJson(path.join(candidate.folder, ".claude-plugin", "plugin.json"))?.version !== candidate.release) continue;
    if (!newest || compareReleases(candidate.release, newest.release) === 1) newest = candidate;
  }
  if (!newest) return null;
  const checked = checkSuccessor(newest.folder, ENTRIES);
  return { ...newest, finding: checked.finding ?? null } as NewerRelease;
}

/** The key under which a release in a folder is skipped once it failed to start. */
export const releaseKey = ({ folder, release }: Candidate) => `${folder}\0${release}`;
