import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

// On Windows, Windows Script Host's Run starts this process with none of its starter's handles, and Run reports no process id. This
// starts the personal server's entry as its own child, which therefore inherits no handle of the host session either, names the child's
// pid in the file that the starter reads, and writes how the child exited beside it, so the starter can end the server and tell how it ended.
const [entry, pidFile] = process.argv.slice(2);
const done = (code: number | null, signal: string | null) => {
  try { writeFileSync(`${pidFile}.exit`, JSON.stringify({ code, signal })); } catch {}
  process.exit(0);
};
if (!entry || !pidFile) process.exit(2);
const child = spawn(process.execPath, [entry], { detached: true, stdio: "ignore", windowsHide: true, env: process.env });
child.once("spawn", () => {
  try { writeFileSync(pidFile, String(child.pid)); } catch {}
});
child.once("error", () => done(1, null));
child.once("exit", (code, signal) => done(code, signal));
