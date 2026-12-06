import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { documentBlocks, placeNote, placeWords, wordStart } from "../../dist/server/review/public/views/document-blocks.js";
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
  // A HEAD move that adds no revision of the artifact lists its history again but reads no blob it hashed before.
  await writeFile(path.join(place.store, "unrelated.txt"), "moved\n");
  git(place.store, "add", "-A");
  git(place.store, "commit", "-q", "-m", "elsewhere");
  const batches = async () => (await readFile(trace, "utf8").catch(() => "")).split("\n").filter((line) => /trace: built-in: git cat-file --batch$/.test(line)).length;
  assert.ok(await batches() >= 1, "the first listing read the history's blobs");
  const beforeMove = await batches();
  const moved = ok(await agent.call("get_artifact", { path: file, noteOffset: 1 }));
  assert.equal(moved.notes.find((note) => note.carriedOver?.line === 5).block.text, "More.");
  assert.equal(await batches(), beforeMove, "a read after a HEAD move that adds no revision reads no blob again");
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

test("a later read of notes whose files hold several hundred MB stats them and parses none again", async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  const agent = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: "6a0c1f2e-6666-4a8e-9d21-7f0c3b9e4a16" } });
  const file = "docs/plans/billing/large.md";
  const words = Array.from({ length: 1000 }, (_, index) => `w${index}`).join(" ");
  const paragraph = Array.from({ length: 200 }, () => words).join(" ");
  const written = await writeArtifact(agent, file, `# Large\n\n${paragraph}\n`);
  const { results } = ok(await agent.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 3, text: "A note on a large block." }] }));
  const folder = path.join(place.store, "artifact-notes", "plans", "billing", "large.md");
  const [firstName] = await readdir(path.join(folder, results[0].note));
  const first = JSON.parse(await readFile(path.join(folder, results[0].note, firstName), "utf8"));
  // 159 more notes on that block, as other machines wrote them, make 160 files of about 1.9 MB.
  for (let index = 0; index < 159; index += 1) {
    const id = `n-${(index + 1).toString(16).padStart(16, "0")}`;
    const at = new Date(Date.UTC(2026, 10, 7) + index * 1000).toISOString();
    await mkdir(path.join(folder, id), { recursive: true });
    await writeFile(path.join(folder, id, `${at.replace(/[:.]/g, "-")}-${index.toString(16).padStart(8, "0")}.json`), `${JSON.stringify({ ...first, text: `Note ${index}.`, at })}\n`);
  }
  let total = 0;
  for (const id of await readdir(folder)) for (const name of await readdir(path.join(folder, id))) total += (await readFile(path.join(folder, id, name))).length;
  assert.ok(total > 300 * 1000 * 1000, `the note files hold ${total} bytes`);
  const cold = ok(await agent.call("get_artifact", { path: file, limit: 1 }));
  assert.equal(cold.totalNotes, 160);
  const started = performance.now();
  const later = ok(await agent.call("get_artifact", { path: file, limit: 1, noteOffset: 21 }));
  const ms = performance.now() - started;
  assert.equal(later.totalNotes, 160);
  assert.ok(later.notes.every((note) => note.placement.status === "same" && note.block.text === null));
  assert.ok(ms < 1500, `a later read of 160 notes on a 1 MB block took ${ms} ms`);
  // A new version that changes the block places the notes by the text each first file holds, and reads after it are quick again.
  const changed = await writeArtifact(agent, file, `# Large\n\n${paragraph} extra\n`, { expectedVersion: written.version });
  const onChanged = ok(await agent.call("get_artifact", { path: file, limit: 1 }));
  assert.equal(onChanged.version, changed.version);
  assert.ok(onChanged.notes.every((note) => note.placement.status === "changed" && note.placement.index === 1));
  const again = performance.now();
  ok(await agent.call("get_artifact", { path: file, limit: 1, noteOffset: 41 }));
  assert.ok(performance.now() - again < 1500, "a later read of the changed version places nothing again");
});

test("1000 notes with 1000-character words on an 8 MiB block of one repeated character place in about a second", () => {
  const shown = "a".repeat(8 * 1024 * 1024);
  const block = { index: 0, kind: "paragraph", startLine: 1, endLine: 1, text: shown, shown };
  const text = "a".repeat(1000);
  const placed = timed(() => Array.from({ length: 1000 }, (_, index) => placeWords({ text, start: index * 8000 + 3 }, block)));
  assert.deepEqual(placed.result[5], { status: "kept", start: 40003 });
  assert.ok(placed.ms < 1000, `1000 notes placed in ${placed.ms} ms`);
  // Words that the block does not hold cost a search or two of the block each, and the 1000th appearance a write asks for stops there.
  const gone = timed(() => Array.from({ length: 1000 }, () => placeWords({ text: `b${text.slice(1)}`, start: 0 }, block)));
  assert.deepEqual(gone.result[0], { status: "gone", start: null });
  assert.ok(gone.ms < 2500, `1000 notes whose words are gone placed in ${gone.ms} ms`);
  const counted = timed(() => wordStart(shown, text, 1000));
  assert.deepEqual(counted.result, { start: 999, found: 1000 });
  assert.ok(counted.ms < 1000, `the 1000th appearance found in ${counted.ms} ms`);
  // Of two appearances as near as each other, the earlier one is kept.
  assert.deepEqual(placeWords({ text: "ab", start: 2 }, { ...block, shown: "abxxab" }), { status: "kept", start: 0 });
});

