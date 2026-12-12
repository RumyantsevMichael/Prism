// Generated from src/server/hook-relay.mts by scripts/native-build/compile.mjs.
import { personalContext } from "./machine-environment.mjs";
import { Readable } from "node:stream";
import { pluginVersion } from "./plugin-root.mjs";
import { apartFolder, apartNotice, folderProblem, prepareApartFolder, reach, relayHello, sleep, timeoutReason, untrustedApartMessage } from "./relay-connection.mjs";
import { reviewAppDirectory, reviewAppDisabled } from "./review/review-app-discovery.mjs";
import { controlRequest } from "./review/review-app-client.mjs";
const REACH_MS = 3e3;
const STARTING_MS = 10 * 1e3;
const REFUSED_POLL_MS = 250;
const ANSWER_LIMIT = 64 * 1024 * 1024;
const CONNECTION_LOST = "Prism lost its connection to the personal server during this hook, so it cannot tell whether the hook finished.";
let apart = null;
function apartLines() {
  return apart ? [...apart.hint ? [apart.hint] : [], apart.notice] : [];
}
async function readInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
function isAntigravityHookInput(value) {
  return Boolean(
    value && typeof value === "object" && !Array.isArray(value) && typeof value.hookEventName === "string" && typeof value.conversationId === "string"
  );
}
function antigravityEventOf(input) {
  try {
    const value = JSON.parse(input);
    return isAntigravityHookInput(value) ? value.hookEventName : null;
  } catch {
    return null;
  }
}
function normalizeHookInput(raw) {
  if (!isAntigravityHookInput(raw)) return raw;
  const invocationNum = typeof raw.invocationNum === "number" ? raw.invocationNum : null;
  const hookEventName = raw.hookEventName === "PreInvocation" ? raw.invocationNum === 0 ? "UserPromptSubmit" : "PreInvocation" : raw.hookEventName;
  const cwd = typeof raw.cwd === "string" && raw.cwd.trim() ? raw.cwd : Array.isArray(raw.workspacePaths) && typeof raw.workspacePaths[0] === "string" && raw.workspacePaths[0].trim() ? raw.workspacePaths[0] : void 0;
  const normalized = {
    ...raw,
    antigravity: true,
    antigravity_event: raw.hookEventName,
    invocation_num: invocationNum,
    hook_event_name: hookEventName,
    session_id: raw.conversationId
  };
  if (raw.hookEventName === "SessionStart") {
    normalized.source = typeof raw.source === "string" && raw.source.trim() ? raw.source : "startup";
  }
  if (cwd !== void 0) normalized.cwd = cwd;
  if (typeof raw.lastUserInput === "string") normalized.prompt = raw.lastUserInput;
  if (raw.toolCall && typeof raw.toolCall === "object") {
    if (typeof raw.toolCall.name === "string") normalized.tool_name = raw.toolCall.name;
    if (raw.toolCall.args !== void 0) normalized.tool_input = raw.toolCall.args;
    if (typeof raw.toolCall.id === "string") normalized.tool_use_id = raw.toolCall.id;
  }
  if (Object.hasOwn(raw, "continuationActive")) normalized.stop_hook_active = raw.continuationActive === true;
  if (typeof raw.modelName === "string" && raw.modelName.trim()) normalized.model = raw.modelName.trim();
  if (typeof raw.transcriptPath === "string" && raw.transcriptPath.trim()) normalized.transcript_path = raw.transcriptPath;
  return normalized;
}
function formatAntigravityOutput(event, rawText) {
  let parsed = null;
  if (rawText && rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }
  if (event === "SessionStart" || event === "PreInvocation" || event === "PostInvocation") {
    if (Array.isArray(parsed?.injectSteps) && parsed.injectSteps.length > 0) {
      return `${JSON.stringify({ injectSteps: parsed.injectSteps })}
`;
    }
    const context = typeof parsed?.hookSpecificOutput?.additionalContext === "string" ? parsed.hookSpecificOutput.additionalContext : typeof parsed?.additionalContext === "string" ? parsed.additionalContext : "";
    if (context.trim()) {
      return `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] })}
`;
    }
    return "{}\n";
  }
  if (event === "PreToolUse") {
    const decision = parsed?.hookSpecificOutput?.permissionDecision ?? parsed?.decision;
    if (decision === "deny") {
      const reason = typeof parsed?.hookSpecificOutput?.permissionDecisionReason === "string" ? parsed.hookSpecificOutput.permissionDecisionReason : typeof parsed?.reason === "string" ? parsed.reason : "";
      return `${JSON.stringify(reason ? { decision: "deny", reason } : { decision: "deny" })}
`;
    }
    return `${JSON.stringify({ decision: "allow" })}
`;
  }
  if (event === "Stop") {
    if (parsed?.decision === "block" || parsed?.decision === "continue") {
      const reason = typeof parsed?.reason === "string" ? parsed.reason : "";
      return `${JSON.stringify(reason ? { decision: "continue", reason } : { decision: "continue" })}
`;
    }
    return "{}\n";
  }
  return "{}\n";
}
function eventOf(input) {
  try {
    const value = JSON.parse(input);
    if (typeof value?.hook_event_name === "string") return value.hook_event_name;
    return typeof value?.hookEventName === "string" ? value.hookEventName : null;
  } catch {
    return null;
  }
}
function hostSessionOf(input) {
  try {
    const value = JSON.parse(input);
    if (typeof value?.session_id === "string" && value.session_id) return value.session_id;
    if (typeof value?.conversationId === "string" && value.conversationId) return value.conversationId;
  } catch {
  }
  return process.env.CLAUDE_CODE_SESSION_ID || null;
}
const written = (stream, text) => new Promise((resolve) => {
  if (!text) {
    resolve();
    return;
  }
  stream.write(text, () => resolve());
});
async function finish(stdout, stderr, exitCode) {
  await written(process.stdout, stdout);
  await written(process.stderr, stderr);
  process.exit(exitCode);
}
async function runHookCommand(hook, main, textOf) {
  const input = await readInput();
  const agyEvent = antigravityEventOf(input);
  if (!personalContext && !reviewAppDisabled()) {
    const answer = await relayed(input, [{ hook, args: process.argv.slice(2) }]);
    if (answer) {
      const stdout = agyEvent ? formatAntigravityOutput(agyEvent, answer.stdout) : answer.stdout;
      await finish(stdout, answer.stderr, answer.exitCode);
      return;
    }
  }
  if (agyEvent) {
    const raw = textOf ? await textOf(Readable.from([input])).catch(() => "") : "";
    await written(process.stdout, formatAntigravityOutput(agyEvent, raw));
    return;
  }
  await main(Readable.from([input]));
}
async function runHookGroup(hooks, textOf) {
  const here = async (input2) => {
    const { configureRecordSync } = await import("./workflow/record-store-sync.mjs");
    configureRecordSync({ pullOnRead: false });
    const texts = await Promise.all(hooks.map((hook) => textOf(hook, Readable.from([input2])).catch(() => "")));
    const joined = joinHookOutputs(texts);
    const agyEvent = antigravityEventOf(input2);
    await finish(agyEvent ? formatAntigravityOutput(agyEvent, joined) : joined, "", 0);
  };
  if (personalContext || reviewAppDisabled()) {
    await here(await readInput());
    return;
  }
  const input = await readInput();
  const answer = await relayed(input, [{ hook: "run-hooks", args: hooks }], hooks.map((hook) => ({ hook, args: [] })));
  if (answer) {
    const agyEvent = antigravityEventOf(input);
    const stdout = agyEvent ? formatAntigravityOutput(agyEvent, answer.stdout) : answer.stdout;
    await finish(stdout, answer.stderr, answer.exitCode);
    return;
  }
  await here(input);
}
async function relayed(input, commands, fallback = null) {
  const started = Date.now();
  const directory = reviewAppDirectory();
  const problem = await folderProblem(directory);
  const waited = { starting: false };
  const startingUntil = eventOf(input) === "SessionStart" ? () => started + STARTING_MS : void 0;
  const until = () => started + REACH_MS;
  let reached = problem ? { apart: problem.reason } : await reach(directory, until, { startingUntil, waited });
  if (reached && "discovery" in reached) {
    const deadline = () => Math.max(until(), startingUntil?.() ?? 0);
    const ask = async (command) => {
      const hello = relayHello({ release: pluginVersion(), hostSession: hostSessionOf(input) });
      const body = { hello: { ...hello, context: { ...hello.context, arguments: command.args } }, hook: command.hook, input };
      for (; ; ) {
        try {
          const answer = await controlRequest(reached.discovery, "POST", "/control/hooks", body, null, { limit: ANSWER_LIMIT });
          const exitCode = Number.isSafeInteger(answer?.exitCode) ? answer.exitCode : 0;
          return { stdout: typeof answer?.stdout === "string" ? answer.stdout : "", stderr: typeof answer?.stderr === "string" ? answer.stderr : "", exitCode };
        } catch (error) {
          if (error.reachable && error.status === 503 && Date.now() < deadline()) {
            await sleep(REFUSED_POLL_MS);
            const next = await reach(directory, deadline);
            if (next && "discovery" in next) {
              reached = next;
              continue;
            }
          }
          if (fallback && error.reachable && error.status === 404) throw Object.assign(new Error(error.message), { missing: true });
          const message = error.reachable && typeof error.status === "number" ? error.message : CONNECTION_LOST;
          return { stdout: "", stderr: `${message}
`, exitCode: 0 };
        }
      }
    };
    const run = async (list) => joinAnswers(await Promise.all(list.map(ask)));
    try {
      return await run(commands);
    } catch (error) {
      if (!error?.missing || !fallback) throw error;
      return run(fallback);
    }
  }
  const reason = reached?.apart ?? timeoutReason(waited.starting && startingUntil ? STARTING_MS : REACH_MS);
  const folder = apartFolder();
  if (!await prepareApartFolder(folder)) return { stdout: "", stderr: `${untrustedApartMessage(directory, reason, folder)}
`, exitCode: 0 };
  process.env.PRISM_REVIEW_APP = "off";
  process.env.PRISM_REVIEW_APP_DIR = folder;
  apart = { notice: apartNotice(reason), hint: problem?.hint ?? null };
  return null;
}
const joinAnswers = (answers) => ({
  stdout: joinHookOutputs(answers.map((answer) => answer.stdout)),
  stderr: answers.map((answer) => answer.stderr).join(""),
  exitCode: answers.find((answer) => answer.exitCode !== 0)?.exitCode ?? 0
});
function joinHookOutputs(texts) {
  const given = texts.filter((text) => text && text.trim());
  if (given.length <= 1) return given[0] ?? "";
  const objects = [];
  for (const text of given) {
    try {
      const value = JSON.parse(text);
      if (value && typeof value === "object" && !Array.isArray(value)) objects.push(value);
    } catch {
    }
  }
  if (!objects.length) return "";
  const joined = {};
  const contexts = [];
  const blocks = [];
  const denials = [];
  const injectSteps = [];
  let specific = null;
  for (const object of objects) {
    for (const [key, value] of Object.entries(object)) {
      if (key === "hookSpecificOutput" && value && typeof value === "object") {
        const output = value;
        specific ??= {};
        for (const [name, field] of Object.entries(output)) {
          if (name === "additionalContext") {
            if (typeof field === "string" && field) contexts.push(field);
          } else if (name === "permissionDecision" && field === "deny") specific.permissionDecision = "deny";
          else if (name === "permissionDecisionReason") {
            if (output.permissionDecision === "deny" && typeof field === "string") denials.push(field);
          } else if (!Object.hasOwn(specific, name)) specific[name] = field;
        }
      } else if (key === "injectSteps" && Array.isArray(value)) {
        injectSteps.push(...value);
      } else if (key === "decision") {
        if (value === "block") {
          joined.decision = "block";
          if (typeof object.reason === "string") blocks.push(object.reason);
        } else if (!Object.hasOwn(joined, "decision")) joined.decision = value;
      } else if (key === "reason") {
        if (object.decision !== "block" && !Object.hasOwn(joined, "reason")) joined.reason = value;
      } else if (!Object.hasOwn(joined, key)) {
        joined[key] = value;
      }
    }
  }
  if (contexts.length) specific.additionalContext = contexts.join("\n\n");
  if (denials.length) specific.permissionDecisionReason = denials.join("\n");
  if (blocks.length) joined.reason = blocks.join("\n");
  if (injectSteps.length) joined.injectSteps = injectSteps;
  if (specific) joined.hookSpecificOutput = specific;
  return `${JSON.stringify(joined)}
`;
}
export {
  antigravityEventOf,
  apartLines,
  formatAntigravityOutput,
  isAntigravityHookInput,
  joinHookOutputs,
  normalizeHookInput,
  runHookCommand,
  runHookGroup
};
