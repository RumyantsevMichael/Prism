import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { anotherMachineClone, bareRemote, commitFiles, isolateGit, place } from "./fixtures/workspace-view.mjs";
import { settled } from "./fixtures/wait.mjs";

// The fixtures that stand in for another machine stay correct while this machine's servers push store writes in the background.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const quarantines = async (objects) => (await readdir(objects)).filter((name) => name.startsWith("tmp_objdir"));

test("another machine's clone does not copy the quarantine of a push the remote is still receiving", async (context) => {
  const where = await place(context);
  const bare = await bareRemote(where.parent, "store-remote.git");
  // The remote holds the next push in its quarantine until the test releases it.
  const release = path.join(where.parent, "release").replaceAll("\\", "/");
  const hook = path.join(bare, "hooks", "pre-receive");
  await writeFile(hook, `#!/bin/sh\nwhile [ ! -f "${release}" ]; do sleep 0.05; done\n`);
  await chmod(hook, 0o755);
  const work = path.join(where.parent, "store-remote.git.work");
  await commitFiles(work, { "artifacts/glossary.md": "# Glossary\n" }, "this machine's store write");
  const push = spawn("git", ["push", "-q", "origin", "HEAD:main"], { cwd: work, stdio: "ignore" });
  const pushed = new Promise((resolve) => push.once("exit", resolve));
  let landed;
  try {
    assert.equal((await settled(() => quarantines(path.join(bare, "objects")), (names) => names.length > 0)).length, 1, "the push waits in the remote's quarantine");
    const clone = anotherMachineClone(where, bare);
    assert.deepEqual(await quarantines(path.join(clone, ".git", "objects")), []);
  } finally {
    // The push ends before the place is removed, whatever the test found.
    await writeFile(release, "");
    landed = await pushed;
  }
  assert.equal(landed, 0);
});
