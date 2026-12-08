// Generated from src/server/workflow/proposed-files.mts by scripts/native-build/compile.mjs.
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { documentBlocks, blockAtLine } from "../review/public/views/document-blocks.js";
import { entriesFor, recommendedChoice } from "./format-migrations.mjs";
import { allRuns, groupStates, questionPoints, takesAnswers } from "./migration-runs.mjs";
import { normalizeStatement } from "./statements.mjs";
const BLOCK_POINTS = /* @__PURE__ */ new Set(["unknown", "entry", "conflict"]);
const POINT_QUESTIONS = Object.freeze({
  unknown: "Which value is missing?",
  entry: "Do these entries mean the same?",
  conflict: "Which definition stays?"
});
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const versionOf = (text) => `sha256:${createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")}`;
const labelOf = (scope) => scope?.label ?? null;
async function proposingMigration(root, file, scope) {
  let found = null;
  for (const run of await allRuns(root)) {
    if (!takesAnswers(run)) continue;
    const continuing = new Set(groupStates(run).filter((group) => group.continuingAt !== null).flatMap((group) => group.migrations.map((migration) => migration.id)));
    for (const migration of run.migrations ?? []) {
      if (migration.outcome || continuing.has(migration.id) || typeof migration.content !== "string" || migration.target?.path !== file) continue;
      if (scope !== void 0 && scope !== null && labelOf(migration.target.scope) !== labelOf(scope)) continue;
      if (!found || String(migration.proposedAt ?? "") >= String(found.migration.proposedAt ?? "")) found = { run, migration };
    }
  }
  return found;
}
function pointBlock(point, migration, blocks) {
  if (point.kind === "unknown") return Number.isInteger(point.line) ? blockAtLine(blocks, point.line)?.index ?? null : null;
  const entry = entriesFor(migration.type, migration.content).find((item) => item.id === point.entry);
  if (!entry) return null;
  const lines = migration.content.split("\n");
  let heading = entry.from;
  while (heading < entry.to && !/^#{1,6}\s/.test(lines[heading] ?? "")) heading += 1;
  return blockAtLine(blocks, (heading < entry.to ? heading : entry.from) + 1)?.index ?? null;
}
async function proposedFile(projectRoot, file, { scope = void 0 } = {}) {
  const root = await realpath(projectRoot);
  const found = await proposingMigration(root, file, scope);
  if (!found) return null;
  const { run, migration } = found;
  const blocks = documentBlocks(file, migration.content);
  const entries = new Map(questionPoints(run).map((entry) => [entry.point.id, entry]));
  const points = (migration.points ?? []).filter((point) => BLOCK_POINTS.has(point.kind) && (point.asked || point.settled)).map((point) => {
    const entry = entries.get(point.id) ?? null;
    const recorded = isRecord(run.answers?.[point.id]) ? run.answers[point.id] : null;
    const recommendation = point.asked?.recommendation ?? null;
    return {
      id: point.id,
      kind: point.kind,
      block: pointBlock(point, migration, blocks),
      question: POINT_QUESTIONS[point.kind],
      recommendation,
      recommended: point.asked ? recommendedChoice(point.kind, recommendation) : null,
      settled: point.settled ? { reason: point.settled.reason ?? null } : null,
      answer: recorded ? { choice: recorded.choice ?? null, value: recorded.value ?? null, by: recorded.by ? { name: recorded.by.name ?? null } : null, at: recorded.at ?? null } : null,
      // An asked point that the run's question does not hold yet, or whose group already continues or ended, takes no answer.
      open: Boolean(point.asked) && entry !== null && entry.open,
      closed: !point.asked || entry === null || entry.closed
    };
  });
  return {
    run: run.id,
    migration: migration.id,
    content: migration.content,
    version: versionOf(migration.content),
    proposedAt: migration.proposedAt ?? null,
    source: { path: migration.source.path, scope: migration.source.scope ?? null },
    sourceText: typeof migration.sourceText === "string" ? migration.sourceText : null,
    sourceVersion: migration.versions?.source ?? null,
    target: { path: migration.target.path, scope: migration.target.scope ?? null },
    points,
    open: points.filter((point) => point.open).length
  };
}
const sameLabel = (left, right) => (labelOf(left) ?? null) === (labelOf(right) ?? null);
const named = (entry) => ({ path: entry.path, scope: entry.scope ?? null });
const answerOf = (run, id) => {
  const recorded = isRecord(run.answers?.[id]) ? run.answers[id] : null;
  return recorded ? { choice: recorded.choice ?? null, value: recorded.value ?? null, by: recorded.by ? { name: recorded.by.name ?? null } : null, at: recorded.at ?? null } : null;
};
async function migrationSources(projectRoot, file, { scope = void 0 } = {}) {
  const root = await realpath(projectRoot);
  const writes = (migration) => migration.target?.path === file && (scope === void 0 || scope === null || sameLabel(migration.target.scope, scope));
  const runs = await allRuns(root);
  const proposing = await proposingMigration(root, file, scope);
  let chosen = proposing ? { run: proposing.run, migrations: (proposing.run.migrations ?? []).filter((migration) => writes(migration) && !migration.outcome) } : null;
  if (!chosen) {
    for (const run of runs) {
      const applied = (run.migrations ?? []).filter((migration) => writes(migration) && migration.outcome?.status === "applied");
      if (applied.length && (!chosen || String(applied.at(-1).outcome.at ?? "") >= String(chosen.at ?? ""))) chosen = { run, migrations: applied, at: applied.at(-1).outcome.at ?? "" };
    }
  }
  if (!chosen) return [];
  const sources = /* @__PURE__ */ new Map();
  for (const migration of chosen.migrations) {
    const key = `${labelOf(migration.source.scope) ?? ""}\0${migration.source.path}`;
    if (sources.has(key)) continue;
    const removal = (migration.points ?? []).find((point) => point.kind === "remove-source");
    const removed = Boolean(migration.separateSource) && migration.outcome?.status === "applied" && removal !== void 0 && chosen.run.answers?.[removal.id]?.choice === "remove";
    sources.set(key, { ...named(migration.source), removed, self: !migration.separateSource });
  }
  return [...sources.values()].sort((left, right) => Number(right.self) - Number(left.self)).map(({ self: _self, ...source }) => source);
}
async function sourceQuestions(projectRoot, file, { scope = void 0 } = {}) {
  const root = await realpath(projectRoot);
  let found = null;
  for (const run2 of await allRuns(root)) {
    const live = takesAnswers(run2) || run2.status === "continuing" || run2.status === "running";
    for (const migration2 of run2.migrations ?? []) {
      if (migration2.source?.path !== file || scope !== void 0 && scope !== null && !sameLabel(migration2.source.scope, scope)) continue;
      if (migration2.outcome ? migration2.outcome.status !== "applied" : !live) continue;
      const kinds = (migration2.points ?? []).filter((point) => point.kind === "leftover" || point.kind === "remove-source" && point.asked && !migration2.outcome);
      if (!kinds.length) continue;
      if (!found || String(migration2.proposedAt ?? "") >= String(found.migration.proposedAt ?? "")) found = { run: run2, migration: migration2 };
    }
  }
  if (!found) return null;
  const { run, migration } = found;
  const entries = new Map(questionPoints(run).map((entry) => [entry.point.id, entry]));
  const state = (point) => {
    const entry = entries.get(point.id) ?? null;
    return { open: Boolean(point.asked) && entry !== null && entry.open, closed: !point.asked || entry === null || entry.closed };
  };
  const homes = new Map((migration.leftovers ?? []).map((leftover) => [normalizeStatement(leftover.statement), leftover.home]));
  const leftovers = (migration.points ?? []).filter((point) => point.kind === "leftover").map((point) => ({
    id: point.id,
    kind: point.kind,
    statement: String(point.statement ?? ""),
    home: homes.get(normalizeStatement(point.statement ?? "")) ?? null,
    recommendation: point.asked?.recommendation ?? null,
    recommended: null,
    settled: point.settled ? { reason: point.settled.reason ?? null } : null,
    answer: answerOf(run, point.id),
    ...state(point)
  }));
  const asked = migration.outcome ? void 0 : (migration.points ?? []).find((point) => point.kind === "remove-source" && point.asked);
  const removal = asked ? { id: asked.id, kind: asked.kind, recommendation: asked.asked.recommendation ?? null, recommended: "remove", answer: answerOf(run, asked.id), ...state(asked) } : null;
  return {
    run: run.id,
    migration: migration.id,
    proposedAt: migration.proposedAt ?? null,
    applied: migration.outcome?.status === "applied",
    targets: migration.separateSource ? [named(migration.target)] : [],
    leftovers,
    removal
  };
}
export {
  POINT_QUESTIONS,
  migrationSources,
  proposedFile,
  sourceQuestions
};
