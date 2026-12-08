import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "./artifact-store.mjs";
import { parseStoreJson } from "./store-json.mjs";
import { prepareDirectory, reviewAppDirectory } from "../review/review-app-discovery.mjs";

// A person's answer to a gate, as the Prism process that served the review page recorded it in Prism's application folder.
// The folder lies outside the project, so an agent that may write the project, and with it the coordination state, cannot write this record,
// and verification counts an allow only from it.
// The record holds the question as the page showed it and the option the person chose, because the gate the page reads may live in the project too,
// where an agent could reword it or swap its options' labels; verification compares both with its own copy of the question as Prism asked it.
const DIRECTORY = "gate-answers";
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ShownOption { id: string | null; label: string | null; consequence: string | null }
export interface ShownQuestion { kind: string | null; question: string | null; context: string | null; options: ShownOption[]; recommended: { option: string | null; reason: string | null } | null }
export interface GateAnswerRecord { schemaVersion: 2; project: string; initiative: string; gate: string; choice: string | null; note: string | null; answeredAt: string; entry: string | null; shown: ShownQuestion; chosen: ShownOption | null }

const textOrNull = (value: any) => (typeof value === "string" ? value : null);
const optionOf = (item: any): ShownOption => ({ id: textOrNull(item?.id), label: textOrNull(item?.label), consequence: textOrNull(item?.consequence) });

/** A gate's question as a review page shows it: its kind, question, context, options with their labels and consequences, and recommendation. */
export function shownQuestion(gate: any): ShownQuestion {
  const recommended = gate?.recommended && typeof gate.recommended === "object" ? { option: textOrNull(gate.recommended.option), reason: textOrNull(gate.recommended.reason) } : null;
  return { kind: textOrNull(gate?.kind), question: textOrNull(gate?.question), context: textOrNull(gate?.context), options: Array.isArray(gate?.options) ? gate.options.map(optionOf) : [], recommended };
}

/** The option of the shown question whose id is the choice, or null. */
export function chosenOption(shown: ShownQuestion, choice: any): ShownOption | null {
  return typeof choice === "string" ? shown.options.find((item) => item.id === choice) ?? null : null;
}

const canonical = (value: any): string => JSON.stringify(value, (_key, item) => (item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]])) : item));

/** Whether two shown questions, or two options, are the same, field by field. */
export const sameShown = (left: any, right: any) => left != null && right != null && canonical(left) === canonical(right);

async function realRoot(projectRoot: string) {
  const resolved = path.resolve(projectRoot);
  return realpath(resolved).catch(() => resolved);
}

const fileName = (gate: string) => `${SAFE_NAME.test(gate) ? gate : createHash("sha256").update(gate).digest("hex")}.json`;

/**
 * The folder that holds the answer records of one initiative on this machine: one file per gate, keyed by the initiative and the gate's id alone,
 * so every checkout of the machine whose coordination state holds the gate finds the answer, whichever checkout or store clone the page read through.
 */
export function gateAnswersFolder(initiative: string, env: NodeJS.ProcessEnv = process.env) {
  const key = createHash("sha256").update(initiative).digest("hex").slice(0, 32);
  return path.join(reviewAppDirectory(env), DIRECTORY, key);
}

/** Write the record of a person's answer to the gate as the page showed it, before the answer reaches the coordination state. */
export async function writeGateAnswer({ projectRoot, initiative, gate, choice, note, answeredAt, entry = null, env = process.env }: { projectRoot: string; initiative: string; gate: any; choice: string | null; note: string | null; answeredAt: string; entry?: string | null; env?: NodeJS.ProcessEnv }) {
  const folder = gateAnswersFolder(initiative, env);
  await prepareDirectory(reviewAppDirectory(env));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const shown = shownQuestion(gate);
  const record: GateAnswerRecord = { schemaVersion: 2, project: await realRoot(projectRoot), initiative, gate: gate.id, choice, note, answeredAt, entry, shown, chosen: chosenOption(shown, choice) };
  await writeAtomically(path.join(folder, fileName(gate.id)), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** The record of a person's answer to the gate in this machine's application folder, or null when there is none. */
export async function readGateAnswer({ initiative, gate, env = process.env }: { projectRoot?: string; initiative: string; gate: string; env?: NodeJS.ProcessEnv }): Promise<GateAnswerRecord | null> {
  let value: any;
  try { value = parseStoreJson(await readFile(path.join(gateAnswersFolder(initiative, env), fileName(gate)), "utf8")); }
  catch { return null; }
  if (!value || typeof value !== "object" || value.schemaVersion !== 2 || value.gate !== gate || value.initiative !== initiative || !value.shown || typeof value.shown !== "object") return null;
  return value;
}
