import { readFile, writeFile } from "node:fs/promises";
import { pluginURL } from "./plugin-root.mjs";
import { reviewAppDirectory } from "./review/review-app-discovery.mjs";
import { startReviewApp } from "./review/review-app-server.mjs";
import { LAUNCH_PID_VARIABLE } from "./review/review-app-client.mjs";
import { completeMove } from "./review/release-move.mjs";
import { errorFields, log, startProcessLog } from "./log.mjs";
import { launchRunSession, setRunLauncher } from "./workflow/migration-runs.mjs";
import { configureRecordSync, handOffRecordSyncs } from "./workflow/record-store-sync.mjs";

// The detached review app that no agent session owns; a start that loses the lock exits quietly, so concurrent starts leave one app.
// An app started through the Windows script host names its pid in the file its starter reads, since the script host does not.
const pidFile = process.env[LAUNCH_PID_VARIABLE];
delete process.env[LAUNCH_PID_VARIABLE];
if (pidFile) await writeFile(pidFile, String(process.pid), { flag: "wx" }).catch(() => {});
const { version } = JSON.parse(await readFile(pluginURL(".claude-plugin", "plugin.json"), "utf8"));
// The app runs detached with no terminal, so the shared Prism log file is its only record.
startProcessLog("review-app", { version });
// A detached watcher finishes the app's pending store syncs if the app is ended by force.
configureRecordSync({ watchPending: true, log });
// Each format migration run that the app's pages start through a check is launched on this machine at once, as a session of its own host.
setRunLauncher(launchRunSession);
let app;
try {
  // The desktop app names itself as the starter, so no relay replaces a server it started.
  app = await startReviewApp({ directory: reviewAppDirectory(), pluginVersion: version, startedBy: process.env.PRISM_STARTED_BY === "desktop" ? "desktop" : "plugin" });
} catch (error) {
  log.info("process_stopping", { reason: "another app holds the lock or the start failed", ...errorFields(error) });
  await log.flush();
  process.exit(0);
}
log.info("review_app_started", { port: app.port ?? null });
process.once("SIGINT", () => void app.close());
process.once("SIGTERM", () => void app.close());
await app.closed;
// A record that the app wrote in its last seconds is pushed by a detached process, since this one exits now.
handOffRecordSyncs();
// A server that moved to a newer installed release starts that release's server once its lock is released, and its own again when that one does not answer.
const move = app.move();
if (move) await completeMove(reviewAppDirectory(), move.record, move.root).catch((error) => log.warn("server_move_failed", errorFields(error)));
log.info("process_stopping", { reason: "closed" });
await log.flush();
process.exit(0);
