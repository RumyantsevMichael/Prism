import { execFile } from "node:child_process";
import { lstat, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { reviewAppDirectory } from "../review/review-app-discovery.mjs";
import { gitCommandEnvironment } from "./record-store-sync.mjs";
import { withoutCredentials } from "./remote-url.mjs";

// The Git reads of a checkout that the session server's settings read makes, and the parts that a settings save in Prism's own clone shares:
// the empty hooks folder that turns every hook off, Git's identity check, and the reasons that lose their credentials.
// Prism builds every argument itself and runs Git without a shell, no terminal prompt or SSH prompt can wait, and every message Git gives loses its credentials.

const GIT_TIMEOUT_MS = 120000;
const OUTPUT_MAX = 4 * 1024 * 1024;
const ERRORS_MAX = 16 * 1024;
const HOOKS_FOLDER = "git-hooks-off";

export class SettingsGitError extends Error {
  declare code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SettingsGitError";
    this.code = code;
  }
}

interface Result { ok: boolean; stdout: Buffer; text: string; stderr: string }

/** The empty hooks folder that every settings command runs with, created in Prism's application folder; a folder that holds anything, or is no folder, refuses. */
const hooksFolder = (env: NodeJS.ProcessEnv) => emptyHooksFolder(reviewAppDirectory(env));

/** The empty hooks folder in the application folder directory, made when missing; a folder that holds anything, or is no folder, refuses with git_hooks_unsafe. */
export async function emptyHooksFolder(directory: string) {
  const folder = path.join(directory, HOOKS_FOLDER);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const info = await lstat(folder);
  if (info.isSymbolicLink() || !info.isDirectory() || (await readdir(folder)).length > 0) {
    throw new SettingsGitError("git_hooks_unsafe", `Prism runs Git with hooks off through an empty folder ${HOOKS_FOLDER} in its application folder, which is no longer an empty folder, so it runs nothing.`);
  }
  return folder;
}

// One Git command in a checkout. The -c settings come after every configuration file, so they win over the checkout's own for this command only:
// no hook runs, no file system monitor command runs, and no remote helper that runs a command is used.
async function git(root: string, args: string[], { input, connects = false, env = process.env }: { input?: string; connects?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<Result> {
  const fixed = ["-c", `core.hooksPath=${await hooksFolder(env)}`, "-c", "core.fsmonitor=false", "-c", "protocol.ext.allow=never", "--literal-pathspecs", "-C", root];
  const environment = await gitCommandEnvironment(root, args, { connects });
  return new Promise<Result>((resolve) => {
    const child = execFile("git", [...fixed, ...args], { env: environment, timeout: GIT_TIMEOUT_MS, maxBuffer: OUTPUT_MAX, encoding: "buffer", windowsHide: true }, (error, stdout, stderr) => {
      try {
        const errors = withoutCredentials(stderr.subarray(0, ERRORS_MAX).toString("utf8").trim());
        resolve({ ok: !error, stdout, text: stdout.toString("utf8").trim(), stderr: errors || (error ? withoutCredentials(String(error.message ?? "")).split("\n")[0] : "") });
      } catch (failure) {
        resolve({ ok: false, stdout: Buffer.alloc(0), text: "", stderr: `git ${args[0]} failed: ${failure.message}` });
      }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

/**
 * Whether Git accepts a branch or remote name as a name, checked here rather than by a Git command so that a name never reaches one unchecked:
 * no leading "-" or ".", no "..", "@{", "//", control character, space, or any of ~^:?*[\, no trailing "/", ".", or ".lock", and not "@".
 */
export function validRefName(name: unknown): name is string {
  if (typeof name !== "string" || name === "" || name.length > 255 || name === "@") return false;
  if (/[\u0000- \u007f~^:?*[\\]/.test(name)) return false;
  if (name.startsWith("-") || name.includes("..") || name.includes("@{") || name.includes("//") || name.endsWith("/") || name.endsWith(".")) return false;
  return name.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** Whether root is inside a Git work tree. */
export async function inGitWorkTree(root: string) {
  const result = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  return result.ok && result.text === "true";
}

/** The branch the checkout is on, or null on a detached HEAD, outside Git, or for a name Prism does not accept. */
export async function checkoutBranch(root: string) {
  const result = await git(root, ["symbolic-ref", "--quiet", "HEAD"]);
  if (!result.ok || !result.text.startsWith("refs/heads/")) return null;
  const branch = result.text.slice("refs/heads/".length);
  return validRefName(branch) ? branch : null;
}

async function configValue(root: string, key: string) {
  const result = await git(root, ["config", "--get", key]);
  return result.ok ? result.text : null;
}

async function remotes(root: string) {
  const result = await git(root, ["remote"]);
  return result.ok ? result.text.split("\n").map((line) => line.trim()).filter(Boolean) : [];
}

/** The upstream of a branch as the checkout's own configuration names it, { remote, branch }, or null when it has none or names one Prism does not accept. */
export async function upstreamOf(root: string, branch: string | null) {
  if (!validRefName(branch)) return null;
  const remote = await configValue(root, `branch.${branch}.remote`);
  const merge = await configValue(root, `branch.${branch}.merge`);
  if (!validRefName(remote) || !merge?.startsWith("refs/heads/")) return null;
  const upstream = merge.slice("refs/heads/".length);
  if (!validRefName(upstream) || !(await remotes(root)).includes(remote)) return null;
  return { remote, branch: upstream };
}

/** The branch that the upstream remote's HEAD names, the upstream of the current branch or else origin, or null when Git does not know it. */
export async function defaultBranch(root: string, branch: string | null) {
  const remote = (await upstreamOf(root, branch))?.remote ?? ((await remotes(root)).includes("origin") ? "origin" : null);
  if (!validRefName(remote)) return null;
  const result = await git(root, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]);
  const prefix = `refs/remotes/${remote}/`;
  if (!result.ok || !result.text.startsWith(prefix)) return null;
  const named = result.text.slice(prefix.length);
  return validRefName(named) ? named : null;
}

/** The refusal when Git resolves no identity, which names the commands that set one. */
export const IDENTITY_MISSING = "Git resolves no identity for Prism's clone of this repository, so Prism does not commit as anyone. Set one with git config --global user.name \"Your Name\" and git config --global user.email you@example.com, then save again.";

/** A message of Git's without any user name, password, token, query string, or fragment of a URL in it, and without the control characters a remote could send, cut to a bounded length. */
export function gitMessage(text: string) {
  return withoutCredentials(String(text ?? "").slice(0, ERRORS_MAX)).replace(/\r/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
}
