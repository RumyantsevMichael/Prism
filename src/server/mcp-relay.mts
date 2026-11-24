import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { jsonLine, readJsonLines } from "./json-lines.mjs";
import { errorFields, log, startProcessLog } from "./log.mjs";
import { setMcpIo } from "./mcp-io.mjs";
import { helloVariable } from "./machine-environment.mjs";
import { pluginVersion } from "./plugin-root.mjs";
import { REVIEW_APP_PROTOCOL, appAlive, readDiscovery, reviewAppDirectory, trustedDirectory } from "./review/review-app-discovery.mjs";
import { controlRequest, launchReviewApp, lockCleared } from "./review/review-app-client.mjs";
import { acpToken, markToolsListed, unmarkToolsListed } from "./session/options-read-marker.mjs";
import { migrationScopeOf, scopedTools } from "./workflow/migration-scope.mjs";

// The plugin's MCP server as a relay: it answers initialize and tools/list itself, with its own release and its own release's tools, and
// sends every other message of its host to the person's personal server, which runs it in this session's context with the server's
// release. It runs no Prism tool, reads no store, and writes no store clone. When it can neither reach nor start the personal server, it
// serves its session apart: the server code runs in this process with a private folder and store clones of its own, and says so once.

const RELAY_PROTOCOL = REVIEW_APP_PROTOCOL;
const REACH_MS = 5000;
const POLL_MS = 50;
const HEALTH_TIMEOUT_MS = 2000;
const SESSION_TIMEOUT_MS = 10 * 1000;
const NOTIFICATION_TIMEOUT_MS = 40 * 1000;
const RENEW_MS = 60 * 1000;
const CLOSE_MS = 2000;
// A host sends initialize first; one that sends none still gets its session opened, naming no client, once this passes or its first call arrives.
const INITIALIZE_GRACE_MS = 2000;
const ANSWER_LIMIT = 256 * 1024 * 1024;
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

const DESKTOP_REASON = "the personal server that the desktop app started is of an older protocol";
const TIMEOUT_REASON = `it did not answer or start within ${REACH_MS / 1000} seconds`;
const CONNECTION_LOST = "Prism lost its connection to the personal server during this call, so it cannot tell whether the call finished. Read the records before you repeat it.";
const notReconnected = (reason: string) => `Prism lost its connection to the personal server and could not connect again, because ${reason}, so this call was not applied. Try it again once the personal server runs.`;
// An earlier release created the state folder readable by others, and a relay never changes the folder, so the session apart says how to repair it.
// Only a real folder of this user's that nobody else can write is safe to make private in place, as the app itself does when it starts;
// a link, another user's folder, or one that others can write may hold entries they placed, so it is moved aside instead, and the app
// creates a new private folder where it was.
const repairHint = (folder: string) => `To use your personal Prism server again, make its state folder private to you by running \`chmod 700 ${JSON.stringify(folder)}\` in a terminal.`;
const unsafeHint = (folder: string) => `Prism does not use ${folder}, because it is a link, belongs to another user, or others can write to it, so entries in it may not be yours: do not make it private in place, but move it aside, and Prism creates a new private folder there the next time it starts its personal server.`;
// The hint for a state folder that is not private, chosen when the folder is checked.
let folderHint: string | null = null;

const apartNotice = (reason: string) => `Prism runs this session apart from your personal Prism server, because ${reason}, so records written in this session reach the personal server only through the record store's sync.`;
const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const release = pluginVersion();
const directory = reviewAppDirectory();
// The options-read marker goes where the reading process waits for it, whatever folder a session apart later runs in.
const markerEnv = { ...process.env };
startProcessLog("mcp-relay", { version: release, cwd: process.cwd() }, { mirror: true });

const write = (value: unknown) => new Promise<boolean>((resolve) => {
  try {
    process.stdout.write(jsonLine(value), (error) => resolve(!error));
  } catch {
    resolve(false);
  }
});
const failure = (id: unknown, message: string, code: string) => write({ jsonrpc: "2.0", id, error: { code: -32603, message, data: { code } } });

// The session's context, as the hello of §4 of the personal server's contract names it: only the variables that Prism reads from a session.
function helloEnvironment(env: NodeJS.ProcessEnv = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => typeof value === "string" && helloVariable(name))) as Record<string, string>;
}

