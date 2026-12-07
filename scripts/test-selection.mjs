#!/usr/bin/env node
// Choose the categories of server test files that a pull request's Validate run leaves out, as the --skip value of scripts/test-shard.mjs.
// A push to main, the nightly run, and a release run test everything; a pull request leaves out what it cannot affect or what main catches soon enough:
// - On Windows it runs no browser file. Those files check the review app's pages, which Linux checks on every pull request;
//   Windows runs them on main and each night, so a failure there shows on main a day late at worst.
// - On Linux it runs the files that check the whole review app at once (UI_SWEEP_FILES) only when the pull request changes a path that can move what they check.
//   Without the list of changed files it runs them, since a missing list proves nothing.
// - On either system it still runs each test file that the pull request adds or edits, so a new or changed browser file runs on Windows before it merges.
// Usage: node scripts/test-selection.mjs --os linux|windows [--pull-request] [--changed <file listing one changed path per line>]
//        node scripts/test-selection.mjs --kept [--pull-request] [--changed <file>] prints the files that run whatever is left out, as the --keep value of scripts/test-shard.mjs.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { UI_SWEEP_FILES } from "./test-shard.mjs";

// The paths whose change can move what the whole-app checks see: the review app's code and assets, the demo and mockups they compare,
// the test fixtures, the build of the runtime the tests run, and the selection itself.
export const UI_PATHS = Object.freeze([
  /^src\/server\/review\//,
  /^scripts\/review-demo\//,
  /^scripts\/brand\//,
  /^test\/server\/fixtures\//,
  /^scripts\/native-build\//,
  /^src\/native-runtime\//,
  /^package(?:-lock)?\.json$/,
  /^\.github\/workflows\/validate\.yml$/,
  /^scripts\/test-(?:shard|selection)\.mjs$/,
  ...UI_SWEEP_FILES.map((file) => new RegExp(`^test/server/${file.replaceAll(".", "\\.")}$`))
]);

/** The --skip categories for one system's run: none outside a pull request. changed is null when the list of changed paths is unknown. */
export function skippedCategories({ os, pullRequest, changed }) {
  if (!pullRequest) return [];
  if (os === "windows") return ["browser", "ui-sweep"];
  if (os !== "linux") throw new Error(`--os takes linux or windows, not ${os}`);
  if (changed === null || changed.some((file) => UI_PATHS.some((pattern) => pattern.test(file)))) return [];
  return ["ui-sweep"];
}

/** The server test files that a pull request adds or edits, named as scripts/test-shard.mjs names them, which run whatever category is left out. */
export function keptFiles({ pullRequest, changed }) {
  if (!pullRequest || changed === null) return [];
  return [...new Set(changed.map((file) => file.match(/^test\/server\/([^/]+\.test\.mjs)$/)?.[1]).filter(Boolean))].sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { os: { type: "string" }, kept: { type: "boolean", default: false }, "pull-request": { type: "boolean", default: false }, changed: { type: "string" } } });
  const changed = values.changed ? readFileSync(values.changed, "utf8").split(/\r?\n/).filter(Boolean) : null;
  const chosen = values.kept ? keptFiles({ pullRequest: values["pull-request"], changed }) : skippedCategories({ os: values.os, pullRequest: values["pull-request"], changed });
  process.stdout.write(`${chosen.join(",")}\n`);
}
