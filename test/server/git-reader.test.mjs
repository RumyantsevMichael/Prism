import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeGitReaders, execGit, execGitAsync, openGitReaders } from "../../dist/server/git.mjs";
import { defer, removeLast } from "./fixtures/teardown.mjs";

// The Git module answers a command that only reads objects from one cat-file process that stays open for the repository,
// and each answer must be the one that a new Git process for the command gives: its output, exit code, and error text.

// Git for Windows cannot read os.devNull as a configuration file, so an empty file stands for the global configuration.
const EMPTY_CONFIG = path.join(mkdtempSync(path.join(os.tmpdir(), "prism-git-reader-config-")), "config");
writeFileSync(EMPTY_CONFIG, "");
test.after(() => rmSync(path.dirname(EMPTY_CONFIG), { recursive: true, force: true }));
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: EMPTY_CONFIG };

function repository(context) {
  const root = mkdtempSync(path.join(os.tmpdir(), "prism-git-reader-"));
  removeLast(context, root);
  defer(context, () => closeGitReaders());
  const git = (...args) => execFileSync("git", args, { cwd: root, env: GIT_ENV }).toString();
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(root, "file.txt"), "one\n");
  git("add", "file.txt");
  git("commit", "-q", "-m", "first");
  return { root, git };
}

/** What a new Git process answers: its output, or its exit code, output, and error text. */
function direct(root, args, input) {
  try {
    return { stdout: execFileSync("git", args, { cwd: root, env: GIT_ENV, input, stdio: ["pipe", "pipe", "pipe"] }).toString() };
  } catch (error) {
    return { code: error.status, stdout: error.stdout.toString(), stderr: error.stderr.toString() };
  }
}

/** What execGit answers for the same command. */
function throughModule(root, args, input) {
  return new Promise((resolve) => execGit(args, { cwd: root, env: GIT_ENV, input }, (error, stdout, stderr) => resolve(error ? { code: error.code, stdout, stderr } : { stdout })));
}

test("a read that the reader answers gives the output, exit code, and error text of a new Git process", async (context) => {
  const { root } = repository(context);
  const commands = [
    [["cat-file", "-s", "HEAD:file.txt"]],
    [["cat-file", "-t", "HEAD"]],
    [["cat-file", "-e", "HEAD:file.txt"]],
    [["cat-file", "-e", "HEAD:missing.txt"]],
    [["cat-file", "blob", "HEAD:file.txt"]],
    [["cat-file", "blob", "HEAD"]],
    [["rev-parse", "--verify", "--quiet", "HEAD"]],
    [["rev-parse", "--verify", "--quiet", "no-such-branch"]],
    [["rev-parse", "--verify", "--quiet", "@{upstream}"]],
    [["-c", "core.quotePath=false", "cat-file", "-s", "HEAD:file.txt"]],
    [["cat-file", "--batch-check"], "HEAD\nHEAD:file.txt\nmissing\n"],
    [["cat-file", "--batch"], "HEAD:file.txt\nmissing\nHEAD\n"],
    [["cat-file", "--batch-check=%(objectname) %(objecttype)"], "HEAD\nmissing"],
    [["cat-file", "--batch-check"], "HEAD:file.txt\n@{upstream}:file.txt\n"]
  ];
  for (const [args, input] of commands) assert.deepEqual(await throughModule(root, args, input), direct(root, args, input), args.join(" "));
});

test("the reader sees each commit, packed ref, and repack that another Git process makes", async (context) => {
  const { root, git } = repository(context);
  const read = async () => (await execGitAsync(["cat-file", "blob", "HEAD:file.txt"], { cwd: root, env: GIT_ENV })).stdout;
  assert.equal(await read(), "one\n");
  writeFileSync(path.join(root, "file.txt"), "two\n");
  git("commit", "-q", "-am", "second");
  assert.equal(await read(), "two\n");
  git("pack-refs", "--all");
  writeFileSync(path.join(root, "file.txt"), "three\n");
  git("commit", "-q", "-am", "third");
  git("gc", "-q", "--prune=now");
  assert.equal(await read(), "three\n");
});

test("a command that writes, and a read the reader does not find, run as their own Git process", async (context) => {
  const { root } = repository(context);
  await execGitAsync(["update-ref", "refs/heads/copy", "HEAD"], { cwd: root, env: GIT_ENV });
  assert.equal((await execGitAsync(["rev-parse", "--verify", "--quiet", "copy"], { cwd: root, env: GIT_ENV })).stdout, direct(root, ["rev-parse", "HEAD"]).stdout);
  await assert.rejects(execGitAsync(["cat-file", "-s", "HEAD:missing.txt"], { cwd: root, env: GIT_ENV }), (error) => error.code === 128 && /missing\.txt/.test(error.stderr));
});

test("a folder that reads have finished with can be removed at once, as Windows allows only when no Git process holds it", async (context) => {
  const { root } = repository(context);
  const reads = Array.from({ length: 20 }, () => execGitAsync(["cat-file", "blob", "HEAD:file.txt"], { cwd: root, env: GIT_ENV }));
  for (const { stdout } of await Promise.all(reads)) assert.equal(stdout, "one\n");
  rmSync(root, { recursive: true, force: true });
  assert.equal(existsSync(root), false);
});

test("reads start one Git process for each reader, not one for each read", { skip: process.platform === "win32" && "the counting shim is a POSIX shell script" }, async (context) => {
  const { root } = repository(context);
  const shims = mkdtempSync(path.join(os.tmpdir(), "prism-git-shim-"));
  removeLast(context, shims);
  const log = path.join(shims, "starts.log");
  const real = execFileSync("sh", ["-c", "command -v git"], { env: GIT_ENV }).toString().trim();
  writeFileSync(path.join(shims, "git"), `#!/bin/sh\necho "$*" >> "${log}"\nexec "${real}" "$@"\n`);
  chmodSync(path.join(shims, "git"), 0o755);
  writeFileSync(log, "");
  const env = { ...GIT_ENV, PATH: `${shims}${path.delimiter}${process.env.PATH}` };
  // execFile and spawn look a program up on the PATH of the server's own process, so the shim is put first there for this test.
  const before = process.env.PATH;
  process.env.PATH = env.PATH;
  defer(context, () => { process.env.PATH = before; });
  for (let index = 0; index < 200; index += 1) {
    assert.equal((await execGitAsync(["cat-file", "blob", "HEAD:file.txt"], { cwd: root, env })).stdout, "one\n");
    assert.match((await execGitAsync(["cat-file", "-s", "HEAD:file.txt"], { cwd: root, env })).stdout, /^4\n$/);
  }
  const starts = readFileSync(log, "utf8").split("\n").filter(Boolean);
  assert.ok(starts.length <= 2, `400 reads started ${starts.length} Git processes: ${starts.slice(0, 5).join(" | ")}`);
  assert.ok(openGitReaders() >= 1);
});
