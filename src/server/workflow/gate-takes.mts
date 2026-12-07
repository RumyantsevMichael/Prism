import { readWorkspaceIdentity, workspaceLabel, hostLabel } from "../review/workspace-identity.mjs";
import { LAUNCH_ID_PATTERN } from "../session/launch-records.mjs";
import { environmentSessionLink, sessionLinkView, type SessionLink } from "../session/session-links.mjs";
import { currentGateAsker, readGateAsker, takeGate, type GateTake, type GateTarget } from "./gate-askers.mjs";
import { closeTakenGate, TAKEN_REASON } from "./state.mjs";

// A gate's answer is taken where Prism hands it to an agent: a wait's result, the Stop hook that continues a deferred wait, the prompt hook,
// and a continuation that was delivered or started. The take is kept in the gate's shared asker record, never on the gate,
// and an initiative's gate then closes with its answer and the take's reason, so no agent has to resolve it.

export { TAKEN_REASON };
/** What a wait's result says of an initiative's gates whose answers it returned. */
export const TAKEN_NOTE = "Prism closed each answered gate as it gave you the answer, so none needs a resolve operation.";

/** The session that takes an answer, described as an asker record describes an asker; it never names a harness session id other than a cloud session's. */
export type Taker = { harness: string | null; machine: string | null; machineId: string | null; checkout: string | null; cloud: SessionLink | null; launched: boolean };

const launchNamed = (env: NodeJS.ProcessEnv) => typeof env.PRISM_LAUNCH === "string" && LAUNCH_ID_PATTERN.test(env.PRISM_LAUNCH);

/** A session of this machine in this checkout: its harness label, this machine and its id, the checkout's label, and the cloud link and launch given. */
export async function localTaker(projectRoot: string, { harness, cloud, launched, env = process.env }: { harness: string | null; cloud: SessionLink | null; launched: boolean; env?: NodeJS.ProcessEnv }): Promise<Taker> {
  const { thisMachine } = await import("./gate-continuations.mjs");
  const [checkout, machineId] = await Promise.all([
    readWorkspaceIdentity(projectRoot).then(workspaceLabel, () => null),
    thisMachine(env).then((own) => own.id, () => null)
  ]);
  return { harness, machine: hostLabel(), machineId, checkout, cloud, launched };
}

/** The session of the current tool call, as an asker record of a gate it asked would name it; null outside a tool call. */
export async function callTaker(projectRoot: string, env: NodeJS.ProcessEnv = process.env) {
  const context = currentGateAsker();
  if (!context) return null;
  return localTaker(projectRoot, { harness: context.harness, cloud: context.cloud, launched: context.launch !== null || launchNamed(env), env });
}

/** The session of a hook input: Codex when the input names a turn, Claude Code otherwise, with the cloud link and launch its environment names. */
// machineEnv names the review app folder that holds this machine's id, when it differs from the hook's environment.
export function hookTaker(projectRoot: string, hookInput: any, env: NodeJS.ProcessEnv = process.env, machineEnv: NodeJS.ProcessEnv = env) {
  const harness = typeof hookInput?.turn_id === "string" && hookInput.turn_id ? "Codex" : "Claude Code";
  return localTaker(projectRoot, { harness, cloud: environmentSessionLink(env), launched: launchNamed(env), env: machineEnv });
}

/** The asker of a gate as its asker record names it, which a wake or a resume continues; null when the record names no asker. */
export async function askerTaker(projectRoot: string, key: GateTarget): Promise<Taker | null> {
  const read = await readGateAsker(projectRoot, key);
  if (!read.known) return null;
  return { harness: read.harness, machine: read.machine, machineId: read.machineId, checkout: read.checkout, cloud: read.cloudLink, launched: read.launched };
}

/**
 * Takes each gate's answer for the taker, how it reached the session, and, for a continuation, its kind: the first take of each gate is kept
 * in its shared asker record, and an initiative's gate that is still pending then closes with its answer. A failure never fails the caller,
 * since the answer already reached the session.
 */
export async function takeGateAnswers(projectRoot: string, keys: GateTarget[], taker: Taker | null, { via, continuation = null }: { via: GateTake["via"]; continuation?: GateTake["continuation"] }) {
  if (!taker) return;
  for (const key of keys) {
    try {
      const { take } = await takeGate(projectRoot, key, { ...taker, via, continuation: via === "continuation" ? continuation : null });
      if (key.initiative !== undefined) await closeTakenGate(projectRoot, key.initiative, key.gate, take.at);
    } catch {
      // The gate then stays as it was, and the answer lists under Answered until another place takes it.
    }
  }
}

/** The key of an answered gate item as a wait or a hook hands it over: an initiative's gate, a question gate by its target, or an approval gate. */
export const answeredKey = (gate: any, initiative?: string | null): GateTarget => typeof initiative === "string" && initiative
  ? { initiative, gate: gate.id }
  : typeof gate.target === "string" && gate.target.startsWith("note-gate:") ? { gate: gate.id, target: gate.target } : { gate: gate.id };

/**
 * Who took a gate's answer as Attention reads it: null without a take, else { known, harness, machine, checkout, cloud, session, via, continuation, at },
 * where cloud tells whether the take names a cloud session link and session is that link's { url, label }. An initiative's gate that a take
 * closed while its record holds none reads known false, at its closing time.
 */
export async function takenOf(projectRoot: string, key: GateTarget, closed: { closedAt?: any; reason?: any } | null = null) {
  const take = (await readGateAsker(projectRoot, key).catch(() => null))?.taken ?? null;
  return takenView(take, closed);
}

export function takenView(take: GateTake | null, closed: { closedAt?: any; reason?: any } | null = null) {
  if (take) return { known: true, harness: take.harness, machine: take.machine, checkout: take.checkout, cloud: take.cloud !== null, session: sessionLinkView(take.cloud), via: take.via, continuation: take.continuation, at: take.at };
  if (closed?.reason === TAKEN_REASON) return { known: false, harness: null, machine: null, checkout: null, cloud: false, session: null, via: null, continuation: null, at: typeof closed.closedAt === "string" ? closed.closedAt : null };
  return null;
}
