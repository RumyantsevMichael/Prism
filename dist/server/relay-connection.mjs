// Generated from src/server/relay-connection.mts by scripts/native-build/compile.mjs.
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
const RELAY_PROTOCOL = REVIEW_APP_PROTOCOL;
const POLL_MS = 50;
const HEALTH_TIMEOUT_MS = 2e3;
const DESKTOP_REASON = "the personal server that the desktop app started is of an older protocol";
const timeoutReason = (milliseconds) => `it did not answer or start within ${milliseconds / 1e3} seconds`;
const apartNotice = (reason) => `Prism runs this session apart from your personal Prism server, because ${reason}, so records written in this session reach the personal server only through the record store's sync.`;
const repairHint = (folder) => `To use your personal Prism server again, make its state folder private to you by running \`chmod 700 ${JSON.stringify(folder)}\` in a terminal.`;
const unsafeHint = (folder) => `Prism does not use ${folder}, because it is a link, belongs to another user, or others can write to it, so entries in it may not be yours: do not make it private in place, but move it aside, and Prism creates a new private folder there the next time it starts its personal server.`;
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
function helloEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => typeof value === "string" && helloVariable(name)));
}
function relayHello({ release, client = null, hostSession, env = process.env }) {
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
async function folderProblem(folder) {
  let info;
  try {
    info = await lstat(folder);
  } catch (error) {
    return error.code === "ENOENT" ? null : { reason: `its state folder ${folder} cannot be read`, hint: null };
  }
  if (!await trustedDirectory(folder)) {
    const repairable = info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 18) === 0;
    return { reason: `its state folder ${folder} is not private to this user`, hint: repairable ? repairHint(folder) : unsafeHint(folder) };
  }
  try {
    await access(folder, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    return { reason: `its state folder ${folder} cannot be read`, hint: null };
  }
  return null;
}
const LAUNCH_CLAIM_MS = 2e3;
const claimFile = (directory) => path.join(tmpdir(), `prism-start-${createHash("sha256").update(path.resolve(directory).toLowerCase()).digest("hex").slice(0, 16)}.claim`);
function claimLaunch(directory, now = Date.now()) {
  if (process.platform !== "win32") return true;
  const file = claimFile(directory);
  try {
    writeFileSync(file, String(process.pid), { flag: "wx" });
    return true;
  } catch {
  }
  try {
    if (readFileSync(file, "utf8") !== String(process.pid) && Math.abs(now - statSync(file).mtimeMs) < LAUNCH_CLAIM_MS) return false;
    writeFileSync(file, String(process.pid));
  } catch {
  }
  return true;
}
function releaseLaunch(directory) {
  if (process.platform !== "win32") return;
  try {
    rmSync(claimFile(directory), { force: true });
  } catch {
  }
}
async function running(directory) {
  const discovery = await readDiscovery(directory);
  if (!discovery) return null;
  const health = await controlRequest(discovery, "GET", "/control/health", void 0, HEALTH_TIMEOUT_MS).catch(() => null);
  return health && Number.isSafeInteger(health.protocol) && health.protocol >= RELAY_PROTOCOL ? { discovery } : null;
}
async function reach(directory, until, { onStopping = () => {
} } = {}) {
  let launched = 0;
  let exited = true;
  let replaced = null;
  const launch = () => {
    if (!claimLaunch(directory)) return;
    launched += 1;
    exited = false;
    const child = launchReviewApp({ directory });
    if (!child) exited = true;
    child?.once?.("exit", () => {
      exited = true;
    });
  };
  while (Date.now() < until()) {
    const discovery = await readDiscovery(directory);
    if (discovery && discovery.controlToken !== replaced) {
      const health = await controlRequest(discovery, "GET", "/control/health", void 0, Math.max(1, Math.min(HEALTH_TIMEOUT_MS, until() - Date.now()))).catch(() => null);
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
        await controlRequest(discovery, "POST", "/control/shutdown", { handoff: true }, Math.max(1, Math.min(HEALTH_TIMEOUT_MS, until() - Date.now()))).catch(() => {
        });
        await lockCleared(directory, until());
        launch();
        continue;
      }
      if (await appAlive(directory, discovery)) {
        await sleep(POLL_MS);
        continue;
      }
    }
    if (exited && launched < 2 && !(replaced && discovery?.controlToken === replaced)) launch();
    await sleep(POLL_MS);
  }
  return null;
}
function apartFolder(env = process.env) {
  if (env.PRISM_APART_DIR) return path.resolve(env.PRISM_APART_DIR);
  return path.join(tmpdir(), process.platform === "win32" ? "prism-apart" : `prism-apart-${process.getuid?.() ?? "user"}`);
}
async function prepareApartFolder(folder) {
  try {
    await mkdir(folder, { recursive: true, mode: 448 });
    return await trustedDirectory(folder);
  } catch {
    return false;
  }
}
const untrustedApartMessage = (directory, reason, folder) => `Prism cannot serve this session: it runs apart from your personal Prism server in ${directory}, because ${reason}, and its apart folder ${folder} is not private to this user.`;
export {
  DESKTOP_REASON,
  RELAY_PROTOCOL,
  apartFolder,
  apartNotice,
  folderProblem,
  helloEnvironment,
  prepareApartFolder,
  reach,
  relayHello,
  running,
  sleep,
  timeoutReason,
  untrustedApartMessage
};
