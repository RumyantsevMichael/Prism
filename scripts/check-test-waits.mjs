#!/usr/bin/env node
// Finds fixed sleeps in the tests, which pass on a fast machine and fail on a slow runner.
// A test waits for the state it checks with settled() from test/server/fixtures/wait.mjs, or for an event such as a locator or a response,
// and uses pause(ms, reason) only where nothing can be awaited, such as a check that something does not happen.
// Any other sleep, such as a test's own delay helper or a Promise around setTimeout, is counted per file against scripts/test-waits-known.json:
// a file may not gain one, and a file that loses one lowers its number with --update, so the list only shrinks.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCANNED = ["test"];
const KNOWN = path.join(ROOT, "scripts/test-waits-known.json");
// The wait helpers themselves sleep between readings.
const EXEMPT = new Set(["test/server/fixtures/wait.mjs"]);

// A fixed sleep: Playwright's waitForTimeout, a Promise around setTimeout, or a local delay or sleep helper given a number.
const SLEEP = /\bwaitForTimeout\(|new Promise\(\(?\w*\)? => setTimeout\(\w+, [^)]+\)\)|\bawait (?:delay|sleep)\(\d/;
// A sleep inside a loop polls for a state, which ends as soon as the state arrives.
const LOOP = /\b(?:for|while)\s*\(/;
const CHECK = /^\s*(?:assert\b|assert\.|t\.assert\b)/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*)/;
// Any sleep outside the wait helpers: a Promise that resolves from setTimeout, or the promise form of setTimeout imported from node:timers/promises.
const RAW_SLEEP = /new Promise\(\s*\(?\s*\w*\s*\)?\s*=>\s*\{?\s*setTimeout\(|\bfrom\s+["']node:timers\/promises["']/g;

const SPLIT_PROMISE = /new Promise\(\s*\(?\s*\w*\s*\)?\s*=>\s*\{\s*$/;

// Whether the text before a match leaves it inside a string literal, such as a source file that a test writes.
function inString(line, index) {
  let quote = null;
  for (let at = 0; at < index; at += 1) {
    const character = line[at];
    if (character === "\\") { at += 1; continue; }
    if (quote) { if (character === quote) quote = null; } else if (character === '"' || character === "'" || character === "`") quote = character;
  }
  return quote !== null;
}

// The lines of a source that sleep outside the wait helpers, a line once however many sleeps it holds.
export function rawSleeps(source) {
  const lines = source.split("\n");
  return lines.flatMap((line, index) => {
    if (COMMENT.test(line)) return [];
    // A Promise whose body opens on this line and starts with setTimeout on the next is the same sleep written over two lines.
    const joined = SPLIT_PROMISE.test(line) && /^\s*setTimeout\(/.test(lines[index + 1] ?? "") ? `${line} ${lines[index + 1].trim()}` : line;
    return [...joined.matchAll(RAW_SLEEP)].some((match) => !inString(joined, match.index)) ? [index + 1] : [];
  });
}

export function findings(source, file) {
  const lines = source.split("\n");
  const found = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (COMMENT.test(line)) continue;
    if (/\bwaitForTimeout\(/.test(line)) {
      found.push({ file, line: index + 1, reason: "waitForTimeout is a fixed sleep: wait for the state with settled() or a locator, or use pause(ms, reason)" });
      continue;
    }
    if (!SLEEP.test(line) || LOOP.test(line)) continue;
    let next = index + 1;
    while (next < lines.length && (lines[next].trim() === "" || COMMENT.test(lines[next]))) next += 1;
    if (next < lines.length && CHECK.test(lines[next])) {
      found.push({ file, line: index + 1, reason: "a fixed sleep before a check: wait for the state with settled(), or use pause(ms, reason) where nothing can be awaited" });
    }
  }
  return found;
}

// Compares each file's sleeps with its known number: a file over its number gets one finding per sleep line, and a file under it is named so the number comes down.
export function compareKnown(counts, known) {
  const over = [];
  const under = [];
  for (const [file, lines] of Object.entries(counts)) {
    const allowed = known[file] ?? 0;
    if (lines.length > allowed) over.push(...lines.map((line) => ({ file, line, reason: `a sleep outside test/server/fixtures/wait.mjs (${lines.length} here, ${allowed} known): wait for the state with settled() or an event, or use pause(ms, reason) where nothing can be awaited` })));
    else if (lines.length < allowed) under.push({ file, count: lines.length, allowed });
  }
  for (const [file, allowed] of Object.entries(known)) if (!(file in counts) && allowed > 0) under.push({ file, count: 0, allowed });
  return { over, under };
}

function files(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : files(full);
    return entry.name.endsWith(".mjs") ? [full] : [];
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const scanned = SCANNED.flatMap((directory) => files(path.join(ROOT, directory)))
    .map((full) => path.relative(ROOT, full).split(path.sep).join("/"))
    .filter((file) => !EXEMPT.has(file))
    .sort();
  const sources = new Map(scanned.map((file) => [file, readFileSync(path.join(ROOT, file), "utf8")]));
  const counts = Object.fromEntries([...sources].map(([file, source]) => [file, rawSleeps(source)]).filter(([, lines]) => lines.length > 0));
  const known = JSON.parse(readFileSync(KNOWN, "utf8"));
  const { over, under } = compareKnown(counts, known);
  if (process.argv.includes("--update")) {
    if (over.length > 0) {
      for (const item of over) console.error(`${item.file}:${item.line}: ${item.reason}`);
      console.error("--update only lowers known numbers; remove the new sleeps first.");
      process.exit(1);
    }
    const lowered = Object.fromEntries(Object.entries(counts).map(([file, lines]) => [file, lines.length]));
    writeFileSync(KNOWN, `${JSON.stringify(lowered, null, 2)}\n`);
    console.log(`${Object.values(lowered).reduce((sum, count) => sum + count, 0)} known sleeps in ${Object.keys(lowered).length} files.`);
    process.exit(0);
  }
  const found = [...[...sources].flatMap(([file, source]) => findings(source, file)), ...over];
  for (const item of found) console.error(`${item.file}:${item.line}: ${item.reason}`);
  for (const item of under) console.error(`${item.file}: ${item.count} sleeps where ${item.allowed} are known; run npm run check:test-waits -- --update to lower the number.`);
  if (found.length > 0) console.error(`${found.length} fixed sleep${found.length === 1 ? "" : "s"} found; see "Waiting in tests" in CONTRIBUTING.md.`);
  if (found.length > 0 || under.length > 0) process.exit(1);
  console.log(`No new fixed sleep; ${Object.values(known).reduce((sum, count) => sum + count, 0)} known sleeps remain.`);
}
