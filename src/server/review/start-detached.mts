import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

// On Windows, Windows Script Host's Run starts this process with none of its starter's handles, and Run reports no process id. This
// starts the personal server's entry as its own child, which therefore inherits no handle of the host session either, names the child's
// pid in the file that the starter reads, and writes how the child exited beside it, so the starter can end the server and tell how it ended.
// Run expands %NAME% in its command, so the entry and the pid file arrive as variables, never through that command, and leave the environment
// with every other variable of the launch before the server starts.
const entry = process.env.PRISM_LAUNCH_ENTRY;
const pidFile = process.env.PRISM_LAUNCH_PID_FILE;
for (const name of Object.keys(process.env)) if (/^PRISM_LAUNCH_/i.test(name)) delete process.env[name];
const done = (code: number | null, signal: string | null) => {
  try { writeFileSync(`${pidFile}.exit`, JSON.stringify({ code, signal })); } catch {}
  process.exit(0);
};
if (!entry || !pidFile) process.exit(2);
// This starter's own pid, so the reader of the exit file waits while the starter still runs to write it, however long a loaded machine takes.
try { writeFileSync(`${pidFile}.starter`, String(process.pid)); } catch {}
const child = spawn(process.execPath, [entry], { detached: true, stdio: "ignore", windowsHide: true, env: process.env });
child.once("spawn", () => {
  try { writeFileSync(pidFile, String(child.pid)); } catch {}
});
child.once("error", () => done(1, null));
child.once("exit", (code, signal) => done(code, signal));
