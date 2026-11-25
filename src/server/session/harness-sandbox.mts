import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Whether the harness that called verification runs its agent's commands in a sandbox, and whether Prism can keep that sandbox.
// A test command is code the agent may have written, so verification must never let a sandboxed agent run code outside its sandbox.

export type SandboxState = "none" | "sandboxed" | "unknown";
export type SandboxSource = "environment" | "inherited" | "harness" | "settings" | "none";
export type SandboxReason = "unknown" | "unavailable" | "limits";

export interface HarnessSandbox {
  state: SandboxState;
  harness: string | null;
  source: SandboxSource;
  /** True when the server itself runs inside the harness's sandbox, so a command it runs stays inside it. */
  inherited: boolean;
  /** Set when the harness's limits are narrower than Prism's sandbox, so Prism cannot keep them. */
  limits: boolean;
}

/** What the MCP server knows about its client: the harness's name, the host it maps to, and the sandbox policy it reported over MCP. */
export interface HarnessFacts {
  name?: string | null;
  host?: string | null;
  policy?: { sandboxPolicy?: any; sandboxCwd?: any } | null;
}

/** The Claude Code settings under sandbox that Prism's own sandbox keeps: any other key narrows the harness's sandbox beyond Prism's. */
const KEPT_CLAUDE_SETTINGS = new Set(["enabled", "autoAllowBashIfSandboxed", "allowUnsandboxedCommands", "failIfUnavailable"]);

const result = (state: SandboxState, harness: string | null, source: SandboxSource, extra: Partial<HarnessSandbox> = {}): HarnessSandbox => ({ state, harness, source, inherited: false, limits: false, ...extra });

/**
 * The calling harness's sandbox from the first source that answers: PRISM_HARNESS_SANDBOX in the server's environment, markers that
 * the server runs inside the harness's sandbox, a sandbox policy the harness sent over MCP, Claude Code's settings files, and otherwise unknown.
 */
export async function harnessSandbox({ root, facts = {}, env = process.env }: { root: string; facts?: HarnessFacts; env?: NodeJS.ProcessEnv }): Promise<HarnessSandbox> {
  const harness = facts.name ?? null;
  const stated = env.PRISM_HARNESS_SANDBOX?.trim().toLowerCase();
  if (stated === "none") return result("none", harness, "environment");
  if (stated === "sandboxed") return result("sandboxed", harness, "environment");
  if (stated === "inherited") return result("sandboxed", harness, "environment", { inherited: true });
  // Claude Code sets SANDBOX_RUNTIME in the commands it sandboxes and Codex sets CODEX_SANDBOX, so either in the server's own
  // environment shows that the harness started the server inside its sandbox.
  if (env.SANDBOX_RUNTIME === "1" || env.CODEX_SANDBOX) return result("sandboxed", harness, "inherited", { inherited: true });
  if (facts.policy?.sandboxPolicy && typeof facts.policy.sandboxPolicy === "object") return policySandbox(root, harness, facts.policy);
  if (facts.host === "claude-code") return claudeCodeSandbox(root, harness, env);
  return result("unknown", harness, "none");
}

