// Generated from src/server/review/harness-plugins.mts by scripts/native-build/compile.mjs.
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CREDENTIAL_VARIABLE } from "../machine-environment.mjs";
import { commandLine } from "../session/launch-confirmation.mjs";
import { resolveDefinition, strippedEnvironment } from "../session/launch-hosts.mjs";
import { writeAtomically } from "../workflow/artifact-store.mjs";
import { killGroup } from "../workflow/verification.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";
const RELEASE_FORM = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const LIST_MS = 15 * 1e3;
const STEP_MS = 5 * 60 * 1e3;
const OUTPUT_MAX = 4 * 1024 * 1024;
const DETAIL_MAX = 500;
const REPOSITORY = "RumyantsevMichael/Prism";
const PLUGIN_ID = "prism@prism";
const CATALOG_FOLDER = "harness-catalog";
const catalogRef = (release) => `prism--v${release}`;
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
    const state = read.plugin === null ? "not-installed" : read.plugin.release === release ? "aligned" : "other-release";
    const runner = { command: resolved.command, prefix: resolved.prefix };
    if (state === "aligned") return { ...base, state, plugin: read.plugin, reason: null, change: null, run: runner };
    if (!publishedRelease(release)) return { ...base, state, plugin: read.plugin, reason: `This Prism runs release ${release}, which has no published plugin to install.`, change: null, run: runner };
    const commands = harness.steps(catalogFolder(directory, harness.id), read).map((args) => [harness.program, ...args]);
    return { ...base, state, plugin: read.plugin, reason: null, change: { to: release, commands }, run: runner };
  }));
}
const shownHarness = ({ run: _run, ...entry }) => entry;
async function alignHarnesses({ entries, release, directory, env = process.env, stepMs = STEP_MS }) {
  const runEnv = harnessEnvironment(env);
  const outcomes = [];
  for (const entry of entries) {
    const harness = harnessOf(entry.id);
    let failed = null;
    try {
      const folder = catalogFolder(directory, harness.id);
      const file = path.join(folder, ...harness.catalogFile);
      await mkdir(path.dirname(file), { recursive: true, mode: 448 });
      await writeAtomically(file, `${JSON.stringify(harness.catalog(release), null, 2)}
`, { mode: 384 });
    } catch (error) {
      failed = `Prism could not write its catalog for ${harness.name}: ${lastLine(String(error?.message ?? error))}`;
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
  if (reported === release) return { id, outcome: "aligned", release: reported, message: harness.aligned(release) };
  const has = reported === null ? "the Prism plugin of no release" : `the Prism plugin of release ${reported}`;
  return { id, outcome: "failed", release: reported, message: `${harness.name} reports ${has} after the change, not release ${release}.` };
}
export {
  CATALOG_FOLDER,
  HARNESSES,
  alignHarnesses,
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
