// Where an answer goes: the shared records in which the person's computers say that they can run sessions, other computers that
// answer the same records with their own review app folder, Claude account, and environment, and the words the Goes to target uses.
// A computer is the same records read with another PRISM_REVIEW_APP_DIR, so it has its own machine id, as a phone, a cloud review
// app, or another computer of the person has; a teammate is a computer signed in to another Claude account.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ACCOUNT, INITIATIVE, claudeConfig } from "./answer-continues.mjs";
import { defer } from "./teardown.mjs";

export const TEAMMATE_ACCOUNT = "2c8e4b1a-7d3f-4e9a-b5c6-0f1e2d3c4b5a";
export const TEAMMATE_NOTE = "Only recorded: the person whose session asked continues the work.";
export const TEAMMATE_CONTINUE = "The person whose session asked continues the work.";
export const NO_WAKER = "A wake must be sent from your own computer, and none of yours that can send it is online.";
export const UNKNOWN_COMPUTER = "Prism does not know which computer this session ran on.";
const DOING = { wake: "wake the cloud session that asked", resume: "resume the session that asked", "new-session": "start a new orchestration session" };
/** The reason of an answer that waits for another computer to continue it with a kind. */
export const waiting = (host, kind) => `Waiting for ${host} to ${DOING[kind]}.`;
export const offline = (host) => `${host} is offline.`;
/** A Goes to value: the kind of continuation at the machine id of the computer that carries it. */
export const goesTo = (kind, machine) => `${kind}@${machine}`;

/** The machine id that a review app folder keeps in machine.json, or null before it has one. */
export function machineOf(app) {
  const file = path.join(app, "machine.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).id : null;
}

const computersFolder = (root) => path.join(root, ".prism", "computers");

/** Every record in which a computer said it can run sessions, in a project without a store, by machine id. */
export function computers(root) {
  const folder = computersFolder(root);
  if (!existsSync(folder)) return {};
  return Object.fromEntries(readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) => [name.slice(0, -5), JSON.parse(readFileSync(path.join(folder, name), "utf8"))]));
}

let made = 0;
/** A machine id of the form a review app creates, distinct per call. */
export const machineId = () => `machine-${(0xa0000000 + (made += 1)).toString(16).padStart(16, "0")}`;

/**
 * Writes the record of another computer of the person, or of a teammate with another account, that said it can run sessions
 * minutesAgo minutes ago, as its review app writes it, and returns its machine id.
 */
export async function writeComputer(root, { id = machineId(), host, account = ACCOUNT, wake = true, newSession = true, minutesAgo = 1 } = {}) {
  const folder = computersFolder(root);
  await mkdir(folder, { recursive: true });
  const record = { schemaVersion: 1, machine: { id, host }, account, can: { wake, newSession }, seenAt: new Date(Date.now() - minutesAgo * 60 * 1000).toISOString() };
  await writeFile(path.join(folder, `${id}.json`), `${JSON.stringify(record, null, 2)}\n`);
  return id;
}

/** The gate's continuation record in a project without a store, as every computer that shares the records reads it, or null. */
export function continuationFile(root, id, initiative = INITIATIVE) {
  return path.join(root, ".prism", "initiatives", initiative, "continuations", `${id}.json`);
}

/** The shared asker record of an initiative's gate in a project without a store. */
export function askerRecord(root, id, initiative = INITIATIVE) {
  return JSON.parse(readFileSync(path.join(root, ".prism", "initiatives", initiative, "askers", `${id}.json`), "utf8"));
}

/** A folder of its own that the test removes, for another computer's review app folder or Claude configuration. */
export async function folderOf(t, prefix) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  defer(t, () => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return folder;
}

/**
 * Another computer that shares a project's records: its own review app folder and so its own machine id, its Claude Code signed in
 * to account (null for none), and env added to this process's environment, such as a cloud session's. It lists and applies the
 * review app actions of a target as its own page does, through the same actions module.
 */
export async function otherComputer(t, { account = ACCOUNT, env = {} } = {}) {
  const app = await folderOf(t, "prism-other-computer-");
  const config = await claudeConfig(app, account);
  const environment = () => ({ ...process.env, PRISM_REVIEW_APP_DIR: app, CLAUDE_CONFIG_DIR: config, ...env });
  const actions = () => import("../../../dist/server/workflow/actions.mjs");
  /** The listed action of the target with this id, as this computer lists it. */
  const action = async (root, target, id) => (await (await actions()).listActions({ projectRoot: root, target, env: environment() })).actions.find((item) => item.id === id);
  /** Applies an action of the target on this computer against its listed revision and returns the apply result. */
  const apply = async (root, target, id, input) => {
    const listed = await action(root, target, id);
    return (await actions()).applyAction({ projectRoot: root, target, action: id, input, revision: listed.revision, env: environment() });
  };
  return { app, env: environment, action, apply, answer: (root, target, input) => apply(root, target, "gate.answer", input), machine: () => machineOf(app) };
}

/** The goesTo field of a listed action, or undefined when it lists none. */
export const goesToField = (action) => action?.fields?.find((field) => field.name === "goesTo");
