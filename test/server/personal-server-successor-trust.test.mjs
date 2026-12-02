import assert from "node:assert/strict";
import { chmod, mkdir, symlink } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { POSIX, control, startApp, stateFolder } from "./fixtures/personal-server.mjs";
import { pluginCopy } from "./fixtures/plugin-release.mjs";

// A shutdown that names a successor plugin hands the next start to that plugin's code, so a folder or module of it that another user
// could change, or a link in it, is refused with the path and the rule it breaks, and the server keeps running.

const RULE = "The successor must be the absolute folder of a Prism plugin.";

async function refused(context, change) {
  const folder = await stateFolder(context);
  const discovery = await startApp(folder);
  const successor = await pluginCopy(context, "0.0.1");
  const broken = await change(successor);
  const answer = await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: true, successor } });
  assert.equal(answer.status, 400, answer.raw);
  assert.ok(answer.body.message.startsWith(`${RULE} `), answer.raw);
  assert.ok(answer.body.message.includes(broken), answer.raw);
  assert.equal((await control(discovery, "/control/health")).status, 200, "the server still runs");
  return answer.body.message;
}

test("a successor module that other users can write is refused", { skip: !POSIX }, async (context) => {
  const message = await refused(context, async (root) => {
    const module = path.join(root, "dist", "server", "review", "review-app-server.mjs");
    await chmod(module, 0o666);
    return module;
  });
  assert.match(message, /Other users can write to /);
});

test("a successor folder deep in its dist tree that other users can write is refused", { skip: !POSIX }, async (context) => {
  await refused(context, async (root) => {
    const deep = path.join(root, "dist", "server", "review");
    await chmod(deep, 0o777);
    return deep;
  });
});

test("a link in the successor's dist tree is refused", { skip: !POSIX }, async (context) => {
  await refused(context, async (root) => {
    const link = path.join(root, "dist", "server", "linked.mjs");
    await symlink(path.join(root, "dist", "server", "review-app.mjs"), link);
    return link;
  });
});

test("a successor whose modules only its owner can write is accepted", { skip: !POSIX }, async (context) => {
  const folder = await stateFolder(context);
  const discovery = await startApp(folder);
  const successor = await pluginCopy(context, "0.0.1");
  await mkdir(path.join(successor, "dist", "extra"), { mode: 0o755 });
  const answer = await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: true, successor } });
  assert.equal(answer.status, 200, answer.raw);
});
