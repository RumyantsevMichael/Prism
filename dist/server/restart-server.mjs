// Generated from src/server/restart-server.mts by scripts/native-build/compile.mjs.
import { realpathSync } from "node:fs";
import { PLUGIN_ROOT, pluginPath, pluginVersion } from "./plugin-root.mjs";
import { folderProblem, sleep } from "./relay-connection.mjs";
import { appAlive, readDiscovery, reviewAppDirectory } from "./review/review-app-discovery.mjs";
import { controlRequest, launchReviewApp } from "./review/review-app-client.mjs";
import { readServerSettings } from "./workflow/personal-settings.mjs";
const HEALTH_TIMEOUT_MS = 2e3;
const STOP_MARGIN_MS = 15 * 1e3;
const START_MS = 15 * 1e3;
const POLL_MS = 100;
const DESKTOP = "the Prism desktop app started your personal Prism server, so update the desktop app to change its release.";
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
function health(discovery) {
  return controlRequest(discovery, "GET", "/control/health", void 0, HEALTH_TIMEOUT_MS).catch(() => null);
}
async function start(directory, release, stopped) {
  const child = launchReviewApp({ directory, entry: pluginPath("dist", "server", "review-app.mjs") });
  if (!child) throw new Error("its process could not be launched.");
  const deadline = Date.now() + START_MS;
  while (Date.now() < deadline) {
    const discovery = await readDiscovery(directory);
    if (discovery && discovery.controlToken !== stopped) {
      const answer = await health(discovery);
      if (answer) {
        if (answer.pluginVersion !== release) throw new Error(`the personal Prism server that started runs release ${String(answer.pluginVersion ?? "unknown")}, not release ${release}.`);
        return;
      }
    }
    await sleep(POLL_MS);
  }
  throw new Error(`your personal Prism server did not start within ${START_MS / 1e3} seconds.`);
}
async function restartServer() {
  const release = pluginVersion();
  if (release === null) throw new Error("this Prism plugin's manifest names no release.");
  const directory = reviewAppDirectory();
  const problem = await folderProblem(directory);
  if (problem) throw new Error(`${problem.reason}.${problem.hint ? ` ${problem.hint}` : ""}`);
  const discovery = await readDiscovery(directory);
  const running = discovery ? await health(discovery) : null;
  if (!running) {
    if (discovery && await appAlive(directory, discovery)) throw new Error("your personal Prism server is running but does not answer; try again once it does.");
    await start(directory, release, null);
    return `Started your personal Prism server at release ${release}.`;
  }
  const startedBy = typeof running.startedBy === "string" ? running.startedBy : discovery.startedBy;
  if (startedBy === "desktop") throw new Error(DESKTOP);
  const previous = String(running.pluginVersion ?? discovery.pluginVersion ?? "unknown");
  const stopMs = (await readServerSettings({ directory })).drainSeconds * 1e3 + STOP_MARGIN_MS;
  await controlRequest(discovery, "POST", "/control/shutdown", { handoff: true, successor: realpathSync.native(PLUGIN_ROOT) }, HEALTH_TIMEOUT_MS);
  const deadline = Date.now() + stopMs;
  while (alive(discovery.pid) && Date.now() < deadline) await sleep(POLL_MS);
  if (alive(discovery.pid)) throw new Error(`your personal Prism server did not stop within ${stopMs / 1e3} seconds.`);
  await start(directory, release, discovery.controlToken);
  return `Restarted your personal Prism server at release ${release}; it ran release ${previous}.`;
}
export {
  restartServer
};
