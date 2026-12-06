import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "./fixtures/isolated-env.mjs";
import { checkout, isolateGit, ok, refused, requirementFile, server, version, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// Contract clauses 1 to 28 of the notes on documents design, except the words of clauses 13 and 17, which note-words.test.mjs checks: blocks, note records, carried-over comments, and the agent tools get_artifact and update_notes.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";
const PLAN_LOCATION = "plans/billing/slice.md";
const DOC = [
  "# Billing", "", "Status: Draft", "Created: 2026-11-07", "", "## Problem", "", "Invoices go out late.", "",
  "- First item.", "  Nested continuation.", "- Second item.", "", "| A | B |", "| - | - |", "| 1 | 2 |", "",
  "```js", "const x = 1;", "```", "", "> Quoted line.", "", "<a id=\"1\"></a>", "## 1. Send invoices", "",
  "Requirement: The system shall send invoices on the first day.", ""
].join("\n");
const BLOCKS = [
  { index: 0, kind: "heading", startLine: 1, endLine: 1, text: "# Billing", shown: "Billing" },
  { index: 1, kind: "paragraph", startLine: 3, endLine: 4, text: "Status: Draft\nCreated: 2026-11-07", shown: "Status: Draft Created: 2026-11-07" },
  { index: 2, kind: "heading", startLine: 6, endLine: 6, text: "## Problem", shown: "Problem" },
  { index: 3, kind: "paragraph", startLine: 8, endLine: 8, text: "Invoices go out late.", shown: "Invoices go out late." },
  { index: 4, kind: "item", startLine: 10, endLine: 11, text: "- First item.\n  Nested continuation.", shown: "First item. Nested continuation." },
  { index: 5, kind: "item", startLine: 12, endLine: 12, text: "- Second item.", shown: "Second item." },
  { index: 6, kind: "table", startLine: 14, endLine: 16, text: "| A | B |\n| - | - |\n| 1 | 2 |", shown: "A B 1 2" },
  { index: 7, kind: "code", startLine: 18, endLine: 20, text: "```js\nconst x = 1;\n```", shown: "const x = 1;" },
  { index: 8, kind: "quote", startLine: 22, endLine: 22, text: "> Quoted line.", shown: "Quoted line." },
  { index: 9, kind: "heading", startLine: 24, endLine: 25, text: "<a id=\"1\"></a>\n## 1. Send invoices", shown: "1. Send invoices" },
  { index: 10, kind: "paragraph", startLine: 27, endLine: 27, text: "Requirement: The system shall send invoices on the first day.", shown: "Requirement: The system shall send invoices on the first day." }
];
const SESSION_A = "6a0c1f2e-1111-4a8e-9d21-7f0c3b9e4a16";
const SESSION_B = "6a0c1f2e-2222-4a8e-9d21-7f0c3b9e4a16";
const CLIENT = { name: "claude-code", version: "2.1.330" };

async function project(context) {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  const agentA = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: SESSION_A }, client: CLIENT });
  const agentB = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: SESSION_B }, client: CLIENT });
  const written = await writeArtifact(agentA, PLAN, DOC);
  const roadmap = ok(await agentA.call("get_roadmap", {}));
  ok(await agentA.call("update_roadmap", { expectedRevision: roadmap.revision ?? null, operations: [{ op: "add_initiative", id: "billing", title: "Billing", intent: "Send invoices on time.", band: "Next" }] }));
  return { place, api, agentA, agentB, version: written.version };
}
// The tools a Prism server advertises, as a client lists them before it calls one.
async function listedTools(context) {
  const root = await mkdtemp(path.join(os.tmpdir(), "prism-note-tools-"));
  const env = isolatedEnv({ PRISM_REVIEW_APP: "off" });
  delete env.CLAUDE_PROJECT_DIR;
  const child = spawn(process.execPath, [fileURLToPath(new URL("../../dist/server/mcp.mjs", import.meta.url))], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
  context.after(async () => {
    const exited = child.exitCode === null && child.signalCode === null ? new Promise((resolve) => child.once("exit", resolve)) : Promise.resolve();
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 5000);
    await exited;
    clearTimeout(timer);
    await rm(root, { recursive: true, force: true });
  });
  const answers = new Map();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    answers.get(message.id)?.(message);
  });
  const request = (id, method, params) => new Promise((resolve) => {
    answers.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  await request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: CLIENT });
  return (await request(2, "tools/list", {})).result.tools;
}
const notesOf = async (prism, file = PLAN, extra = {}) => ok(await prism.call("get_artifact", { path: file, ...extra }));
const update = (prism, operations, extra = {}) => prism.call("update_notes", { path: PLAN, operations, ...extra });
const noteFolder = (store, location = PLAN_LOCATION) => path.join(store, "artifact-notes", ...location.split("/"));

