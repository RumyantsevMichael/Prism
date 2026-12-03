// Temporary measurement for issue 579: how long a personal server start takes on this machine, from a relay's start to a listening server.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const dist = (...parts) => pathToFileURL(path.join(root, "dist", ...parts)).href;
const { reach } = await import(dist("server", "relay-connection.mjs"));
const { controlRequest, lockCleared } = await import(dist("server", "review", "review-app-client.mjs"));

const fresh = () => mkdtempSync(path.join(tmpdir(), "prism-measure-"));
const ms = (start) => Date.now() - start;
const results = {};
const add = (name, value) => { (results[name] ??= []).push(value); console.log(`${name}: ${value}`); };

function logLines(directory) {
  try {
    return readFileSync(path.join(directory, "logs", "prism.log"), "utf8").split("\n").filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

async function stop(directory, discovery) {
  await controlRequest(discovery, "POST", "/control/shutdown", {}, 5000).catch(() => {});
  await lockCleared(directory, Date.now() + 30000);
  await new Promise((resolve) => setTimeout(resolve, 500));
}

for (let i = 0; i < 5; i += 1) {
  const start = Date.now();
  spawnSync(process.execPath, ["-e", "0"]);
  add("node -e 0", ms(start));
}

if (process.platform === "win32") {
  const script = path.join(tmpdir(), "prism-measure-quit.js");
  writeFileSync(script, "WScript.Quit(0);\n");
  const host = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cscript.exe");
  for (let i = 0; i < 5; i += 1) {
    const start = Date.now();
    spawnSync(host, ["//nologo", "//B", "//E:jscript", script]);
    add("cscript trivial", ms(start));
  }
}

for (let i = 0; i < 3; i += 1) {
  const start = Date.now();
  spawnSync(process.execPath, ["-e", `import(${JSON.stringify(dist("server", "review", "review-app-server.mjs"))})`]);
  add("node import review-app-server", ms(start));
}

// A relay's reach: the first one on this runner is the cold start, the later ones warm.
for (let i = 0; i < 6; i += 1) {
  const directory = fresh();
  const start = Date.now();
  const reached = await reach(directory, () => start + 60000);
  const total = ms(start);
  const lines = logLines(directory);
  const started = lines.find((line) => line.event === "process_started" && line.process === "review-app") ?? lines.find((line) => line.event === "process_started");
  const listened = lines.find((line) => line.event === "review_app_started");
  add("reach total", total);
  if (started?.at) add("reach to process_started", Date.parse(started.at) - start);
  if (listened?.at) add("reach to review_app_started", Date.parse(listened.at) - start);
  if (i === 0) console.log("first log lines", JSON.stringify(lines.slice(0, 4)));
  if (reached?.discovery) await stop(directory, reached.discovery);
}

// Three relays at once, as a host starts its MCP server and its hooks together: how many servers start.
for (let i = 0; i < 3; i += 1) {
  const directory = fresh();
  const code = `const { reach } = await import(${JSON.stringify(dist("server", "relay-connection.mjs"))}); const s = Date.now(); const r = await reach(${JSON.stringify(directory)}, () => s + 60000); console.log(Date.now() - s, !!r?.discovery);`;
  const start = Date.now();
  const children = [0, 1, 2].map(() => new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("exit", () => resolve(out.trim()));
  }));
  const outs = await Promise.all(children);
  add("concurrent relays wall", ms(start));
  console.log("concurrent relay answers", outs.join(" | "));
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const starts = logLines(directory).filter((line) => line.event === "process_started" && line.process === "review-app");
  add("concurrent servers started", starts.length);
  const { readDiscovery } = await import(dist("server", "review", "review-app-discovery.mjs"));
  const discovery = await readDiscovery(directory);
  if (discovery) await stop(directory, discovery);
}

// The session-start facts hook end to end, with no server running, as the host runs it.
for (let i = 0; i < 3; i += 1) {
  const directory = fresh();
  const start = Date.now();
  const run = spawnSync(process.execPath, [path.join(root, "dist", "hooks", "record-session-facts.mjs")], {
    input: JSON.stringify({ session_id: `measure-${i}`, hook_event_name: "SessionStart", source: "startup", cwd: root }),
    env: { ...process.env, PRISM_REVIEW_APP_DIR: directory, CLAUDE_PROJECT_DIR: root },
    encoding: "utf8",
    timeout: 60000
  });
  add("session-start hook total", ms(start));
  add("session-start hook apart", /apart/.test(run.stdout) ? 1 : 0);
  const { readDiscovery } = await import(dist("server", "review", "review-app-discovery.mjs"));
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const discovery = await readDiscovery(directory);
  if (discovery) await stop(directory, discovery);
}

console.log("SUMMARY", process.platform, JSON.stringify(results));
