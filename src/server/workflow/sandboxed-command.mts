import { execFile, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Prism's own sandbox for a test command: bubblewrap on Linux and sandbox-exec on macOS, writing only under the project and a fresh
// temporary folder that Prism passes as TMPDIR, with no network besides loopback, no Unix socket, and on Linux no other process in view.
// The command writes in a disposable copy of the project's Git work tree, so it may write test output in the project while the tested
// content stays the one Prism hashed before the run; the caller compares the copy's tracked files afterwards.

const PROBE_TIMEOUT_MS = 10000;
let starts: Promise<boolean> | null = null;

/** Raised when Prism's sandbox could not be set up or did not start the command, which is no test failure. */
export class SandboxUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxUnavailable";
  }
}

function succeeds(file: string, args: string[], options: any = {}) {
  return new Promise<boolean>((resolve) => {
    const child = spawn(file, args, { stdio: ["ignore", "ignore", "ignore", ...(options.extra ?? [])], windowsHide: true });
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* It ended. */ } resolve(false); }, PROBE_TIMEOUT_MS);
    child.on("error", () => { clearTimeout(timer); resolve(false); });
    child.on("close", (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

const SEATBELT_PROBE = "(version 1)(allow default)";

// The syscall numbers of socket(2) and the audit architecture of each Linux platform Prism builds a filter for.
// io_uring_setup, io_uring_enter, and io_uring_register share their numbers on both, and are refused whole, since a ring creates sockets past socket(2).
const SECCOMP_ARCH: Record<string, { audit: number; socket: number; x32?: boolean }> = {
  x64: { audit: 0xc000003e, socket: 41, x32: true },
  arm64: { audit: 0xc00000b7, socket: 198 }
};
const IO_URING_FIRST = 425, IO_URING_LAST = 427;

/**
 * A classic BPF seccomp program that refuses socket(AF_UNIX, ...) with EPERM, as Claude Code's own sandbox blocks Unix sockets,
 * every io_uring call, and every system call of a foreign architecture or the x32 ABI, through which socketcall(2) could create one;
 * everything else runs.
 */
export function unixSocketFilter(arch = process.arch) {
  const target = SECCOMP_ARCH[arch];
  if (!target) return null;
  const LD_W_ABS = 0x20, JEQ = 0x15, JGE = 0x35, RET = 0x06;
  const ALLOW = 0x7fff0000, ERRNO_EPERM = 0x00050000 | 1;
  const program: [number, number, number, number][] = [];
  program.push([LD_W_ABS, 0, 0, 4]);
  // A foreign architecture jumps to the refusal at the end.
  program.push([JEQ, 0, 0, target.audit]);
  program.push([LD_W_ABS, 0, 0, 0]);
  if (target.x32) program.push([JGE, 0, 0, 0x40000000]);
  program.push([JEQ, 0, 0, IO_URING_FIRST]);
  program.push([JEQ, 0, 0, IO_URING_FIRST + 1]);
  program.push([JEQ, 0, 0, IO_URING_LAST]);
  program.push([JEQ, 0, 0, target.socket]);
  program.push([LD_W_ABS, 0, 0, 16]);
  program.push([JEQ, 0, 0, 1]);
  program.push([RET, 0, 0, ALLOW]);
  program.push([RET, 0, 0, ERRNO_EPERM]);
  const allow = program.length - 2, refuse = program.length - 1;
  // Each jump is relative to the next instruction.
  const jump = (at: number, to: number) => to - at - 1;
  program[1] = [JEQ, 0, jump(1, refuse), target.audit];
  let at = 3;
  if (target.x32) { program[at] = [JGE, jump(at, refuse), 0, 0x40000000]; at += 1; }
  for (const call of [IO_URING_FIRST, IO_URING_FIRST + 1, IO_URING_LAST]) { program[at] = [JEQ, jump(at, refuse), 0, call]; at += 1; }
  program[at] = [JEQ, 0, jump(at, allow), target.socket];
  program[at + 2] = [JEQ, jump(at + 2, refuse), jump(at + 2, allow), 1];
  const bytes = Buffer.alloc(program.length * 8);
  program.forEach(([code, jt, jf, k], index) => {
    bytes.writeUInt16LE(code, index * 8);
    bytes.writeUInt8(jt, index * 8 + 2);
    bytes.writeUInt8(jf, index * 8 + 3);
    bytes.writeUInt32LE(k >>> 0, index * 8 + 4);
  });
  return bytes;
}

async function withFilterFile<T>(run: (fd: number) => Promise<T>) {
  const filter = unixSocketFilter();
  if (!filter) throw new SandboxUnavailable(`Prism has no Unix socket filter for the ${process.arch} architecture.`);
  const folder = await mkdtemp(path.join(os.tmpdir(), "prism-seccomp-"));
  const file = path.join(folder, "filter.bpf");
  await writeFile(file, filter);
  const fd = openSync(file, "r");
  try { return await run(fd); }
  finally {
    closeSync(fd);
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

// The command keeps no capability, so even a server running as root gives it no way to remount or leave the sandbox.
const BWRAP_ISOLATION = ["--unshare-net", "--unshare-pid", "--unshare-ipc", "--new-session", "--die-with-parent", "--cap-drop", "ALL"];

/** Whether this machine can start the platform sandbox with every limit Prism applies, probed once per server. */
export function platformSandboxStarts() {
  starts ??= process.platform === "linux"
    ? withFilterFile((fd) => succeeds("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", ...BWRAP_ISOLATION, "--seccomp", "3", "true"], { extra: [fd] })).catch(() => false)
    : process.platform === "darwin" ? succeeds("/usr/bin/sandbox-exec", ["-p", SEATBELT_PROBE, "/usr/bin/true"])
    : Promise.resolve(false);
  return starts;
}

/** Make every later run of this server ask, as after the sandbox failed to start a command. */
export function markPlatformSandboxUnavailable() {
  starts = Promise.resolve(false);
}

// The profile allows everything but writes outside the copy, its temporary folder, and the devices every shell writes, any network
// but loopback, and every Unix socket.
const SEATBELT_PROFILE = [
  "(version 1)",
  "(allow default)",
  "(deny network*)",
  "(allow network* (remote ip \"localhost:*\"))",
  "(allow network* (local ip \"localhost:*\"))",
  "(deny network* (remote unix-socket))",
  "(deny network-outbound (remote unix-socket))",
  // Launch Services and launchctl start programs outside the sandbox on the command's behalf.
  "(deny process-exec* (literal \"/bin/launchctl\") (literal \"/usr/bin/open\") (literal \"/usr/bin/osascript\"))",
  "(deny mach-lookup (global-name \"com.apple.coreservices.launchservicesd\") (global-name-regex #\"^com\\.apple\\.lsd\\.\"))",
  "(deny file-write*)",
  "(allow file-write* (subpath (param \"ROOT\")) (subpath (param \"TMP\")) (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\") (regex #\"^/dev/fd/\") (regex #\"^/dev/ttys\"))"
].join("\n");

// A host's agent and bus sockets stay out of the command's environment, besides the filter that refuses any Unix socket.
const HOST_SOCKETS = /^(?:SSH_AUTH_SOCK|SSH_AGENT_PID|DBUS_\w+|DOCKER_HOST|GPG_AGENT_INFO|XDG_RUNTIME_DIR|WAYLAND_DISPLAY|DISPLAY)$/;

function copyTree(source: string, copy: string) {
  const args = process.platform === "darwin" ? ["-cR", `${source}/.`, copy] : ["-a", "--reflink=auto", `${source}/.`, copy];
  return new Promise<void>((resolve, reject) => {
    execFile("cp", args, { windowsHide: true, maxBuffer: 1024 * 1024 }, (error) => {
      if (!error) { resolve(); return; }
      if (process.platform !== "darwin") { reject(error); return; }
      // A volume that cannot clone copies the files.
      execFile("cp", ["-R", `${source}/.`, copy], { windowsHide: true, maxBuffer: 1024 * 1024 }, (second) => second ? reject(second) : resolve());
    });
  });
}

/** The top folder of the Git work tree that holds the project, which the disposable copy holds whole so Git works in it. */
function workTreeTop(root: string) {
  return new Promise<string>((resolve) => {
    execFile("git", ["-C", root, "rev-parse", "--show-toplevel"], { windowsHide: true, timeout: PROBE_TIMEOUT_MS }, (error, stdout) => resolve(error ? root : stdout.trim() || root));
  });
}

export interface SandboxedRun {
  child: any;
  /** Whether the sandbox started the command, known once the child closed. */
  started: () => boolean;
  /** The folder in the disposable copy that stands for the project root, and the copy's and the project's work tree tops, for comparing their content after the run. */
  viewRoot: string;
  viewTop: string;
  top: string;
  cleanup: () => Promise<void>;
}

/**
 * Spawn a shell command inside Prism's sandbox, in cwd, with env and a fresh TMPDIR; the returned child is the sandbox's own process.
 * It raises SandboxUnavailable when the copy cannot be made, and cleanup removes the temporary folder and the copy once the command ended.
 */
export async function sandboxedSpawn(command: string, { root, cwd, env, stdio, detached }: { root: string; cwd: string; env: NodeJS.ProcessEnv; stdio: any; detached: boolean }): Promise<SandboxedRun> {
  const realRoot = await realpath(root);
  const realCwd = await realpath(cwd);
  const top = await realpath(await workTreeTop(realRoot)).catch(() => realRoot);
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-verify-")));
  const view = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-verify-project-")));
  const cleanup = async () => {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
    await rm(view, { recursive: true, force: true }).catch(() => {});
  };
  try { await copyTree(top, view); }
  catch (error) {
    await cleanup();
    throw new SandboxUnavailable(`Prism could not copy the project for its sandbox: ${error.message}`);
  }
  const environment = { ...Object.fromEntries(Object.entries(env).filter(([name]) => !HOST_SOCKETS.test(name))), TMPDIR: temporary, TMP: temporary, TEMP: temporary };
  const viewRoot = path.join(view, path.relative(top, realRoot));
  if (process.platform === "darwin") {
    // sandbox-exec cannot mount the copy at the project's path, so the command runs in the copy's matching folder.
    const inside = path.join(view, path.relative(top, realCwd));
    const child = spawn("/usr/bin/sandbox-exec", ["-p", SEATBELT_PROFILE, "-D", `ROOT=${view}`, "-D", `TMP=${temporary}`, "/bin/sh", "-c", command], { cwd: inside, env: environment, stdio, detached, windowsHide: true });
    let spawned = true;
    child.on("error", () => { spawned = false; });
    return { child, started: () => spawned, viewRoot, viewTop: view, top, cleanup };
  }
  const filter = unixSocketFilter();
  if (!filter) { await cleanup(); throw new SandboxUnavailable(`Prism has no Unix socket filter for the ${process.arch} architecture.`); }
  const filterFile = path.join(temporary, ".prism-seccomp.bpf");
  await writeFile(filterFile, filter);
  const filterFd = openSync(filterFile, "r");
  await rm(filterFile, { force: true });
  const args = [
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--bind", view, top,
    "--bind", temporary, temporary,
    ...BWRAP_ISOLATION,
    "--seccomp", "3",
    "--json-status-fd", "4",
    "--chdir", realCwd,
    "--",
    "/bin/sh", "-c", command
  ];
  const child = spawn("bwrap", args, { cwd: realCwd, env: environment, stdio: [...stdio.slice(0, 3), filterFd, "pipe"], detached, windowsHide: true });
  closeSync(filterFd);
  // bubblewrap reports the command's process on its status descriptor once the sandbox is set up, so no report means it never started.
  let status = "";
  child.stdio[4]?.on("data", (chunk: Buffer) => { status += chunk.toString("utf8"); });
  return { child, started: () => status.includes("child-pid"), viewRoot, viewTop: view, top, cleanup };
}