test("clauses 1, 2, and 22: get_artifact returns the blocks of a Markdown version, one block per heading, paragraph, top-level item, table, fence, and quote", async (context) => {
  const { agentA } = await project(context);
  const read = await notesOf(agentA);
  assert.deepEqual(read.blocks, BLOCKS);
  assert.deepEqual(read.notes, []);
  assert.equal(read.totalNotes, 0);
  assert.equal(read.nextNoteOffset, null);
});

test("clause 1: any other store artifact, such as a diagram view, is one file block that is the whole file", async (context) => {
  const { agentA } = await project(context);
  const source = "@startuml\nclass Invoice\n@enduml\n";
  await writeArtifact(agentA, "docs/plans/billing/model.puml", source);
  const read = await notesOf(agentA, "docs/plans/billing/model.puml");
  assert.deepEqual(read.blocks, [{ index: 0, kind: "file", startLine: 1, endLine: 3, text: "@startuml\nclass Invoice\n@enduml", shown: "@startuml\nclass Invoice\n@enduml" }]);
});

test("clause 22: get_artifact returns only the blocks that overlap its returned lines, each whole, also one that crosses the page's edge", async (context) => {
  const { agentA } = await project(context);
  // Lines 10 to 12 hold the two items.
  assert.deepEqual((await notesOf(agentA, PLAN, { offset: 10, limit: 3 })).blocks, [BLOCKS[4], BLOCKS[5]]);
  // Line 11 is the item's nested line, so the item comes whole although its first line is not returned.
  assert.deepEqual((await notesOf(agentA, PLAN, { offset: 11, limit: 1 })).blocks, [BLOCKS[4]]);
  // Lines 15 to 19 cut through the table and the fence, which both come whole.
  assert.deepEqual((await notesOf(agentA, PLAN, { offset: 15, limit: 5 })).blocks, [BLOCKS[6], BLOCKS[7]]);
  // A blank line between blocks overlaps none.
  assert.deepEqual((await notesOf(agentA, PLAN, { offset: 2, limit: 1 })).blocks, []);
  // The block numbering stays the version's, whichever lines a read returns.
  assert.deepEqual((await notesOf(agentA, PLAN, { offset: 27 })).blocks, [BLOCKS[10]]);
});

test("clause 22: the blocks of a page read of a large Markdown file follow its 64 KiB line page, not the file's size", async (context) => {
  const { agentA } = await project(context);
  const file = "docs/plans/billing/large.md";
  // About 95 KB of paragraphs, each one line, with a blank line between them.
  const paragraphs = Array.from({ length: 1500 }, (_, index) => `Paragraph ${String(index).padStart(4, "0")} says ${"word ".repeat(10).trim()}.`);
  await writeArtifact(agentA, file, `${paragraphs.join("\n\n")}\n`);
  const first = await notesOf(agentA, file);
  assert.ok(first.nextOffset !== null, "the file is longer than one line page");
  const last = first.nextOffset - 1;
  assert.ok(first.blocks.length > 0);
  for (const block of first.blocks) assert.ok(block.startLine <= last && block.endLine >= 1, `block ${block.index} overlaps the returned lines`);
  assert.equal(first.blocks.length, Math.ceil(last / 2), "one block per returned paragraph and no other");
  assert.ok(JSON.stringify(first.blocks).length < 4 * Buffer.byteLength(first.content), "the blocks stay within a small multiple of the page");
  const second = await notesOf(agentA, file, { offset: first.nextOffset });
  assert.equal(second.blocks[0].index, first.blocks.at(-1).index + 1, "the next page starts at the first block it overlaps");
  for (const block of second.blocks) assert.ok(block.endLine >= first.nextOffset, `block ${block.index} overlaps the second page`);
});

test("clause 22: a block whose text exceeds 64 KiB is returned with text and shown null on every read", async (context) => {
  const { agentA } = await project(context);
  const file = "docs/plans/billing/fence.md";
  const fence = ["```text", ...Array.from({ length: 1400 }, (_, index) => `line ${String(index).padStart(4, "0")} ${"x".repeat(50)}`), "```"];
  await writeArtifact(agentA, file, `# Fence\n\n${fence.join("\n")}\n\nAfter.\n`);
  const endLine = 2 + fence.length;
  const whole = { index: 1, kind: "code", startLine: 3, endLine, text: null, shown: null };
  const first = await notesOf(agentA, file);
  assert.deepEqual(first.blocks, [{ index: 0, kind: "heading", startLine: 1, endLine: 1, text: "# Fence", shown: "Fence" }, whole]);
  assert.deepEqual((await notesOf(agentA, file, { offset: 700, limit: 5 })).blocks, [whole]);
  assert.deepEqual((await notesOf(agentA, file, { offset: endLine })).blocks, [whole, { index: 2, kind: "paragraph", startLine: endLine + 2, endLine: endLine + 2, text: "After.", shown: "After." }]);
  // A diagram view larger than 64 KiB is one file block with the same null text.
  const source = `@startuml\n${Array.from({ length: 1400 }, (_, index) => `class C${index} ${"' padding".repeat(5)}`).join("\n")}\n@enduml\n`;
  await writeArtifact(agentA, "docs/plans/billing/big.puml", source);
  assert.deepEqual((await notesOf(agentA, "docs/plans/billing/big.puml", { offset: 5, limit: 1 })).blocks, [{ index: 0, kind: "file", startLine: 1, endLine: 1402, text: null, shown: null }]);
});

