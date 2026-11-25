import "./fixtures/no-host-path.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { platformSandboxStarts, sandboxedSpawn } from "../../dist/server/workflow/sandboxed-command.mjs";
import { harnessSandbox } from "../../dist/server/session/harness-sandbox.mjs";

// Prism's own sandbox keeps a test command from reaching the host: no Unix socket, no other process, no process that outlives the run,
// and Claude Code's settings are read where the harness reads them.

const run = async (root, command) => {
  const { child, cleanup } = await sandboxedSpawn(command, { root, cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let output = "";
  child.stdout.on("data", (d) => { output += d; });
  child.stderr.on("data", (d) => { output += d; });
  await new Promise((resolve) => child.on("close", resolve));
  await cleanup();
  return output;
};

test("a sandboxed command cannot write outside the project through /proc/<pid>/root of a host process", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const base = await mkdtemp(path.join(os.tmpdir(), "prism-escape-"));
  const root = path.join(base, "project");
  await mkdir(root);
  const outside = path.join(base, "outside.txt");
  await run(root, `echo escaped > /proc/${process.pid}/root${outside}`);
  const escaped = existsSync(outside);
  await rm(base, { recursive: true, force: true });
  assert.equal(escaped, false, "the command wrote a file outside the project and TMPDIR");
});

test("a sandboxed command cannot reach a host process through a Unix socket", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const base = await mkdtemp(path.join(os.tmpdir(), "prism-escape-"));
  const root = path.join(base, "project");
  await mkdir(root);
  const socket = path.join(base, "host.sock");
  const received = [];
  const server = net.createServer((c) => c.on("data", (d) => received.push(String(d)))).listen(socket);
  await new Promise((resolve) => server.on("listening", resolve));
  await run(root, `node -e 'require("net").connect(${JSON.stringify(socket)}).end("run this outside")'`);
  await new Promise((resolve) => setTimeout(resolve, 200));
  server.close();
  await rm(base, { recursive: true, force: true });
  assert.deepEqual(received, [], "the command sent a request to a host Unix socket, such as the Docker or SSH agent socket");
});

test("Claude Code's project settings are read from the harness's project, not the projectRoot the agent passes", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "prism-settings-"));
  const harnessProject = path.join(base, "session");
  const agentRoot = path.join(harnessProject, "nested");
  await mkdir(path.join(harnessProject, ".claude"), { recursive: true });
  await mkdir(agentRoot, { recursive: true });
  await writeFile(path.join(harnessProject, ".claude", "settings.local.json"), JSON.stringify({ sandbox: { enabled: true } }));
  const sandbox = await harnessSandbox({ root: agentRoot, facts: { name: "claude-code", host: "claude-code" }, env: { CLAUDE_PROJECT_DIR: harnessProject, CLAUDE_CONFIG_DIR: path.join(base, "user") } });
  await rm(base, { recursive: true, force: true });
  assert.notEqual(sandbox.state, "none", "the harness sandboxes its agent, yet Prism would run the command without a sandbox and without asking");
  assert.equal(sandbox.state, "unknown");
});

test("no process that a sandboxed command starts outlives the run, even in a session of its own", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const base = await mkdtemp(path.join(os.tmpdir(), "prism-escape-"));
  const root = path.join(base, "project");
  await mkdir(root);
  const marker = `prism-survivor-${process.pid}-${Date.now()}`;
  await writeFile(path.join(root, "survivor.sh"), `#!/bin/sh\nexec -a ${marker} sleep 60\n`);
  await run(root, "setsid sh survivor.sh > /dev/null 2>&1 & echo started");
  let survivors = "";
  try { survivors = execFileSync("pgrep", ["-f", marker], { encoding: "utf8" }); } catch { survivors = ""; }
  await rm(base, { recursive: true, force: true });
  assert.equal(survivors.trim(), "", "a process the command started still runs after the run ended");
});

test("a sandboxed command sees no host agent or bus socket in its environment", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const base = await mkdtemp(path.join(os.tmpdir(), "prism-escape-"));
  const root = path.join(base, "project");
  await mkdir(root);
  const output = await (async () => {
    const { child, cleanup } = await sandboxedSpawn("env", { root, cwd: root, env: { ...process.env, SSH_AUTH_SOCK: "/tmp/agent.sock", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/0/bus" }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let text = "";
    child.stdout.on("data", (d) => { text += d; });
    await new Promise((resolve) => child.on("close", resolve));
    await cleanup();
    return text;
  })();
  await rm(base, { recursive: true, force: true });
  assert.doesNotMatch(output, /SSH_AUTH_SOCK|DBUS_SESSION_BUS_ADDRESS/);
  assert.match(output, /TMPDIR=/);
});
