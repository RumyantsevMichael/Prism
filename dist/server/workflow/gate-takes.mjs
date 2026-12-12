// Generated from src/server/workflow/gate-takes.mts by scripts/native-build/compile.mjs.
import { readWorkspaceIdentity, workspaceLabel, hostLabel } from "../review/workspace-identity.mjs";
import { LAUNCH_ID_PATTERN } from "../session/launch-records.mjs";
import { environmentSessionLink, sessionLinkView } from "../session/session-links.mjs";
import { currentGateAsker, readGateAsker, takeGate } from "./gate-askers.mjs";
import { closeTakenGate, TAKEN_REASON } from "./state.mjs";
const TAKEN_NOTE = "Prism closed each answered gate as it gave you the answer, so none needs a resolve operation.";
const namedLaunch = (env) => typeof env.PRISM_LAUNCH === "string" && LAUNCH_ID_PATTERN.test(env.PRISM_LAUNCH) ? env.PRISM_LAUNCH : null;
async function localTaker(projectRoot, { harness, cloud, launched, launch = null, env = process.env }) {
  const { thisMachine } = await import("./gate-continuations.mjs");
  const [checkout, machineId] = await Promise.all([
    readWorkspaceIdentity(projectRoot).then(workspaceLabel, () => null),
    thisMachine(env).then((own) => own.id, () => null)
  ]);
  return { harness, machine: hostLabel(), machineId, checkout, cloud, launched: launched || launch !== null, launch: launch !== null && LAUNCH_ID_PATTERN.test(launch) ? launch : null };
}
async function callTaker(projectRoot, env = process.env) {
  const context = currentGateAsker();
  if (!context) return null;
  return localTaker(projectRoot, { harness: context.harness, cloud: context.cloud, launched: context.launch !== null, launch: context.launch ?? namedLaunch(env), env });
}
function hookTaker(projectRoot, hookInput, env = process.env, machineEnv = env) {
  const harness = hookInput?.antigravity === true || typeof hookInput?.conversationId === "string" && typeof hookInput?.hookEventName === "string" ? "Antigravity" : typeof hookInput?.turn_id === "string" && hookInput.turn_id ? "Codex" : "Claude Code";
  return localTaker(projectRoot, { harness, cloud: environmentSessionLink(env), launched: false, launch: namedLaunch(env), env: machineEnv });
}
async function continuationOf(projectRoot, key, taker, env = process.env) {
  if (taker.launch !== null) {
    const { launchContinues } = await import("../session/launched-sessions.mjs");
    const continued = await launchContinues({ ...env, PRISM_LAUNCH: taker.launch }).catch(() => null);
    if (continued && continued.gate === key.gate && (key.initiative === void 0 || continued.initiative === null || continued.initiative === key.initiative)) return continued.kind;
  }
  if (taker.cloud !== null) {
    const asker = await readGateAsker(projectRoot, key).catch(() => null);
    if (asker?.cloudLink && asker.cloudLink.kind === taker.cloud.kind && asker.cloudLink.id === taker.cloud.id) {
      const { readContinuation } = await import("./gate-continuations.mjs");
      const record = await readContinuation(projectRoot, key);
      if (record?.state === "delivered" && record.kind === "wake") return "wake";
    }
  }
  return null;
}
async function takeGateAnswers(projectRoot, keys, taker, { via, env = process.env }) {
  if (!taker) return;
  const { launch: _, ...session } = taker;
  for (const key of keys) {
    try {
      const continuation = await continuationOf(projectRoot, key, taker, env).catch(() => null);
      if (via === "read" && continuation === null) continue;
      const { take } = await takeGate(projectRoot, key, { ...session, via, continuation });
      if (key.initiative !== void 0) await closeTakenGate(projectRoot, key.initiative, key.gate, take.at);
    } catch {
    }
  }
}
const untakenAnswers = (answered) => answered.filter((gate) => gate?.reason !== TAKEN_REASON);
const answeredKey = (gate, initiative) => typeof initiative === "string" && initiative ? { initiative, gate: gate.id } : typeof gate.target === "string" && gate.target.startsWith("note-gate:") ? { gate: gate.id, target: gate.target } : { gate: gate.id };
async function takenOf(projectRoot, key, closed = null) {
  const take = (await readGateAsker(projectRoot, key).catch(() => null))?.taken ?? null;
  return takenView(take, closed);
}
function takenView(take, closed = null) {
  if (take) return { known: true, harness: take.harness, machine: take.machine, checkout: take.checkout, cloud: take.cloud !== null, session: sessionLinkView(take.cloud), via: take.via, continuation: take.continuation, at: take.at };
  if (closed?.reason === TAKEN_REASON) return { known: false, harness: null, machine: null, checkout: null, cloud: false, session: null, via: null, continuation: null, at: typeof closed.closedAt === "string" ? closed.closedAt : null };
  return null;
}
export {
  TAKEN_NOTE,
  TAKEN_REASON,
  answeredKey,
  callTaker,
  continuationOf,
  hookTaker,
  localTaker,
  takeGateAnswers,
  takenOf,
  takenView,
  untakenAnswers
};