/** Whether a folder holds a path, both real paths. */
function holds(folder: string, target: string) {
  const relative = path.relative(folder, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

// A Codex sandbox policy: full access runs without a sandbox, read-only is narrower than Prism's sandbox, and a workspace that does not
// hold the project lets the harness's agent write less than Prism's sandbox would let its command write.
function policySandbox(root: string, harness: string | null, { sandboxPolicy, sandboxCwd }: { sandboxPolicy?: any; sandboxCwd?: any }) {
  const type = String(sandboxPolicy.type ?? "").toLowerCase().replace(/_/g, "-");
  if (type === "danger-full-access") return result("none", harness, "harness");
  if (type === "read-only") return result("sandboxed", harness, "harness", { limits: true });
  if (type === "workspace-write") {
    const roots = [sandboxCwd, ...(Array.isArray(sandboxPolicy.writable_roots) ? sandboxPolicy.writable_roots : []), ...(Array.isArray(sandboxPolicy.writableRoots) ? sandboxPolicy.writableRoots : [])]
      .filter((item) => typeof item === "string" && path.isAbsolute(item));
    return result("sandboxed", harness, "harness", { limits: roots.length > 0 && !roots.some((item) => holds(path.resolve(item), root)) });
  }
  return result("sandboxed", harness, "harness");
}

/** The managed settings files of Claude Code on this platform, which take precedence over every other settings file. */
function managedSettings() {
  if (process.platform === "darwin") return ["/Library/Application Support/ClaudeCode/managed-settings.json"];
  if (process.platform === "win32") return [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "ClaudeCode", "managed-settings.json"), path.join(process.env.ProgramData ?? "C:\\ProgramData", "ClaudeCode", "managed-settings.json")];
  return ["/etc/claude-code/managed-settings.json"];
}

/** Claude Code's settings files in precedence order: managed settings, the project's local and shared settings, then the user's. */
export function claudeSettingsFiles(root: string, env: NodeJS.ProcessEnv = process.env) {
  const user = env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude");
  return [...managedSettings(), path.join(root, ".claude", "settings.local.json"), path.join(root, ".claude", "settings.json"), path.join(user, "settings.json")];
}

// A settings file that is absent counts as no settings; one that cannot be read or parsed leaves the sandbox unknown.
async function readSettings(file: string): Promise<{ settings: any } | { unreadable: true } | null> {
  let text;
  try { text = await readFile(file, "utf8"); }
  catch (error) { return error?.code === "ENOENT" || error?.code === "ENOTDIR" ? null : { unreadable: true }; }
  try { return { settings: JSON.parse(text) }; }
  catch { return { unreadable: true }; }
}

// One folder's reading of Claude Code's settings: sandboxed with or without narrower limits, none, or unknown for a file it cannot read.
async function claudeSettingsState(folder: string, env: NodeJS.ProcessEnv): Promise<{ state: SandboxState; limits: boolean }> {
  let enabled: boolean | null = null;
  let limits = false;
  for (const file of claudeSettingsFiles(folder, env)) {
    const read = await readSettings(file);
    if (read === null) continue;
    if ("unreadable" in read) return { state: "unknown", limits: false };
    const sandbox = read.settings?.sandbox;
    if (!sandbox || typeof sandbox !== "object" || Array.isArray(sandbox)) continue;
    if (enabled === null && typeof sandbox.enabled === "boolean") enabled = sandbox.enabled;
    if (Object.keys(sandbox).some((key) => !KEPT_CLAUDE_SETTINGS.has(key))) limits = true;
  }
  return enabled === true ? { state: "sandboxed", limits } : { state: "none", limits: false };
}

const realFolder = (folder: string) => realpath(folder).catch(() => path.resolve(folder));

/**
 * Claude Code reads its project settings in the folder it started in, which it names to the server as CLAUDE_PROJECT_DIR and starts
 * the server in, while the agent names the project root of a call; every such folder is read, and folders that disagree leave the sandbox unknown.
 */
async function claudeCodeSandbox(root: string, harness: string | null, env: NodeJS.ProcessEnv) {
  // Settings passed on Claude Code's command line override the files, and Prism cannot read them reliably, so the sandbox is unknown.
  if (await parentHasSettingsFlag()) return result("unknown", harness, "settings");
  const folders = [...new Set(await Promise.all([env.CLAUDE_PROJECT_DIR?.trim() || null, process.cwd(), root].filter((item): item is string => Boolean(item)).map(realFolder)))];
  const readings = await Promise.all(folders.map((folder) => claudeSettingsState(folder, env)));
  const [first] = readings;
  if (readings.some((reading) => reading.state !== first.state || reading.limits !== first.limits) || first.state === "unknown") return result("unknown", harness, "settings");
  return first.state === "sandboxed" ? result("sandboxed", harness, "settings", { limits: first.limits }) : result("none", harness, "settings");
}

/** The command-line arguments of the process that started this server, or null where they cannot be read. */
async function parentArguments(): Promise<string[] | null> {
  const parent = process.ppid;
  if (!parent || parent <= 1) return null;
  if (process.platform === "linux") {
    try { return (await readFile(`/proc/${parent}/cmdline`, "utf8")).split("\0").filter(Boolean); }
    catch { return null; }
  }
  if (process.platform === "darwin") {
    return new Promise((resolve) => {
      execFile("ps", ["-o", "args=", "-p", String(parent)], { timeout: 5000, windowsHide: true }, (error, stdout) => resolve(error ? null : stdout.trim().split(/\s+/)));
    });
  }
  return null;
}

async function parentHasSettingsFlag() {
  const args = await parentArguments();
  return Boolean(args?.some((arg) => arg === "--settings" || arg.startsWith("--settings=")));
}

/** How verification keeps a harness's sandbox: { kept } for a command that runs without asking, or { kept: null, reason } where Prism asks first. */
export async function keptSandbox(sandbox: HarnessSandbox, platformSandboxStarts: () => Promise<boolean>): Promise<{ kept: "none" | "inherited" | "prism"; reason?: undefined } | { kept: null; reason: SandboxReason }> {
  if (sandbox.state === "none") return { kept: "none" };
  if (sandbox.state === "unknown") return { kept: null, reason: "unknown" };
  if (sandbox.inherited) return { kept: "inherited" };
  if (sandbox.limits) return { kept: null, reason: "limits" };
  return await platformSandboxStarts() ? { kept: "prism" } : { kept: null, reason: "unavailable" };
}

/** Why Prism cannot keep the harness's sandbox, for the approval gate's context. */
export function sandboxReasonText(reason: SandboxReason, harness: string | null) {
  const who = harness ?? "The agent's harness";
  if (reason === "limits") return `${who} runs its agent's commands in a sandbox whose limits are narrower than the sandbox Prism can run a test command in, so Prism cannot keep them and would run this command outside any sandbox.`;
  if (reason === "unavailable") return `${who} runs its agent's commands in a sandbox, but this machine cannot start the sandbox Prism runs a test command in (bubblewrap on Linux, sandbox-exec on macOS), so Prism would run this command outside any sandbox.`;
  return `Prism cannot tell whether ${harness ?? "the agent's harness"} runs its agent's commands in a sandbox, so it cannot keep one and would run this command outside any sandbox.`;
}
