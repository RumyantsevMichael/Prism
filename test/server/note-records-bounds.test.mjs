import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { documentBlocks, placeNote } from "../../dist/server/review/public/views/document-blocks.js";
import { renderText } from "../../dist/server/review/public/views/markdown.js";
import { checkout, isolateGit, ok, refused, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// The work a read of notes does stays bounded by the read, whatever an artifact, its notes, or the store's history hold.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const timed = (work) => { const started = performance.now(); const result = work(); return { result, ms: performance.now() - started }; };

test("a long run of blank lines splits and renders in time linear in its length", () => {
  const between = "\n".repeat(200000);
  const paragraphs = timed(() => documentBlocks("x.md", `a\n${between}b\n`));
  assert.deepEqual(paragraphs.result.map((block) => [block.kind, block.startLine, block.endLine]), [["paragraph", 1, 1], ["paragraph", 200002, 200002]]);
  assert.ok(paragraphs.ms < 500, `200000 blank lines between two paragraphs split in ${paragraphs.ms} ms`);
  // Blank lines inside an open list are looked past to the line that continues it.
  const listed = timed(() => documentBlocks("x.md", `- a\n${between}  b\n- c\n`));
  assert.deepEqual(listed.result.map((block) => [block.kind, block.startLine, block.endLine]), [["item", 1, 200002], ["item", 200003, 200003]]);
  assert.ok(listed.ms < 500, `200000 blank lines inside a list item split in ${listed.ms} ms`);
  const rendered = timed(() => renderText("x.md", `- a\n${between}b\n`));
  assert.ok(rendered.ms < 500, `200000 blank lines render in ${rendered.ms} ms`);
});

test("placing 1000 notes that match nothing on 5000 blocks reads each block's words once", () => {
  const words = Array.from({ length: 42 }, (_, index) => `word${index}`);
  const content = Array.from({ length: 5000 }, (_, index) => `Paragraph ${index} ${words.join(" ")}.`).join("\n\n");
  const blocks = documentBlocks("x.md", content);
  assert.equal(blocks.length, 5000);
  const placed = timed(() => Array.from({ length: 1000 }, (_, index) => placeNote({ block: { index, kind: "paragraph", text: `zz${index}`, shown: `qq${index} rr${index}` }, words: null, sameVersion: false }, blocks)));
  assert.ok(placed.result.every((placement) => placement.status === "gone"));
  assert.ok(placed.ms < 1000, `1000 unmatched notes placed in ${placed.ms} ms`);
  // A note whose words most blocks share still finds its nearest best match.
  const near = placeNote({ block: { index: 4000, kind: "paragraph", text: "old", shown: `Paragraph 4000 ${words.join(" ")}` }, words: null, sameVersion: false }, blocks);
  assert.deepEqual([near.status, near.index], ["changed", 4000]);
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const version = (text) => `sha256:${execFileSync("sha256sum", { input: text }).toString().split(" ")[0]}`;

test("comments on versions that the store's history lacks cost a few Git commands per read, and a found version is kept", async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  const trace = path.join(place.parent, "git-trace.log");
  const agent = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: "6a0c1f2e-4444-4a8e-9d21-7f0c3b9e4a16", GIT_TRACE: trace } });
  const file = "docs/plans/billing/history.md";
  const location = "plans/billing/history.md";
  // The store's history holds three versions of the file, and the current one is the last.
  git(place.store, "init", "-q", "-b", "main");
  const texts = ["# History\n\nFirst text.\n", "# History\n\nSecond text.\n\nMore.\n", "# History\n\nThird text.\n"];
  let written = null;
  for (const text of texts) {
    written = await writeArtifact(agent, file, text, { expectedVersion: written?.version ?? null });
    git(place.store, "add", "-A");
    git(place.store, "commit", "-q", "-m", "revision");
  }
  const folder = path.join(place.store, "artifact-comments", ...location.split("/"));
  await mkdir(folder, { recursive: true });
  const comment = (number, line, onVersion) => {
    const at = new Date(Date.UTC(2026, 10, 7) + number * 1000).toISOString();
    const name = `${at.replace(/[:.]/g, "-")}-${number.toString(16).padStart(8, "0")}.json`;
    const value = { location, version: onVersion, line, text: `Comment ${number}.`, author: { name: "Grace", host: "laptop" }, at, entry: number.toString(16).padStart(32, "0"), by: { name: "Grace", email: null, checkout: "acme/web" }, via: "review-app" };
    return writeFile(path.join(folder, name), `${JSON.stringify(value)}\n`);
  };
  // One comment on the second version, which the history holds, and fifty on versions it never held.
  await comment(1, 5, version(texts[1]));
  for (let number = 2; number <= 51; number += 1) await comment(number, 3, version(`never stored ${number}`));
  const commands = async () => (await readFile(trace, "utf8").catch(() => "")).split("\n").filter((line) => /trace: built-in: git (log|show|cat-file|rev-parse)\b/.test(line)).length;
  const before = await commands();
  const first = ok(await agent.call("get_artifact", { path: file, noteOffset: 1 }));
  const afterFirst = await commands();
  assert.equal(first.totalNotes, 51);
  const found = first.notes.find((note) => note.carriedOver?.line === 5);
  assert.equal(found.block.text, "More.", "the comment's block comes from the version that the history holds");
  assert.equal(first.notes.filter((note) => note.block === null).length, 20 - 1, "every comment on a lost version on the page is gone");
  assert.ok(afterFirst - before <= 6, `the first read ran ${afterFirst - before} history commands`);
  ok(await agent.call("get_artifact", { path: file, noteOffset: 21 }));
  const afterSecond = await commands();
  assert.ok(afterSecond - afterFirst <= 1, `a later read at the same HEAD ran ${afterSecond - afterFirst} history commands`);
});

test("a note folder that a sync filled past its bound reads as its oldest change files on every machine", async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  const agent = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: "6a0c1f2e-5555-4a8e-9d21-7f0c3b9e4a16" } });
  const file = "docs/plans/billing/full.md";
  const written = await writeArtifact(agent, file, "# Full\n\nSome text.\n");
  const { results } = ok(await agent.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 3, text: "A note." }] }));
  const folder = path.join(place.store, "artifact-notes", "plans", "billing", "full.md", results[0].note);
  // 1005 replies arrive, newest first, so the order they are written in is not the order they are read in.
  for (let number = 1004; number >= 0; number -= 1) {
    const at = new Date(Date.UTC(2030, 0, 1) + number * 1000).toISOString();
    const value = { kind: "reply", reply: `r-${number.toString(16).padStart(16, "0")}`, text: `Reply ${number}.`, author: { type: "person", name: "Grace", host: "laptop" }, mentions: [], at };
    await writeFile(path.join(folder, `${at.replace(/[:.]/g, "-")}-${number.toString(16).padStart(8, "0")}.json`), `${JSON.stringify(value)}\n`);
  }
  const note = ok(await agent.call("get_artifact", { path: file })).notes[0];
  assert.equal(note.replies.length, 999, "the note's first file and its 999 oldest replies are the 1000 files a note holds");
  assert.equal(note.replies[0].text, "Reply 0.");
  assert.equal(note.replies.at(-1).text, "Reply 998.");
  refused(await agent.call("update_notes", { path: file, operations: [{ op: "reply", note: note.id, text: "One more." }] }), "note_limit");
});