let client: { name: string; version: string } | null = null;
let hostInitialized: () => void;
const initialized = new Promise<void>((resolve) => { hostInitialized = resolve; });
let initializeRequest: any = null;
setTimeout(() => hostInitialized(), INITIALIZE_GRACE_MS).unref();

function hello() {
  const env = process.env;
  return {
    release: release ?? "unknown",
    protocol: RELAY_PROTOCOL,
    client,
    context: {
      cwd: process.cwd(),
      projectDir: env.CLAUDE_PROJECT_DIR || null,
      pluginData: env.CLAUDE_PLUGIN_DATA || env.PLUGIN_DATA || null,
      hostSession: env.CLAUDE_CODE_SESSION_ID || null,
      environment: helloEnvironment(env),
      arguments: process.argv.slice(2)
    }
  };
}

// Why the personal server's folder cannot hold this session, or null: a folder that does not exist yet is fine, since the server creates it privately.
async function folderProblem(folder: string) {
  let info;
  try {
    info = await lstat(folder);
  } catch (error) {
    return error.code === "ENOENT" ? null : `its state folder ${folder} cannot be read`;
  }
  if (!(await trustedDirectory(folder))) {
    const repairable = info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 0o022) === 0;
    folderHint = repairable ? repairHint(folder) : unsafeHint(folder);
    return `its state folder ${folder} is not private to this user`;
  }
  try {
    await access(folder, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    return `its state folder ${folder} cannot be read`;
  }
  return null;
}

type Reached = { discovery: any } | { apart: string } | null;

// Finds a personal server of this protocol or newer whatever its release, replaces one of an older protocol that a plugin started,
// leaves one of an older protocol that the desktop app started, and starts one when none answers, until the deadline passes.
async function reach(until: () => number): Promise<Reached> {
  let launched = 0;
  let exited = true;
  let replaced: string | null = null;
  const launch = () => {
    launched += 1;
    exited = false;
    const child = launchReviewApp({ directory });
    if (!child) exited = true;
    child?.once?.("exit", () => { exited = true; });
  };
  while (Date.now() < until()) {
    const discovery = await readDiscovery(directory);
    if (discovery && discovery.controlToken !== replaced) {
      const health = await controlRequest(discovery, "GET", "/control/health", undefined, Math.max(1, Math.min(HEALTH_TIMEOUT_MS, until() - Date.now()))).catch(() => null);
      if (health && Number.isSafeInteger(health.protocol)) {
        if (health.protocol >= RELAY_PROTOCOL) return { discovery };
        const startedBy = typeof health.startedBy === "string" ? health.startedBy : discovery.startedBy;
        if (startedBy === "desktop") return { apart: DESKTOP_REASON };
        log.info("personal_server_replaced", { protocol: health.protocol });
        replaced = discovery.controlToken;
        await controlRequest(discovery, "POST", "/control/shutdown", { handoff: true }, Math.max(1, Math.min(HEALTH_TIMEOUT_MS, until() - Date.now()))).catch(() => {});
        await lockCleared(directory, until());
        launch();
        continue;
      }
      // A running server that missed the health check is busy or still starting, and another start would only lose the race to it.
      if (await appAlive(directory, discovery)) { await sleep(POLL_MS); continue; }
    }
    // A start that lost the race to another session's start exits on purpose, so one more start covers a server that exited at once.
    if (exited && launched < 2 && !(replaced && discovery?.controlToken === replaced)) launch();
    await sleep(POLL_MS);
  }
  return null;
}

type Session = { discovery: any; id: string; seq: number };

const hellos = new Set<Promise<void>>();
const TIMED_OUT = Symbol("timed out");
const remaining = (until: () => number) => Math.max(0, until() - Date.now());
const endSession = (discovery: any, id: string) => controlRequest(discovery, "DELETE", `/control/sessions/${id}`, undefined, CLOSE_MS).then(() => {}, () => {});

