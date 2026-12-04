import assert from "node:assert/strict";
import { mkdir, rm, truncate, writeFile } from "node:fs/promises";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { appliedArtifactActions } from "../../dist/server/workflow/store-artifacts.mjs";
import { checkout, git, isolateGit, ok, requirementFile, server, workspace } from "./fixtures/workspace-artifacts.mjs";
import { pause } from "./fixtures/wait.mjs";

// Recent changes lists people's note changes from the notes' own change files, so agents' changes under newer names cost a bounded number of file reads per read,
// and each later read goes on from what the earlier ones learned until the people's changes appear.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const LATEST = 20;
const READ_BUDGET = LATEST * 4;
const LOCATION = "requirements/f0.md";
const timeOf = (second) => new Date(Date.UTC(2026, 10, 7) + second * 1000).toISOString();
const nameOf = (at, suffix) => `${at.replace(/[:.]/g, "-")}-${suffix.toString(16).padStart(8, "0")}.json`;
const noteId = (number) => `n-${number.toString(16).padStart(16, "0")}`;
const person = { type: "person", name: "Grace", host: "laptop" };
const agent = { type: "agent", name: "Claude", harness: null, model: null, workItem: null, session: "session-1", startedBy: null, machine: "" };
const stateChange = (by, at) => ({ kind: "state", state: "addressed", by, at });

// Count the note change files that the process opens while action runs, through the module that every reader opens files with.
async function noteOpens(action) {
  const original = fs.open;
  const opened = [];
  fs.open = (target, ...rest) => { if (String(target).includes(`${path.sep}artifact-notes${path.sep}`)) opened.push(String(target)); return original(target, ...rest); };
  syncBuiltinESMExports();
  try { return { result: await action(), opened }; }
  finally { fs.open = original; syncBuiltinESMExports(); }
}

const noteActions = (entries) => entries.filter((entry) => entry.action.startsWith("note."));

test("people's note changes under many newer agent changes are listed within a few reads, each read opening at most its budget of change files", { timeout: 240000 }, async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api);
  ok(await prism.call("update_artifact", { operations: [{ op: "write", path: `docs/${LOCATION}`, content: requirementFile("F0"), expectedVersion: null }] }));
  const PEOPLE = 5;
  const AGENTS = 300;
  const NOTES = 10;
  const folderOf = (number) => path.join(place.store, "artifact-notes", ...LOCATION.split("/"), noteId(number));
  for (let number = 0; number < NOTES; number += 1) await mkdir(folderOf(number), { recursive: true });
  // The people's changes are the oldest; every agent change is newer than all of them.
  for (let index = 0; index < PEOPLE; index += 1) {
    const at = timeOf(index);
    await writeFile(path.join(folderOf(index % NOTES), nameOf(at, index)), `${JSON.stringify(stateChange(person, at))}\n`);
  }
  for (let index = 0; index < AGENTS; index += 1) {
    const at = timeOf(1000 + index);
    await writeFile(path.join(folderOf(index % NOTES), nameOf(at, 1000 + index)), `${JSON.stringify(stateChange(agent, at))}\n`);
  }
  // A file changed within a second of a read may share its stamp with a later change on a coarse clock, so the reads wait that long, as a poll after a sync does.
  await pause(1500, "a file written within a second of a read is read again, so the files must age past that window, as after a sync");
  let listed = [];
  let calls = 0;
  while (listed.length < PEOPLE && calls < Math.ceil(AGENTS / READ_BUDGET) + 2) {
    const { result, opened } = await noteOpens(() => appliedArtifactActions(api, { latest: LATEST }));
    calls += 1;
    assert.ok(opened.length <= READ_BUDGET, `read ${calls} opens at most ${READ_BUDGET} change files: ${opened.length}`);
    listed = noteActions(result);
  }
  assert.equal(listed.length, PEOPLE, `the people's changes are listed after ${calls} reads`);
  assert.ok(listed.every((entry) => entry.by.name === "Grace"), "only the people's changes are listed");
  assert.ok(calls <= Math.ceil(AGENTS / READ_BUDGET) + 1, `each read goes on from what the earlier ones learned: ${calls} reads`);
  // Once every file is known, a read opens none but the changes it lists, which their kept form gives.
  const again = await noteOpens(() => appliedArtifactActions(api, { latest: LATEST }));
  assert.equal(noteActions(again.result).length, PEOPLE);
  assert.ok(again.opened.length <= PEOPLE, `a read after the files are known opens at most the ${PEOPLE} changes it lists: ${again.opened.length}`);
});

test("a person's note change that one read failed to open is listed by the reads after it", { timeout: 120000 }, async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api);
  ok(await prism.call("update_artifact", { operations: [{ op: "write", path: `docs/${LOCATION}`, content: requirementFile("F0"), expectedVersion: null }] }));
  const folder = path.join(place.store, "artifact-notes", ...LOCATION.split("/"), noteId(1));
  await mkdir(folder, { recursive: true });
  const at = timeOf(0);
  await writeFile(path.join(folder, nameOf(at, 1)), JSON.stringify(stateChange(person, at)) + "\n");
  // Past the window in which a just-written file is never taken by its stamp, so a wrongly recorded failure would be trusted.
  await pause(1500, "a file written within a second of a read is read again, so the files must age past that window, as after a sync");
  const original = fs.open;
  fs.open = (target, ...rest) => {
    if (!String(target).includes(`${path.sep}artifact-notes${path.sep}`)) return original(target, ...rest);
    const error = new Error("EMFILE: too many open files");
    error.code = "EMFILE";
    return Promise.reject(error);
  };
  syncBuiltinESMExports();
  try { await appliedArtifactActions(api, { latest: LATEST }); }
  finally { fs.open = original; syncBuiltinESMExports(); }
  const listed = [];
  for (let read = 0; read < 3; read += 1) listed.push(noteActions(await appliedArtifactActions(api, { latest: LATEST })).length);
  assert.deepEqual(listed, [1, 1, 1], `each later read lists the person's change: ${listed}`);
});

test("a person's note change under more newer over-limit files than one read takes is listed by a later read", { timeout: 120000 }, async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api);
  ok(await prism.call("update_artifact", { operations: [{ op: "write", path: `docs/${LOCATION}`, content: requirementFile("F0"), expectedVersion: null }] }));
  const folder = path.join(place.store, "artifact-notes", ...LOCATION.split("/"), noteId(1));
  await mkdir(folder, { recursive: true });
  const at = timeOf(0);
  await writeFile(path.join(folder, nameOf(at, 0)), JSON.stringify(stateChange(person, at)) + "\n");
  // Sparse files one byte over the 4 MiB limit, which no read takes at their size.
  for (let index = 1; index <= READ_BUDGET; index += 1) {
    const file = path.join(folder, nameOf(timeOf(index), index));
    await writeFile(file, "");
    await truncate(file, 4 * 1024 * 1024 + 1);
  }
  // Past the window in which a just-written file is never taken by its stamp.
  await pause(1500, "a file written within a second of a read is read again, so the files must age past that window, as after a sync");
  const listed = [];
  for (let read = 0; read < 3; read += 1) listed.push(noteActions(await appliedArtifactActions(api, { latest: LATEST })).length);
  assert.deepEqual(listed.slice(1), [1, 1], `the reads after the first list the person's change: ${listed}`);
});