test("clauses 4 to 8 and 14: an agent's note records its block, text, author, and time in a change file of its own, and reads back whole", async (context) => {
  const { place, agentA, version: current } = await project(context);
  const result = ok(await update(agentA, [{ op: "write", version: current, line: 11, text: "Say which item goes first.", mentions: [{ kind: "item", id: "billing" }, { kind: "item", id: "billing" }] }], { initiative: "billing" }));
  const id = result.results[0].note;
  assert.match(id, /^n-[0-9a-f]{16}$/);
  const files = await readdir(path.join(noteFolder(place.store), id));
  assert.equal(files.length, 1);
  assert.match(files[0], /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}\.json$/);
  const [note] = (await notesOf(agentA)).notes;
  assert.equal(note.id, id);
  assert.equal(note.type, "comment");
  assert.equal(note.state, "open");
  assert.equal(note.version, current);
  assert.deepEqual(note.block, { index: 4, kind: "item", text: "- First item.\n  Nested continuation.", shown: "First item. Nested continuation." });
  assert.equal(note.words, null, "a note without words is about its whole block");
  assert.deepEqual(note.placement, { status: "same", index: 4, line: 10, words: null });
  assert.equal(note.text, "Say which item goes first.");
  assert.equal(note.edited, false);
  assert.deepEqual(note.earlierTexts, []);
  assert.deepEqual(note.mentions, [{ kind: "item", id: "billing" }], "a duplicate mention is kept once");
  assert.deepEqual(note.stateHistory, []);
  assert.deepEqual(note.replies, []);
  assert.equal(note.gate, null);
  assert.equal(note.carriedOver, null);
  assert.equal(note.author.type, "agent");
  assert.equal(note.author.workItem, "billing");
  assert.equal(typeof note.author.session, "string");
  assert.equal(typeof note.author.name, "string");
  assert.ok(note.author.name.length > 0);
  assert.ok("harness" in note.author && "model" in note.author && "startedBy" in note.author);
  assert.equal(typeof note.author.machine, "string");
  assert.ok(Number.isFinite(Date.parse(note.at)));
});

test("clauses 6, 14, and 22: a note on a block over 64 KiB keeps the whole block in its first file, and every read returns that block's text and shown null", async (context) => {
  const { place, agentA } = await project(context);
  const file = "docs/plans/billing/fence.md";
  const location = "plans/billing/fence.md";
  const fence = ["```text", ...Array.from({ length: 1400 }, (_, index) => `line ${String(index).padStart(4, "0")} ${"x".repeat(50)}`), "```"];
  const source = `# Fence\n\n${fence.join("\n")}\n\nAfter.\n`;
  const written = await writeArtifact(agentA, file, source);
  const bigText = fence.join("\n");
  const large = { index: 1, kind: "code", text: null, shown: null };
  // update_notes writes a note with words on the large block, and its result returns the block bounded.
  const result = ok(await agentA.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 700, words: "line 0700", text: "Why this line?" }] }));
  const id = result.results[0].note;
  assert.deepEqual(result.notes[0].block, large);
  assert.deepEqual(result.notes[0].placement, { status: "same", index: 1, line: 3, words: { status: "kept", start: result.notes[0].words.start } });
  // The note's first file holds the whole block, which later versions place the note by.
  const folder = noteFolder(place.store, location);
  const [firstName] = await readdir(path.join(folder, id));
  const first = JSON.parse(await readFile(path.join(folder, id, firstName), "utf8"));
  assert.equal(first.block.text, bigText);
  assert.ok(first.block.shown.startsWith("line 0000 "));
  // 19 more notes on that block, as another machine's Prism wrote them, make a full page that stays small.
  const author = { type: "person", name: "Grace", host: "laptop" };
  for (let index = 0; index < 19; index += 1) {
    const other = `n-${(index + 1).toString(16).padStart(16, "0")}`;
    const at = new Date(Date.UTC(2026, 10, 7) + index * 1000).toISOString();
    await mkdir(path.join(folder, other), { recursive: true });
    const note = { ...first, words: null, text: `Note ${index}.`, author, mentions: [], at };
    await writeFile(path.join(folder, other, `${at.replace(/[:.]/g, "-")}-${index.toString(16).padStart(8, "0")}.json`), `${JSON.stringify(note)}\n`);
  }
  const read = await notesOf(agentA, file, { limit: 1 });
  assert.equal(read.totalNotes, 20);
  assert.equal(read.notes.length, 20);
  for (const note of read.notes) {
    assert.deepEqual(note.block, large, `note ${note.id} returns its large block bounded`);
    assert.equal(note.placement.status, "same");
    assert.equal(note.placement.index, 1);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(read.notes)) < 64 * 1024, "a page of 20 notes on an 84 KB block stays within 64 KiB");
  // A note on a block of at most 64 KiB still reads back with its whole text and shown.
  const small = ok(await agentA.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 1, text: "Name it." }] }));
  assert.deepEqual(small.notes[0].block, { index: 0, kind: "heading", text: "# Fence", shown: "Fence" });
});