// The hello is bounded by the relay's deadline; a session that opens after the relay stopped waiting for it, or after its host closed
// its input, is ended once it answers, so the server keeps no session and no live project for it.
async function openSession(discovery: any, until: () => number): Promise<Session> {
  await Promise.race([initialized, sleep(remaining(until))]);
  let abandoned = false;
  const pending = controlRequest(discovery, "POST", "/control/sessions", hello(), SESSION_TIMEOUT_MS);
  const settled = pending.then(async (opened: any) => {
    if ((abandoned || closing) && typeof opened?.session === "string" && SESSION_ID.test(opened.session)) await endSession(discovery, opened.session);
  }, () => {});
  hellos.add(settled);
  void settled.finally(() => hellos.delete(settled));
  const answer = await Promise.race([pending, sleep(remaining(until)).then(() => TIMED_OUT)]);
  if (answer === TIMED_OUT || closing) {
    abandoned = true;
    throw Object.assign(new Error("The personal server did not answer the hello in time."), { reachable: false });
  }
  if (typeof answer?.session !== "string" || !SESSION_ID.test(answer.session)) throw Object.assign(new Error("The personal server answered the hello without a session."), { reachable: false });
  log.info("relay_session_opened", { release: answer.release ?? null, protocol: answer.protocol ?? null, startedBy: answer.startedBy ?? null });
  return { discovery, id: answer.session, seq: 0 };
}

// Reaches a server and opens a session there before the deadline, or answers why not.
async function connect(until: () => number): Promise<{ session: Session } | { apart: string } | null> {
  while (Date.now() < until()) {
    const reached = await reach(until);
    if (!reached || "apart" in reached) return reached;
    try {
      return { session: await openSession(reached.discovery, until) };
    } catch (error) {
      log.info("relay_hello_failed", errorFields(error));
      await sleep(POLL_MS);
    }
  }
  return null;
}

// The relay's state: undecided until the first connection settles, then relaying for the rest of the process, or served apart.
type Mode = { kind: "relay" } | { kind: "apart"; input: PassThrough; calls: Set<string> } | { kind: "refuse"; message: string };
let mode: Mode | null = null;
const held: any[] = [];
let session: Session | null = null;
let sessionWake: (() => void) | null = null;
let reconnecting: Promise<Session> | null = null;
let closing = false;

const started = Date.now();
let deadline = started + REACH_MS;
let firstCall: () => void;
const calledFirst = new Promise<void>((resolve) => { firstCall = resolve; });
let called = false;

function setSession(next: Session | null) {
  session = next;
  if (next) { sessionWake?.(); sessionWake = null; }
}

function decide(next: Mode) {
  mode = next;
  for (const entry of held.splice(0)) route(entry);
}

async function decideAtStart() {
  const problem = await folderProblem(directory);
  if (problem) return apart(problem);
  // A read of an ACP agent's run options only needs the tools listed, so it reaches the server only when a call needs it.
  if (process.env.PRISM_OPTIONS_READ === "1" || acpToken()) await calledFirst;
  const connected = await connect(() => deadline);
  if (connected && "session" in connected) {
    setSession(connected.session);
    decide({ kind: "relay" });
    startSessionUpkeep();
    return;
  }
  return apart(connected?.apart ?? TIMEOUT_REASON);
}

function apartFolder() {
  if (process.env.PRISM_APART_DIR) return path.resolve(process.env.PRISM_APART_DIR);
  return path.join(tmpdir(), process.platform === "win32" ? "prism-apart" : `prism-apart-${process.getuid?.() ?? "user"}`);
}

// Serves the session apart: the server code of this release runs in this process with the apart folder as its state folder and its own
// review server, reading the host's messages through this relay, which adds the notice to the session's first tool result.
async function apart(reason: string) {
  const folder = apartFolder();
  log.info("relay_apart", { reason });
  let trusted = false;
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    trusted = await trustedDirectory(folder);
  } catch {}
  if (!trusted) {
    decide({ kind: "refuse", message: `Prism cannot serve this session: it runs apart from your personal Prism server in ${directory}, because ${reason}, and its apart folder ${folder} is not private to this user.` });
    return;
  }
  await initialized;
  process.env.PRISM_REVIEW_APP = "off";
  process.env.PRISM_REVIEW_APP_DIR = folder;
  const input = new PassThrough();
  const calls = new Set<string>();
  const startId = `prism-relay-${randomBytes(8).toString("hex")}`;
  let notice: string | null = apartNotice(reason);
  const hint = folderHint;
  if (hint) process.stderr.write(`${hint}\n`);
  setMcpIo({
    input,
    write(text, done) {
      let value: any;
      try { value = JSON.parse(text); } catch { process.stdout.write(text, done); return; }
      if (value?.id === startId) { done?.(null); return; }
      const key = value?.id === undefined ? null : JSON.stringify(value.id);
      if (key !== null && calls.has(key) && (value.result !== undefined || value.error !== undefined)) {
        calls.delete(key);
        if (notice !== null && value.result && Array.isArray(value.result.content)) {
          const structured = value.result.structuredContent;
          value.result = {
            ...value.result,
            content: [...value.result.content, ...(hint ? [{ type: "text", text: hint }] : []), { type: "text", text: notice }],
            ...(structured && typeof structured === "object" && !Array.isArray(structured) ? { structuredContent: { ...structured, notes: [...(Array.isArray(structured.notes) ? structured.notes : []), ...(hint ? [hint] : []), notice] } } : {})
          };
          notice = null;
          text = jsonLine(value);
        }
      }
      process.stdout.write(text, done);
    }
  });
  input.write(jsonLine({ jsonrpc: "2.0", id: startId, method: "initialize", params: initializeRequest?.params ?? {} }));
  input.write(jsonLine({ jsonrpc: "2.0", method: "notifications/initialized" }));
  if (closing) input.end();
  await import("./mcp-server.mjs");
  decide({ kind: "apart", input, calls });
}

