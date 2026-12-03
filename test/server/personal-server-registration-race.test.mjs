import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { hostEnv, project, relay, runHook, startApp, stateFolder } from "./fixtures/personal-server.mjs";
import { settled } from "./fixtures/wait.mjs";

// A session's start hooks run in the personal server, which keeps a hook running after its host stopped waiting for it, so the session's first
// call can arrive while a start hook is still confirming the new registration of the session's own repository name with the store's remote.

const startInput = (root) => ({ session_id: "registration-race", cwd: root, hook_event_name: "SessionStart", source: "startup" });

test("the first call waits for the registration that a session-start hook is still confirming, instead of refusing on it", async (context) => {
  const folder = await stateFolder(context);
  const { root, clone } = await project(context, { store: true });
  const remote = path.join(path.dirname(root), "store.git");
  // The store's clone already exists, and its remote answers each fetch slowly, as a remote on a slow runner does, so the confirming sync is still running when the call arrives.
  await mkdir(path.join(folder.directory, "stores"), { recursive: true, mode: 0o700 });
  const base = path.join(folder.directory, "stores", clone);
  execFileSync("git", ["clone", "-q", pathToFileURL(remote).href, base], { stdio: "pipe" });
  execFileSync("git", ["config", "remote.origin.uploadpack", "sleep 3; git-upload-pack"], { cwd: base, stdio: "pipe" });
  const env = hostEnv(folder, { CLAUDE_PROJECT_DIR: root });
  // The personal server already runs, so the hook reaches it within its start budget even on a slow runner, where starting the server first could
  // take longer than that budget and serve the hook apart, in a folder of its own.
  await startApp(folder, { CLAUDE_PROJECT_DIR: root });
  let ended = null;
  const hook = runHook("offer-prism", { input: startInput(root), env, cwd: root }).then((result) => { ended = result; return result; });
  const registering = path.join(base, ".prism-sync", "registering");
  const marked = await settled(() => readdir(registering).catch(() => []), (files) => files.includes("project.json"), { timeout: 30000 });
  assert.deepEqual(marked, ["project.json"], `the start hook marked its registration of the repository name pending${ended ? `; the hook ended with ${ended.code} after ${Math.round(ended.ms)} ms: ${(ended.stdout + ended.stderr).slice(0, 2000)}` : ""}`);
  const host = await relay(context, { cwd: root, env });
  assert.deepEqual(await readdir(registering), ["project.json"], "the call arrives while the registration is still pending");
  const answer = (await host.call("get_roadmap", { projectRoot: root })).message;
  assert.equal(answer.error, undefined, `the call was refused: ${answer.error?.message}`);
  assert.equal(answer.result.isError ?? false, false, answer.result.content?.[0]?.text);
  assert.equal(JSON.parse(answer.result.content[0].text).components.repository, "project", "the call reads the records of the registered name");
  assert.deepEqual(await readdir(registering), [], "the call answered once the registration was confirmed");
  assert.equal((await hook).code, 0);
  const pushed = execFileSync("git", ["ls-tree", "-r", "--name-only", "main"], { cwd: remote, encoding: "utf8" }).split("\n");
  assert.ok(pushed.includes("repositories/project.json"), "the hook's confirmed registration reached the store's remote");
});