// The characters a list of mentions takes written one after another as their tokens, @item:<id> and @session:<id>.
const tokenLength = (mentions) => mentions.reduce((sum, mention) => sum + `@${mention.kind}:${mention.id}`.length, 0);
// 33 roadmap entries: 32 whose ids take the 120 characters an initiative id may hold, and one each of 88 and 89 characters.
const LONG_IDS = Array.from({ length: 32 }, (_, index) => `long-${String(index).padStart(2, "0")}-${"x".repeat(112)}`);
const SHORT_FIT = `fit-${"y".repeat(84)}`;
const SHORT_PAST = `past-${"z".repeat(84)}`;
const item = (id) => ({ kind: "item", id });

test("clause 9: a text holds 1 to 4000 characters, and the mentions a note, reply, or edit gives take at most the 4000 characters of a text as their tokens", async (context) => {
  const { agentA, agentB, version: current } = await project(context);
  refused(await update(agentA, [{ op: "write", version: current, line: 8, text: "   " }]), "text_invalid");
  refused(await update(agentA, [{ op: "write", version: current, line: 8, text: "x".repeat(4001) }]), "text_invalid");
  ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "x".repeat(4000) }]));
  const roadmap = ok(await agentA.call("get_roadmap", {}));
  ok(await agentA.call("update_roadmap", { expectedRevision: roadmap.revision ?? null, operations: [...LONG_IDS, SHORT_FIT, SHORT_PAST].map((id) => ({ op: "add_initiative", id, title: `Item ${id.slice(0, 7)}`, intent: "Hold a long id.", band: "Later" })) }));
  const fits = [...LONG_IDS.slice(0, 31).map(item), item(SHORT_FIT)];
  assert.equal(tokenLength(fits), 4000);
  const past = [...LONG_IDS.slice(0, 31).map(item), item(SHORT_PAST)];
  assert.equal(tokenLength(past), 4001);
  // Mentions whose tokens take exactly 4000 characters are kept, each one, also with a text far shorter than its tokens.
  const id = ok(await update(agentA, [{ op: "write", version: current, line: 3, text: "Read this.", mentions: fits }])).results[0].note;
  const kept = (await notesOf(agentA)).notes.find((note) => note.id === id);
  assert.deepEqual(kept.mentions, fits);
  // One character more is refused in a note, a reply, and an edit, and stores nothing.
  const before = (await notesOf(agentA)).totalNotes;
  refused(await update(agentB, [{ op: "write", version: current, line: 3, text: "Read this.", mentions: past }]), "text_invalid");
  refused(await update(agentB, [{ op: "reply", note: id, text: "And this.", mentions: past }]), "text_invalid");
  refused(await update(agentA, [{ op: "edit", note: id, text: "Read this again.", mentions: past }]), "text_invalid");
  // Duplicates count as given, though a note keeps each mention once.
  refused(await update(agentB, [{ op: "write", version: current, line: 3, text: "Read this.", mentions: [...fits.slice(0, 31), item(LONG_IDS[0]), item(SHORT_FIT)] }]), "text_invalid");
  const after = await notesOf(agentA);
  assert.equal(after.totalNotes, before);
  const unchanged = after.notes.find((note) => note.id === id);
  assert.equal(unchanged.text, "Read this.");
  assert.deepEqual(unchanged.replies, []);
  assert.deepEqual(unchanged.mentions, fits);
});

