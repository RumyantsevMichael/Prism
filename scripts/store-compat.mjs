#!/usr/bin/env node
// Checks that a build of Prism and the latest release share one record store without losing or changing records.
// check-samples reads every saved record sample under test/store-samples with a build and writes it back, failing on a field lost or changed,
// on a record kind of the build that no sample holds, and on a store format raise that the pull request does not mark.
// Usage: node scripts/store-compat.mjs check-samples [--build <dir>] [--samples <dir>] [--store-format-change]
// Each failure prints as its own line starting "fail: "; the command exits 0 with none, 1 with any, and 2 with "error: <reason>" on stderr for a setup error.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UNRELEASED = "unreleased";
const STORE_FORMAT_FILE = "store-format.json";
const RELEASE_NAME = /^(\d+)\.(\d+)\.(\d+)$/;

class SetupError extends Error {}

const COMMANDS = {
  "check-samples": { options: { "--build": "value", "--samples": "value", "--store-format-change": "flag" }, run: checkSamples }
};

function parseArguments(argv) {
  const [command, ...rest] = argv;
  if (command === undefined) throw new SetupError(`a command is missing; the commands are ${Object.keys(COMMANDS).join(", ")}`);
  const spec = COMMANDS[command];
  if (!spec) throw new SetupError(`unknown command ${command}; the commands are ${Object.keys(COMMANDS).join(", ")}`);
  const options = {};
  for (let at = 0; at < rest.length; at += 1) {
    const name = rest[at];
    const kind = spec.options[name];
    if (!kind) throw new SetupError(`unknown option ${name} of ${command}`);
    if (kind === "flag") options[name] = true;
    else {
      const value = rest[at + 1];
      if (value === undefined || value.startsWith("--")) throw new SetupError(`the option ${name} needs a value`);
      options[name] = value;
      at += 1;
    }
  }
  return { command, spec, options };
}

