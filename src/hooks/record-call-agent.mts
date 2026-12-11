import path from "node:path";
import { fileURLToPath } from "node:url";
import { recordCallAgent } from "../server/workflow/call-agent.mjs";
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
// It records every Prism tool use, naming the agent only for a sub-agent's, never refuses or delays the tool use beyond recording it, and prints nothing.
export async function recordCallAgentHook({ input = process.stdin, directory }: any = {}) {
  const hookInput = normalizeHookInput(JSON.parse(await readHookInput(input)));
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
