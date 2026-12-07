import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { settled } from "./fixtures/wait.mjs";

// Prism names each of its processes in process lists, so a person who reads ps, top, or htop sees Prism and the process's role instead of node.
const module = new URL("../../dist/server/process-title.mjs", import.meta.url).href;
const { version } = JSON.parse(await readFile(new URL("../../.claude-plugin/plugin.json", import.meta.url), "utf8"));
const posixOnly = process.platform === "win32" ? "Windows shows a process title only as a console window's title" : false;

// The process list's command line of a process, which its title takes the place of on Linux and macOS.
const commandOf = (pid) => {
  try { return execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }).trim(); } catch { return ""; }
};

async function titled(t, ...args) {
  const script = `const { nameProcess } = await import(${JSON.stringify(module)}); nameProcess(${args.map((arg) => JSON.stringify(arg)).join(", ")}); process.stdout.write("named\\n"); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, "a long argument that leaves the title room on every system"], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => child.kill("SIGKILL"));
  await new Promise((resolve, reject) => {
    child.stdout.once("data", resolve);
    child.once("error", reject);
  });
  return child.pid;
}

test("a Prism process names itself prism, its role, and its release in the process list", { skip: posixOnly }, async (t) => {
  const pid = await titled(t, "server");
  assert.equal(await settled(() => commandOf(pid), `prism server ${version}`), `prism server ${version}`);
});

test("a detail that tells a process from its siblings comes after the role and before the release", { skip: posixOnly }, async (t) => {
  const pid = await titled(t, "run", "0123abcd", "9.9.9");
  assert.equal(await settled(() => commandOf(pid), "prism run 0123abcd 9.9.9"), "prism run 0123abcd 9.9.9");
});
