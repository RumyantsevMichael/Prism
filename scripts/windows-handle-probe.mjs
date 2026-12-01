#!/usr/bin/env node
// Temporary diagnostic: which way of starting a detached process on Windows keeps a stray inheritable handle of its starter's parent open.
// The probe starts cmd.exe with a pipe as its output; cmd starts a node starter with its output sent to NUL, so the pipe reaches the starter
// only as a stray inheritable handle, as Codex's output reaches a hook. The starter starts a long-lived target one way and exits.
// A pipe that stays open after cmd exits means the target holds it.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const mode = process.argv[2];
if (mode === "target") {
  writeFileSync(process.argv[3], String(Date.now()));
  setTimeout(() => {}, 20000);
} else if (mode === "starter") {
  const [, , , how, marker] = process.argv;
  const self = process.argv[1];
  const env = { ...process.env, PROBE_NODE: process.execPath, PROBE_SELF: self, PROBE_MARKER: marker };
  const shell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = (script) => Buffer.from(script, "utf16le").toString("base64");
  if (how === "direct") spawn(process.execPath, [self, "target", marker], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  if (how === "powershell") spawn(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded("$a = Start-Process -FilePath $env:PROBE_NODE -ArgumentList ('\"' + $env:PROBE_SELF + '\"', 'target', ('\"' + $env:PROBE_MARKER + '\"')) -WindowStyle Hidden -PassThru; [Console]::Out.Write($a.Id)")], { detached: true, stdio: "ignore", windowsHide: true, env }).unref();
  if (how === "cim") spawn(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded("$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('\"' + $env:PROBE_NODE + '\" \"' + $env:PROBE_SELF + '\" target \"' + $env:PROBE_MARKER + '\"') }; [Console]::Out.Write($r.ProcessId)")], { detached: true, stdio: "ignore", windowsHide: true, env }).unref();
  if (how === "cmd-start") spawn("cmd.exe", ["/d", "/s", "/c", `"start "" /b "${process.execPath}" "${self}" target "${marker}""`], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }).unref();
  if (how === "rundll32") spawn(path.join(process.env.SystemRoot, "System32", "rundll32.exe"), ["shell32.dll,ShellExec_RunDLL", process.execPath, self, "target", marker], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  if (how === "cscript") {
    const script = path.join(path.dirname(marker), "run.js");
    writeFileSync(script, `var e = new ActiveXObject("WScript.Shell").Environment("PROCESS"); new ActiveXObject("WScript.Shell").Run('"' + e("PROBE_NODE") + '" "' + e("PROBE_SELF") + '" target "' + e("PROBE_MARKER") + '"', 0, false);`);
    spawn(path.join(process.env.SystemRoot, "System32", "cscript.exe"), ["//nologo", "//E:jscript", script], { detached: true, stdio: "ignore", windowsHide: true, env }).unref();
  }
  setTimeout(() => process.exit(0), 100);
} else {
  const results = [];
  for (const how of ["direct", "powershell", "cim", "cmd-start", "rundll32", "cscript"]) {
    const folder = mkdtempSync(path.join(os.tmpdir(), "probe-"));
    const marker = path.join(folder, "started");
    const started = Date.now();
    const child = spawn("cmd.exe", ["/d", "/s", "/c", `""${process.execPath}" "${process.argv[1]}" starter ${how} "${marker}" >NUL 2>NUL"`], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: true });
    child.stdout.resume(); child.stderr.resume();
    const exited = await new Promise((resolve) => child.once("exit", () => resolve(Date.now())));
    const closed = await Promise.race([new Promise((resolve) => child.once("close", () => resolve(Date.now()))), new Promise((resolve) => setTimeout(() => resolve(null), 8000))]);
    for (let i = 0; i < 100 && !existsSync(marker); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    const targetAt = existsSync(marker) ? Number(readFileSync(marker, "utf8")) - started : null;
    results.push(`${how}: target started after ${targetAt} ms; starter chain exited after ${exited - started} ms; output ${closed === null ? "HELD OPEN 8 s after exit" : `closed ${closed - exited} ms after exit`}`);
    child.stdout.destroy(); child.stderr.destroy();
  }
  console.log(`# windows handle probe\n${results.map((line) => `# ${line}`).join("\n")}`);
}
