import assert from "node:assert/strict";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { checkout, isolateGit, ok, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// Review probe of contract clause 11: notes that move with their artifact must stay at paths a store shares.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

async function filesBelow(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) if (entry.isFile()) found.push(path.join(entry.parentPath ?? entry.path, entry.name));
  return found;
}

test("clause 11: move_scope never places a note change file at a store path longer than 512 bytes", async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  const agent = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: "6a0c1f2e-3333-4a8e-9d21-7f0c3b9e4a16" }, client: { name: "claude-code", version: "2.1.330" } });
  // A workspace location of 430 bytes takes a note; its repository location, 17 bytes longer, is within the 455 bytes a location may hold.
  const folders = ["a".repeat(100), "b".repeat(100), "c".repeat(100), "d".repeat(100)].join("/");
  const name = `${"e".repeat(430 - "plans/".length - folders.length - 1 - ".md".length)}.md`;
  const file = `docs/plans/${folders}/${name}`;
  assert.equal(Buffer.byteLength(`plans/${folders}/${name}`), 430);
  const written = await writeArtifact(agent, file, "# Title\n\nSome text.\n", { scope: "workspace" });
  ok(await agent.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 3, text: "A note." }] }));
  const moved = await agent.call("update_artifact", { operations: [{ op: "move_scope", path: file, expectedVersion: written.version, scope: "repository" }] });
  if (moved.isError || moved.structuredContent?.code) return; // A refused move leaves the notes where they fit.
  const notesRoot = path.join(place.store, "artifact-notes");
  const tooLong = (await filesBelow(notesRoot)).map((target) => path.relative(place.store, target).split(path.sep).join("/")).filter((relative) => Buffer.byteLength(relative) > 512);
  assert.deepEqual(tooLong, [], "every note change file stays at a path that a store shares");
});
