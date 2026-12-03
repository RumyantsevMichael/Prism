import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readServerSettings, updatePersonalSettings } from "../../dist/server/workflow/personal-settings.mjs";

// The server's own settings sit under `server` in personal-settings.json: Prism only reads them, a whole drainSeconds from 5 to 3600
// counts and anything else gives 120, and a change of the person's other settings keeps the object as it was.

async function folder(context) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prism-server-settings-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const settingsFile = (directory) => path.join(directory, "personal-settings.json");

test("drainSeconds counts only as a whole number from 5 to 3600", async (context) => {
  const directory = await folder(context);
  assert.deepEqual(await readServerSettings({ directory }), { drainSeconds: 120 }, "a missing file gives the default");
  const cases = [[5, 5], [3600, 3600], [300, 300], [4, 120], [3601, 120], [12.5, 120], ["60", 120], [null, 120], [true, 120]];
  for (const [value, expected] of cases) {
    await writeFile(settingsFile(directory), JSON.stringify({ schemaVersion: 1, settings: {}, server: { drainSeconds: value } }));
    assert.equal((await readServerSettings({ directory })).drainSeconds, expected, JSON.stringify(value));
  }
  for (const text of ["{ not json", JSON.stringify({ schemaVersion: 1, server: "fast" }), JSON.stringify({ schemaVersion: 9, server: { drainSeconds: 10 } })]) {
    await writeFile(settingsFile(directory), text);
    assert.equal((await readServerSettings({ directory })).drainSeconds, 120, text);
  }
});

test("a change of the person's other settings keeps the server object", async (context) => {
  const directory = await folder(context);
  const server = { drainSeconds: 300 };
  await writeFile(settingsFile(directory), JSON.stringify({ schemaVersion: 1, settings: {}, server }));
  await updatePersonalSettings({ reviewBrowser: "external" }, { env: { PRISM_REVIEW_APP_DIR: directory } });
  const written = JSON.parse(await readFile(settingsFile(directory), "utf8"));
  assert.deepEqual(written.server, server);
  assert.equal(written.settings.reviewBrowser.value, "external");
  assert.equal((await readServerSettings({ directory })).drainSeconds, 300);
});
