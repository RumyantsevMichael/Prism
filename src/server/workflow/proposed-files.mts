import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { documentBlocks, blockAtLine } from "../review/public/views/document-blocks.js";
import { entriesFor, recommendedChoice } from "./format-migrations.mjs";
import { allRuns, groupStates, questionPoints, takesAnswers } from "./migration-runs.mjs";

// A format migration's proposed file: while a run asks the person, the page of a file that one of its migrations writes shows the text that migration proposes,
// with each of its points that is about a value or an entry placed at the block of the proposed text that holds it, so the person answers it where it is.

/** The points that show at a block of the proposed file, as question notes by Prism; a leftover and a source's removal show on the source's page. */
const BLOCK_POINTS = new Set(["unknown", "entry", "conflict"]);

/** The question each kind of point asks, worded as the run's points word it. */
export const POINT_QUESTIONS: Readonly<Record<string, string>> = Object.freeze({
  unknown: "Which value is missing?",
  entry: "Do these entries mean the same?",
  conflict: "Which definition stays?"
});

const isRecord = (value: any) => value !== null && typeof value === "object" && !Array.isArray(value);
const versionOf = (text: string) => `sha256:${createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")}`;
const labelOf = (scope: any) => scope?.label ?? null;

/**
 * The migration whose proposed text a target's page shows: of every run that takes answers, the migrations without an outcome whose group has not started to continue that write path,
 * in the given scope when scope is given, and of those the one proposed last; null when none does.
 */
async function proposingMigration(root: string, file: string, scope: any) {
  let found: any = null;
  for (const run of await allRuns(root)) {
    if (!takesAnswers(run)) continue;
    // A run continues one group while its other groups still ask, so a migration shows while its own group has not started to continue.
    const continuing = new Set(groupStates(run).filter((group: any) => group.continuingAt !== null).flatMap((group: any) => group.migrations.map((migration: any) => migration.id)));
    for (const migration of run.migrations ?? []) {
      if (migration.outcome || continuing.has(migration.id) || typeof migration.content !== "string" || migration.target?.path !== file) continue;
      if (scope !== undefined && scope !== null && labelOf(migration.target.scope) !== labelOf(scope)) continue;
      if (!found || String(migration.proposedAt ?? "") >= String(found.migration.proposedAt ?? "")) found = { run, migration };
    }
  }
  return found;
}

// The 0-based block of the proposed text that shows a point: an unknown value's line, or the heading line of the entry an entry or conflict point names.
function pointBlock(point: any, migration: any, blocks: any[]) {
  if (point.kind === "unknown") return Number.isInteger(point.line) ? blockAtLine(blocks, point.line)?.index ?? null : null;
  const entry = entriesFor(migration.type, migration.content).find((item: any) => item.id === point.entry);
  if (!entry) return null;
  const lines = migration.content.split("\n");
  let heading = entry.from;
  while (heading < entry.to && !/^#{1,6}\s/.test(lines[heading] ?? "")) heading += 1;
  return blockAtLine(blocks, (heading < entry.to ? heading : entry.from) + 1)?.index ?? null;
}

/**
 * The proposed file at a project-relative path, or null when no run that takes answers proposes one there:
 * { run, migration, content, version, proposedAt, source, sourceText, sourceVersion, target, points, open }, where content is the proposed text and version its sha256: version,
 * source { path, scope } and sourceText and sourceVersion the source the migration read, target { path, scope } the file it writes,
 * points each point of kind unknown, entry, or conflict as { id, kind, block, question, recommendation, recommended, settled, answer, open, closed },
 * with block the 0-based index of its block in the proposed text, answer { choice, value, by, at } or null, and closed whether its group already continues or ended,
 * and open the number of its asked points without an answer that still take one.
 * scope, when given, limits it to a migration that writes the path in that scope.
 */
export async function proposedFile(projectRoot: string, file: string, { scope = undefined }: { scope?: any } = {}) {
  const root = await realpath(projectRoot);
  const found = await proposingMigration(root, file, scope);
  if (!found) return null;
  const { run, migration } = found;
  const blocks = documentBlocks(file, migration.content);
  const entries = new Map<string, any>(questionPoints(run).map((entry: any) => [entry.point.id, entry]));
  const points = (migration.points ?? []).filter((point: any) => BLOCK_POINTS.has(point.kind) && (point.asked || point.settled)).map((point: any) => {
    const entry = entries.get(point.id) ?? null;
    const recorded = isRecord(run.answers?.[point.id]) ? run.answers[point.id] : null;
    const recommendation = point.asked?.recommendation ?? null;
    return {
      id: point.id, kind: point.kind, block: pointBlock(point, migration, blocks),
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
    run: run.id, migration: migration.id, content: migration.content, version: versionOf(migration.content), proposedAt: migration.proposedAt ?? null,
    source: { path: migration.source.path, scope: migration.source.scope ?? null },
    sourceText: typeof migration.sourceText === "string" ? migration.sourceText : null,
    sourceVersion: migration.versions?.source ?? null,
    target: { path: migration.target.path, scope: migration.target.scope ?? null },
    points,
    open: points.filter((point: any) => point.open).length
  };
}
