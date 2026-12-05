// Generated from src/server/hook-relay.mts by scripts/native-build/compile.mjs.
import { personalContext } from "./machine-environment.mjs";
import { Readable } from "node:stream";
import { pluginVersion } from "./plugin-root.mjs";
import { apartFolder, apartNotice, folderProblem, prepareApartFolder, reach, relayHello, timeoutReason, untrustedApartMessage } from "./relay-connection.mjs";
import { reviewAppDirectory, reviewAppDisabled } from "./review/review-app-discovery.mjs";
import { controlRequest } from "./review/review-app-client.mjs";
const REACH_MS = 3e3;
const STARTING_MS = 10 * 1e3;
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
  const started = Date.now();
  const input = await readInput();
  const directory = reviewAppDirectory();
  const problem = await folderProblem(directory);
  const waited = { starting: false };
  const startingUntil = eventOf(input) === "SessionStart" ? () => started + STARTING_MS : void 0;
  const reached = problem ? { apart: problem.reason } : await reach(directory, () => started + REACH_MS, { startingUntil, waited });
  if (reached && "discovery" in reached) {
    const body = { hello: relayHello({ release: pluginVersion(), hostSession: hostSessionOf(input) }), hook, input };
    try {
      const answer = await controlRequest(reached.discovery, "POST", "/control/hooks", body, null, { limit: ANSWER_LIMIT });
      const exitCode = Number.isSafeInteger(answer?.exitCode) ? answer.exitCode : 0;
      await finish(typeof answer?.stdout === "string" ? answer.stdout : "", typeof answer?.stderr === "string" ? answer.stderr : "", exitCode);
    } catch (error) {
      const message = error.reachable && typeof error.status === "number" ? error.message : CONNECTION_LOST;
      await finish("", `${message}
`, 0);
    }
    return;
  }
  const reason = reached?.apart ?? timeoutReason(waited.starting && startingUntil ? STARTING_MS : REACH_MS);
  const folder = apartFolder();
  if (!await prepareApartFolder(folder)) {
    await finish("", `${untrustedApartMessage(directory, reason, folder)}
`, 0);
    return;
  }
  process.env.PRISM_REVIEW_APP = "off";
  process.env.PRISM_REVIEW_APP_DIR = folder;
  apart = { notice: apartNotice(reason), hint: problem?.hint ?? null };
  await main(Readable.from([input]));
}
export {
  apartLines,
  runHookCommand
};
