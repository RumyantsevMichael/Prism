import assert from "node:assert/strict";
import test from "node:test";
import { control, hostEnv, project, readDiscovery, stateFolder } from "./fixtures/personal-server.mjs";
import { gone, runFrom, textItems } from "./fixtures/plugin-release.mjs";
import { harnessHome, hostOf } from "./fixtures/installed-releases.mjs";
import { settled } from "./fixtures/wait.mjs";

// Codex upgrades its Prism plugin as a session starts: the relay of the release it had runs while it installs the next one, removes the
// older release folder, and starts the relay of the newer release, so for a while two relays of two releases reach one personal server.
// That server stays the person's only one, moves to the newer release, answers both relays with it, and the older relay ends its session.

const OLDER = "0.0.1";
const NEWER = "0.0.2";
const MISMATCH = /^This session's Prism plugin is release /;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; } };
const sessions = async (discovery) => (await control(discovery, "/control/sessions")).body.sessions;

test("two relays of two releases during a Codex plugin upgrade share one personal server, which answers both at the newer release, and the older relay ends its session", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const home = await harnessHome(context, "codex");
  const older = await home.install(OLDER);
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root, ...home.env });

  // The relay of the release Codex had starts the personal server from its own folder.
  const before = await hostOf(context, older, { cwd: root, env });
  const first = await before.call("list_reviewable_artifacts", { projectRoot: root });
  assert.deepEqual(first.result?.structuredContent?.artifacts, ["docs/notes.md"], JSON.stringify(first));
  const started = await readDiscovery(folder.directory);
  assert.equal(started.pluginVersion, OLDER);

  // Codex installs the newer release, removes the older folder under the running relay and server, and starts the newer relay.
  const newer = await home.install(NEWER);
  const after = await hostOf(context, newer, { cwd: root, env });
  const answer = await after.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(answer.error, undefined, JSON.stringify(answer.error));
  assert.deepEqual(answer.result.structuredContent.artifacts, ["docs/notes.md"]);
  const moved = await readDiscovery(folder.directory);
  assert.equal(moved.pluginVersion, NEWER, "the server moved to the newer release");
  await gone(started.pid);

  // The older relay still works, through the newer server, and hears once that its release differs.
  const late = await before.call("list_reviewable_artifacts", { projectRoot: root });
  assert.equal(late.error, undefined, JSON.stringify(late.error));
  assert.deepEqual(late.result.structuredContent.artifacts, ["docs/notes.md"]);
  assert.ok(textItems(late).some((text) => MISMATCH.test(text)), "the older session is told its release differs");
  assert.equal((await readDiscovery(folder.directory)).pid, moved.pid, "no second server started");
  assert.equal((await sessions(moved)).length, 2);

  // Codex closes the older relay: it exits at once and its session ends, while the newer one keeps working.
  const closedAt = Date.now();
  assert.equal(await before.close(), 0);
  assert.ok(Date.now() - closedAt < 5000, `the older relay ended in ${Date.now() - closedAt} ms`);
  assert.equal((await settled(() => sessions(moved), (list) => list?.length === 1))?.length, 1, "the older relay's session ended");
  assert.deepEqual((await after.call("list_reviewable_artifacts", { projectRoot: root })).result.structuredContent.artifacts, ["docs/notes.md"]);
  assert.ok(alive(moved.pid));
});

test("the newer release's first hook, before any call, moves a server whose release folder Codex removed, and runs at the newer release", async (context) => {
  const folder = await stateFolder(context);
  const { root } = await project(context);
  const home = await harnessHome(context, "codex");
  const older = await home.install(OLDER);
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root, ...home.env });
  const before = await hostOf(context, older, { cwd: root, env });
  assert.deepEqual((await before.call("list_reviewable_artifacts", { projectRoot: root })).result?.structuredContent?.artifacts, ["docs/notes.md"]);
  const started = await readDiscovery(folder.directory);
  assert.equal(started.pluginVersion, OLDER);

  const newer = await home.install(NEWER);
  const hook = await runFrom(newer, { hook: "record-session-facts", input: { session_id: "codex-upgrade-1", cwd: root, hook_event_name: "SessionStart", source: "startup" }, env, cwd: root });
  assert.equal(hook.code, 0, hook.stderr);
  assert.equal(hook.stderr, "", "the hook ran rather than being refused");
  assert.ok(JSON.parse(hook.stdout).hookSpecificOutput, hook.stdout);
  assert.equal((await readDiscovery(folder.directory)).pluginVersion, NEWER, "the hook's server is of the newer release");
  await gone(started.pid);
});
