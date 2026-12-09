import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { isolatedEnv } from "./isolated-env.mjs";
import { settled } from "./wait.mjs";
import { defer, removeLast } from "./teardown.mjs";

// Drives the personal server and its relays from outside: the app, the plugin's MCP server, and its hook commands run as the host starts them,
// and an independent implementation of the control signing stands in for a server of another release or protocol.
export const DIST = fileURLToPath(new URL("../../../dist/", import.meta.url));
export const RELEASE = JSON.parse(await readFile(new URL("../../../.claude-plugin/plugin.json", import.meta.url), "utf8")).version;
export const POSIX = process.platform !== "win32";
export const APART = /^Prism runs this session apart from your personal Prism server, because (.+), so records written in this session reach the personal server only through the record store's sync\.$/;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const mac = (key, text) => createHmac("sha256", key).update(text).digest("hex");

export const readDiscovery = (directory) => readFile(path.join(directory, "review-app.json"), "utf8").then(JSON.parse, () => null);

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
}

/** A signed control request to the app that a discovery file names, with whether its answer proved the control credential. */
export function control(discovery, route, { method = "GET", body, timeoutMs = 60000 } = {}) {
  const text = body === undefined ? "" : JSON.stringify(body);
  const nonce = randomBytes(16).toString("hex");
  const header = `${nonce}.${mac(discovery.controlToken, `${method}\n${route}\n${nonce}\n${sha256(text)}`)}`;
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port: discovery.port, method, path: route, timeout: timeoutMs, headers: { "X-Prism-Control": header, ...(text ? { "Content-Type": "application/json" } : {}) } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = raw ? JSON.parse(raw) : {}; } catch {}
        resolve({ status: response.statusCode, body: json, raw, proven: response.headers["x-prism-proof"] === mac(discovery.controlToken, `${nonce}\n${sha256(raw)}`) });
      });
    });
    request.once("timeout", () => request.destroy(new Error(`${method} ${route} timed out`)));
    request.once("error", reject);
    request.end(text || undefined);
  });
}

// Stops the app or fake that a folder's discovery and lock files name, even when the test failed first.
// Windows refuses to remove a folder while a process that is ending still holds a file in it, such as a Git command of a store sync the stopped
// server bounded rather than awaited, so a teardown removal retries for a few seconds instead of failing the test that already passed.

async function stopApp(directory) {
  const discovery = await readDiscovery(directory);
  if (discovery) await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: false }, timeoutMs: 3000 }).catch(() => {});
  const owner = await readFile(path.join(directory, "review-app.lock"), "utf8").then(JSON.parse, () => null);
  if (!owner || owner.pid === process.pid) return;
  await settled(() => !alive(owner.pid), true);
  if (!alive(owner.pid)) return;
  process.kill(owner.pid);
  // A killed server still holds its folders until it has exited, which the folder's removal needs.
  await settled(() => !alive(owner.pid), true);
}

/** A Prism state folder that does not exist yet, as the app creates it privately, and that the test's teardown empties of every app. */
export async function stateFolder(context) {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-personal-")));
  const directory = path.join(parent, "prism");
  defer(context, () => stopApp(directory));
  removeLast(context, parent);
  return { parent, directory, apart: path.join(parent, "apart") };
}

/** The environment a host gives the plugin's processes, with the personal server's folder and the folder a session apart uses. */
export function hostEnv(folder, extra = {}) {
  const environment = isolatedEnv({ PRISM_REVIEW_APP_DIR: folder.directory, PRISM_APART_DIR: folder.apart, PLUGIN_DATA: path.join(folder.parent, "plugin-data"), ...extra });
  if (!Object.hasOwn(extra, "PRISM_REVIEW_APP")) delete environment.PRISM_REVIEW_APP;
  for (const [name, value] of Object.entries(extra)) if (value === undefined) delete environment[name];
  return environment;
}

/** Starts the app itself, as the desktop app or a relay starts it, and waits for its discovery file. */
export async function startApp(folder, env = {}) {
  const child = spawn(process.execPath, [path.join(DIST, "server", "review-app.mjs")], { cwd: folder.parent, env: hostEnv(folder, env), stdio: "ignore", detached: true });
  child.unref();
  const discovery = await settled(() => readDiscovery(folder.directory), (value) => value?.pid === child.pid);
  assert.equal(discovery?.pid, child.pid, "the app published its discovery file");
  return discovery;
}

/** A hello as a relay sends it, with any field replaced. */
export function hello(context = {}, fields = {}) {
  return { release: RELEASE, protocol: 2, client: { name: "personal-server-test", version: "1" }, context: { cwd: os.tmpdir(), projectDir: null, pluginData: null, hostSession: null, environment: {}, arguments: [], ...context }, ...fields };
}

