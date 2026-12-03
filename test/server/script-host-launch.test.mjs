import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { launchReviewApp } from "../../dist/server/review/review-app-client.mjs";
import { settled, WAIT_MS } from "./fixtures/wait.mjs";

// Windows Script Host's Run expands %NAME% in the command it is given, so a folder named with a defined variable, such as %USERNAME%,
// would be rewritten on its way to the starter, and the server would start from the wrong path or not through the script host at all.
const WINDOWS_ONLY = { skip: process.platform !== "win32" && "Windows Script Host runs on Windows only" };

async function percentFolder(context, label) {
  const folder = await mkdtemp(path.join(os.tmpdir(), `prism-${label}-%USERNAME%-`));
  context.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  return folder;
}

// An entry that reports which process started it and which launch variables reached it, then exits with a code of its own.
async function reportingEntry(folder) {
  const entry = path.join(folder, "entry.mjs");
  const report = path.join(folder, "report.json");
  await writeFile(entry, [
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(report)}, JSON.stringify({ ppid: process.ppid, launch: Object.keys(process.env).filter((name) => /^PRISM_LAUNCH_/i.test(name)) }));`,
    "process.exit(7);"
  ].join("\n"));
  return { entry, report };
}

const readReport = async (report) => JSON.parse(await readFile(report, "utf8"));

test("the server starts through the script host when its entry and the temporary folder hold %NAME%", WINDOWS_ONLY, async (context) => {
  assert.ok(process.env.USERNAME, "the runner defines USERNAME, so Run would expand it");
  const folder = await percentFolder(context, "entry");
  const { entry, report } = await reportingEntry(folder);
  // The pid file goes to the temporary folder, so that folder's name holds %USERNAME% too while the launch picks it.
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  process.env.TEMP = process.env.TMP = folder;
  let app;
  try {
    assert.equal(os.tmpdir(), folder);
    app = launchReviewApp({ directory: path.join(folder, "app"), entry });
  } finally {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  assert.ok(app, "the launch returns the app");
  let exit;
  app.once("exit", (code, signal) => { exit = { code, signal }; });
  // The starter's fallback waits ten seconds for a pid that never comes, so this waits longer than that.
  assert.deepEqual(await settled(() => exit, Boolean, { timeout: 3 * WAIT_MS }), { code: 7, signal: null }, "the app's own exit code arrives through the starter's exit file");
  const seen = await settled(() => readReport(report));
  // The starter, not this process, started the entry, so no fallback to the direct start happened.
  assert.notEqual(seen.ppid, process.pid);
  assert.ok(Number.isSafeInteger(app.pid) && app.pid > 0);
  assert.deepEqual(seen.launch, [], "the starter removes every launch variable before the server starts");
});