test("100 notes whose words are 999 'a' and a 'b' place on an 8 MiB block of 'a' ending in 'b' in well under a second, at, after, and before their written start", () => {
  const shown = `${"a".repeat(8 * 1024 * 1024)}b`;
  const block = { index: 0, kind: "paragraph", startLine: 1, endLine: 1, text: shown, shown };
  const text = `${"a".repeat(999)}b`;
  const sits = shown.length - text.length;
  const place = (start) => timed(() => Array.from({ length: 100 }, () => placeWords({ text, start }, block)));
  for (const [start, why] of [[sits, "at their written start"], [0, "far after their written start"], [shown.length, "far before their written start"], [sits - 4 * 1024 * 1024, "4 MiB after their written start"]]) {
    const placed = place(start);
    assert.deepEqual(placed.result[0], { status: "kept", start: sits }, why);
    assert.ok(placed.ms < 500, `100 notes ${why} placed in ${placed.ms} ms`);
  }
  // Words that the block no longer holds, written at a start far into it, are gone in time linear in the block.
  const gone = timed(() => Array.from({ length: 100 }, () => placeWords({ text: `b${text.slice(1)}`, start: 4 * 1024 * 1024 }, block)));
  assert.deepEqual(gone.result[0], { status: "gone", start: null });
  assert.ok(gone.ms < 500, `100 notes whose words are gone placed in ${gone.ms} ms`);
  // An appearance before the written start is found however far back it sits, and the nearer of two is kept.
  const before = `${"a".repeat(1000)}xyz${"a".repeat(4 * 1024 * 1024)}`;
  const back = timed(() => Array.from({ length: 100 }, () => placeWords({ text: "xyz", start: before.length - 1 }, { ...block, shown: before })));
  assert.deepEqual(back.result[0], { status: "kept", start: 1000 });
  assert.ok(back.ms < 500, `100 notes whose words sit 4 MiB before their written start placed in ${back.ms} ms`);
  assert.deepEqual(placeWords({ text: "xy", start: 4 }, { ...block, shown: "xyaaaaaaaxy" }), { status: "kept", start: 0 });
  assert.deepEqual(placeWords({ text: "xy", start: 5 }, { ...block, shown: "xyaaaaaaaxy" }), { status: "kept", start: 9 });
  assert.deepEqual(placeWords({ text: "aa", start: 4 }, { ...block, shown: "aaxaaxaa" }), { status: "kept", start: 3 });
});

test("placing and counting words agree with a search of every start on random blocks from a fixed seed", () => {
  // A seeded generator, so every run checks the same blocks and a failure names one that reproduces.
  let seed = 0x5eed1234;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (size) => Math.floor(random() * size);
  const starts = (shown, text) => Array.from({ length: Math.max(0, shown.length - text.length + 1) }, (_, at) => at).filter((at) => shown.startsWith(text, at));
  const nearest = (shown, text, start) => {
    const from = Math.min(Math.max(start, 0), shown.length);
    let best = null;
    for (const at of starts(shown, text)) if (best === null || Math.abs(at - from) < Math.abs(best - from)) best = at;
    return best === null ? { status: "gone", start: null } : { status: "kept", start: best };
  };
  for (let round = 0; round < 20000; round += 1) {
    const letters = ["ab", "ab ", "ab c", "a"][round % 4];
    // Mostly short blocks, and some long enough that the search falls back to its linear matcher and widens its windows back.
    const length = 1 + (round % 10 === 0 ? pick(3000) : pick(300));
    const shown = Array.from({ length }, () => letters[pick(letters.length)]).join("");
    const text = Array.from({ length: 1 + pick(round % 10 === 0 ? 40 : 6) }, () => letters[pick(letters.length)]).join("");
    const start = pick(length + 4) - 2;
    const block = { index: 0, kind: "paragraph", startLine: 1, endLine: 1, text: shown, shown };
    const why = JSON.stringify({ shown, text, start });
    assert.deepEqual(placeWords({ text, start }, block), nearest(shown, text, start), why);
    const all = starts(shown, text);
    const occurrence = 1 + pick(all.length + 2);
    assert.deepEqual(wordStart(shown, text, occurrence), occurrence <= all.length ? { start: all[occurrence - 1], found: occurrence } : { start: null, found: all.length }, `${why} occurrence ${occurrence}`);
  }
  // Words written at 12 that now sit at 13 are kept at 13, never at 11, which holds a comma and a space.
  assert.deepEqual(placeWords({ text: "new world", start: 12 }, { index: 0, kind: "paragraph", startLine: 1, endLine: 1, text: "Hello, brave new world", shown: "Hello, brave new world" }), { status: "kept", start: 13 });
});
