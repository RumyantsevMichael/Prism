// Generated from src/server/workflow/gate-answers.mts by scripts/native-build/compile.mjs.
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "./artifact-store.mjs";
import { parseStoreJson } from "./store-json.mjs";
import { prepareDirectory, reviewAppDirectory } from "../review/review-app-discovery.mjs";
const DIRECTORY = "gate-answers";
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const textOrNull = (value) => typeof value === "string" ? value : null;
const optionOf = (item) => ({ id: textOrNull(item?.id), label: textOrNull(item?.label), consequence: textOrNull(item?.consequence) });
function shownQuestion(gate) {
  const recommended = gate?.recommended && typeof gate.recommended === "object" ? { option: textOrNull(gate.recommended.option), reason: textOrNull(gate.recommended.reason) } : null;
  return { kind: textOrNull(gate?.kind), question: textOrNull(gate?.question), context: textOrNull(gate?.context), options: Array.isArray(gate?.options) ? gate.options.map(optionOf) : [], recommended };
}
function chosenOption(shown, choice) {
  return typeof choice === "string" ? shown.options.find((item) => item.id === choice) ?? null : null;
}
const canonical = (value) => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]])) : item);
const sameShown = (left, right) => left != null && right != null && canonical(left) === canonical(right);
async function realRoot(projectRoot) {
  const resolved = path.resolve(projectRoot);
  return realpath(resolved).catch(() => resolved);
}
const fileName = (gate) => `${SAFE_NAME.test(gate) ? gate : createHash("sha256").update(gate).digest("hex")}.json`;
function gateAnswersFolder(initiative, env = process.env) {
  const key = createHash("sha256").update(initiative).digest("hex").slice(0, 32);
  return path.join(reviewAppDirectory(env), DIRECTORY, key);
}
async function writeGateAnswer({ projectRoot, initiative, gate, choice, note, answeredAt, entry = null, env = process.env }) {
  const folder = gateAnswersFolder(initiative, env);
  await prepareDirectory(reviewAppDirectory(env));
  await mkdir(folder, { recursive: true, mode: 448 });
  const shown = shownQuestion(gate);
  const record = { schemaVersion: 2, project: await realRoot(projectRoot), initiative, gate: gate.id, choice, note, answeredAt, entry, shown, chosen: chosenOption(shown, choice) };
  await writeAtomically(path.join(folder, fileName(gate.id)), `${JSON.stringify(record, null, 2)}
`);
  return record;
}
async function readGateAnswer({ initiative, gate, env = process.env }) {
  let value;
  try {
    value = parseStoreJson(await readFile(path.join(gateAnswersFolder(initiative, env), fileName(gate)), "utf8"));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || value.schemaVersion !== 2 || value.gate !== gate || value.initiative !== initiative || !value.shown || typeof value.shown !== "object") return null;
  return value;
}
export {
  chosenOption,
  gateAnswersFolder,
  readGateAnswer,
  sameShown,
  shownQuestion,
  writeGateAnswer
};
