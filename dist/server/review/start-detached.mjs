// Generated from src/server/review/start-detached.mts by scripts/native-build/compile.mjs.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const entry = process.env.PRISM_LAUNCH_ENTRY;
const pidFile = process.env.PRISM_LAUNCH_PID_FILE;
for (const name of Object.keys(process.env)) if (/^PRISM_LAUNCH_/i.test(name)) delete process.env[name];
const done = (code, signal) => {
  try {
    writeFileSync(`${pidFile}.exit`, JSON.stringify({ code, signal }));
  } catch {
  }
  process.exit(0);
};
if (!entry || !pidFile) process.exit(2);
try {
  writeFileSync(`${pidFile}.starter`, String(process.pid));
} catch {
}
const child = spawn(process.execPath, [entry], { detached: true, stdio: "ignore", windowsHide: true, env: process.env });
child.once("spawn", () => {
  try {
    writeFileSync(pidFile, String(child.pid));
  } catch {
  }
});
child.once("error", () => done(1, null));
child.once("exit", (code, signal) => done(code, signal));
