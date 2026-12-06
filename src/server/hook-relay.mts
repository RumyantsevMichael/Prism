// Under the personal server, this takes the context marker out of the environment before any of the hook's own code runs.
import { personalContext } from "./machine-environment.mjs";
import { Readable } from "node:stream";
import { pluginVersion } from "./plugin-root.mjs";
import { apartFolder, apartNotice, folderProblem, prepareApartFolder, reach, relayHello, sleep, timeoutReason, untrustedApartMessage } from "./relay-connection.mjs";
import { reviewAppDirectory, reviewAppDisabled } from "./review/review-app-discovery.mjs";
import { controlRequest } from "./review/review-app-client.mjs";

// Each hook command as the host runs it: a relay that sends its standard input to the person's personal server, which runs that hook of
// its own release in this session's context, and writes what the server's hook wrote and exits as it exited. A hook that can neither
// reach nor start the server within its time budget runs here, apart, with the apart folder as its state folder; only the session-start
// facts hook says so, through apartLines. A session's start is when a server most often starts, beside the host and every other hook, so
// a session-start hook waits longer for a start that is under way, and the plugin gives those hooks a host time limit that fits that wait.
// A hook that the personal server itself started, and PRISM_REVIEW_APP=off, run here as before.

const REACH_MS = 3000;
// How long a session-start hook waits for a start under way: a busy Windows machine took about four seconds from a relay's start to a
// listening server, and the hook still needs time to start Node and run, within the 15 seconds hooks.json gives each session-start hook.
const STARTING_MS = 10 * 1000;
const REFUSED_POLL_MS = 250;
const ANSWER_LIMIT = 64 * 1024 * 1024;
const CONNECTION_LOST = "Prism lost its connection to the personal server during this hook, so it cannot tell whether the hook finished.";

let apart: { notice: string; hint: string | null } | null = null;

/** The lines that a hook run apart adds once to its session's start context: the repair of a folder that is not private, then the notice. */
export function apartLines() {
  return apart ? [...(apart.hint ? [apart.hint] : []), apart.notice] : [];
}

async function readInput() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function eventOf(input: string) {
  try {
    const value = JSON.parse(input);
    return typeof value?.hook_event_name === "string" ? value.hook_event_name : null;
  } catch {
    return null;
  }
}

function hostSessionOf(input: string) {
  try {
    const value = JSON.parse(input);
    if (typeof value?.session_id === "string" && value.session_id) return value.session_id;
  } catch {}
  return process.env.CLAUDE_CODE_SESSION_ID || null;
}

const written = (stream: NodeJS.WriteStream, text: string) => new Promise<void>((resolve) => {
  if (!text) { resolve(); return; }
  stream.write(text, () => resolve());
});

async function finish(stdout: string, stderr: string, exitCode: number) {
  await written(process.stdout, stdout);
  await written(process.stderr, stderr);
  process.exit(exitCode);
}

/** Runs a hook command: relayed to the personal server, or here when the server started it, when it is turned off, or apart. */
export async function runHookCommand(hook: string, main: (input: NodeJS.ReadableStream) => Promise<unknown>) {
  if (personalContext || reviewAppDisabled()) {
    await main(process.stdin);
    return;
  }
  const started = Date.now();
  const input = await readInput();
  const directory = reviewAppDirectory();
  const problem = await folderProblem(directory);
  const waited = { starting: false };
  const startingUntil = eventOf(input) === "SessionStart" ? () => started + STARTING_MS : undefined;
  const until = () => started + REACH_MS;
  let reached = problem ? { apart: problem.reason } : await reach(directory, until, { startingUntil, waited });
  if (reached && "discovery" in reached) {
    const body = { hello: relayHello({ release: pluginVersion(), hostSession: hostSessionOf(input) }), hook, input };
    // A stopping server, such as one that moves to a newer release, refuses the hook before it runs, so the hook goes to the server that
    // answers next while its time budget lasts, the longer one of a session-start hook included.
    const deadline = () => Math.max(until(), startingUntil?.() ?? 0);
    for (;;) {
      try {
        const answer: any = await controlRequest(reached.discovery, "POST", "/control/hooks", body, null, { limit: ANSWER_LIMIT });
        const exitCode = Number.isSafeInteger(answer?.exitCode) ? answer.exitCode : 0;
        await finish(typeof answer?.stdout === "string" ? answer.stdout : "", typeof answer?.stderr === "string" ? answer.stderr : "", exitCode);
      } catch (error) {
        if (error.reachable && error.status === 503 && Date.now() < deadline()) {
          await sleep(REFUSED_POLL_MS);
          const next = await reach(directory, deadline);
          if (next && "discovery" in next) { reached = next; continue; }
        }
        // The server answered with a refusal, such as a hook it does not have, or the connection broke: the host's turn goes on either way.
        const message = error.reachable && typeof error.status === "number" ? error.message : CONNECTION_LOST;
        await finish("", `${message}\n`, 0);
      }
      return;
    }
  }
  const reason = reached?.apart ?? timeoutReason(waited.starting && startingUntil ? STARTING_MS : REACH_MS);
  const folder = apartFolder();
  if (!(await prepareApartFolder(folder))) {
    await finish("", `${untrustedApartMessage(directory, reason, folder)}\n`, 0);
    return;
  }
  process.env.PRISM_REVIEW_APP = "off";
  process.env.PRISM_REVIEW_APP_DIR = folder;
  apart = { notice: apartNotice(reason), hint: problem?.hint ?? null };
  await main(Readable.from([input]));
}
