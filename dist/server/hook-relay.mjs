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
function eventOf(input) {
  try {
    const value = JSON.parse(input);
    return typeof value?.hook_event_name === "string" ? value.hook_event_name : null;
  } catch {
    return null;
  }
}
function hostSessionOf(input) {
  try {
    const value = JSON.parse(input);
    if (typeof value?.session_id === "string" && value.session_id) return value.session_id;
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
async function runHookCommand(hook, main) {
  if (personalContext || reviewAppDisabled()) {
    await main(process.stdin);
    return;
  }
  const input = await readInput();
  const answer = await relayed(input, [{ hook, args: process.argv.slice(2) }]);
  if (answer) {
    await finish(answer.stdout, answer.stderr, answer.exitCode);
    return;
  }
  await main(Readable.from([input]));
}
async function runHookGroup(hooks, textOf) {
  const here = async (input2) => {
    const { configureRecordSync } = await import("./workflow/record-store-sync.mjs");
    configureRecordSync({ pullOnRead: false });
    const texts = await Promise.all(hooks.map((hook) => textOf(hook, Readable.from([input2])).catch(() => "")));
    await finish(joinHookOutputs(texts), "", 0);
  };
  if (personalContext || reviewAppDisabled()) {
    await here(await readInput());
    return;
  }
  const input = await readInput();
  const answer = await relayed(input, [{ hook: "run-hooks", args: hooks }], hooks.map((hook) => ({ hook, args: [] })));
  if (answer) {
    await finish(answer.stdout, answer.stderr, answer.exitCode);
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
  if (specific) joined.hookSpecificOutput = specific;
  return `${JSON.stringify(joined)}
`;
}
export {
  apartLines,
  joinHookOutputs,
  runHookCommand,
  runHookGroup
};
