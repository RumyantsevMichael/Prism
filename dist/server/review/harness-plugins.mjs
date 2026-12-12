// Generated from src/server/review/harness-plugins.mts by scripts/native-build/compile.mjs.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CREDENTIAL_VARIABLE, GIT_SETTING, storeGitSettings } from "../machine-environment.mjs";
import { execGitAsync } from "../git.mjs";
import { PLUGIN_ROOT, pluginVersion } from "../plugin-root.mjs";
import { commandLine } from "../session/launch-confirmation.mjs";
import { resolveDefinition, strippedEnvironment } from "../session/launch-hosts.mjs";
import { renameWhenFree, writeAtomically } from "../workflow/artifact-store.mjs";
import { killGroup } from "../workflow/verification.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";
import { checkSuccessor } from "./successor.mjs";
const RELEASE_FORM = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const LIST_MS = 15 * 1e3;
const STEP_MS = 5 * 60 * 1e3;
const OUTPUT_MAX = 4 * 1024 * 1024;
const DETAIL_MAX = 500;
const REPOSITORY = "RumyantsevMichael/Prism";
const PLUGIN_ID = "prism@prism";
const CATALOG_FOLDER = "harness-catalog";
const catalogRef = (release) => `prism--v${release}`;
const PACKAGE_ROOT_ENTRIES = [
  ".claude-plugin",
  ".codex-plugin",
  ".antigravity-plugin",
  ".agents",
  ".claude-mcp.json",
  ".codex-mcp.json",
  "mcp_config.json",
  "hooks.json",
  "skills",
  "hooks",
  "vendor",
  "assets",
  "README.md",
  "LICENSE",
  "NOTICE",
  "THIRD_PARTY_NOTICES.md",
  "CHANGELOG.md"
];
const DIST_PACKAGE_ENTRIES = ["server", "hooks", "native-runtime"];
let stageSequence = 0;
function json(text) {
  try {
    return parseStoreJson(text);
  } catch {
    return void 0;
  }
}
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const HARNESSES = Object.freeze([
  {
    id: "claude-code",
    name: "Claude Code",
    program: "claude",
    folderVariable: "CLAUDE_CONFIG_DIR",
    defaultFolder: ".claude",
    catalogFile: [".claude-plugin", "marketplace.json"],
    catalog: (release) => ({
      name: "prism",
      owner: { name: "Prism" },
      plugins: [{ name: "prism", description: `The Prism plugin of release ${release}, which Prism keeps at its own release.`, source: { source: "github", repo: REPOSITORY, ref: catalogRef(release) } }]
    }),
    lists: [["plugin", "list", "--json"]],
    read: ([list]) => {
      const entries = json(list);
      if (!Array.isArray(entries)) return null;
      const entry = entries.find((item) => isObject(item) && item.id === PLUGIN_ID && item.scope === "user");
      if (entry === void 0) return { plugin: null, marketplaces: [] };
      if (typeof entry.version !== "string") return null;
      return { plugin: { release: entry.version, enabled: entry.enabled !== false }, marketplaces: [] };
    },
    // Claude Code re-points an existing prism marketplace to the catalog and keeps the plugin and its data, so it is never removed.
    steps: (catalog, { plugin }) => [
      ["plugin", "marketplace", "add", catalog, "--json"],
      ["plugin", "marketplace", "update", "prism", "--json"],
      plugin ? ["plugin", "update", PLUGIN_ID, "--scope", "user", "--json"] : ["plugin", "install", PLUGIN_ID, "--scope", "user", "--json"]
    ],
    aligned: (release) => `Claude Code now has the Prism plugin of release ${release}; start a new Claude Code session to use it.`
  },
  {
    id: "codex",
    name: "Codex",
    program: "codex",
    folderVariable: "CODEX_HOME",
    defaultFolder: ".codex",
    catalogFile: [".agents", "plugins", "marketplace.json"],
    catalog: (release) => ({
      name: "prism",
      interface: { displayName: "Prism" },
      plugins: [{ name: "prism", source: { source: "url", url: `https://github.com/${REPOSITORY}.git`, ref: catalogRef(release) }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Engineering" }]
    }),
    // Without a marketplace name, Codex also lists its remote marketplaces, which can take over a minute, so the list names prism.
    lists: [["plugin", "list", "--json", "--marketplace", "prism"], ["plugin", "marketplace", "list", "--json"]],
    read: ([list, markets]) => {
      const plugins = json(list);
      const listed = json(markets);
      if (!isObject(plugins) || !Array.isArray(plugins.installed) || !isObject(listed) || !Array.isArray(listed.marketplaces)) return null;
      const marketplaces = listed.marketplaces.filter((item) => isObject(item) && typeof item.name === "string" && typeof item.root === "string").map(({ name, root }) => ({ name, root }));
      const entry = plugins.installed.find((item) => isObject(item) && item.pluginId === PLUGIN_ID && item.installed !== false);
      if (entry === void 0) return { plugin: null, marketplaces };
      if (typeof entry.version !== "string") return null;
      return { plugin: { release: entry.version, enabled: entry.enabled !== false }, marketplaces };
    },
    // Codex refuses to add a marketplace of another source under the same name, and its removal keeps the plugin enabled in config.toml.
    steps: (catalog, { marketplaces }) => [
      ...marketplaces.some((market) => market.name === "prism" && !samePath(market.root, catalog)) ? [["plugin", "marketplace", "remove", "prism"]] : [],
      ["plugin", "marketplace", "add", catalog, "--json"],
      ["plugin", "add", PLUGIN_ID, "--json"]
    ],
    aligned: (release) => `Codex now has the Prism plugin of release ${release}; trust Prism's hooks through /hooks and start a new Codex session to use it.`
  },
  {
    id: "antigravity",
    name: "Antigravity",
    program: "agy",
    folderVariable: "ANTIGRAVITY_CONFIG_DIR",
    defaultFolder: ".gemini/config",
    catalogFile: null,
    catalog: null,
    requireEnabled: true,
    lists: [["plugin", "list", "--json"]],
    read: ([list]) => {
      const entries = json(list);
      if (!Array.isArray(entries)) return null;
      const entry = entries.find((item) => isObject(item) && item.name === "prism");
      if (entry === void 0) return { plugin: null, marketplaces: [] };
      if (typeof entry.version !== "string") return null;
      return { plugin: { release: entry.version, enabled: entry.enabled !== false }, marketplaces: [] };
    },
    steps: (catalog, { plugin }) => [
      ["plugin", "install", path.join(catalog, "prism")],
      ...plugin?.enabled === false ? [["plugin", "enable", "prism"]] : []
    ],
    aligned: (release) => `Antigravity now has the Prism plugin of release ${release}; start a new Antigravity session to use it.`
  }
]);
function samePath(a, b) {
  const left = path.resolve(a), right = path.resolve(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
const harnessOf = (id) => HARNESSES.find((harness) => harness.id === id) ?? null;
const publishedRelease = (release) => typeof release === "string" && RELEASE_FORM.test(release);
function harnessEnvironment(env = process.env) {
  const result = strippedEnvironment(env);
  for (const name of Object.keys(result)) if (CREDENTIAL_VARIABLE.test(name)) delete result[name];
  return result;
}
function harnessFolder(harness, env = process.env) {
  const named = env[harness.folderVariable];
  return typeof named === "string" && named ? path.resolve(named) : path.join(os.homedir(), harness.defaultFolder);
}
const catalogFolder = (directory, id) => path.join(directory, CATALOG_FOLDER, id);
const OUTPUT_WAIT_MS = 1e3;
function run(command, args, { env, cwd, timeoutMs, platform = process.platform, kill = killGroup }) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child;
    try {
      child = spawn(command, args, { cwd, env, shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: platform !== "win32" });
    } catch (error) {
      resolve({ code: null, stdout, stderr, timedOut, error: String(error?.message ?? error) });
      return;
    }
    let ended = false;
    let exitCode = null;
    let outputTimer = null;
    const end = (code, error = null) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (outputTimer) clearTimeout(outputTimer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ code, stdout, stderr, timedOut, error });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill(child, "SIGKILL");
      end(null);
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (stdout.length < OUTPUT_MAX) stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (stderr.length < OUTPUT_MAX) stderr += chunk;
    });
    child.on("error", (error) => end(null, error.message));
    child.on("exit", (code) => {
      clearTimeout(timer);
      exitCode = code;
      outputTimer = setTimeout(() => {
        if (platform !== "win32") kill(child, "SIGKILL");
        end(exitCode);
      }, OUTPUT_WAIT_MS);
    });
    child.on("close", (code) => end(code ?? exitCode));
  });
}
function lastLine(text) {
  const line = text.split(/\r?\n/).map((item) => item.trim()).filter(Boolean).at(-1) ?? "";
  return line.replace(/\.+$/, "").slice(0, DETAIL_MAX);
}
function failure(words, result, timedOutText) {
  if (result.timedOut) return timedOutText;
  if (result.code === 0 && result.error === null) return null;
  const detail = lastLine(result.stderr) || (result.error ? lastLine(result.error) : `it exited with code ${result.code}`);
  return `${commandLine(words)} failed: ${detail}`;
}
async function listHarnesses({ release, directory, env = process.env, installed = {}, listMs = LIST_MS }) {
  const runEnv = harnessEnvironment(env);
  return Promise.all(HARNESSES.map(async (harness) => {
    const folder = harnessFolder(harness, env);
    const base = { id: harness.id, name: harness.name, folder, installedByPrism: installed[harness.id]?.folder === folder };
    const resolved = await resolveDefinition({ host: harness.id, label: harness.name, executable: harness.program }, runEnv);
    if (!resolved.available || !resolved.command) return { ...base, state: "unavailable", plugin: null, reason: resolved.reason, change: null, run: null };
    const results = await Promise.all(harness.lists.map((args) => run(resolved.command, [...resolved.prefix, ...args], { env: runEnv, cwd: directory, timeoutMs: listMs })));
    let detail = null;
    for (const [index, result] of results.entries()) {
      detail ??= failure([harness.program, ...harness.lists[index]], result, "it did not answer within 15 seconds");
    }
    const read = detail === null ? harness.read(results.map((result) => result.stdout)) : null;
    if (detail === null && read === null) detail = "its plugin list is not JSON";
    if (detail !== null || read === null) return { ...base, state: "unreadable", plugin: null, reason: `Prism cannot read which Prism plugin ${harness.name} has: ${detail}.`, change: null, run: null };
    const state = read.plugin === null ? "not-installed" : read.plugin.release === release && (!harness.requireEnabled || read.plugin.enabled) ? "aligned" : "other-release";
    const runner = { command: resolved.command, prefix: resolved.prefix };
    if (state === "aligned") return { ...base, state, plugin: read.plugin, reason: null, change: null, run: runner };
    if (!publishedRelease(release)) return { ...base, state, plugin: read.plugin, reason: `This Prism runs release ${release}, which has no published plugin to install.`, change: null, run: runner };
    const commands = harness.steps(catalogFolder(directory, harness.id), read).map((args) => [harness.program, ...args]);
    return { ...base, state, plugin: read.plugin, reason: null, change: { to: release, commands }, run: runner };
  }));
}
const shownHarness = ({ run: _run, ...entry }) => entry;
async function antigravityPluginStatus(env = process.env, { listMs = LIST_MS } = {}) {
  const harness = harnessOf("antigravity");
  const runEnv = harnessEnvironment(env);
  const resolved = await resolveDefinition({ host: harness.id, label: harness.name, executable: harness.program }, runEnv);
  if (!resolved.available || !resolved.command) {
    return { state: "unavailable", plugin: null, reason: resolved.reason ?? "Antigravity was not found: no agy executable on PATH." };
  }
  const results = await Promise.all(harness.lists.map((args) => run(resolved.command, [...resolved.prefix, ...args], { env: runEnv, cwd: os.tmpdir(), timeoutMs: listMs })));
  let detail = null;
  for (const [index, result] of results.entries()) {
    detail ??= failure([harness.program, ...harness.lists[index]], result, "it did not answer within 15 seconds");
  }
  const read = detail === null ? harness.read(results.map((result) => result.stdout)) : null;
  if (detail === null && read === null) detail = "its plugin list is not JSON";
  if (detail !== null || read === null) {
    return { state: "unreadable", plugin: null, reason: `Prism cannot read which Prism plugin ${harness.name} has: ${detail}.` };
  }
  if (read.plugin === null) {
    return { state: "not-installed", plugin: null, reason: "The Prism plugin is not installed in Antigravity. Install it from Settings -> Harnesses and try again." };
  }
  if (!read.plugin.enabled) {
    return { state: "disabled", plugin: read.plugin, reason: "The Prism plugin is disabled in Antigravity. Enable it from Settings -> Harnesses or run agy plugin enable prism and try again." };
  }
  return { state: "ready", plugin: read.plugin, reason: null };
}
async function copyRegularEntry(sourcePath, targetPath, { skipNames = [] } = {}) {
  let info;
  try {
    info = await lstat(sourcePath);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink() || skipNames.includes(path.basename(sourcePath))) return;
  if (info.isDirectory()) {
    await mkdir(targetPath, { recursive: true, mode: 448 });
    const entries = await readdir(sourcePath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink() || skipNames.includes(entry.name)) continue;
      await copyRegularEntry(path.join(sourcePath, entry.name), path.join(targetPath, entry.name), { skipNames });
    }
    return;
  }
  if (info.isFile()) {
    await mkdir(path.dirname(targetPath), { recursive: true, mode: 448 });
    await copyFile(sourcePath, targetPath);
    if ((info.mode & 73) !== 0) await chmod(targetPath, 493);
  }
}
async function stageAntigravityPlugin({ folder, release, env, stepMs }) {
  await mkdir(folder, { recursive: true, mode: 448 });
  const target = path.join(folder, "prism");
  stageSequence += 1;
  const staging = path.join(folder, `.prism-stage-${process.pid}-${Date.now()}-${stageSequence}`);
  try {
    if (release === pluginVersion()) {
      const sourceRoot = realpathSync.native(path.resolve(PLUGIN_ROOT));
      const checked = checkSuccessor(sourceRoot, [["dist", "server", "review-app.mjs"], ["dist", "server", "mcp.mjs"], [".antigravity-plugin", "plugin.json"], ["mcp_config.json"], ["hooks.json"]]);
      if (checked.finding !== void 0) throw new Error(checked.reason);
      await mkdir(staging, { recursive: true, mode: 448 });
      for (const entry of PACKAGE_ROOT_ENTRIES) {
        await copyRegularEntry(path.join(sourceRoot, entry), path.join(staging, entry), { skipNames: [".git", "node_modules"] });
      }
      for (const entry of DIST_PACKAGE_ENTRIES) {
        await copyRegularEntry(path.join(sourceRoot, "dist", entry), path.join(staging, "dist", entry), { skipNames: [".git", "node_modules"] });
      }
    } else {
      const gitEnv = { ...harnessEnvironment(env), ...storeGitSettings };
      for (const [key, value] of Object.entries(env)) {
        if (GIT_SETTING.test(key) && typeof value === "string" && !CREDENTIAL_VARIABLE.test(key)) gitEnv[key] = value;
      }
      await execGitAsync(["clone", "--branch", catalogRef(release), "--depth", "1", "--single-branch", `https://github.com/${REPOSITORY}.git`, staging], { cwd: folder, env: gitEnv, timeout: stepMs });
      await rm(path.join(staging, ".git"), { recursive: true, force: true });
    }
    await rm(target, { recursive: true, force: true });
    await renameWhenFree(staging, target);
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {
    });
    throw error;
  }
}
async function alignHarnesses({ entries, release, directory, env = process.env, stepMs = STEP_MS }) {
  const runEnv = harnessEnvironment(env);
  const outcomes = [];
  for (const entry of entries) {
    const harness = harnessOf(entry.id);
    let failed = null;
    try {
      const folder = catalogFolder(directory, harness.id);
      if (harness.catalogFile && harness.catalog) {
        const file = path.join(folder, ...harness.catalogFile);
        await mkdir(path.dirname(file), { recursive: true, mode: 448 });
        await writeAtomically(file, `${JSON.stringify(harness.catalog(release), null, 2)}
`, { mode: 384 });
      } else {
        await stageAntigravityPlugin({ folder, release, env, stepMs });
      }
    } catch (error) {
      failed = `Prism could not ${harness.catalogFile ? "write its catalog" : "stage its plugin"} for ${harness.name}: ${lastLine(String(error?.stderr || error?.message || error))}`;
    }
    for (const words of entry.change?.commands ?? []) {
      if (failed !== null || !entry.run) break;
      const result = await run(entry.run.command, [...entry.run.prefix, ...words.slice(1)], { env: runEnv, cwd: directory, timeoutMs: stepMs });
      failed = failure(words, result, `${commandLine(words)} failed: it did not end within 5 minutes`);
    }
    outcomes.push({ id: harness.id, failure: failed });
  }
  return outcomes;
}
function resultOf({ id, failure: failed }, after, release) {
  const harness = harnessOf(id);
  const reported = after?.plugin?.release ?? null;
  if (failed !== null) return { id, outcome: "failed", release: reported, message: failed };
  if (reported === release) {
    if (harness.requireEnabled && after?.plugin?.enabled === false) {
      return { id, outcome: "failed", release: reported, message: `${harness.name} reports the Prism plugin of release ${reported} is still disabled after the change.` };
    }
    return { id, outcome: "aligned", release: reported, message: harness.aligned(release) };
  }
  const has = reported === null ? "the Prism plugin of no release" : `the Prism plugin of release ${reported}`;
  return { id, outcome: "failed", release: reported, message: `${harness.name} reports ${has} after the change, not release ${release}.` };
}
export {
  CATALOG_FOLDER,
  HARNESSES,
  alignHarnesses,
  antigravityPluginStatus,
  catalogFolder,
  catalogRef,
  harnessEnvironment,
  harnessFolder,
  harnessOf,
  listHarnesses,
  publishedRelease,
  resultOf,
  run,
  shownHarness
};
