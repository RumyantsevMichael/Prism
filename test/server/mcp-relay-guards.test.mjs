import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { APART, DIST, exists, fakeServer, hostEnv, project, relay, stateFolder } from "./fixtures/personal-server.mjs";
import { defer } from "./fixtures/teardown.mjs";

// How the plugin's MCP relay and the review app client decide whether to use, replace, or leave a running personal server,
// and what a relay does when a running server never answers.

const { createReviewAppClient } = await import(pathToFileURL(path.join(DIST, "server", "review", "review-app-client.mjs")).href);
const textItems = (message) => message.result.content.filter((item) => item.type === "text").map((item) => item.text);

test("a relay whose running server never answers runs its session apart once 5 seconds pass, and says why", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { answer: (entry) => entry.route === "/control/health" ? new Promise(() => {}) : null });
  const host = await relay(context, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const started = performance.now();
  const answer = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.ok(performance.now() - started >= 4000, "the relay waited for the server before it ran apart");
  assert.deepEqual(answer.message.result.structuredContent.artifacts, ["docs/notes.md"]);
  const note = textItems(answer.message).find((text) => APART.test(text));
  assert.equal(APART.exec(note ?? "")?.[1], "it did not answer or start within 5 seconds");
  assert.equal(fake.posted("/control/shutdown").length, 0, "a busy server is never replaced");
  assert.equal(fake.posted("/control/sessions").length, 0);
  assert.equal(await exists(folder.apart), true);
});

test("a review app client uses an app of its protocol whatever the app's release", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { pluginVersion: "0.0.1" });
  const client = createReviewAppClient({ directory: folder.directory, startTimeoutMs: 3000 });
  defer(context, () => client.close());
  await client.register(root);
  assert.equal(fake.posted("/control/shutdown").length, 0);
  assert.equal(fake.stopped(), false);
});

test("a review app client never replaces an app of an older protocol that the desktop app started", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const fake = await fakeServer(context, folder, { protocol: 1, startedBy: "desktop" });
  const client = createReviewAppClient({ directory: folder.directory, startTimeoutMs: 3000 });
  defer(context, () => client.close());
  await assert.rejects(client.register(root), /desktop app started is of an older protocol/);
  assert.equal(fake.posted("/control/shutdown").length, 0);
  assert.equal(fake.stopped(), false);
});