// Each file below a folder, as forward-slash paths relative to it, in name order.
function filesBelow(base, relative = "") {
  const files = [];
  const entries = readdirSync(path.join(base, relative), { withFileTypes: true }).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  for (const entry of entries) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...filesBelow(base, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

const releaseParts = (name) => RELEASE_NAME.exec(name).slice(1).map(Number);
const byRelease = (left, right) => {
  const [a, b] = [releaseParts(left), releaseParts(right)];
  for (let at = 0; at < 3; at += 1) if (a[at] !== b[at]) return a[at] - b[at];
  return 0;
};

function sampleFormat(file) {
  let value;
  try { value = JSON.parse(readFileSync(file, "utf8")); }
  catch { throw new SetupError(`${file} is no store format record`); }
  if (!Number.isSafeInteger(value?.format)) throw new SetupError(`${file} names no whole store format`);
  return value.format;
}

async function loadBuild(build) {
  const kindsFile = path.join(build, "dist/server/workflow/record-kinds.mjs");
  const formatFile = path.join(build, "dist/server/workflow/store-format.mjs");
  for (const file of [kindsFile, formatFile]) if (!existsSync(file)) throw new SetupError(`the build ${build} has no ${path.relative(build, file).split(path.sep).join("/")}`);
  const kinds = await import(pathToFileURL(kindsFile).href);
  const { STORE_FORMAT } = await import(pathToFileURL(formatFile).href);
  if (!Array.isArray(kinds.STORE_RECORD_KINDS) || typeof kinds.storeRecordKind !== "function" || typeof kinds.roundTripRecord !== "function") throw new SetupError(`the build's record-kinds.mjs does not export STORE_RECORD_KINDS, storeRecordKind, and roundTripRecord`);
  if (!Number.isSafeInteger(STORE_FORMAT)) throw new SetupError("the build's store-format.mjs exports no whole STORE_FORMAT");
  return { ...kinds, format: STORE_FORMAT };
}

const pointerOf = (parts) => parts.map((part) => `/${String(part).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const sameValue = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const canonical = (value) => Array.isArray(value) ? value.map(canonical) : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;

/** The differences of a written value from a sample's, from the top: each { pointer, how } where how is lost or changed, at the first level that differs. A key the written value adds is none. */
export function differences(sample, written, parts = []) {
  if (isObject(sample) && isObject(written)) {
    return Object.keys(sample).flatMap((key) => (Object.hasOwn(written, key) ? differences(sample[key], written[key], [...parts, key]) : [{ pointer: pointerOf([...parts, key]), how: "lost" }]));
  }
  if (Array.isArray(sample) && Array.isArray(written)) {
    return sample.flatMap((item, index) => (index < written.length ? differences(item, written[index], [...parts, index]) : [{ pointer: pointerOf([...parts, index]), how: "lost" }]));
  }
  return sameValue(sample, written) ? [] : [{ pointer: pointerOf(parts), how: "changed" }];
}

function parsedJson(bytes) {
  try { return { json: true, value: JSON.parse(bytes.toString("utf8")) }; }
  catch { return { json: false, value: null }; }
}

// The JSON value that written bytes begin with: the whole text, else its longest run of whole lines that parses, so text a writer adds after the value changes no field.
function leadingJson(bytes) {
  const whole = parsedJson(bytes);
  if (whole.json) return whole;
  const lines = bytes.toString("utf8").split("\n");
  for (let count = lines.length - 1; count > 0; count -= 1) {
    try { return { json: true, value: JSON.parse(lines.slice(0, count).join("\n")) }; }
    catch { /* a shorter run of lines may parse */ }
  }
  return whole;
}

async function checkSamples(options) {
  const build = path.resolve(options["--build"] ?? REPOSITORY);
  const samples = path.resolve(options["--samples"] ?? path.join(REPOSITORY, "test/store-samples"));
  const loaded = await loadBuild(build);
  if (!existsSync(samples) || !statSync(samples).isDirectory()) throw new SetupError(`the samples folder ${samples} does not exist`);
  const folders = readdirSync(samples, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const unknown = folders.filter((name) => name !== UNRELEASED && !RELEASE_NAME.test(name));
  if (unknown.length) throw new SetupError(`the samples folder holds ${unknown.join(", ")}, which is neither a release nor ${UNRELEASED}`);
  const releases = folders.filter((name) => name !== UNRELEASED).sort(byRelease);
  const failures = [];
  const lines = [];

  // A release folder's format is that of its own store-format.json sample, else that of the nearest older release that holds one, else 0.
  const formats = new Map();
  let carried = 0, released = null;
  for (const release of releases) {
    const file = path.join(samples, release, STORE_FORMAT_FILE);
    if (existsSync(file)) carried = released = sampleFormat(file);
    formats.set(release, carried);
  }
  if (folders.includes(UNRELEASED)) formats.set(UNRELEASED, loaded.format);
  if (released !== null && loaded.format > released) {
    const raised = `store format raised from ${released} to ${loaded.format}`;
    if (options["--store-format-change"]) lines.push(raised);
    else failures.push(`fail: ${raised} without the store-format label`);
  }

  const held = new Set();
  let checked = 0;
  for (const folder of [...releases, ...(folders.includes(UNRELEASED) ? [UNRELEASED] : [])]) {
    const base = path.join(samples, folder);
    for (const relative of filesBelow(base)) {
      const kind = loaded.storeRecordKind(relative);
      if (kind !== null) held.add(kind);
      if (formats.get(folder) !== loaded.format) continue;
      const name = `${folder}/${relative}`;
      if (kind === null) { failures.push(`fail: sample ${name}: no record kind in this build`); continue; }
      const bytes = readFileSync(path.join(base, relative));
      let written;
      try { written = Buffer.from(await loaded.roundTripRecord(relative, bytes)); }
      catch (error) { failures.push(`fail: sample ${name}: unreadable: ${error instanceof Error ? error.message : String(error)}`); continue; }
      checked += 1;
      const sample = parsedJson(bytes);
      if (!sample.json) {
        if (!written.equals(bytes)) failures.push(`fail: sample ${name}: content changed`);
        continue;
      }
      const back = leadingJson(written);
      const found = back.json ? differences(sample.value, back.value) : [{ pointer: "", how: "changed" }];
      for (const { pointer, how } of found) failures.push(`fail: sample ${name}: field ${pointer} ${how}`);
    }
  }
  for (const kind of loaded.STORE_RECORD_KINDS) if (!held.has(kind)) failures.push(`fail: record kind ${kind} has no saved sample`);
  for (const line of lines) console.log(line);
  for (const failure of failures) console.log(failure);
  console.log(`checked ${checked} samples of store format ${loaded.format}${failures.length ? `, ${failures.length} failed` : ""}`);
  return failures.length ? 1 : 0;
}

async function main(argv) {
  try {
    const { spec, options } = parseArguments(argv);
    return await spec.run(options);
  } catch (error) {
    if (!(error instanceof SetupError)) throw error;
    console.error(`error: ${error.message}`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
