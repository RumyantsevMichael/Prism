// Temporary measurement for issue 579: a host's session start, with a freshly installed plugin copy, its six SessionStart hooks and its MCP relay at once.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const hooks = JSON.parse(readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")).hooks.SessionStart[0].hooks.map((hook) => /dist\/hooks\/([a-z-]+)\.mjs/.exec(hook.command)[1]);
const load = Number(process.argv[2] ?? 0);

function install() {
  const target = mkdtempSync(path.join(tmpdir(), "prism-plugin-"));
  for (const part of ["dist", "bin", "hooks", "skills", ".claude-plugin", ".codex-plugin", "package.json", ".claude-mcp.json"]) {
    try { cpSync(path.join(root, part), path.join(target, part), { recursive: true }); } catch {}
  }
  return target;
}

function run(plugin, file, input, env, keepMs) {
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(plugin, "dist", ...file)], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", () => {});
    if (input !== null) child.stdin.end(input);
    const timer = keepMs ? setTimeout(() => { child.stdin.end(); child.kill(); }, keepMs) : null;
    child.on("exit", () => { if (timer) clearTimeout(timer); resolve({ ms: Date.now() - start, apart: /runs this session apart/.test(out) }); });
  });
}

const burners = [];
for (let i = 0; i < load; i += 1) burners.push(spawn(process.execPath, ["-e", "const end = Date.now() + 600000; while (Date.now() < end) {}"], { stdio: "ignore" }));

const rows = [];
for (const fresh of [true, true, false, false]) {
  const plugin = fresh || !rows.plugin ? install() : rows.plugin;
  rows.plugin = plugin;
  const state = mkdtempSync(path.join(tmpdir(), "prism-state-"));
  const project = mkdtempSync(path.join(tmpdir(), "prism-project-"));
  const env = { ...process.env, PRISM_REVIEW_APP_DIR: state, CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_CODE_SESSION_ID: "measure", PRISM_REVIEW_BROWSER_ON_START: "off" };
  const input = JSON.stringify({ session_id: "measure", hook_event_name: "SessionStart", source: "startup", cwd: project });
  const started = Date.now();
  const results = await Promise.all([
    run(plugin, ["server", "mcp.mjs"], null, env, 8000),
    ...hooks.map((hook) => run(plugin, ["hooks", `${hook}.mjs`], input, env, 0))
  ]);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  let lines = [];
  try { lines = readFileSync(path.join(state, "logs", "prism.log"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)); } catch {}
  const servers = lines.filter((line) => line.process === "review-app" && line.event === "process_started").map((line) => Date.parse(line.at) - started);
  const listening = lines.filter((line) => line.event === "review_app_started").map((line) => Date.parse(line.at) - started);
  const row = { fresh, load, hooks: Object.fromEntries(hooks.map((hook, i) => [hook, results[i + 1]])), serverStartsAt: servers, listeningAt: listening };
  console.log("ROW", JSON.stringify(row));
  rows.push(row);
  try { writeFileSync(path.join(state, "done"), ""); } catch {}
}
for (const burner of burners) burner.kill();
process.exit(0);
