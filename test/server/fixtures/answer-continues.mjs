// Gates whose answer continues their work in the same press: a gate asked by a real Prism server under a named harness session,
// or by no session at all, and this machine's review page that answers it, on a PATH whose only claude and codex are stubs.
// The native dialog stub declines every confirmation it is shown, so a continuation that still asked outside the page would fail.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_SESSION, INITIATIVE, MACHINE, actionOf, apply, askGate, askerFixture, askerServer, card, listing } from "./gate-askers.mjs";
import { settled } from "./wait.mjs";

export { CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_SESSION, INITIATIVE, MACHINE, actionOf, apply, askGate, askerFixture, askerServer, card, listing };

export const posixOnly = process.platform === "win32" ? "the stub hosts and dialogs are POSIX scripts" : false;
// The Claude account that started the asking cloud session, and that this computer's Claude Code is signed in to unless a test says otherwise.
export const ACCOUNT = "4f1c2a9e-0b7d-4c3e-9a51-6d2e8f0b1c34";
export const OTHER_ACCOUNT = "9d3b7e21-5a4c-4f08-b6e2-1c7a9f3d5e80";
export const CLOUD_ENV = { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION, CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_REMOTE_SESSION_ID: CLOUD_SESSION, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT };
export const LOCAL_ENV = { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION };
export const IN_CLOUD = { CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_REMOTE_SESSION_ID: "cse_01TheReviewAppsOwnCloud" };
export const target = (id, initiative = INITIATIVE) => `gate:${initiative}/${id}`;
export const pointer = (id, initiative = INITIATIVE) => `Prism: question ${id} of the initiative ${initiative} has an answer in the review app. Read it from Prism's records before you continue.`;
export const DEFER_WAKE = "Waiting for one of your computers to wake the cloud session that asked.";
export const DEFER_OTHER_ACCOUNT = "Waiting for a computer signed in to the Claude account that started the cloud session that asked.";
export const NO_ASKER_ACCOUNT = "Prism does not know which Claude account started the cloud session that asked, so no computer wakes it.";
export const NO_LOCAL_ACCOUNT = "Prism cannot tell which Claude account this computer is signed in to, so it does not wake the cloud session that asked.";
export const OTHER_ACCOUNT_WAKE = "Another Claude account started the cloud session that asked, so this computer does not wake it.";
export const deferResume = (machine) => `Waiting for ${machine} to resume the session that asked.`;
export const CONTINUE_EFFECT = "Continues the work with the answer on this computer: Prism wakes the cloud session that asked, resumes the session that asked, or starts a new orchestration session, whichever applies first.";
export const CONTINUED = { wake: "Woke the cloud session that asked", resume: "Resumed the session that asked", "new-session": "Started a new orchestration session" };

/** The continuation record of an initiative's gate in a project without a store, as every machine that shares the records reads it, or null. */
export function continuationRecord(root, id, initiative = INITIATIVE) {
  const file = path.join(root, ".prism", "initiatives", initiative, "continuations", `${id}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

/**
 * Signs this computer's Claude Code in to account, as Claude Code records it in `.claude.json` of CLAUDE_CONFIG_DIR, or to no
 * account when account is null, and returns the folder to give the review page as CLAUDE_CONFIG_DIR.
 */
export async function claudeConfig(folder, account = ACCOUNT) {
  const dir = path.join(folder, "claude-config");
  await mkdir(dir, { recursive: true });
  const config = account === null ? { firstStartTime: "2026-11-01T00:00:00.000Z" } : { oauthAccount: { accountUuid: account, emailAddress: "ada@example.com", organizationUuid: "0b7d4c3e-9a51-4f1c-8e2a-6d2e8f0b1c34" } };
  await writeFile(path.join(dir, ".claude.json"), `${JSON.stringify(config, null, 2)}\n`);
  return dir;
}

/**
 * The asker fixture with a decision gate of the initiative asked by a harness session, env as askerServer takes it, or with
 * env null asked by no session, so its asker is unknown; pageEnv is added to the review page's environment, and account is the
 * Claude account this computer's Claude Code is signed in to, or null for none.
 * The dialog stub declines, so any confirmation outside the page refuses what asked for it.
 */
export async function askedGate(t, { env = LOCAL_ENV, pageEnv = {}, account = ACCOUNT, hosts, initiative = INITIATIVE, question = "Keep the old export layout?" } = {}) {
  const s = await askerFixture(t, { dialog: { code: 1 }, ...(hosts ? { hosts } : {}) });
  Object.assign(s.env, { CLAUDE_CONFIG_DIR: await claudeConfig(path.dirname(s.app), account) }, pageEnv);
  let id;
  let server = null;
  if (env === null) {
    const { readCoordinationState, updateCoordinationState } = await import("../../../dist/server/workflow/state.mjs");
    const read = await readCoordinationState({ projectRoot: s.root, initiative });
    const changed = await updateCoordinationState({ projectRoot: s.root, initiative, expectedRevision: read.exists ? read.revision : null, changes: { gateOperations: [
      { op: "ask", kind: "decision", question, context: "Two scripts still read the old layout.", artifacts: [], options: [{ id: "keep", label: "Keep", consequence: "Exports write both layouts." }, { id: "drop", label: "Drop", consequence: "Exports write only the new layout." }], recommended: { option: "keep", reason: "Both scripts still read it." } }
    ] } });
    id = changed.openedGates[0].id;
  } else {
    server = await askerServer(t, s, { client: CLAUDE_CLIENT, env });
    id = await askGate(server, { initiative, question });
  }
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker, Boolean);
  return { s, server, id, review, initiative };
}

/** Answers the gate on this machine's page with one press, as the card's Send does, and returns the apply response. */
export async function answerNow(review, id, choice = "drop", initiative = INITIATIVE) {
  const action = actionOf(await listing(review.base, target(id, initiative), review.headers), "gate.answer");
  return apply(review.base, { action: "gate.answer", target: target(id, initiative), input: { choice }, revision: action.revision }, review.headers);
}

/** The gate.continue action of the gate on this machine's page. */
export async function continueAction(review, id, initiative = INITIATIVE) {
  return actionOf(await listing(review.base, target(id, initiative), review.headers), "gate.continue");
}

/** Applies gate.continue with no input, as its one button does. */
export async function continueNow(review, id, initiative = INITIATIVE) {
  const action = await continueAction(review, id, initiative);
  return apply(review.base, { action: "gate.continue", target: target(id, initiative), input: {}, revision: action.revision }, review.headers);
}

/** Which Attention group lists the gate on this machine's page: needsYou, answered, or null. */
export async function groupOf(review, id) {
  const { get } = await import("./gate-askers.mjs");
  const data = (await get(review.base, "api/entity?ref=attention", review.headers)).json.data;
  if (data.needsYou.some((item) => item.type === "gate" && item.id === id)) return "needsYou";
  if (data.answered.some((item) => item.type === "gate" && item.id === id)) return "answered";
  return null;
}
