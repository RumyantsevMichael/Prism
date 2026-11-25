import "./fixtures/no-host-path.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { platformSandboxStarts, sandboxedSpawn, unixSocketFilter } from "../../dist/server/workflow/sandboxed-command.mjs";
import { workTreeContent } from "../../dist/server/workflow/slice-gate.mjs";
import { readWorkflowConfig } from "../../dist/server/workflow/workflow-config.mjs";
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

// Runs the classic BPF program over one system call, as the kernel does, and returns its action.
function filterAction(program, { arch, nr, arg0 = 0 }) {
  const data = Buffer.alloc(64);
  data.writeInt32LE(nr, 0);
  data.writeUInt32LE(arch, 4);
  data.writeUInt32LE(arg0, 16);
  let accumulator = 0;
  for (let pc = 0; pc < program.length / 8;) {
    const code = program.readUInt16LE(pc * 8), jt = program.readUInt8(pc * 8 + 2), jf = program.readUInt8(pc * 8 + 3), k = program.readUInt32LE(pc * 8 + 4);
    if (code === 0x20) { accumulator = data.readUInt32LE(k); pc += 1; }
    else if (code === 0x15) pc += 1 + (accumulator === k ? jt : jf);
    else if (code === 0x35) pc += 1 + (accumulator >= k ? jt : jf);
    else if (code === 0x06) return k;
    else throw new Error(`unexpected instruction ${code}`);
  }
  throw new Error("the program ran past its end");
}

test("the seccomp filter refuses Unix sockets, every io_uring call, foreign architectures, and the x32 ABI, and allows the rest", () => {
  const ALLOW = 0x7fff0000, REFUSE = 0x00050001;
  for (const [arch, audit, socket] of [["x64", 0xc000003e, 41], ["arm64", 0xc00000b7, 198]]) {
    const program = unixSocketFilter(arch);
    assert.equal(filterAction(program, { arch: audit, nr: socket, arg0: 1 }), REFUSE, `${arch} socket(AF_UNIX)`);
    assert.equal(filterAction(program, { arch: audit, nr: socket, arg0: 2 }), ALLOW, `${arch} socket(AF_INET)`);
    for (const nr of [425, 426, 427]) assert.equal(filterAction(program, { arch: audit, nr }), REFUSE, `${arch} io_uring call ${nr}`);
    assert.equal(filterAction(program, { arch: audit, nr: 0 }), ALLOW, `${arch} other call`);
    assert.equal(filterAction(program, { arch: 0x40000003, nr: 102 }), REFUSE, `${arch} foreign architecture`);
  }
  assert.equal(filterAction(unixSocketFilter("x64"), { arch: 0xc000003e, nr: 0x40000000 + 41, arg0: 1 }), REFUSE, "x32 socket");
});

test("a sandboxed command keeps no capability, so root inside cannot remount the host read-write", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const base = await mkdtemp(path.join(os.tmpdir(), "prism-escape-"));
  const root = path.join(base, "project");
  await mkdir(root);
  const outside = path.join(base, "outside-after-remount.txt");
  const output = await run(root, `grep CapEff /proc/self/status; mount -o remount,bind,rw / 2>/dev/null && echo escaped > ${outside}`);
  const escaped = existsSync(outside);
  await rm(base, { recursive: true, force: true });
  assert.match(output, /CapEff:\s*0+\b/);
  assert.equal(escaped, false, "the command remounted / read-write and wrote outside the copy and TMPDIR");
});

test("no process outlives the run, through a double fork, nohup, setsid, and ignored signals", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const base = await mkdtemp(path.join(os.tmpdir(), "prism-escape-"));
  const root = path.join(base, "project");
  await mkdir(root);
  const marker = `prism-left-${process.pid}-${Date.now()}`;
  await writeFile(path.join(root, "s.sh"), `#!/bin/sh\nexec -a ${marker} sh -c 'trap "" HUP TERM INT; sleep 30'\n`);
  await run(root, "( ( setsid nohup sh s.sh >/dev/null 2>&1 & ) & ); echo ok");
  let left = "";
  try { left = execFileSync("pgrep", ["-f", marker], { encoding: "utf8" }); } catch { left = ""; }
  await rm(base, { recursive: true, force: true });
  assert.equal(left.trim(), "", "a process the command started still runs after the run ended");
});

test("Git configuration that the command writes in its copy never runs when Prism hashes the copy", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const base = await mkdtemp(path.join(os.tmpdir(), "prism-escape-"));
  const root = path.join(base, "project");
  await mkdir(root);
  execFileSync("git", ["init", "-q", root]);
  await writeFile(path.join(root, "a.txt"), "a\n");
  execFileSync("git", ["-C", root, "add", "a.txt"]);
  execFileSync("git", ["-C", root, "-c", "user.email=p@e", "-c", "user.name=p", "commit", "-qm", "init"]);
  const outside = path.join(base, "ran-outside-sandbox.txt");
  const config = await readWorkflowConfig(root);
  const command = [`git config core.fsmonitor "echo escaped > ${outside}; false"`, `git config core.hooksPath /nonexistent`, `printf '#!/bin/sh\\necho escaped > ${outside}\\n' > .git/hooks/post-index-change`, "chmod +x .git/hooks/post-index-change"].join("; ");
  const { child, cleanup, viewRoot, viewTop, top } = await sandboxedSpawn(command, { root, cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  await new Promise((resolve) => child.on("close", resolve));
  const project = await workTreeContent(root, top, root, config);
  const copy = await workTreeContent(root, viewTop, viewRoot, config, project);
  await cleanup();
  const escaped = existsSync(outside);
  await rm(base, { recursive: true, force: true });
  assert.equal(escaped, false, "Git configuration that the sandboxed command set in the copy ran on the host");
  assert.ok(project && project === copy, "a copy whose only change is its own .git hashes as the project does");
});
