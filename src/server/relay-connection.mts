import { createHash } from "node:crypto";
import { constants, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { access, lstat, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { log } from "./log.mjs";
import { PLUGIN_ROOT } from "./plugin-root.mjs";
import { helloVariable } from "./machine-environment.mjs";
import { REVIEW_APP_PROTOCOL, appAlive, readDiscovery, trustedDirectory } from "./review/review-app-discovery.mjs";
import { controlRequest, launchReviewApp, lockCleared } from "./review/review-app-client.mjs";

// What the plugin's relays share, the MCP server and each hook command: how a relay checks the personal server's folder, finds or
// starts the server, names its session's context in a hello, and where and why it serves its session apart.

export const RELAY_PROTOCOL = REVIEW_APP_PROTOCOL;
const POLL_MS = 50;
const HEALTH_TIMEOUT_MS = 2000;

export const DESKTOP_REASON = "the personal server that the desktop app started is of an older protocol";
export const timeoutReason = (milliseconds: number) => `it did not answer or start within ${milliseconds / 1000} seconds`;
export const apartNotice = (reason: string) => `Prism runs this session apart from your personal Prism server, because ${reason}, so records written in this session reach the personal server only through the record store's sync.`;

// An earlier release created the state folder readable by others, and a relay never changes the folder, so the session apart says how to repair it.
// Only a real folder of this user's that nobody else can write is safe to make private in place, as the app itself does when it starts;
// a link, another user's folder, or one that others can write may hold entries they placed, so it is moved aside instead, and the app
// creates a new private folder where it was.
const repairHint = (folder: string) => `To use your personal Prism server again, make its state folder private to you by running \`chmod 700 ${JSON.stringify(folder)}\` in a terminal.`;
const unsafeHint = (folder: string) => `Prism does not use ${folder}, because it is a link, belongs to another user, or others can write to it, so entries in it may not be yours: do not make it private in place, but move it aside, and Prism creates a new private folder there the next time it starts its personal server.`;

export const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** The session variables of an environment that a hello carries: only those Prism reads from a session, and never a credential. */
export function helloEnvironment(env: NodeJS.ProcessEnv = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => typeof value === "string" && helloVariable(name))) as Record<string, string>;
}

/** A relay's hello, as §4 of the personal server's contract names it, for a host session that the relay knows or null. */
export function relayHello({ release, client = null, hostSession, env = process.env }: { release: string | null; client?: { name: string; version: string } | null; hostSession: string | null; env?: NodeJS.ProcessEnv }) {
  return {
    release: release ?? "unknown",
    protocol: RELAY_PROTOCOL,
    // The folder of this relay's plugin, which the server quotes back in the command that restarts it at this release.
    pluginRoot: path.resolve(PLUGIN_ROOT),
    client,
    context: {
      cwd: process.cwd(),
      projectDir: env.CLAUDE_PROJECT_DIR || null,
      pluginData: env.CLAUDE_PLUGIN_DATA || env.PLUGIN_DATA || null,
      hostSession,
      environment: helloEnvironment(env),
      arguments: process.argv.slice(2)
    }
  };
}

/**
 * Why the personal server's folder cannot hold this session, with how to repair a folder that is not private, or null: a folder that
 * does not exist yet is fine, since the server creates it privately.
 */
export async function folderProblem(folder: string): Promise<{ reason: string; hint: string | null } | null> {
  let info;
  try {
    info = await lstat(folder);
  } catch (error) {
    return error.code === "ENOENT" ? null : { reason: `its state folder ${folder} cannot be read`, hint: null };
  }
  if (!(await trustedDirectory(folder))) {
    const repairable = info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 0o022) === 0;
    return { reason: `its state folder ${folder} is not private to this user`, hint: repairable ? repairHint(folder) : unsafeHint(folder) };
  }
  try {
    await access(folder, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    return { reason: `its state folder ${folder} cannot be read`, hint: null };
  }
  return null;
}

export type Reached = { discovery: any } | { apart: string } | null;