test("clauses 9 and 12: a note, reply, or edit file a store sync brings whose mentions take more than 4000 characters as tokens is left out of every read, so a page of notes stays small", async (context) => {
  const { place, agentA, version: current } = await project(context);
  const id = ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "Kept." }])).results[0].note;
  const folder = noteFolder(place.store);
  const [firstName] = await readdir(path.join(folder, id));
  const first = JSON.parse(await readFile(path.join(folder, id, firstName), "utf8"));
  const author = { type: "person", name: "Grace", host: "laptop" };
  // Times after the note's own first file, so a reply or an edit in the form Prism writes would apply to it.
  const base = Date.now() + 60000;
  const at = (index) => new Date(base + index * 1000).toISOString();
  const file = async (note, value, index) => {
    await mkdir(path.join(folder, note), { recursive: true });
    await writeFile(path.join(folder, note, `${value.at.replace(/[:.]/g, "-")}-${index.toString(16).padStart(8, "0")}.json`), `${JSON.stringify(value)}\n`);
  };
  // 20 note files of about 4 MiB, each with 130000 distinct mentions, as another machine might bring them.
  const many = Array.from({ length: 130000 }, (_, index) => item(`i${index.toString(36)}`));
  for (let index = 0; index < 20; index += 1) {
    await file(`n-${(index + 1).toString(16).padStart(16, "0")}`, { ...first, text: `Flood ${index}.`, author, mentions: many, at: at(index) }, index);
  }
  // A note whose mentions take 2400 characters as tokens is read whole.
  const fitting = Array.from({ length: 300 }, (_, index) => item(index.toString(36).padStart(2, "0")));
  assert.equal(tokenLength(fitting), 2400);
  const good = "n-00000000000000ff";
  await file(good, { ...first, text: "Many mentions.", author, mentions: fitting, at: at(30) }, 30);
  // A reply and an edit of the kept note past the bound are left out, and the note keeps its text and has no reply.
  const over = Array.from({ length: 600 }, (_, index) => item(index.toString(36).padStart(2, "0")));
  assert.ok(tokenLength(over) > 4000);
  await file(id, { kind: "reply", reply: "r-00000000000000aa", text: "Flooded reply.", author, mentions: over, at: at(40) }, 40);
  await file(id, { kind: "edit", reply: null, text: "Flooded edit.", mentions: over, author: first.author, at: at(41) }, 41);
  const started = Date.now();
  const response = await agentA.call("get_artifact", { path: PLAN, limit: 1 });
  const elapsed = Date.now() - started;
  const read = ok(response);
  assert.equal(read.totalNotes, 2, "only the kept note and the fitting note are read");
  const byId = Object.fromEntries(read.notes.map((note) => [note.id, note]));
  assert.deepEqual(byId[good].mentions, fitting);
  assert.equal(byId[id].text, "Kept.");
  assert.deepEqual(byId[id].replies, []);
  assert.ok(Buffer.byteLength(JSON.stringify(response)) < 64 * 1024, "the read stays within 64 KiB");
  assert.ok(elapsed < 5000, `the read took ${elapsed} ms`);
});

test("clause 9: update_notes advertises the mention bound in its input schema and description", async (context) => {
  const tool = (await listedTools(context)).find((entry) => entry.name === "update_notes");
  assert.ok(tool, "update_notes is listed");
  const operations = tool.inputSchema.properties.operations.items.oneOf;
  for (const op of ["write", "reply", "edit"]) {
    const operation = operations.find((entry) => entry.properties.op.const === op);
    assert.equal(operation.properties.mentions.maxItems, 571, `${op} takes at most the 571 mentions a text could hold`);
    assert.equal(operation.properties.mentions.items.properties.id.maxLength, 200);
  }
  assert.match(tool.description, /4000 characters/);
  assert.doesNotMatch(tool.description, /any number of mentions/);
});

test("clauses 23 to 25: update_notes adds, replies, edits, and sets state, checks every operation first, and refuses stale versions, missing blocks, unknown notes, and other authors' edits", async (context) => {
  const { agentA, agentB, version: current } = await project(context);
  const first = ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "Late by how much?" }])).results[0].note;
  const reply = ok(await update(agentB, [{ op: "reply", note: first, text: "Two days on average." }])).results[0];
  assert.equal(reply.note, first);
  assert.match(reply.reply, /^r-[0-9a-f]{16}$/);

  refused(await update(agentA, [{ op: "write", version: version("other"), line: 8, text: "Stale." }]), "stale_version");
  refused(await update(agentA, [{ op: "write", version: current, line: 2, text: "Blank line." }]), "block_not_found");
  refused(await update(agentA, [{ op: "write", version: current, line: 99, text: "Past the end." }]), "block_not_found");
  refused(await update(agentA, [{ op: "reply", note: "n-0000000000000000", text: "Nobody." }]), "note_unknown");
  refused(await update(agentB, [{ op: "edit", note: first, text: "Not mine." }]), "not_author");
  refused(await update(agentA, [{ op: "write", version: current, line: 3, text: "Ok.", mentions: [{ kind: "item", id: "no-such-item" }] }]), "mention_unknown");
  // A refused call stores nothing, also its valid operations before the refused one.
  refused(await update(agentA, [{ op: "write", version: current, line: 3, text: "Kept?" }, { op: "reply", note: "n-0000000000000000", text: "No." }]), "note_unknown");
  const read = await notesOf(agentA);
  assert.equal(read.totalNotes, 1);
  assert.equal(read.notes[0].replies.length, 1);
  assert.equal(read.notes[0].replies[0].text, "Two days on average.");
  assert.equal(read.notes[0].replies[0].author.type, "agent");
  refused(await agentA.call("update_notes", { path: "docs/plans/billing/missing.md", operations: [{ op: "write", version: current, line: 1, text: "Missing." }] }), "artifact_not_found");
});

