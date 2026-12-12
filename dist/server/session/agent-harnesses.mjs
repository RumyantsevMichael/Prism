// Generated from src/server/session/agent-harnesses.mts by scripts/native-build/compile.mjs.
import { createHash, randomBytes } from "node:crypto";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { prepareDirectory, reviewAppDirectory } from "../review/review-app-discovery.mjs";
import { renameWhenFree } from "../workflow/artifact-store.mjs";
import { hostDefinition } from "./launch-hosts.mjs";
const HARNESS_PATTERN = /^(claude-code|codex|antigravity|acp-[a-z0-9][a-z0-9-]{0,39})$/;
const isHarness = (value) => typeof value === "string" && HARNESS_PATTERN.test(value);
function harnessLabel(harness, env = process.env) {
  if (!isHarness(harness)) return null;
  try {
    return hostDefinition(harness, env)?.label ?? (harness === "antigravity" ? "Antigravity" : harness);
  } catch {
    return harness === "antigravity" ? "Antigravity" : harness;
  }
}
function agreedHarness(facts) {
  const named = new Set(facts.filter(isHarness));
  return named.size === 1 ? [...named][0] : null;
}
const DIRECTORY = "codex-sessions";
const CODEX_SESSION_TTL_MS = 24 * 60 * 6e4;
function codexSessionDirectory(env = process.env) {
  return path.join(reviewAppDirectory(env), DIRECTORY);
}
const noteFile = (directory, holder) => path.join(directory, `${createHash("sha256").update(holder, "utf8").digest("hex").slice(0, 32)}.json`);
async function removeExpired(directory, now) {
  for (const name of await readdir(directory).catch(() => [])) {
    const file = path.join(directory, name);
    const info = await stat(file).catch(() => null);
    if (info && now - info.mtimeMs > CODEX_SESSION_TTL_MS) await rm(file, { force: true }).catch(() => {
    });
  }
}
async function writeCodexSession({ holder, directory = codexSessionDirectory(), now = Date.now() }) {
  if (typeof holder !== "string" || !holder) return false;
  await prepareDirectory(directory);
  await removeExpired(directory, now);
  const file = noteFile(directory, holder);
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ at: new Date(now).toISOString() })}
`, { mode: 384 });
  await renameWhenFree(temporary, file).catch(async (error) => {
    await rm(temporary, { force: true });
    throw error;
  });
  return true;
}
async function codexSessionSeen(holder, { directory = codexSessionDirectory(), now = Date.now() } = {}) {
  if (typeof holder !== "string" || !holder) return false;
  try {
    const info = await stat(noteFile(directory, holder));
    return info.isFile() && now - info.mtimeMs <= CODEX_SESSION_TTL_MS;
  } catch {
    return false;
  }
}
export {
  CODEX_SESSION_TTL_MS,
  HARNESS_PATTERN,
  agreedHarness,
  codexSessionDirectory,
  codexSessionSeen,
  harnessLabel,
  isHarness,
  writeCodexSession
};
