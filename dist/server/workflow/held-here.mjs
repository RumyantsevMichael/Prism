// Generated from src/server/workflow/held-here.mts by scripts/native-build/compile.mjs.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { prepareDirectory, reviewAppDirectory } from "../review/review-app-discovery.mjs";
import { withFileLock, writeAtomically } from "./artifact-store.mjs";
import { parseStoreJson } from "./store-json.mjs";
const HELD_HERE_FILE = "held-replies.json";
const HELD_HERE_KEPT = 2e3;
const heldHereFile = (env) => path.join(reviewAppDirectory(env), HELD_HERE_FILE);
async function readHeldHere(file) {
  try {
    const value = parseStoreJson(await readFile(file, "utf8"));
    return Array.isArray(value?.held) ? value.held.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}
async function rememberHeldHere(targets, env = process.env) {
  if (!targets.length) return;
  const file = heldHereFile(env);
  await prepareDirectory(path.dirname(file));
  await withFileLock(file, async () => {
    const kept = (await readHeldHere(file)).filter((item) => !targets.includes(item));
    await writeAtomically(file, `${JSON.stringify({ held: [...kept, ...targets].slice(-HELD_HERE_KEPT) })}
`, { mode: 384 });
  });
}
async function heldHere(target, env = process.env) {
  return (await readHeldHere(heldHereFile(env))).includes(target);
}
export {
  heldHere,
  rememberHeldHere
};