test("clauses 11 and 14: an author's edit keeps the earlier text, and no operation deletes a note or reply", async (context) => {
  const { agentA, version: current } = await project(context);
  const id = ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "First words." }])).results[0].note;
  ok(await update(agentA, [{ op: "edit", note: id, text: "Second words." }]));
  ok(await update(agentA, [{ op: "edit", note: id, text: "Third words." }]));
  const [note] = (await notesOf(agentA)).notes;
  assert.equal(note.text, "Third words.");
  assert.equal(note.edited, true);
  assert.deepEqual(note.earlierTexts.map((entry) => entry.text), ["First words.", "Second words."]);
  for (const op of ["delete", "remove"]) assert.ok((await update(agentA, [{ op, note: id }])).error, `update_notes has no ${op}`);
});

test("clauses 10, 15, and 28: set_state records every change with who and when, also a repeated one, and anyone may change it", async (context) => {
  const { agentA, agentB, version: current } = await project(context);
  const id = ok(await update(agentA, [{ op: "write", version: current, line: 27, text: "Which day?" }])).results[0].note;
  ok(await update(agentB, [{ op: "set_state", note: id, state: "addressed" }]));
  ok(await update(agentB, [{ op: "set_state", note: id, state: "addressed" }]));
  ok(await update(agentA, [{ op: "set_state", note: id, state: "open" }]));
  const [note] = (await notesOf(agentA)).notes;
  assert.equal(note.state, "open");
  assert.deepEqual(note.stateHistory.map((entry) => entry.state), ["addressed", "addressed", "open"]);
  for (const entry of note.stateHistory) assert.ok(entry.by && Number.isFinite(Date.parse(entry.at)));
  refused(await update(agentA, [{ op: "set_state", note: id, state: "closed" }]), "invalid_input");
});

test("clause 26: a session with an open note on a block is refused a second one there and told to reply, while another session may add its own", async (context) => {
  const { agentA, agentB, version: current } = await project(context);
  const id = ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "One." }])).results[0].note;
  const error = refused(await update(agentA, [{ op: "write", version: current, line: 8, text: "Two." }]), "note_open_on_block");
  assert.equal(error.data.note, id);
  assert.match(error.message, /repl/i);
  ok(await update(agentB, [{ op: "write", version: current, line: 8, text: "Another agent's view." }]));
  ok(await update(agentA, [{ op: "reply", note: id, text: "More from the same agent goes here." }]));
  // Once its note is addressed, the session may start a new one on that block.
  ok(await update(agentA, [{ op: "set_state", note: id, state: "addressed" }]));
  ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "A new point." }]));
});

test("clause 27: an agent's mention of a session is refused, in a note, a reply, and an edit", async (context) => {
  const { agentA, version: current } = await project(context);
  const session = { kind: "session", id: "session-0123456789abcdef" };
  for (const message of [
    [{ op: "write", version: current, line: 8, text: "Hey.", mentions: [session] }],
  ]) {
    const error = refused(await update(agentA, message), "agent_mention_session");
    assert.match(error.message, /work items only/);
  }
  const id = ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "Fine." }])).results[0].note;
  refused(await update(agentA, [{ op: "reply", note: id, text: "Hey.", mentions: [session] }]), "agent_mention_session");
  refused(await update(agentA, [{ op: "edit", note: id, text: "Hey.", mentions: [session] }]), "agent_mention_session");
});