/** A project folder with one reviewable document and, with a store, a workflow config that names a bare Git remote as its record store. */
export async function project(context, { store = false } = {}) {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-personal-project-")));
  removeLast(context, parent);
  const root = path.join(parent, "project");
  await mkdir(path.join(root, "docs"), { recursive: true });
  await writeFile(path.join(root, "docs", "notes.md"), "# Notes\n");
  if (!store) return { root, clone: null };
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Prism Test", "-c", "user.email=test@example.invalid", ...args], { cwd, stdio: "pipe" });
  git(parent, "init", "-q", "--bare", "-b", "main", "store.git");
  const seed = path.join(parent, "seed");
  git(parent, "clone", "-q", path.join(parent, "store.git"), seed);
  git(seed, "checkout", "-q", "-b", "main");
  git(seed, "commit", "-q", "--allow-empty", "-m", "init");
  git(seed, "push", "-q", "-u", "origin", "main");
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), `# Workflow config\n\n## Workspace\n- Store: ${pathToFileURL(path.join(parent, "store.git")).href}\n- Repository: project\n`);
  git(root, "init", "-q");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "init");
  // The clone folder that Prism promises for a file:// store: the first 16 hex characters of the SHA-256 of file: and the remote's real path.
  const clone = createHash("sha256").update(`file:${await realpath(path.join(parent, "store.git"))}`).digest("hex").slice(0, 16);
  return { root, clone };
}

export const exists = (target) => stat(target).then(() => true, () => false);

/** The plugin's MCP server as a host starts it, speaking JSON-RPC lines over its standard input and output. */
export async function relay(context, { cwd, env }) {
  const child = spawn(process.execPath, [path.join(DIST, "server", "mcp.mjs")], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const lines = [];
  const pending = new Map();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    lines.push(line);
    const message = JSON.parse(line);
    if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id)({ message, line }); pending.delete(message.id); }
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
    await exited;
    clearTimeout(timer);
  };
  defer(context, close);
  let next = 1;
  const send = (method, params, id = next++) => new Promise((resolve, reject) => {
    pending.set(id, resolve);
    exited.then((code) => reject(new Error(`The relay exited with code ${code}: ${stderr}`)));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  const initialized = await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "personal-server-test", version: "1" } });
  return { child, lines, initialized, send, notify: (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`), call: (name, args = {}) => send("tools/call", { name, arguments: args }), close, stderr: () => stderr };
}

/** Runs one hook command as a host runs it, with its arguments and its input on standard input. */
export function runHook(name, { input, env, cwd = os.tmpdir(), args = [] }) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(process.execPath, [path.join(DIST, "hooks", `${name}.mjs`), ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
    child.on("close", (code) => { clearTimeout(timer); resolve({ stdout, stderr, code, ms: performance.now() - started }); });
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}

/**
 * A stand-in personal server of any protocol, release, and starter: it holds the folder's lock and discovery file as the app does, verifies each signed
 * control request, proves each answer, records every request, and answers each through `answer(request)`, which returns { status, body } or "drop".
 */
export async function fakeServer(context, folder, { protocol = 2, pluginVersion = RELEASE, startedBy = "plugin", answer = () => null } = {}) {
  await mkdir(folder.directory, { recursive: true, mode: 0o700 });
  const controlToken = randomBytes(24).toString("base64url");
  const requests = [];
  const lock = path.join(folder.directory, "review-app.lock");
  const server = http.createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const match = /^([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(String(request.headers["x-prism-control"] ?? ""));
    if (!match || match[2] !== mac(controlToken, `${request.method}\n${request.url}\n${match[1]}\n${sha256(text)}`)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    const body = text ? JSON.parse(text) : undefined;
    const entry = { method: request.method, route: request.url, body };
    requests.push(entry);
    let reply = await answer(entry);
    if (reply === "drop") { request.socket.destroy(); return; }
    if (!reply) {
      if (entry.route === "/control/health") reply = { status: 200, body: { protocol, pluginVersion, startedBy, pid: process.pid } };
      else if (entry.route === "/control/shutdown") {
        reply = { status: 200, body: {} };
        setImmediate(() => void stop());
      } else if (entry.route === "/control/sessions" && entry.method === "POST") reply = { status: 200, body: { session: `s${requests.length}`, release: pluginVersion, protocol, startedBy } };
      else if (/\/notifications\?/.test(entry.route)) { await new Promise((resolve) => setTimeout(resolve, 1000)); reply = { status: 200, body: { notifications: [] } }; }
      else reply = { status: entry.route.startsWith("/control/projects") || /^\/control\/sessions\/[^/]+$/.test(entry.route) ? 200 : 404, body: {} };
    }
    const raw = JSON.stringify(reply.body);
    response.writeHead(reply.status, { "Content-Type": "application/json", "X-Prism-Proof": mac(controlToken, `${match[1]}\n${sha256(raw)}`) });
    response.end(raw);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const discovery = { protocol, port: server.address().port, controlToken, viewerToken: randomBytes(24).toString("base64url"), pid: process.pid, pluginVersion, startedAt: new Date().toISOString(), ...(startedBy === undefined ? {} : { startedBy }) };
  await writeFile(lock, JSON.stringify({ pid: process.pid, token: "fake" }), { mode: 0o600 });
  await writeFile(path.join(folder.directory, "review-app.json"), `${JSON.stringify(discovery)}\n`, { mode: 0o600 });
  const renew = setInterval(() => { const now = new Date(); void utimes(lock, now, now).catch(() => {}); }, 2000);
  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(renew);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    const current = await readDiscovery(folder.directory);
    if (current?.controlToken === controlToken) await rm(path.join(folder.directory, "review-app.json"), { force: true });
    const owner = await readFile(lock, "utf8").then(JSON.parse, () => null);
    if (owner?.token === "fake") await rm(lock, { force: true });
  }
  defer(context, stop);
  return { discovery, requests, stop, stopped: () => stopped, posted: (route) => requests.filter((entry) => entry.method === "POST" && entry.route === route) };
}
