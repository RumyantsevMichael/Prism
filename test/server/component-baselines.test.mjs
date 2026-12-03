import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FILES, fakeRuntime, manifestPath, project, oncePrepared } from "./fixtures/component-indexes.mjs";
import { READY_WAIT_MS } from "./fixtures/wait.mjs";

// Acceptance tests of components.md §20-§22 and §26 for the component-indexes contract, clause 22.
// Clauses 23 and 24 retained baseline analyses for change map comparisons, which Prism no longer makes.
process.env.PLUGIN_DATA ||= mkdtempSync(path.join(os.tmpdir(), "prism-component-baselines-data-"));
// The shared runtime never downloads assets in these tests; each test passes its own runtime.
process.env.PRISM_NATIVE_ASSET_MANIFEST ||= manifestPath;
const { searchRepositoryConcepts } = await import("../../dist/server/repository-intelligence/semantic-native-provider.mjs");
const { conservationStore } = await import("../../dist/server/conservation/conservation-store.mjs");

const ROOT_FILES = [".prism/workflow.md", "README.md"];
const NET_FILES = ["packages/net/retry.ts", "packages/net/timeout.ts"];
const APP_FILES = ["packages/app/client.ts"];
// Without a wait of its own, a search repeats until no component prepares, since one call waits at most 10 seconds.
const search = (root, runtime, input = {}, waitMs) => {
  const once = () => searchRepositoryConcepts({ projectRoot: root, query: "retry the request", ...input }, { runtime, waitMs: waitMs ?? READY_WAIT_MS });
  return waitMs === undefined ? oncePrepared(once) : once();
};
const capture = async (root) => (await conservationStore.capture(root)).snapshotId;

test("clause 22: a retained baseline is indexed per component and reuses a component index of the same content", async (t) => {
  const { root, storage, write } = await project(t);
  const { runtime, control } = await fakeRuntime(storage);
  const before = await capture(root);
  const retained = await search(root, runtime, { snapshotId: before });
  assert.deepEqual(control.builds.map((build) => build.files), [NET_FILES, APP_FILES, ROOT_FILES]);
  assert.deepEqual((retained.components ?? []).map((item) => [item.component, item.status]), [["root/root", "included"], ["root/net", "included"], ["root/app", "included"]]);
  assert.equal(retained.snapshotId, before);
  // The live project has the same content, so its components reuse the baseline's indexes.
  const live = await search(root, runtime);
  assert.equal(live.status, "ready");
  assert.equal(control.builds.length, 3);
  // A baseline taken after one package changed prepares only that package, and the live project then reuses it.
  await write("packages/app/client.ts", `${FILES["packages/app/client.ts"]}// changed\n`);
  const after = await capture(root);
  await search(root, runtime, { snapshotId: after });
  assert.deepEqual(control.builds.slice(3).map((build) => build.files), [APP_FILES]);
  await search(root, runtime);
  assert.equal(control.builds.length, 4);
  // A path scope selects the baseline's components as it selects the live project's.
  const scoped = await search(root, runtime, { snapshotId: after, filters: { paths: ["packages/net"] } });
  assert.deepEqual((scoped.components ?? []).map((item) => item.component), ["root/net"]);
});
