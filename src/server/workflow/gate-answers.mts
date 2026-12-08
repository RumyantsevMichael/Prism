import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "./artifact-store.mjs";
import { parseStoreJson } from "./store-json.mjs";
import { prepareDirectory, reviewAppDirectory } from "../review/review-app-discovery.mjs";

// A person's answer to a gate, as the Prism process that served the review page recorded it in Prism's application folder.
// The folder lies outside the project, so an agent that may write the project, and with it the coordination state, cannot write this record,
// and verification counts an allow only from it.
const DIRECTORY = "gate-answers";
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface GateAnswerRecord { schemaVersion: 1; project: string; initiative: string; gate: string; choice: string | null; note: string | null; answeredAt: string; entry: string | null }

async function realRoot(projectRoot: string) {
  const resolved = path.resolve(projectRoot);
  return realpath(resolved).catch(() => resolved);
}

const fileName = (gate: string) => `${SAFE_NAME.test(gate) ? gate : createHash("sha256").update(gate).digest("hex")}.json`;

/** The folder that holds the answer records of one project's initiative: one file per gate, keyed by the project's real path and the initiative. */
export async function gateAnswersFolder(projectRoot: string, initiative: string, env: NodeJS.ProcessEnv = process.env) {
  const project = await realRoot(projectRoot);
  const key = createHash("sha256").update(`${project}\0${initiative}`).digest("hex").slice(0, 32);
  return { project, folder: path.join(reviewAppDirectory(env), DIRECTORY, key) };
}

/** Write the record of a person's answer before the answer reaches the coordination state. */
export async function writeGateAnswer({ projectRoot, initiative, gate, choice, note, answeredAt, entry = null, env = process.env }: { projectRoot: string; initiative: string; gate: string; choice: string | null; note: string | null; answeredAt: string; entry?: string | null; env?: NodeJS.ProcessEnv }) {
  const { project, folder } = await gateAnswersFolder(projectRoot, initiative, env);
  await prepareDirectory(reviewAppDirectory(env));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const record: GateAnswerRecord = { schemaVersion: 1, project, initiative, gate, choice, note, answeredAt, entry };
  await writeAtomically(path.join(folder, fileName(gate)), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** The record of a person's answer to the gate in this machine's application folder, or null when there is none. */
export async function readGateAnswer({ projectRoot, initiative, gate, env = process.env }: { projectRoot: string; initiative: string; gate: string; env?: NodeJS.ProcessEnv }): Promise<GateAnswerRecord | null> {
  const { project, folder } = await gateAnswersFolder(projectRoot, initiative, env);
  let value: any;
  try { value = parseStoreJson(await readFile(path.join(folder, fileName(gate)), "utf8")); }
  catch { return null; }
  if (!value || typeof value !== "object" || value.schemaVersion !== 1 || value.gate !== gate || value.initiative !== initiative || value.project !== project) return null;
  return value;
}
