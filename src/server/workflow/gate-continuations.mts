import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { reviewAppDirectory } from "../review/review-app-discovery.mjs";
import { hostLabel } from "../review/workspace-identity.mjs";
import { withArtifactLock, withFileLock, writeAtomically } from "./artifact-store.mjs";
import type { GateTarget } from "./gate-askers.mjs";
import { locateRecord, readRecord, removeRecord, withRecordLock, writeRecord } from "./record-store.mjs";
import { parseStoreJson } from "./store-json.mjs";

// The continuation of an answered gate: a shared record of its own beside the gate, which says which computer continues the work with
// the answer, how, and how far it got, so every computer that shares the records reads the same card and no two continue the same answer.
// It never holds a session id, a launch id, the choice, or the note; this computer's id is kept in machine.json in its review app folder.

const SCHEMA_VERSION = 1;
const MACHINE_FILE = "machine.json";
const MACHINE_ID = /^machine-[0-9a-f]{16}$/;
const NONCE = /^[0-9a-f]{32}$/;
const LOCK_TIMEOUT_MS = 5000;
const REASON_MAX = 600;
/** How long a claim stays live after its time; a lapsed claim counts as pending. */
export const CLAIM_LIVE_MS = 10 * 60 * 1000;

export const CONTINUATION_STATES = ["claimed", "delivered", "started", "failed", "pending", "none"] as const;
export const CONTINUATION_KINDS = ["wake", "resume", "new-session"] as const;
export type ContinuationState = (typeof CONTINUATION_STATES)[number];
export type ContinuationKind = (typeof CONTINUATION_KINDS)[number];
export interface ContinuationRecord {
  schemaVersion: 1;
  gate: string;
  answer: string;
  state: ContinuationState;
  kind: ContinuationKind | null;
  reason: string | null;
  at: string;
  machine: { id: string; host: string };
  nonce: string;
}

const isRecord = (value: any) => value !== null && typeof value === "object" && !Array.isArray(value);
const recordKey = (key: GateTarget) => (key.initiative === undefined ? { kind: "continuation", gate: key.gate } : { kind: "continuation", initiative: key.initiative, gate: key.gate });
const targetOf = (key: GateTarget) => (key.initiative === undefined ? `approval:${key.gate}` : `gate:${key.initiative}/${key.gate}`);

/** This computer as a continuation record names it: { id, host }, where id is created once in machine.json of the review app folder. */
export async function thisMachine(env = process.env): Promise<{ id: string; host: string }> {
  const file = path.join(reviewAppDirectory(env), MACHINE_FILE);
  const read = async () => {
    try {
      const info = await lstat(file);
      if (info.isSymbolicLink() || !info.isFile()) return null;
      const value = parseStoreJson(await readFile(file, "utf8"));
      return isRecord(value) && MACHINE_ID.test(value.id) ? value.id as string : null;
    } catch {
      return null;
    }
  };
  let id = await read();
  if (id === null) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    id = await withArtifactLock(file, () => withFileLock(file, async () => {
      const kept = await read();
      if (kept !== null) return kept;
      const created = `machine-${randomBytes(8).toString("hex")}`;
      await writeAtomically(file, `${JSON.stringify({ schemaVersion: 1, id: created }, null, 2)}\n`, { mode: 0o600 });
      return created;
    }, undefined, { timeoutMs: LOCK_TIMEOUT_MS }));
  }
  return { id: id!, host: hostLabel() };
}

function validRecord(value: any, target: string): value is ContinuationRecord {
  return isRecord(value) && value.schemaVersion === SCHEMA_VERSION && value.gate === target && typeof value.answer === "string"
    && CONTINUATION_STATES.includes(value.state) && (value.kind === null || CONTINUATION_KINDS.includes(value.kind))
    && (value.reason === null || typeof value.reason === "string") && typeof value.at === "string" && !Number.isNaN(Date.parse(value.at))
    && isRecord(value.machine) && typeof value.machine.id === "string" && MACHINE_ID.test(value.machine.id) && typeof value.machine.host === "string"
    && typeof value.nonce === "string" && NONCE.test(value.nonce);
}

