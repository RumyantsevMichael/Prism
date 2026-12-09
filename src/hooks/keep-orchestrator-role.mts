import { createHash } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Under the personal server, this takes the store Git settings the server handed this hook out of its environment, so no command it runs sees them.
import "../server/machine-environment.mjs";
import { runHookCommand } from "../server/hook-relay.mjs";

// An orchestrating session coordinates and leaves setup, design, implementation, review, triage, and ideation to child
// agents. This hook remembers which Claude Code executions loaded the orchestrate skill and refuses their own load of
// a skill that a child should run. A child agent is a separate execution, so its own load of the skill goes through.
const MAX_HOOK_INPUT_BYTES = 4 * 1024 * 1024;
const ORCHESTRATE = "orchestrate";
export const CHILD_SKILLS = new Set(["setup", "design", "implement", "review", "triage", "ideate"]);
const MARKER_FOLDER = "orchestrator-executions";
// A marker older than this belongs to a session that ended without a SessionEnd event.
const MARKER_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

async function readHookInput(input: any) {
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

const nonempty = (value: any) => (typeof value === "string" && value.trim() ? value : null);

// A Prism skill name as the host writes it, such as `prism:design`, reduced to `design`; a project-local or other
// plugin's skill of the same name is null, so the hook never refuses it.
export function prismSkill(name: string) {
  const value = nonempty(name)?.trim().replace(/^\//, "");
  if (!value) return null;
  const match = /^prism:([a-z][a-z0-9-]*)$/.exec(value);
  return match ? match[1] : null;
}

// A slash command typed as the prompt, such as `/prism:orchestrate reports`, names the skill the person invoked.
export function promptSkill(prompt: any) {
  const match = /^\s*\/prism:([a-z][a-z0-9-]*)(?:\s|$)/.exec(typeof prompt === "string" ? prompt : "");
  return match ? match[1] : null;
}

function markerPath(dataDirectory: any, hookInput: any) {
  const sessionId = nonempty(hookInput.session_id);
  if (!sessionId) return null;
  const execution = nonempty(hookInput.agent_id) ? `agent:${hookInput.agent_id}` : "root";
  const digest = createHash("sha256").update(`${sessionId}\n${execution}`).digest("hex");
  return path.join(dataDirectory, MARKER_FOLDER, digest);
}

async function isOrchestrating(marker: any) {
  try {
    return Date.now() - (await stat(marker)).mtimeMs < MARKER_LIFETIME_MS;
  } catch {
    return false;
  }
}

async function markOrchestrating(marker: any) {
  await mkdir(path.dirname(marker), { recursive: true });
  await writeFile(marker, "");
}

const deny = (skill: any) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: `This session orchestrates a Prism initiative, so it never runs ${skill} itself. Start a fresh child agent whose prompt asks it to use the prism:${skill} skill, and pass it the identifiers and folders orchestrate names.`
  }
});

export async function keepOrchestratorRole({ input = process.stdin, environment = process.env }: any = {}) {
  const hookInput = JSON.parse(await readHookInput(input));
  const dataDirectory = nonempty(environment.PLUGIN_DATA) || nonempty(environment.CLAUDE_PLUGIN_DATA);
  if (!dataDirectory) return null;
  const marker = markerPath(dataDirectory, hookInput);
  if (!marker) return null;
  const event = hookInput.hook_event_name;
  if (event === "SessionStart") {
    // A new or cleared conversation starts without a role; a resumed or compacted one keeps it.
    if (hookInput.source === "startup" || hookInput.source === "clear") await rm(marker, { force: true });
    return null;
  }
  if (event === "SessionEnd") {
    await rm(marker, { force: true });
    return null;
  }
  if (event === "UserPromptSubmit") {
    const skill = promptSkill(hookInput.prompt);
    // The person may switch roles by invoking a skill themselves; that invocation never passes through the tool.
    if (skill === ORCHESTRATE) await markOrchestrating(marker);
    else if (CHILD_SKILLS.has((skill as any))) await rm(marker, { force: true });
    return null;
  }
  if (event !== "PreToolUse" || hookInput.tool_name !== "Skill") return null;
  const skill = prismSkill(hookInput.tool_input?.skill);
  if (skill === ORCHESTRATE) {
    await markOrchestrating(marker);
    return null;
  }
  if (CHILD_SKILLS.has((skill as any)) && await isOrchestrating(marker)) return deny(skill);
  return null;
}

// What the hook writes for one input, returned rather than written, so a run of an event's hooks in one process can join their answers.
export async function hookText(input: NodeJS.ReadableStream) {
  const written: string[] = [];
  try {
    const output = await keepOrchestratorRole({ input });
    if (output) written.push(`${JSON.stringify(output)}\n`);
  } catch {
  }
  return written.join("");
}

async function main(input: NodeJS.ReadableStream) {
  const text = await hookText(input);
  if (text) process.stdout.write(text);
}

const modulePath = fileURLToPath(import.meta.url);
if (process.argv[1] && modulePath === path.resolve(process.argv[1])) {
  await runHookCommand("keep-orchestrator-role", main);
}
