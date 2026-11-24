import { execFile } from "node:child_process";
import { lstat, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { reviewAppDirectory } from "../review/review-app-discovery.mjs";
import { gitCommandEnvironment } from "./record-store-sync.mjs";
import { withoutCredentials } from "./remote-url.mjs";

// The Git commands that the review app's settings actions run in a checkout, and no others.
// Prism builds every argument itself and runs Git without a shell, every file path follows "--" and is read literally, the remote and branch come only from the checkout's own configuration,
// every hook is turned off through an empty hooks folder Prism owns, no terminal prompt or SSH prompt can wait, and every message Git gives loses its credentials.

const GIT_TIMEOUT_MS = 120000;
const OUTPUT_MAX = 4 * 1024 * 1024;
// The commits a push refusal names are listed whole, so their listing may be larger than any other command's output.
const LISTED_COMMITS_OUTPUT_MAX = 256 * 1024 * 1024;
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
async function hooksFolder(env: NodeJS.ProcessEnv) {
  const folder = path.join(reviewAppDirectory(env), HOOKS_FOLDER);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const info = await lstat(folder);
  if (info.isSymbolicLink() || !info.isDirectory() || (await readdir(folder)).length > 0) {
    throw new SettingsGitError("git_hooks_unsafe", `Prism runs Git with hooks off through an empty folder ${HOOKS_FOLDER} in its application folder, which is no longer an empty folder, so it runs nothing.`);
  }
  return folder;
}

// One Git command in a checkout. The -c settings come after every configuration file, so they win over the checkout's own for this command only:
// no hook runs, no file system monitor command runs, and no remote helper that runs a command is used.
async function git(root: string, args: string[], { input, connects = false, env = process.env, outputMax = OUTPUT_MAX }: { input?: string; connects?: boolean; env?: NodeJS.ProcessEnv; outputMax?: number } = {}): Promise<Result> {
  const fixed = ["-c", `core.hooksPath=${await hooksFolder(env)}`, "-c", "core.fsmonitor=false", "-c", "protocol.ext.allow=never", "--literal-pathspecs", "-C", root];
  const environment = await gitCommandEnvironment(root, args, { connects });
  return new Promise<Result>((resolve) => {
    const child = execFile("git", [...fixed, ...args], { env: environment, timeout: GIT_TIMEOUT_MS, maxBuffer: outputMax, encoding: "buffer", windowsHide: true }, (error, stdout, stderr) => {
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

/** The bytes of a configuration file at HEAD, or null when HEAD does not hold it or there is no HEAD. */
export async function committedContent(root: string, file: string) {
  const result = await git(root, ["cat-file", "blob", `HEAD:./${file}`]);
  return result.ok ? result.stdout : null;
}

// The commit a ref names, or null.
async function commitOf(root: string, ref: string) {
  const result = await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.ok && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(result.text) ? result.text : null;
}

const trackingRef = (upstream: { remote: string; branch: string }) => `refs/remotes/${upstream.remote}/${upstream.branch}`;

/** Whether the upstream, as this checkout last fetched or pushed it, holds the commit; false without an upstream. */
export async function upstreamHolds(root: string, commit: string, upstream: { remote: string; branch: string } | null) {
  if (!upstream) return false;
  const tracking = await commitOf(root, trackingRef(upstream));
  if (!tracking) return false;
  return (await git(root, ["merge-base", "--is-ancestor", commit, tracking])).ok;
}

/**
 * Commit only the given configuration files on the current branch with the person's message, as Git's own identity for the checkout, with hooks off:
 * a change the person staged or left in any other file stays where it was. Answers the new commit's id.
 * Refuses branch_detached on no branch, git_identity_missing when Git resolves no identity, and commit_failed with Git's message without credentials.
 */
export async function commitConfiguration(root: string, { message, files }: { message: string; files: string[] }) {
  // A commit of no path, or of a path other than the configuration's, is never made, since it would carry the person's other work.
  if (!files.length || files.some((file) => file !== ".prism/workflow.yaml" && file !== ".prism/workflow.md")) throw new SettingsGitError("commit_failed", "Prism commits only its configuration files, and none of them holds a change to commit.");
  if (!(await checkoutBranch(root))) throw new SettingsGitError("branch_detached", "The checkout is on no branch, so Prism has no branch to commit the configuration on. Check out a branch first.");
  for (const variable of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
    if (!(await git(root, ["var", variable])).ok) {
      throw new SettingsGitError("git_identity_missing", "Git resolves no identity for this checkout, so Prism does not commit as anyone. Set one with git config user.name \"Your Name\" and git config user.email you@example.com, then commit again.");
    }
  }
  // A new file is added first, since a commit of named paths only takes files Git already tracks; the person's other staged changes stay staged and out of the commit.
  const added: string[] = [];
  for (const file of files) {
    const tracked = await git(root, ["ls-files", "--", file]);
    if (tracked.ok && tracked.text === "" && (await lstat(path.join(root, file)).catch(() => null))) {
      const add = await git(root, ["add", "--", file]);
      if (!add.ok) throw new SettingsGitError("commit_failed", add.stderr || "Git could not add the configuration file.");
      added.push(file);
    }
  }
  const committed = await git(root, ["commit", "--only", "--no-verify", "--cleanup=whitespace", "--file=-", "--", ...files], { input: message });
  if (!committed.ok) {
    if (added.length) await git(root, ["rm", "--cached", "--quiet", "--", ...added]);
    throw new SettingsGitError("commit_failed", committed.stderr || "Git did not commit the configuration.");
  }
  const head = await commitOf(root, "HEAD");
  if (!head) throw new SettingsGitError("commit_failed", "Git committed the configuration but names no commit for HEAD.");
  return head;
}

/** Every commit that the given commit holds and the upstream, as this checkout last fetched it, lacks: { id, short, subject }, newest first. */
export async function unpushedCommits(root: string, commit: string, upstream: { remote: string; branch: string }) {
  const tracking = await commitOf(root, trackingRef(upstream));
  const range = tracking ? [commit, "--not", tracking] : [commit, "--not", `--remotes=${upstream.remote}`];
  const result = await git(root, ["log", "--format=%H%x00%h%x00%s", ...range, "--"], { outputMax: LISTED_COMMITS_OUTPUT_MAX });
  if (!result.ok) throw new SettingsGitError("push_failed", result.stderr || "Git could not list the commits to push.");
  return result.text.split("\n").filter(Boolean).map((line) => {
    const [id, short, subject] = line.split("\0");
    return { id, short, subject: subject ?? "" };
  });
}

/** The commit HEAD names, or null. */
export const headCommit = (root: string) => commitOf(root, "HEAD");

/** Whether the checkout's HEAD holds the commit. */
export async function branchHolds(root: string, commit: string) {
  const head = await commitOf(root, "HEAD");
  if (!head) return false;
  return head === commit || (await git(root, ["merge-base", "--is-ancestor", commit, head])).ok;
}

/**
 * Push the given commit, which the checkout's current branch holds, to the branch's upstream with the machine's Git credentials and hooks off.
 * The push sends that one branch and nothing else, whatever the person's configuration says: no tag through push.followTags and no submodule commit through push.recurseSubmodules.
 * Refuses push_failed with Git's message without credentials.
 */
export async function pushConfiguration(root: string, { commit, upstream }: { commit: string; upstream: { remote: string; branch: string } }) {
  const pushed = await git(root, ["push", "--no-verify", "--porcelain", "--no-follow-tags", "--recurse-submodules=no", "--", upstream.remote, `${commit}:refs/heads/${upstream.branch}`], { connects: true });
  if (!pushed.ok) throw new SettingsGitError("push_failed", pushed.stderr || "Git did not push the branch.");
  // A push of a commit id updates the remote-tracking ref Git keeps for the branch, so the checkout knows the upstream holds it.
  return { remote: upstream.remote, branch: upstream.branch };
}