test("clause 16: a note keeps its place by its text: same on a moved block, changed on a similar one, gone when nothing matches", async (context) => {
  const { agentA, version: current } = await project(context);
  const moved = ok(await update(agentA, [{ op: "write", version: current, line: 27, text: "On the requirement." }])).results[0].note;
  const edited = ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "On the problem." }])).results[0].note;
  const lost = ok(await update(agentA, [{ op: "write", version: current, line: 22, text: "On the quote." }])).results[0].note;
  const next = DOC.replace("# Billing\n", "# Billing\n\nA new opening paragraph.\n")
    .replace("Invoices go out late.", "Invoices go out late every month.")
    .replace("> Quoted line.\n\n", "");
  const written = await writeArtifact(agentA, PLAN, next, { expectedVersion: current });
  const read = await notesOf(agentA);
  assert.equal(read.version, written.version);
  const byId = Object.fromEntries(read.notes.map((note) => [note.id, note]));
  const requirement = read.blocks.find((block) => block.text.startsWith("Requirement:"));
  assert.deepEqual(byId[moved].placement, { status: "same", index: requirement.index, line: requirement.startLine, words: null });
  const problem = read.blocks.find((block) => block.text.startsWith("Invoices"));
  assert.deepEqual(byId[edited].placement, { status: "changed", index: problem.index, line: problem.startLine, words: null });
  assert.deepEqual(byId[edited].block.text, "Invoices go out late.", "the written text stays as it was");
  assert.deepEqual(byId[lost].placement, { status: "gone", index: null, line: null, words: null });
});

test("clause 16: a changed match needs the same kind and at least 0.4 shared words, and of two exact matches the nearest to the written index wins", async (context) => {
  const { agentA } = await project(context);
  const twice = "# Twice\n\nSame words here.\n\n## Between\n\nSame words here.\n";
  const first = await writeArtifact(agentA, "docs/plans/billing/twice.md", twice);
  const id = ok(await agentA.call("update_notes", { path: "docs/plans/billing/twice.md", operations: [{ op: "write", version: first.version, line: 7, text: "On the second." }] })).results[0].note;
  await writeArtifact(agentA, "docs/plans/billing/twice.md", `# Twice\n\nIntro.\n\n${twice.slice("# Twice\n\n".length)}`, { expectedVersion: first.version });
  const read = await notesOf(agentA, "docs/plans/billing/twice.md");
  const note = read.notes.find((item) => item.id === id);
  assert.equal(note.placement.status, "same");
  assert.equal(note.placement.index, 4, "the second copy, nearest to the written index 3");
  // A heading whose words match a paragraph's is not that paragraph's block.
  const kinds = await writeArtifact(agentA, "docs/plans/billing/kinds.md", "# Kinds\n\n## Shared words in a heading\n");
  const headingNote = ok(await agentA.call("update_notes", { path: "docs/plans/billing/kinds.md", operations: [{ op: "write", version: kinds.version, line: 3, text: "On the heading." }] })).results[0].note;
  await writeArtifact(agentA, "docs/plans/billing/kinds.md", "# Kinds\n\nShared words in a heading\n", { expectedVersion: kinds.version });
  const kindRead = await notesOf(agentA, "docs/plans/billing/kinds.md");
  assert.equal(kindRead.notes.find((item) => item.id === headingNote).placement.status, "gone");
});

test("clause 18: a note on a diagram is changed on any later version of the file and never gone", async (context) => {
  const { agentA } = await project(context);
  const file = "docs/plans/billing/model.puml";
  const first = await writeArtifact(agentA, file, "@startuml\nclass Invoice\n@enduml\n");
  const id = ok(await agentA.call("update_notes", { path: file, operations: [{ op: "write", version: first.version, line: 2, text: "Add the payer." }] })).results[0].note;
  await writeArtifact(agentA, file, "@startuml\nclass Bill\nclass Payer\n@enduml\n", { expectedVersion: first.version });
  const note = (await notesOf(agentA, file)).notes.find((item) => item.id === id);
  assert.deepEqual(note.placement, { status: "changed", index: 0, line: 1, words: null });
});

test("clauses 11 and 12: notes move with their artifact, and a damaged or foreign file is left out of every read", async (context) => {
  const { place, agentA, version: current } = await project(context);
  const id = ok(await update(agentA, [{ op: "write", version: current, line: 8, text: "Travels." }])).results[0].note;
  await writeFile(path.join(noteFolder(place.store), id, "2026-11-07T00-00-00-000Z-deadbeef.json"), "damaged\n");
  await mkdir(path.join(noteFolder(place.store), "n-ffffffffffffffff"), { recursive: true });
  await writeFile(path.join(noteFolder(place.store), "n-ffffffffffffffff", "2026-11-07T00-00-00-000Z-deadbeef.json"), "{\"kind\":\"note\"}\n");
  const read = await notesOf(agentA);
  assert.equal(read.totalNotes, 1);
  assert.equal(read.notes[0].text, "Travels.");
  const moved = ok(await agentA.call("update_artifact", { operations: [{ op: "move_scope", path: PLAN, expectedVersion: current, scope: "repository" }] }));
  assert.ok(moved);
  const after = await notesOf(agentA);
  assert.equal(after.notes[0].id, id);
});

