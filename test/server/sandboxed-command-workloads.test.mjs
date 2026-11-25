import "./fixtures/no-host-path.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
// Ordinary test workloads run in Prism's sandbox: IPC, child processes, worker threads, loopback servers, npm, and Git in the copy.
import { platformSandboxStarts, sandboxedSpawn } from "../../dist/server/workflow/sandboxed-command.mjs";

const run = async (root, command) => {
  const { child, cleanup, started } = await sandboxedSpawn(command, { root, cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let output = "";
  child.stdout.on("data", (d) => { output += d; });
  child.stderr.on("data", (d) => { output += d; });
  const code = await new Promise((resolve) => child.on("close", resolve));
  await cleanup();
  return { code, output, started: started() };
};

async function project(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-workload-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "test"));
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "w", version: "1.0.0", type: "module", scripts: { test: "node --test test/" } }));
  await writeFile(path.join(root, "child.mjs"), 'process.on("message", (m) => { process.send({ echo: m }); process.exit(0); });\n');
  await writeFile(path.join(root, "test/ipc.test.mjs"), `import test from "node:test"; import assert from "node:assert"; import { fork, execFileSync } from "node:child_process";
test("fork with IPC", async () => { const c = fork(new URL("../child.mjs", import.meta.url)); const r = await new Promise((res, rej) => { c.on("message", res); c.on("error", rej); c.send("hi"); }); assert.deepEqual(r, { echo: "hi" }); });
test("spawn a child", () => { assert.equal(execFileSync(process.execPath, ["-e", "console.log(1+1)"], { encoding: "utf8" }).trim(), "2"); });
`);
  await writeFile(path.join(root, "test/net.test.mjs"), `import test from "node:test"; import assert from "node:assert"; import http from "node:http"; import { Worker } from "node:worker_threads"; import { writeFileSync, mkdtempSync } from "node:fs"; import os from "node:os"; import path from "node:path";
for (const host of ["127.0.0.1", "localhost", "::1"]) test("http on " + host, async () => { const s = http.createServer((q, r) => r.end("ok")); await new Promise((res) => s.listen(0, host, res)); const { port } = s.address(); const body = await (await fetch("http://" + (host === "::1" ? "[::1]" : host) + ":" + port)).text(); s.close(); assert.equal(body, "ok"); });
test("worker thread", async () => { const w = new Worker("postMessage(42)", { eval: true }); assert.equal(await new Promise((r) => w.on("message", r)), 42); });
test("tmpdir write", () => { const d = mkdtempSync(path.join(os.tmpdir(), "x-")); writeFileSync(path.join(d, "f"), "1"); });
test("project write", () => { writeFileSync(new URL("../out.txt", import.meta.url), "1"); });
`);
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "x"], { cwd: root });
  return root;
}

test("node --test suite with IPC, child processes, localhost servers runs in the sandbox", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const root = await project(t);
  const r = await run(root, `${process.execPath} --test test/`);
  assert.equal(r.code, 0, r.output);
});

test("npm test runs in the sandbox", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const root = await project(t);
  const r = await run(root, "npm test");
  assert.equal(r.code, 0, r.output);
});

test("git status runs in the copy", async (t) => {
  if (!await platformSandboxStarts()) return t.skip("no bwrap");
  const root = await project(t);
  const r = await run(root, "git status --porcelain && git log --oneline -1");
  assert.equal(r.code, 0, r.output);
});
