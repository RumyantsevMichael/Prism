import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeRuntime, manifestPath, project, oncePrepared } from "./fixtures/component-indexes.mjs";

// A retained baseline in a repository with components: its structural reports read its components.
process.env.PLUGIN_DATA ||= mkdtempSync(path.join(os.tmpdir(), "prism-component-baseline-analysis-data-"));
process.env.PRISM_NATIVE_ASSET_MANIFEST ||= manifestPath;
const { reportComplexUnits } = await import("../../dist/server/repository-intelligence/semantic-native-provider.mjs");
const { conservationStore } = await import("../../dist/server/conservation/conservation-store.mjs");

const capture = async (root) => (await conservationStore.capture(root)).snapshotId;

test("a structural report on a baseline reads the baseline's components and names the snapshot", async (t) => {
  const { root, storage, write } = await project(t);
  const { runtime, control } = await fakeRuntime(storage);
  const snapshotId = await capture(root);
  await write("packages/net/retry.ts", "export const removed = 1;\n");
  const report = await oncePrepared(() => reportComplexUnits({ projectRoot: root, snapshotId, filters: { paths: ["packages/net"] } }, { runtime, waitMs: 30000 }));
  assert.equal(report.snapshotId, snapshotId);
  assert.deepEqual(report.components.map((item) => [item.component, item.status]), [["root/net", "included"]]);
  assert.deepEqual(control.builds.map((build) => build.files), [["packages/net/retry.ts", "packages/net/timeout.ts"]]);
});
