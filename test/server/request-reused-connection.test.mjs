import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import test from "node:test";
import { request } from "./fixtures/workspace-view.mjs";

// The tests' request helper runs in the same process as the app it asks, and a synchronous Git command of a test blocks that process,
// so a kept-alive connection can run out of idle time while blocked, and the app closes it as the next request is sent on it.
test("a request sent on a kept-alive connection that the server closes once a blocked event loop runs again is answered", async (context) => {
  let served = 0;
  const server = http.createServer((incoming, response) => {
    served += 1;
    response.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  const url = `http://127.0.0.1:${server.address().port}/`;
  assert.equal((await request(url)).body, "ok");
  // A child process that runs past the time Node's server keeps an idle connection, 5 seconds and its grace of 1, blocks this event loop as execFileSync of a slow Git command does.
  execFileSync(process.execPath, ["-e", "const end = Date.now() + 6500; while (Date.now() < end);"]);
  const answer = await request(url);
  assert.deepEqual([answer.status, answer.body], [200, "ok"]);
  assert.equal(served, 2, "the server read each request once");
});