function route(entry: any) {
  if (!mode) { held.push(entry); return; }
  const { request, line } = entry;
  if (mode.kind === "apart") {
    if (request.method === "tools/call" && request.id !== undefined) mode.calls.add(JSON.stringify(request.id));
    mode.input.write(`${line}\n`);
    return;
  }
  if (mode.kind === "refuse") {
    if (request.id === undefined) return;
    if (request.method === "tools/call") void failure(request.id, mode.message, "state_folder_untrusted");
    else void write({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
    return;
  }
  if (request.method === "notifications/cancelled") cancelled.add(JSON.stringify(request.params?.requestId ?? null));
  void relay(request);
}

// The requests that the host cancelled, which get no answer.
const cancelled = new Set<string>();

// A session that a lost connection, an ended session, or a stopping server left behind is opened again, starting a server when none answers.
function currentSession(): Promise<Session> {
  if (session) return Promise.resolve(session);
  reconnecting ??= (async () => {
    const until = Date.now() + REACH_MS;
    const connected = await connect(() => until);
    if (!connected || !("session" in connected)) throw new Error(connected?.apart ?? TIMEOUT_REASON);
    setSession(connected.session);
    return connected.session;
  })().finally(() => { reconnecting = null; });
  return reconnecting;
}

function drop(target: Session) {
  if (session === target) session = null;
}

async function relay(request: any) {
  try {
    await relayOnce(request);
  } finally {
    if (request.id !== undefined) cancelled.delete(JSON.stringify(request.id));
  }
}

async function relayOnce(request: any) {
  for (let attempt = 0; ; attempt += 1) {
    let target: Session;
    try {
      target = await currentSession();
    } catch (error) {
      log.info("relay_unreachable", errorFields(error));
      if (request.id !== undefined) await failure(request.id, notReconnected(error.message), "server_connection_lost");
      return;
    }
    const key = request.id === undefined ? null : JSON.stringify(request.id);
    try {
      const answer = await controlRequest(target.discovery, "POST", `/control/sessions/${target.id}/messages`, { message: request }, null, { limit: ANSWER_LIMIT });
      if (answer?.message !== null && answer?.message !== undefined) {
        // The call's notifications go to the host before its result, which ends the request.
        await drainNotifications(target);
        await write(answer.message);
      } else if (key !== null && !cancelled.has(key)) {
        // The server ended the session while the call ran, and no host cancel explains the missing answer.
        drop(target);
        await failure(request.id, CONNECTION_LOST, "server_connection_lost");
      }
      return;
    } catch (error) {
      // An ended session and a stopping server answer before they run the call, so it is sent once more to a new session.
      if (error.reachable && (error.status === 404 || error.status === 503) && attempt === 0 && !(key !== null && cancelled.has(key))) {
        drop(target);
        continue;
      }
      if (error.reachable && typeof error.status === "number") {
        if (request.id !== undefined) await write({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: error.message } });
        return;
      }
      log.warn("relay_connection_lost", { method: request.method, ...errorFields(error) });
      drop(target);
      if (request.id !== undefined) await failure(request.id, CONNECTION_LOST, "server_connection_lost");
      return;
    }
  }
}

// Each notification is written once, in increasing seq, whichever request brought it.
async function writeNotifications(target: Session, answer: any) {
  for (const entry of Array.isArray(answer?.notifications) ? answer.notifications : []) {
    if (!Number.isSafeInteger(entry?.seq) || entry.seq <= target.seq) continue;
    target.seq = entry.seq;
    if (!closing && session === target) await write(entry.message);
  }
}

// The notifications that a call sent before its result are pending on the server once the result arrives, so asking without waiting brings them all.
async function drainNotifications(target: Session) {
  try {
    await writeNotifications(target, await controlRequest(target.discovery, "GET", `/control/sessions/${target.id}/notifications?after=${target.seq}&wait=0`, undefined, HEALTH_TIMEOUT_MS, { limit: ANSWER_LIMIT }));
  } catch {}
}

// Each notification that the session's calls send reaches the host once and in order, and the session is renewed while the relay runs.
function startSessionUpkeep() {
  void (async () => {
    while (!closing) {
      const target = session;
      if (!target) {
        await new Promise<void>((resolve) => { sessionWake = resolve; });
        continue;
      }
      try {
        const answer = await controlRequest(target.discovery, "GET", `/control/sessions/${target.id}/notifications?after=${target.seq}`, undefined, NOTIFICATION_TIMEOUT_MS, { limit: ANSWER_LIMIT });
        await writeNotifications(target, answer);
      } catch (error) {
        if (error.reachable && error.status === 404) drop(target);
        if (!closing) await sleep(1000);
      }
    }
  })();
  const renew = setInterval(() => {
    const target = session;
    if (!target || closing) return;
    void controlRequest(target.discovery, "PUT", `/control/sessions/${target.id}`, {}, SESSION_TIMEOUT_MS).catch((error) => {
      if (error.reachable && error.status === 404) drop(target);
    });
  }, RENEW_MS);
  renew.unref();
}

process.on("exit", () => unmarkToolsListed(markerEnv));

// The host ends the session by closing input or by a signal: a relay ends its session on the server, and a session apart ends as the server code ends it.
async function stop(reason: string) {
  if (closing) return;
  closing = true;
  if (mode?.kind === "apart") { mode.input.end(); return; }
  log.info("process_stopping", { reason });
  const timer = setTimeout(() => process.exit(0), CLOSE_MS + 1000);
  timer.unref();
  await Promise.race([Promise.allSettled([...hellos]), sleep(CLOSE_MS)]);
  const target = session;
  if (target) await endSession(target.discovery, target.id);
  await log.flush();
  process.exit(0);
}

const input = readJsonLines(process.stdin);
input.on("line", (line) => {
  if (!line.trim()) return;
  let request: any;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  if (!request || typeof request !== "object" || typeof request.method !== "string") return;
  if (request.method === "initialize") {
    const info = request.params?.clientInfo;
    client = typeof info?.name === "string" && typeof info?.version === "string" ? { name: info.name, version: info.version } : null;
    initializeRequest = request;
    void write({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "prism-review", version: release } } });
    hostInitialized();
    return;
  }
  if (request.method === "notifications/initialized") return;
  if (request.method === "tools/list") {
    // The marker tells a read of run options that the agent has its tools, so it is written only once the list reached the output,
    // because a read that finds it closes the agent, which would otherwise never read the list.
    void import("./mcp-tools.mjs").then(async ({ tools }) => {
      const listed = scopedTools(tools, migrationScopeOf(process.env));
      if (await write({ jsonrpc: "2.0", id: request.id, result: { tools: listed } })) markToolsListed(markerEnv, process.argv, listed.map((tool: any) => tool.name));
    });
    return;
  }
  // The handshake is the relay's own, so a request before it other than a tool call, such as Claude Code's server/discover, is answered
  // here as the server answers it, without waiting for a session that waits for the handshake; a cancel still reaches its call.
  if (initializeRequest === null && request.method !== "tools/call" && request.method !== "notifications/cancelled") {
    if (request.id !== undefined) void write({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
    return;
  }
  if (request.method === "tools/call" && !called) {
    called = true;
    hostInitialized();
    deadline = Math.max(deadline, Date.now() + REACH_MS);
    firstCall();
  }
  route({ request, line });
});
input.on("close", () => void stop("input closed"));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { if (mode?.kind !== "apart") void stop(signal); });

void decideAtStart().catch((error) => {
  log.warn("relay_start_failed", errorFields(error));
  return apart(TIMEOUT_REASON);
});