test("clause 10: an artifact holds at most 1000 notes", async (context) => {
  const { place, agentA, version: current } = await project(context);
  // 1000 notes in the exact form Prism writes are placed as another machine's Prism wrote them, then one more is refused.
  const author = { type: "person", name: "Grace", host: "laptop" };
  for (let index = 0; index < 1000; index += 1) {
    const id = `n-${index.toString(16).padStart(16, "0")}`;
    const at = new Date(Date.UTC(2026, 10, 7) + index * 1000).toISOString();
    const folder = path.join(noteFolder(place.store), id);
    await mkdir(folder, { recursive: true });
    const first = { kind: "note", location: PLAN_LOCATION, version: current, block: { index: 3, kind: "paragraph", text: "Invoices go out late.", shown: "Invoices go out late." }, words: null, type: "comment", text: `Note ${index}.`, author, mentions: [], at };
    await writeFile(path.join(folder, `${at.replace(/[:.]/g, "-")}-${index.toString(16).padStart(8, "0")}.json`), `${JSON.stringify(first)}\n`);
  }
  const read = await notesOf(agentA);
  assert.equal(read.totalNotes, 1000);
  assert.equal(read.notes.length, 20);
  assert.equal(read.nextNoteOffset, 21);
  assert.equal((await notesOf(agentA, PLAN, { noteOffset: 981 })).nextNoteOffset, null);
  refused(await update(agentA, [{ op: "write", version: current, line: 27, text: "One too many." }]), "note_limit");
});

test("clauses 19 to 21: a comment from before notes is an open note at the block holding its line on its version, and one whose version is gone is shown gone with its line", async (context) => {
  const { place, agentA } = await project(context);
  const file = "docs/requirements/billing.md";
  const first = await writeArtifact(agentA, file, requirementFile("Billing"));
  const location = "requirements/billing.md";
  const folder = path.join(place.store, "artifact-comments", ...location.split("/"));
  await mkdir(folder, { recursive: true });
  const comment = (number, line, onVersion) => {
    const at = new Date(Date.UTC(2026, 10, 7) + number * 1000).toISOString();
    const name = `${at.replace(/[:.]/g, "-")}-${number.toString(16).padStart(8, "0")}.json`;
    const value = { location, version: onVersion, line, text: `Comment ${number}.`, author: { name: "Grace", host: "laptop" }, at, entry: number.toString(16).padStart(32, "0"), by: { name: "Grace", email: null, checkout: "acme/web" }, via: "review-app" };
    return writeFile(path.join(folder, name), `${JSON.stringify(value)}\n`).then(() => name.slice(0, -5));
  };
  // Line 30 of requirementFile holds the Requirement: paragraph; line 29 is the blank line before it.
  const onRequirement = await comment(1, 30, first.version);
  const onBlank = await comment(2, 29, first.version);
  const unknownVersion = `sha256:${createHash("sha256").update("never stored").digest("hex")}`;
  const lost = await comment(3, 9, unknownVersion);
  const read = await notesOf(agentA, file);
  assert.equal(read.comments.length, 3, "the former comments result stays as it is");
  const byId = Object.fromEntries(read.notes.map((note) => [note.id, note]));
  const requirement = read.blocks.find((block) => block.text.startsWith("Requirement:"));
  assert.equal(byId[`c-${onRequirement}`].type, "comment");
  assert.equal(byId[`c-${onRequirement}`].state, "open");
  assert.deepEqual(byId[`c-${onRequirement}`].carriedOver, { comment: onRequirement, line: 30 });
  assert.equal(byId[`c-${onRequirement}`].block.text, requirement.text);
  assert.equal(byId[`c-${onRequirement}`].placement.index, requirement.index);
  const before = read.blocks.filter((block) => block.endLine < 29).at(-1);
  assert.equal(byId[`c-${onBlank}`].placement.index, before.index, "a blank line belongs to the nearest block before it");
  assert.equal(byId[`c-${lost}`].block, null);
  assert.deepEqual(byId[`c-${lost}`].placement, { status: "gone", index: null, line: null, words: null });
  assert.deepEqual(byId[`c-${lost}`].carriedOver, { comment: lost, line: 9 });
  // A carried-over comment takes replies and state changes under its c- id.
  ok(await agentA.call("update_notes", { path: file, operations: [{ op: "reply", note: `c-${onRequirement}`, text: "Answered." }, { op: "set_state", note: `c-${onRequirement}`, state: "addressed" }] }));
  const after = (await notesOf(agentA, file)).notes.find((note) => note.id === `c-${onRequirement}`);
  assert.equal(after.state, "addressed");
  assert.equal(after.replies[0].text, "Answered.");
  assert.ok((await readdir(path.join(place.store, "artifact-notes", ...location.split("/"), `c-${onRequirement}`))).length >= 2);
});
