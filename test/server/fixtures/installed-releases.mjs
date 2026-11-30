import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { pluginCopy } from "./plugin-release.mjs";
import { defer } from "./teardown.mjs";

// The Prism plugins that a harness has installed on a machine, as each harness keeps them: Claude Code in the release folders of its
// plugin cache and the install record that names one of them per scope, and Codex in the one release folder of its plugin cache.
// A release may be the checkout's built plugin under that release, or a stand-in MCP server that records what reaches it.

export const STUB_TOOLS = ["list_reviewable_artifacts", "slow", "crash"];

const stubSource = (options) => `import { appendFileSync } from "node:fs";
import readline from "node:readline";
const options = ${JSON.stringify(options)};
const log = (entry) => appendFileSync(options.log, JSON.stringify(entry) + "\\n");
log({ event: "start", argv: process.argv.slice(1), cwd: process.cwd(), env: { PRISM_REVIEW_APP: process.env.PRISM_REVIEW_APP ?? null, PRISM_REVIEW_APP_DIR: process.env.PRISM_REVIEW_APP_DIR ?? null, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR ?? null } });
if (options.exitAtStart) process.exit(4);
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  log({ event: "message", message });
  if (message.method === "initialize") return send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "prism-review", version: options.release } } });
  if (message.method === "tools/list") return send({ jsonrpc: "2.0", id: message.id, result: { tools: options.tools.map((name) => ({ name, description: name, inputSchema: { type: "object" } })) } });
  if (message.method === "tools/call") {
    const name = message.params?.name;
    if (name === "crash") process.exit(3);
    if (name === "slow") await new Promise((resolve) => setTimeout(resolve, Number(message.params?.arguments?.ms ?? 1500)));
    return send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "release " + options.release + " answered " + name }], structuredContent: { answeredBy: options.release, notes: [] } } });
  }
  if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
}).on("close", () => { log({ event: "end" }); process.exit(0); });
`;

/**
 * A private home with one harness's folder: `claude-code` keeps `.claude`, named by CLAUDE_CONFIG_DIR, and `codex` keeps `.codex`, named
 * by CODEX_HOME; `env` names the home and that folder, and `install` puts a release of the Prism plugin of the `prism` marketplace there.
 */
export async function harnessHome(context, harness) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-harness-")));
  defer(context, () => rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const folder = path.join(home, harness === "codex" ? ".codex" : ".claude");
  const cache = path.join(folder, "plugins", "cache", "prism", "prism");
  await mkdir(cache, { recursive: true, mode: 0o755 });
  // Codex keeps its plugin settings in config.toml beside its cache, as a Codex home always has once a plugin is added.
  if (harness === "codex") await writeFile(path.join(folder, "config.toml"), '[plugins."prism@prism"]\nenabled = true\n');
  const record = path.join(folder, "plugins", "installed_plugins.json");
  const env = harness === "codex" ? { HOME: home, CODEX_HOME: folder, CLAUDE_CONFIG_DIR: undefined } : { HOME: home, CLAUDE_CONFIG_DIR: folder, CODEX_HOME: undefined };
  const logOf = (release) => path.join(home, `stub-${release}.jsonl`);

  /**
   * Installs `release` as the harness does: a copy of the built plugin, or with `stub` a copy whose MCP server is the stand-in, in the
   * cache folder `folderName` (the release by default); `hooks` adds hook commands by name, and `failingServer` makes its personal server
   * exit with code 4 at once. Claude Code's record then names it for `scope`, with `projectPath` for a project scope, and `recordVersion`
   * in place of the release when given; Codex, as it does, removes every other release folder unless `keep`.
   */
  async function install(release, { stub = false, exitAtStart = false, failingServer = false, hooks = {}, scope = "user", projectPath = null, folderName = release, recordVersion = release, keep = false } = {}) {
    const copy = await pluginCopy(context, release, { hooks });
    const root = path.join(cache, folderName);
    await rm(root, { recursive: true, force: true });
    await rename(copy, root);
    if (stub) await writeFile(path.join(root, "dist", "server", "mcp.mjs"), stubSource({ release, tools: STUB_TOOLS, log: logOf(release), exitAtStart }));
    if (failingServer) await writeFile(path.join(root, "dist", "server", "review-app.mjs"), `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(logOf(`${release}-server`))}, JSON.stringify({ event: "start" }) + "\\n");\nprocess.exit(4);\n`);
    if (harness === "codex") {
      if (!keep) for (const name of await readdir(cache)) if (name !== folderName) await rm(path.join(cache, name), { recursive: true, force: true });
      return root;
    }
    const value = await readFile(record, "utf8").then(JSON.parse, () => ({ version: 2, plugins: {} }));
    const entries = (value.plugins["prism@prism"] ?? []).filter((entry) => !(entry.scope === scope && (entry.projectPath ?? null) === projectPath));
    const at = new Date().toISOString();
    entries.push({ scope, installPath: root, version: recordVersion, installedAt: at, lastUpdated: at, ...(projectPath === null ? {} : { projectPath }) });
    value.plugins["prism@prism"] = entries;
    await writeFile(record, `${JSON.stringify(value, null, 2)}\n`);
    return root;
  }

  /** What reached the stand-in of `release`, or with `server` its failing personal server: one entry per start, message, and end, oldest first. */
  const stubLog = async (release, { server = false } = {}) => (await readFile(logOf(server ? `${release}-server` : release), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));

  return { home, folder, cache, env, install, stubLog };
}

/** The MCP relay of the plugin at `root`, as a host starts it, keeping every line it writes, notifications included. */
export async function hostOf(context, root, { cwd, env, client = { name: "release-move-test", version: "1" } }) {
  const child = spawn(process.execPath, [path.join(root, "dist", "server", "mcp.mjs")], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const messages = [];
  const pending = new Map();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    messages.push(message);
    if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  });
  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
    const code = await exited;
    clearTimeout(timer);
    return code;
  };
  defer(context, close);
  let next = 1;
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, resolve);
    exited.then((code) => reject(new Error(`The relay exited with code ${code}: ${stderr}`)));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  const initialized = await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: client });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  return { child, messages, initialized, send, call: (name, args = {}) => send("tools/call", { name, arguments: args }), close, exited, stderr: () => stderr };
}