// A host starts its session's hooks and its MCP server at once, so several relays find no server together. On Windows a start goes through
// the script host and costs more, so those relays share one start: the relay that claims the start starts the server, and the others wait
// for it while the claim is fresh, then start one themselves. The claim lies in the user's own temporary folder, which on Windows no other
// user can write, and only Windows uses it.
const LAUNCH_CLAIM_MS = 2000;

const claimFile = (directory: string) => path.join(tmpdir(), `prism-start-${createHash("sha256").update(path.resolve(directory).toLowerCase()).digest("hex").slice(0, 16)}.claim`);

/** Whether this relay may start the server now: always outside Windows, and on Windows when no other relay claimed a start just now. */
function claimLaunch(directory: string, now = Date.now()) {
  if (process.platform !== "win32") return true;
  const file = claimFile(directory);
  try {
    writeFileSync(file, String(process.pid), { flag: "wx" });
    return true;
  } catch {}
  try {
    // A relay starts again under its own claim, as when the server it started lost the race and exited.
    // A claim dated in the future, as after the clock was set back, counts as stale too, so it never blocks every later start.
    if (readFileSync(file, "utf8") !== String(process.pid) && Math.abs(now - statSync(file).mtimeMs) < LAUNCH_CLAIM_MS) return false;
    writeFileSync(file, String(process.pid));
  } catch {}
  return true;
}

// A relay whose start answered ends its claim, so a later start, such as after the server stops, waits for no one.
function releaseLaunch(directory: string) {
  if (process.platform !== "win32") return;
  try { rmSync(claimFile(directory), { force: true }); } catch {}
}

/** A personal server of this protocol or newer that answers now, whatever its release, or null; it starts and replaces none. */
export async function running(directory: string): Promise<{ discovery: any } | null> {
  const discovery = await readDiscovery(directory);
  if (!discovery) return null;
  const health = await controlRequest(discovery, "GET", "/control/health", undefined, HEALTH_TIMEOUT_MS).catch(() => null);
  return health && Number.isSafeInteger(health.protocol) && health.protocol >= RELAY_PROTOCOL ? { discovery } : null;
}

/**
 * Finds a personal server of this protocol or newer whatever its release, replaces one of an older protocol that a plugin started,
 * leaves one of an older protocol that the desktop app started, and starts one when none answers, until the deadline passes.
 * `onStopping` hears of a server this replaces, which stops before the next one starts, so a caller can wait longer for that one.
 */
export async function reach(directory: string, until: () => number, { onStopping = () => {} }: { onStopping?: () => void } = {}): Promise<Reached> {
  let launched = 0;
  let exited = true;
  let replaced: string | null = null;
  const launch = () => {
    if (!claimLaunch(directory)) return;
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
        if (health.protocol >= RELAY_PROTOCOL) {
          if (launched > 0) releaseLaunch(directory);
          return { discovery };
        }
        const startedBy = typeof health.startedBy === "string" ? health.startedBy : discovery.startedBy;
        if (startedBy === "desktop") return { apart: DESKTOP_REASON };
        log.info("personal_server_replaced", { protocol: health.protocol });
        replaced = discovery.controlToken;
        onStopping();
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

/** The folder a session apart uses as its state folder: PRISM_APART_DIR, or one of this user's in the system's temporary folder. */
export function apartFolder(env: NodeJS.ProcessEnv = process.env) {
  if (env.PRISM_APART_DIR) return path.resolve(env.PRISM_APART_DIR);
  return path.join(tmpdir(), process.platform === "win32" ? "prism-apart" : `prism-apart-${process.getuid?.() ?? "user"}`);
}

/** Creates the apart folder private to the user, and answers whether it is. */
export async function prepareApartFolder(folder: string) {
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return await trustedDirectory(folder);
  } catch {
    return false;
  }
}

/** The refusal of a session apart whose apart folder is not private to the user. */
export const untrustedApartMessage = (directory: string, reason: string, folder: string) => `Prism cannot serve this session: it runs apart from your personal Prism server in ${directory}, because ${reason}, and its apart folder ${folder} is not private to this user.`;
