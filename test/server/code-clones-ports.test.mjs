import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { bareRemote, isolateGit } from "./fixtures/workspace-view.mjs";

// Two remotes that differ only by their port are two repositories, so each one gets a clone of its own.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const { createCodeClones } = await import("../../dist/server/review/code-clones.mjs");

// A smart-HTTP Git server over the bare repositories in root, on a port of its own.
async function gitServer(context, root) {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const child = spawn("git", ["http-backend"], { env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers["content-type"] ?? "", HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "", GIT_PROTOCOL: request.headers["git-protocol"] ?? "", REMOTE_ADDR: "127.0.0.1" } });
    request.pipe(child.stdin);
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.on("close", () => {
      const output = Buffer.concat(chunks);
      const end = output.indexOf("\r\n\r\n");
      const headers = {};
      let status = 200;
      for (const line of output.subarray(0, end).toString("latin1").split("\r\n")) {
        const [name, ...value] = line.split(":");
        if (name.toLowerCase() === "status") status = Number.parseInt(value.join(":"), 10);
        else headers[name] = value.join(":").trim();
      }
      response.writeHead(status, headers);
      response.end(output.subarray(end + 4));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test("two remotes that differ only by port get separate code clones, each with its own repository's files", async (context) => {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-code-ports-")));
  context.after(() => rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const roots = [path.join(parent, "first"), path.join(parent, "second")];
  for (const root of roots) await mkdir(root);
  await bareRemote(roots[0], "repo.git", { files: { "src/total.js": "export const total = 1;\n" } });
  await bareRemote(roots[1], "repo.git", { files: { "src/total.js": "export const total = 2;\n" } });
  const [first, second] = [await gitServer(context, roots[0]), await gitServer(context, roots[1])];
  const code = await createCodeClones({ directory: path.join(parent, "app") });
  assert.equal((await code.enable("w1", "api", `${first}/repo.git`)).state, "on");
  assert.equal((await code.enable("w1", "web", `${second}/repo.git`)).state, "on");
  assert.equal((await readdir(path.join(parent, "app", "code"))).filter((name) => name.endsWith(".git")).length, 2);
  assert.equal((await code.file("w1", "api", { branch: "main", path: "src/total.js" })).content, "export const total = 1;\n");
  assert.equal((await code.file("w1", "web", { branch: "main", path: "src/total.js" })).content, "export const total = 2;\n");
});
