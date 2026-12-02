import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "./fixtures/isolated-env.mjs";
import { closeWithServers } from "./fixtures/repository-checkouts.mjs";
import { checkout, eventually, isolateGit, ok, remoteFile, syncedWorkspace } from "./fixtures/workspace-artifacts.mjs";

// A session context of the personal server gets the server's Git settings for its store clones only, in PRISM_STORE_GIT_ENV.
// A sync that the context hands to the detached handoff process when it ends must push with those settings too, since a container that
// authenticates Git through GIT_CONFIG_* would otherwise refuse the handed-off push.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const { syncRecordStoreNow } = await import("../../dist/server/workflow/record-store-sync.mjs");
const SERVER_PATH = fileURLToPath(new URL("../../dist/server/mcp.mjs", import.meta.url));
const NO_NATIVE_ASSETS = fileURLToPath(new URL("./fixtures/native-manifest-unavailable.json", import.meta.url));

test("a sync handed off when a context ends pushes with the server's store Git settings", { skip: process.platform === "win32" }, async (context) => {
  const place = await syncedWorkspace(context);
  const root = await checkout(place.a, "api");
  // The store Git setting is a hooks folder whose pre-push hook marks each push it sees, so the mark shows which push read the setting.
  const hooks = path.join(environment, "store-hooks");
  const marks = path.join(environment, "pushes-with-settings");
  await mkdir(hooks, { recursive: true });
  await writeFile(path.join(hooks, "pre-push"), `#!/bin/sh\necho pushed >> '${marks}'\n`);
  await chmod(path.join(hooks, "pre-push"), 0o755);
  const settings = JSON.stringify({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: hooks });
  // A context's own environment holds no Git setting given in the environment, only the variable that carries the server's.
  const own = Object.fromEntries(Object.entries(isolatedEnv({ PRISM_REVIEW_APP: "off", PRISM_NATIVE_ASSET_MANIFEST: NO_NATIVE_ASSETS, PRISM_REVIEW_APP_DIR: place.a.app, CLAUDE_PROJECT_DIR: root, PRISM_STORE_HANDOFF: "on", PRISM_STORE_GIT_ENV: settings }))
    .filter(([name]) => !/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(name)));
  const child = spawn(process.execPath, [SERVER_PATH], { cwd: root, env: own, stdio: ["pipe", "pipe", "ignore"] });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  context.after(closeWithServers(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }));
  const messages = [];
  readline.createInterface({ input: child.stdout }).on("line", (line) => messages.push(JSON.parse(line)));
  let next = 1;
  const request = (method, params) => {
    const id = next++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return eventually(() => messages.find((message) => message.id === id), 20000, `the response to request ${id}`);
  };
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2.1.316" } });
  ok(await request("tools/call", { name: "update_artifact", arguments: { projectRoot: root, operations: [{ op: "write", path: "docs/plans/foo/slice.md", content: "# Foo\n\nFirst.\n", expectedVersion: null }] } }));
  // Ended by force right after the write, the context runs none of its code, so only the handoff process can push the write.
  // The context may already have pushed something of its own, such as its checkout's registration, so only marks from here on count.
  await rm(marks, { force: true });
  child.kill("SIGKILL");
  await exited;
  await eventually(() => remoteFile(place.remote, "artifacts/plans/foo/slice.md") === "# Foo\n\nFirst.", 30000, "the handed-off sync pushing the write");
  assert.match(await readFile(marks, "utf8"), /pushed/, "the handed-off push ran with the server's store Git settings");
  // A sync waits for the store's sync lock, so once it ends, the handed-off sync has ended its own, and the test may remove the folder.
  assert.equal((await syncRecordStoreNow(place.storeA)).state, "ok");
});
