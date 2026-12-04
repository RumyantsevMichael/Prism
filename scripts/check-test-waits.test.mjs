import assert from "node:assert/strict";
import test from "node:test";
import { compareKnown, findings, rawSleeps } from "./check-test-waits.mjs";

const found = (source) => findings(source, "test/server/example.test.mjs").map((item) => item.line);

test("a fixed sleep before a check is found, past blank lines and comments", () => {
  assert.deepEqual(found("await new Promise((resolve) => setTimeout(resolve, 300));\nassert.equal(value, 1);"), [1]);
  assert.deepEqual(found("await delay(300);\n\n// The page redraws.\nassert.ok(shown);"), [1]);
  assert.deepEqual(found("  await sleep(50);\n  assert.deepEqual(rows, []);"), [1]);
});

test("waitForTimeout is found wherever it is", () => {
  assert.deepEqual(found("await page.waitForTimeout(400);\nawait page.click('x');"), [1]);
});

test("a pause with its reason, a sleep inside a polling loop, and a sleep before an action are not found", () => {
  assert.deepEqual(found('await pause(500, "nothing may change");\nassert.equal(count, 1);'), []);
  assert.deepEqual(found("for (let tries = 0; tries < 40 && !ready(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));\nassert.ok(ready());"), []);
  assert.deepEqual(found("await new Promise((resolve) => setTimeout(resolve, 300));\nawait answer();"), []);
  assert.deepEqual(found("// await page.waitForTimeout(400);"), []);
});

test("every sleep outside the wait helpers is counted once per line, but not one written inside a string or a comment", () => {
  assert.deepEqual(rawSleeps("const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));"), [1]);
  assert.deepEqual(rawSleeps("x();\nwhile (!ready()) await new Promise((done) => setTimeout(done, 20));"), [2]);
  assert.deepEqual(rawSleeps('import { setTimeout as sleep } from "node:timers/promises";'), [1]);
  assert.deepEqual(rawSleeps("return new Promise((resolve) => {\n  setTimeout(resolve, ms);\n});"), [1]);
  assert.deepEqual(rawSleeps("return new Promise((resolve) => { setTimeout(resolve, ms); });"), [1]);
  assert.deepEqual(rawSleeps('"src/wait.ts": "export function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }",'), []);
  assert.deepEqual(rawSleeps("// await new Promise((resolve) => setTimeout(resolve, 50));"), []);
  assert.deepEqual(rawSleeps('await pause(500, "nothing may change");'), []);
});

test("a file may not gain a sleep over its known number, and one that loses a sleep is named so its number comes down", () => {
  const { over, under } = compareKnown({ "a.mjs": [3, 9], "b.mjs": [4], "c.mjs": [1] }, { "a.mjs": 1, "b.mjs": 2, "c.mjs": 1, "d.mjs": 2 });
  assert.deepEqual(over.map((item) => [item.file, item.line]), [["a.mjs", 3], ["a.mjs", 9]]);
  assert.deepEqual(under, [{ file: "b.mjs", count: 1, allowed: 2 }, { file: "d.mjs", count: 0, allowed: 2 }]);
});
