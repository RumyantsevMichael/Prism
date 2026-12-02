import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { RELEASE, control, hello, hostEnv, project, readDiscovery, stateFolder } from "./fixtures/personal-server.mjs";
import { gone, pluginCopy, relayFrom, runFrom, startAppFrom } from "./fixtures/plugin-release.mjs";
import { settled } from "./fixtures/wait.mjs";

// A stopping personal server gives the calls and hooks in progress the person's drain time, two minutes unless their settings name
// another, before it reports one as lost, and every relay and prism restart-server waits that long and 15 seconds more for the next server.

const STOPPING = "This Prism server is stopping.";

// A hook that marks its start in the file PRISM_TEST_MARK names, holds for PRISM_TEST_HOLD_MS, and then writes one line.
const HOLDING_HOOK = `import { writeFileSync } from "node:fs";
writeFileSync(process.env.PRISM_TEST_MARK, "started");
await new Promise((resolve) => setTimeout(resolve, Number(process.env.PRISM_TEST_HOLD_MS)));
process.stdout.write("finished\\n");
`;

// The person's settings file in the server's state folder, with the server's own settings under `server`.
const writeServerSettings = (folder, server) => writeFile(path.join(folder.directory, "personal-settings.json"), `${JSON.stringify({ schemaVersion: 1, settings: {}, server })}\n`, { mode: 0o600 });

async function holding(context, folder, holdMs) {
  const copy = await pluginCopy(context, RELEASE, { hooks: { "hold-for-test": HOLDING_HOOK } });
  const discovery = await startAppFrom(copy, folder);
  const mark = path.join(folder.parent, `hook-started-${holdMs}`);
  const running = control(discovery, "/control/hooks", { method: "POST", timeoutMs: 300000, body: { hello: hello({ environment: { PRISM_TEST_MARK: mark, PRISM_TEST_HOLD_MS: String(holdMs) } }), hook: "hold-for-test", input: "{}" } });
  assert.equal(await settled(() => readFile(mark, "utf8").catch(() => null), "started"), "started");
  return { copy, discovery, running };
}

const stopping = (discovery) => settled(async () => (await control(discovery, "/control/sessions", { method: "POST", body: hello() }).catch(() => null))?.status, 503);

test("§1 §3 §4 by default a hook in progress gets more than 45 seconds, and a relay and prism restart-server wait for the next server", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const { copy, discovery, running } = await holding(context, folder, 50000);
  const host = await relayFrom(context, copy, { cwd: root, env: hostEnv(folder, { CLAUDE_PROJECT_DIR: root }) });
  const first = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(first.error, undefined, JSON.stringify(first.error));
  const restarted = runFrom(copy, { args: ["restart-server"], env: hostEnv(folder) });
  assert.equal(await stopping(discovery), 503, STOPPING);
  const during = await host.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(during.error, undefined, JSON.stringify(during.error));
  assert.deepEqual(during.result.structuredContent.artifacts, ["docs/notes.md"], "the relay waited past 45 seconds and sent the call to the next server");
  const answered = await running;
  assert.equal(answered.status, 200, answered.raw);
  assert.deepEqual(answered.body, { stdout: "finished\n", stderr: "", exitCode: 0 }, "the hook ended with its own answer after 50 seconds");
  const ran = await restarted;
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.stdout.trim(), `Restarted your personal Prism server at release ${RELEASE}; it ran release ${RELEASE}.`);
  await gone(discovery.pid);
  assert.notEqual((await readDiscovery(folder.directory)).pid, discovery.pid);
});

test("§1 §2 the person's drainSeconds ends a hook still running after it as a broken connection", async (context) => {
  const folder = await stateFolder(context);
  const { discovery, running } = await holding(context, folder, 30000);
  await writeServerSettings(folder, { drainSeconds: 5 });
  const stoppedAt = Date.now();
  assert.equal((await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: false } })).status, 200);
  const outcome = await running.then((answer) => answer.status === 200 ? "answered" : "refused", () => "broken");
  assert.equal(outcome, "broken");
  await gone(discovery.pid);
  assert.ok(Date.now() - stoppedAt < 20000, "the server ended after its 5 seconds, not after the 30-second hook");
});

test("§2 a drainSeconds outside 5 to 3600 or of another type counts as the default", async (context) => {
  for (const drainSeconds of [2, "60", 4000]) {
    const folder = await stateFolder(context);
    const { discovery, running } = await holding(context, folder, 8000);
    await writeServerSettings(folder, { drainSeconds });
    assert.equal((await control(discovery, "/control/shutdown", { method: "POST", body: { handoff: false } })).status, 200);
    const answered = await running;
    assert.equal(answered.status, 200, `${JSON.stringify(drainSeconds)}: ${answered.raw}`);
    assert.deepEqual(answered.body, { stdout: "finished\n", stderr: "", exitCode: 0 });
    await gone(discovery.pid);
  }
});
