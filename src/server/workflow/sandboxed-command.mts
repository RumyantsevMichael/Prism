import { execFile, spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Prism's own sandbox for a test command: bubblewrap on Linux and sandbox-exec on macOS, writing only under the project root and a
// fresh temporary folder that Prism passes as TMPDIR, with no network besides loopback.

const PROBE_TIMEOUT_MS = 10000;
let starts: Promise<boolean> | null = null;

function succeeds(file: string, args: string[]) {
  return new Promise<boolean>((resolve) => {
    execFile(file, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (error) => resolve(!error));
  });
}

const SEATBELT_PROBE = "(version 1)(allow default)";

/** Whether this machine can start the platform sandbox, probed once per server. */
export function platformSandboxStarts() {
  starts ??= process.platform === "linux" ? succeeds("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--die-with-parent", "true"])
    : process.platform === "darwin" ? succeeds("/usr/bin/sandbox-exec", ["-p", SEATBELT_PROBE, "/usr/bin/true"])
    : Promise.resolve(false);
  return starts;
}

// The profile allows everything but writes outside the project, its temporary folder, and the devices every shell writes, and any network but loopback.
const SEATBELT_PROFILE = [
  "(version 1)",
  "(allow default)",
  "(deny network*)",
  "(allow network* (remote ip \"localhost:*\"))",
  "(allow network* (local ip \"localhost:*\"))",
  "(allow network* (remote unix-socket))",
  "(deny file-write*)",
  "(allow file-write* (subpath (param \"ROOT\")) (subpath (param \"TMP\")) (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\") (regex #\"^/dev/fd/\") (regex #\"^/dev/ttys\"))"
].join("\n");

function sandboxArguments(command: string, root: string, temporary: string, cwd: string): [string, string[]] {
  if (process.platform === "darwin") return ["/usr/bin/sandbox-exec", ["-p", SEATBELT_PROFILE, "-D", `ROOT=${root}`, "-D", `TMP=${temporary}`, "/bin/sh", "-c", command]];
  return ["bwrap", [
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--bind", root, root,
    "--bind", temporary, temporary,
    "--unshare-net",
    "--die-with-parent",
    "--chdir", cwd,
    "--",
    "/bin/sh", "-c", command
  ]];
}

/**
 * Spawn a shell command inside Prism's sandbox, in cwd, with env and a fresh TMPDIR; the returned child is the sandbox's own process,
 * and cleanup removes the temporary folder once the command ended.
 */
export async function sandboxedSpawn(command: string, { root, cwd, env, stdio, detached }: { root: string; cwd: string; env: NodeJS.ProcessEnv; stdio: any; detached: boolean }) {
  const realRoot = await realpath(root);
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-verify-")));
  const [file, args] = sandboxArguments(command, realRoot, temporary, cwd);
  const child = spawn(file, args, { cwd, env: { ...env, TMPDIR: temporary, TMP: temporary, TEMP: temporary }, stdio, detached, windowsHide: true });
  const cleanup = () => rm(temporary, { recursive: true, force: true }).catch(() => {});
  return { child, cleanup };
}
