import assert from "node:assert/strict";
import { access, mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { defer, removeLast } from "./fixtures/teardown.mjs";

// The teardown helpers that every test uses to stop what it started before the folders it made are removed.

const exists = (target) => access(target).then(() => true, () => false);
const order = [];
let folder;

test("deferred steps run last first, and a folder given to removeLast is removed only after all of them", async (context) => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-teardown-")));
  await writeFile(path.join(folder, "file.txt"), "x");
  removeLast(context, folder);
  defer(context, async () => order.push(["first", await exists(folder)]));
  defer(context, async () => order.push(["second", await exists(folder)]));
});

test("after the test above, its steps ran in reverse while its folder still existed, and the folder is gone", async () => {
  assert.deepEqual(order, [["second", true], ["first", true]]);
  assert.equal(await exists(folder), false);
});

test("a failing step still lets the other steps and the folder removal run", async () => {
  const steps = [];
  let after;
  const context = { after: (hook) => { after = hook; } };
  const made = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-teardown-")));
  removeLast(context, made);
  defer(context, () => steps.push("first"));
  defer(context, () => { throw new Error("the second step failed"); });
  await assert.rejects(after(), /the second step failed/);
  assert.deepEqual(steps, ["first"]);
  assert.equal(await exists(made), false);
});
