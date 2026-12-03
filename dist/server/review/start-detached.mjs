// Generated from src/server/review/start-detached.mts by scripts/native-build/compile.mjs.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const [entry, pidFile] = process.argv.slice(2);
const done = (code, signal) => {
  try {
    writeFileSync(`${pidFile}.exit`, JSON.stringify({ code, signal }));
  } catch {
  }
  process.exit(0);
};
if (!entry || !pidFile) process.exit(2);
const child = spawn(process.execPath, [entry], { detached: true, stdio: "ignore", windowsHide: true, env: process.env });
child.once("spawn", () => {
  try {
    writeFileSync(pidFile, String(child.pid));
  } catch {
  }
});
child.once("error", () => done(1, null));
child.once("exit", (code, signal) => done(code, signal));
