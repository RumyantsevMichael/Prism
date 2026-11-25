import { execFile, spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Prism's own sandbox for a test command: bubblewrap on Linux and sandbox-exec on macOS, writing only under the project root and a
// fresh temporary folder that Prism passes as TMPDIR, with no network besides loopback.
// The command writes under the project root of a disposable view of the project, an overlay where bubblewrap offers one and otherwise
// a copy, so it may write test output in the project while the tested content stays the one Prism hashed before the run.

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

let overlays: Promise<boolean> | null = null;
// bubblewrap 0.11 and later mount a discarded overlay over a folder, which spares copying the project.
const bwrapOverlays = () => overlays ??= new Promise<boolean>((resolve) => {
  execFile("bwrap", ["--help"], { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => resolve(`${stdout}${stderr}`.includes("--tmp-overlay")));
});

// A copy of the project, cloned where the file system can, which the command writes in place of the project.
function copyProject(root: string, copy: string) {
  const args = process.platform === "darwin" ? ["-cR", `${root}/.`, copy] : ["-a", "--reflink=auto", `${root}/.`, copy];
  return new Promise<void>((resolve, reject) => {
    execFile("cp", args, { windowsHide: true, maxBuffer: 1024 * 1024 }, (error) => {
      if (!error || process.platform !== "darwin") { if (error) reject(error); else resolve(); return; }
      // A volume that cannot clone copies the files.
      execFile("cp", ["-R", `${root}/.`, copy], { windowsHide: true, maxBuffer: 1024 * 1024 }, (second) => second ? reject(second) : resolve());
    });
  });
}

function sandboxArguments(command: string, { root, view, temporary, cwd }: { root: string; view: string | null; temporary: string; cwd: string }): [string, string[]] {
  if (process.platform === "darwin") return ["/usr/bin/sandbox-exec", ["-p", SEATBELT_PROFILE, "-D", `ROOT=${view ?? root}`, "-D", `TMP=${temporary}`, "/bin/sh", "-c", command]];
  return ["bwrap", [
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    ...(view === null ? ["--overlay-src", root, "--tmp-overlay", root] : ["--bind", view, root]),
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
 * and cleanup removes the temporary folder and the project's disposable view once the command ended.
 */
export async function sandboxedSpawn(command: string, { root, cwd, env, stdio, detached }: { root: string; cwd: string; env: NodeJS.ProcessEnv; stdio: any; detached: boolean }) {
  const realRoot = await realpath(root);
  const realCwd = await realpath(cwd);
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-verify-")));
  let view: string | null = null;
  const cleanup = async () => {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
    if (view !== null) await rm(view, { recursive: true, force: true }).catch(() => {});
  };
  try {
    if (process.platform === "darwin" || !await bwrapOverlays()) {
      view = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-verify-project-")));
      await copyProject(realRoot, view);
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  // bubblewrap mounts the view at the project's own path, while sandbox-exec runs the command in the copy's matching folder.
  const inside = process.platform === "darwin" && view !== null ? path.join(view, path.relative(realRoot, realCwd)) : realCwd;
  const [file, args] = sandboxArguments(command, { root: realRoot, view, temporary, cwd: inside });
  const child = spawn(file, args, { cwd: inside, env: { ...env, TMPDIR: temporary, TMP: temporary, TEMP: temporary }, stdio, detached, windowsHide: true });
  return { child, cleanup };
}
