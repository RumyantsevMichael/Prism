// Generated from src/server/session/harness-sandbox.mts by scripts/native-build/compile.mjs.
import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { personalContext, sessionCommandEnvironmentOf } from "../machine-environment.mjs";
const result = (state, harness, source, inherited = false) => ({ state, harness, source, inherited });
async function harnessSandbox({ root, facts = {}, env = sessionCommandEnvironmentOf() ?? process.env, apart = personalContext }) {
  const harness = facts.name ?? null;
  const stated = env.PRISM_HARNESS_SANDBOX?.trim().toLowerCase();
  if (stated === "none") return result("none", harness, "environment");
  if (stated === "sandboxed") return result("sandboxed", harness, "environment");
  if (stated === "inherited") return result("sandboxed", harness, "environment", !apart);
  if (env.SANDBOX_RUNTIME === "1" || env.CODEX_SANDBOX) return result("sandboxed", harness, "inherited", !apart);
  if (facts.policy?.sandboxPolicy && typeof facts.policy.sandboxPolicy === "object") return policySandbox(harness, facts.policy.sandboxPolicy);
  if (facts.host === "claude-code") return claudeCodeSandbox(root, harness, env, apart);
  if (facts.host === "antigravity" || /\bantigravity\b/i.test(harness ?? "")) return result("unknown", harness, "none");
  return result("unknown", harness, "none");
}
function policySandbox(harness, sandboxPolicy) {
  const type = String(sandboxPolicy.type ?? "").toLowerCase().replace(/_/g, "-");
  return type === "danger-full-access" ? result("none", harness, "harness") : result("sandboxed", harness, "harness");
}
function managedSettings() {
  if (process.platform === "darwin") return ["/Library/Application Support/ClaudeCode/managed-settings.json"];
  if (process.platform === "win32") return [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "ClaudeCode", "managed-settings.json"), path.join(process.env.ProgramData ?? "C:\\ProgramData", "ClaudeCode", "managed-settings.json")];
  return ["/etc/claude-code/managed-settings.json"];
}
function claudeSettingsFiles(root, env = process.env) {
  const user = env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude");
  return [...managedSettings(), path.join(root, ".claude", "settings.local.json"), path.join(root, ".claude", "settings.json"), path.join(user, "settings.json")];
}
async function readSettings(file) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return error?.code === "ENOENT" || error?.code === "ENOTDIR" ? null : { unreadable: true };
  }
  try {
    return { settings: JSON.parse(text) };
  } catch {
    return { unreadable: true };
  }
}
async function claudeSettingsState(folder, env) {
  for (const file of claudeSettingsFiles(folder, env)) {
    const read = await readSettings(file);
    if (read === null) continue;
    if ("unreadable" in read) return "unknown";
    const sandbox = read.settings?.sandbox;
    if (sandbox && typeof sandbox === "object" && !Array.isArray(sandbox) && typeof sandbox.enabled === "boolean") return sandbox.enabled ? "sandboxed" : "none";
  }
  return "none";
}
const realFolder = (folder) => realpath(folder).catch(() => path.resolve(folder));
async function claudeCodeSandbox(root, harness, env, apart) {
  if (!apart && await parentHasSettingsFlag()) return result("unknown", harness, "settings");
  const folders = [...new Set(await Promise.all([env.CLAUDE_PROJECT_DIR?.trim() || null, apart ? null : process.cwd(), root].filter((item) => Boolean(item)).map(realFolder)))];
  const readings = await Promise.all(folders.map((folder) => claudeSettingsState(folder, env)));
  const [first] = readings;
  if (readings.some((reading) => reading !== first) || first === "unknown") return result("unknown", harness, "settings");
  return result(first, harness, "settings");
}
async function parentArguments() {
  const parent = process.ppid;
  if (!parent || parent <= 1) return null;
  if (process.platform === "linux") {
    try {
      return (await readFile(`/proc/${parent}/cmdline`, "utf8")).split("\0").filter(Boolean);
    } catch {
      return null;
    }
  }
  if (process.platform === "darwin") {
    return new Promise((resolve) => {
      execFile("ps", ["-o", "args=", "-p", String(parent)], { timeout: 5e3, windowsHide: true }, (error, stdout) => resolve(error ? null : stdout.trim().split(/\s+/)));
    });
  }
  return null;
}
async function parentHasSettingsFlag() {
  const args = await parentArguments();
  return Boolean(args?.some((arg) => arg === "--settings" || arg.startsWith("--settings=")));
}
function keptSandbox(sandbox) {
  if (sandbox.state === "none") return { kept: "none" };
  if (sandbox.inherited) return { kept: "inherited" };
  return { kept: null, reason: sandbox.state === "sandboxed" ? "sandboxed" : "unknown" };
}
function sandboxReasonText(reason, harness) {
  if (reason === "sandboxed") return `${harness ?? "The agent's harness"} runs its agent's commands in a sandbox, and Prism runs no sandbox of its own, so this command would run outside that sandbox with your rights.`;
  return `Prism cannot tell whether ${harness ?? "the agent's harness"} runs its agent's commands in a sandbox, and Prism runs no sandbox of its own, so this command would run outside any sandbox with your rights.`;
}
export {
  claudeSettingsFiles,
  harnessSandbox,
  keptSandbox,
  sandboxReasonText
};
