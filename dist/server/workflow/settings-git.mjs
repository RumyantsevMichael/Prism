// Generated from src/server/workflow/settings-git.mts by scripts/native-build/compile.mjs.
import { execGit } from "../git.mjs";
import { lstat, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { reviewAppDirectory } from "../review/review-app-discovery.mjs";
import { gitCommandEnvironment } from "./record-store-sync.mjs";
import { withoutCredentials } from "./remote-url.mjs";
const GIT_TIMEOUT_MS = 12e4;
const OUTPUT_MAX = 4 * 1024 * 1024;
const ERRORS_MAX = 16 * 1024;
const HOOKS_FOLDER = "git-hooks-off";
class SettingsGitError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SettingsGitError";
    this.code = code;
  }
}
const hooksFolder = (env) => emptyHooksFolder(reviewAppDirectory(env));
async function emptyHooksFolder(directory) {
  const folder = path.join(directory, HOOKS_FOLDER);
  await mkdir(folder, { recursive: true, mode: 448 });
  const info = await lstat(folder);
  if (info.isSymbolicLink() || !info.isDirectory() || (await readdir(folder)).length > 0) {
    throw new SettingsGitError("git_hooks_unsafe", `Prism runs Git with hooks off through an empty folder ${HOOKS_FOLDER} in its application folder, which is no longer an empty folder, so it runs nothing.`);
  }
  return folder;
}
async function git(root, args, { input, connects = false, env = process.env } = {}) {
  const fixed = ["-c", `core.hooksPath=${await hooksFolder(env)}`, "-c", "core.fsmonitor=false", "-c", "protocol.ext.allow=never", "--literal-pathspecs", "-C", root];
  const environment = await gitCommandEnvironment(root, args, { connects });
  return new Promise((resolve) => {
    execGit([...fixed, ...args], { env: environment, timeout: GIT_TIMEOUT_MS, maxBuffer: OUTPUT_MAX, encoding: "buffer", input: input ?? "" }, (error, stdout, stderr) => {
      try {
        const errors = withoutCredentials(stderr.subarray(0, ERRORS_MAX).toString("utf8").trim());
        resolve({ ok: !error, stdout, text: stdout.toString("utf8").trim(), stderr: errors || (error ? withoutCredentials(String(error.message ?? "")).split("\n")[0] : "") });
      } catch (failure) {
        resolve({ ok: false, stdout: Buffer.alloc(0), text: "", stderr: `git ${args[0]} failed: ${failure.message}` });
      }
    });
  });
}
function validRefName(name) {
  if (typeof name !== "string" || name === "" || name.length > 255 || name === "@") return false;
  if (/[\u0000- \u007f~^:?*[\\]/.test(name)) return false;
  if (name.startsWith("-") || name.includes("..") || name.includes("@{") || name.includes("//") || name.endsWith("/") || name.endsWith(".")) return false;
  return name.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}
async function inGitWorkTree(root) {
  const result = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  return result.ok && result.text === "true";
}
async function checkoutBranch(root) {
  const result = await git(root, ["symbolic-ref", "--quiet", "HEAD"]);
  if (!result.ok || !result.text.startsWith("refs/heads/")) return null;
  const branch = result.text.slice("refs/heads/".length);
  return validRefName(branch) ? branch : null;
}
async function configValue(root, key) {
  const result = await git(root, ["config", "--get", key]);
  return result.ok ? result.text : null;
}
async function remotes(root) {
  const result = await git(root, ["remote"]);
  return result.ok ? result.text.split("\n").map((line) => line.trim()).filter(Boolean) : [];
}
async function upstreamOf(root, branch) {
  if (!validRefName(branch)) return null;
  const remote = await configValue(root, `branch.${branch}.remote`);
  const merge = await configValue(root, `branch.${branch}.merge`);
  if (!validRefName(remote) || !merge?.startsWith("refs/heads/")) return null;
  const upstream = merge.slice("refs/heads/".length);
  if (!validRefName(upstream) || !(await remotes(root)).includes(remote)) return null;
  return { remote, branch: upstream };
}
async function defaultBranch(root, branch) {
  const remote = (await upstreamOf(root, branch))?.remote ?? ((await remotes(root)).includes("origin") ? "origin" : null);
  if (!validRefName(remote)) return null;
  const result = await git(root, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]);
  const prefix = `refs/remotes/${remote}/`;
  if (!result.ok || !result.text.startsWith(prefix)) return null;
  const named = result.text.slice(prefix.length);
  return validRefName(named) ? named : null;
}
const IDENTITY_MISSING = `Git resolves no identity for Prism's clone of this repository, so Prism does not commit as anyone. Set one with git config --global user.name "Your Name" and git config --global user.email you@example.com, then save again.`;
function gitMessage(text) {
  return withoutCredentials(String(text ?? "").slice(0, ERRORS_MAX)).replace(/\r/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
}
export {
  IDENTITY_MISSING,
  SettingsGitError,
  checkoutBranch,
  defaultBranch,
  emptyHooksFolder,
  gitMessage,
  inGitWorkTree,
  upstreamOf,
  validRefName
};
