import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractSpawnedSubagentIdsFromTranscript,
  issueAntigravityCallTicket,
  recordAntigravityLink,
  recordCallAgent,
  recordPendingAntigravitySpawn,
  unwrapAntigravityPrismTool
} from "../server/workflow/call-agent.mjs";
import { sessionHolder } from "../server/workflow/slice-claims.mjs";
import { normalizeHookInput, runHookCommand } from "../server/hook-relay.mjs";

const MAX_HOOK_INPUT_BYTES = 4 * 1024 * 1024;

async function readHookInput(input: any) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    const value = Buffer.from(chunk);
    size += value.byteLength;
    if (size > MAX_HOOK_INPUT_BYTES) throw new Error("The hook input is too large.");
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Claude Code runs this before it sends each Prism tool call and names agent_id only for a sub-agent's tool use,
// so the server, which receives only the tool use id, can tell that sub-agent's calls from its main agent's, and a call no hook recorded from both.
// Antigravity runs this on PreToolUse for Prism MCP calls (issuing single-use FIFO tickets) and on PostToolUse for invoke_subagent (linking child -> root conversations).
export async function recordCallAgentHook({ input = process.stdin, directory, linkDirectory }: any = {}) {
  const hookInput = normalizeHookInput(JSON.parse(await readHookInput(input)));
  if (hookInput.antigravity) {
    if (hookInput.hook_event_name === "PreToolUse") {
      const unwrapped = unwrapAntigravityPrismTool(hookInput.tool_name, hookInput.tool_input);
      if (!unwrapped) return false;
      const issued = await issueAntigravityCallTicket({
        conversationId: hookInput.conversationId,
        toolName: unwrapped.toolName,
        args: unwrapped.args,
        modelName: hookInput.model,
        cwd: hookInput.cwd,
        workspacePaths: hookInput.workspacePaths,
        ...(directory ? { callDirectory: directory } : {}),
        ...(linkDirectory ? { linkDirectory } : {})
      });
      return Boolean(issued);
    }
    if (hookInput.hook_event_name === "PostToolUse" && hookInput.tool_name === "invoke_subagent") {
      const parentId = typeof hookInput.conversationId === "string" ? hookInput.conversationId.trim() : "";
      if (!parentId) return false;
      const spawned = (await extractSpawnedSubagentIdsFromTranscript(hookInput.transcript_path, hookInput.tool_use_id))
        .filter((id) => id && id !== parentId);
      if (spawned.length) {
        for (const childId of spawned) {
          await recordAntigravityLink({
            childConversationId: childId,
            parentConversationId: parentId,
            ...(linkDirectory ? { directory: linkDirectory } : {})
          });
        }
        return true;
      }
      return recordPendingAntigravitySpawn({
        parentConversationId: parentId,
        workspacePaths: hookInput.workspacePaths,
        ...(linkDirectory ? { directory: linkDirectory } : {})
      });
    }
    return false;
  }
  if (hookInput.hook_event_name && hookInput.hook_event_name !== "PreToolUse") return false;
  const session = sessionHolder({ CLAUDE_CODE_SESSION_ID: hookInput.session_id });
  if (!session) return false;
  return recordCallAgent({ session, toolUseId: hookInput.tool_use_id, agentId: hookInput.agent_id, ...(directory ? { directory } : {}) });
}

// What the hook writes for one input, returned rather than written, so a run of an event's hooks in one process can join their answers.
export async function hookText(input: NodeJS.ReadableStream) {
  const written: string[] = [];
  try {
    await recordCallAgentHook({ input });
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
  await runHookCommand("record-call-agent", main, hookText);
}