/** The gate's continuation record, or null when it is missing, damaged, or names another gate. */
export async function readContinuation(projectRoot: string, key: GateTarget): Promise<ContinuationRecord | null> {
  try {
    const { bytes } = await readRecord(projectRoot, recordKey(key));
    if (bytes === null) return null;
    const value = parseStoreJson(bytes);
    if (!validRecord(value, targetOf(key))) return null;
    return { schemaVersion: 1, gate: value.gate, answer: value.answer, state: value.state, kind: value.kind, reason: value.reason, at: value.at, machine: { id: value.machine.id, host: value.machine.host }, nonce: value.nonce };
  } catch {
    return null;
  }
}

// The continuations that this process runs, by the real path of the gate's continuation record, each after the one before it.
const serialized = new Map<string, Promise<unknown>>();

// The real path of a file whose folders may not exist yet: the nearest existing folder resolved, with the rest of the path kept.
async function realTarget(target: string): Promise<string> {
  const rest: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(await realpath(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return target;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Runs an answer or a continuation of one gate after every other that this computer's review app runs for it, so a double press,
 * a second tab, or Continue pressed while the answer's own continuation runs reads the record that the earlier one left.
 * The order is kept per continuation record, by its real path, so every checkout that shares the records, such as two checkouts of
 * one record store that the review app shows, waits on the same gate; a key whose record cannot be located is kept per checkout.
 */
export async function serializeContinuation<T>(projectRoot: string, key: GateTarget, run: () => Promise<T>): Promise<T> {
  const target = await locateRecord(projectRoot, recordKey(key)).then((located) => realTarget(located.target), () => `${projectRoot}\n${targetOf(key)}`);
  const before = serialized.get(target) ?? Promise.resolve();
  const result = before.then(run, run);
  const settled = result.then(() => {}, () => {});
  serialized.set(target, settled);
  settled.then(() => {
    if (serialized.get(target) === settled) serialized.delete(target);
  });
  return result;
}

/** Whether a record is a claim that another computer may not take over yet. */
export const liveClaim = (record: ContinuationRecord | null, now = Date.now()) => record?.state === "claimed" && Date.parse(record.at) + CLAIM_LIVE_MS > now;

/** The state a record counts as: a lapsed claim counts as the state it replaced, pending. */
export function effectiveState(record: ContinuationRecord | null, now = Date.now()): ContinuationState | null {
  if (!record) return null;
  return record.state === "claimed" && !liveClaim(record, now) ? "pending" : record.state;
}

async function write(projectRoot: string, key: GateTarget, record: ContinuationRecord) {
  await writeRecord(projectRoot, recordKey(key), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** Writes this computer's claim on continuing the answer, with a new nonce, and returns it with the record it replaced. */
export async function claimContinuation(projectRoot: string, key: GateTarget, answer: string, env = process.env) {
  const previous = await readContinuation(projectRoot, key);
  const record: ContinuationRecord = { schemaVersion: 1, gate: targetOf(key), answer, state: "claimed", kind: null, reason: null, at: new Date().toISOString(), machine: await thisMachine(env), nonce: randomBytes(16).toString("hex") };
  return { record: await write(projectRoot, key, record), previous };
}

/** Writes the final state of a claimed continuation, keeping its answer, machine, and nonce. */
export function finishContinuation(projectRoot: string, key: GateTarget, claimed: ContinuationRecord, outcome: { state: ContinuationState; kind: ContinuationKind | null; reason: string | null; at?: string }) {
  const reason = outcome.reason === null ? null : outcome.reason.slice(0, REASON_MAX);
  return write(projectRoot, key, { ...claimed, state: outcome.state, kind: outcome.kind, reason, at: outcome.at ?? new Date().toISOString() });
}

/**
 * Puts the record that a claim replaced back, or removes the claim when it replaced none, as a refused answer must leave it; a record
 * that no longer holds the claim's nonce was written by another answer or continuation since, so it stays as it is.
 */
export async function restoreContinuation(projectRoot: string, key: GateTarget, claimed: ContinuationRecord, previous: ContinuationRecord | null) {
  await withRecordLock(projectRoot, recordKey(key), async () => {
    if ((await readContinuation(projectRoot, key))?.nonce !== claimed.nonce) return;
    if (previous) await write(projectRoot, key, previous);
    else await removeRecord(projectRoot, recordKey(key));
  });
}

/** A record as Attention's card reads it: { kind, state, reason, at, machine, thisMachine }, or null without one. */
export function continuationView(record: ContinuationRecord | null, machineId: string | null, now = Date.now()) {
  if (!record) return null;
  return { kind: record.kind, state: effectiveState(record, now), reason: record.reason, at: record.at, machine: record.machine.host, thisMachine: machineId !== null && record.machine.id === machineId };
}
