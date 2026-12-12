// Generated from src/hooks/keep-orchestrator-role.mts by scripts/native-build/compile.mjs.
import { createHash } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../server/machine-environment.mjs";
import { normalizeHookInput, runHookCommand } from "../server/hook-relay.mjs";
import { reviewAppDirectory } from "../server/review/review-app-discovery.mjs";
const MAX_HOOK_INPUT_BYTES = 4 * 1024 * 1024;
const ORCHESTRATE = "orchestrate";
const CHILD_SKILLS = /* @__PURE__ */ new Set(["setup", "design", "implement", "review", "triage", "ideate"]);
const PRISM_SKILLS = /* @__PURE__ */ new Set([ORCHESTRATE, ...CHILD_SKILLS]);
const MARKER_FOLDER = "orchestrator-executions";
const MARKER_LIFETIME_MS = 7 * 24 * 60 * 60 * 1e3;
async function readHookInput(input) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    const value = Buffer.from(chunk);
    size += value.byteLength;
    if (size > MAX_HOOK_INPUT_BYTES) {
      throw new Error("The hook input is too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
const nonempty = (value) => typeof value === "string" && value.trim() ? value : null;
function prismSkill(name, { allowBare = false } = {}) {
  const value = nonempty(name)?.trim().replace(/^\//, "");
  if (!value) return null;
  const prefixed = /^prism:([a-z][a-z0-9-]*)$/.exec(value);
  if (prefixed) return prefixed[1];
  if (allowBare && PRISM_SKILLS.has(value)) return value;
  return null;
}
function promptSkill(prompt, { allowBare = false } = {}) {
  const text = typeof prompt === "string" ? prompt : "";
  const prefixed = /^\s*\/prism:([a-z][a-z0-9-]*)(?:\s|$)/.exec(text);
  if (prefixed) return prefixed[1];
  if (allowBare) {
    const bare = /^\s*\/([a-z][a-z0-9-]*)(?:\s|$)/.exec(text);
    if (bare && PRISM_SKILLS.has(bare[1])) return bare[1];
  }
  return null;
}
function markerPath(dataDirectory, hookInput) {
  const sessionId = nonempty(hookInput.session_id);
  if (!sessionId) return null;
  const execution = nonempty(hookInput.agent_id) ? `agent:${hookInput.agent_id}` : "root";
  const digest = createHash("sha256").update(`${sessionId}
${execution}`).digest("hex");
  return path.join(dataDirectory, MARKER_FOLDER, digest);
}
async function isOrchestrating(marker) {
  try {
    return Date.now() - (await stat(marker)).mtimeMs < MARKER_LIFETIME_MS;
  } catch {
    return false;
  }
}
async function markOrchestrating(marker) {
  await mkdir(path.dirname(marker), { recursive: true });
  await writeFile(marker, "");
}
const deny = (skill) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: `This session orchestrates a Prism initiative, so it never runs ${skill} itself. Start a fresh child agent whose prompt asks it to use the prism:${skill} skill, and pass it the identifiers and folders orchestrate names.`
  }
});
async function keepOrchestratorRole({ input = process.stdin, environment = process.env } = {}) {
  const hookInput = normalizeHookInput(JSON.parse(await readHookInput(input)));
  const dataDirectory = nonempty(environment.PLUGIN_DATA) || nonempty(environment.CLAUDE_PLUGIN_DATA) || (hookInput.antigravity ? reviewAppDirectory(environment) : null);
  if (!dataDirectory) return null;
  const marker = markerPath(dataDirectory, hookInput);
  if (!marker) return null;
  const event = hookInput.hook_event_name;
  const allowBare = hookInput.antigravity === true;
  if (event === "SessionStart") {
    if (hookInput.source === "startup" || hookInput.source === "clear") await rm(marker, { force: true });
    return null;
  }
  if (event === "SessionEnd") {
    await rm(marker, { force: true });
    return null;
  }
  if (event === "UserPromptSubmit") {
    const skill = promptSkill(hookInput.prompt, { allowBare });
    if (skill === ORCHESTRATE) await markOrchestrating(marker);
    else if (CHILD_SKILLS.has(skill)) await rm(marker, { force: true });
    return null;
  }
  if (event !== "PreToolUse") return null;
  let candidateNames = [];
  if (hookInput.tool_name === "Skill") candidateNames = [hookInput.tool_input?.skill];
  else if (hookInput.tool_name === "lookup_skill") candidateNames = [hookInput.tool_input?.skill_name];
  else if (hookInput.tool_name === "lookup_skills") candidateNames = Array.isArray(hookInput.tool_input?.skill_names) ? hookInput.tool_input.skill_names : [];
  else return null;
  const skills = candidateNames.map((entry) => prismSkill(String(entry ?? ""), { allowBare })).filter((value) => Boolean(value));
  if (skills.includes(ORCHESTRATE)) {
    await markOrchestrating(marker);
    return null;
  }
  const blocked = skills.find((skill) => CHILD_SKILLS.has(skill));
  if (blocked && await isOrchestrating(marker)) return deny(blocked);
  return null;
}
async function hookText(input) {
  const written = [];
  try {
    const output = await keepOrchestratorRole({ input });
    if (output) written.push(`${JSON.stringify(output)}
`);
  } catch {
  }
  return written.join("");
}
async function main(input) {
  const text = await hookText(input);
  if (text) process.stdout.write(text);
}
const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] && modulePath === path.resolve(process.argv[1])) {
  await runHookCommand("keep-orchestrator-role", main, hookText);
}
export {
  CHILD_SKILLS,
  hookText,
  keepOrchestratorRole,
  prismSkill,
  promptSkill
};
