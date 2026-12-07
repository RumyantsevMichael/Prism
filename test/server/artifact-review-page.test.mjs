import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkout, closeServers, eventually, git, isolateGit, ok, requirementFile, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { commentOnArtifact } from "../../dist/server/workflow/store-artifacts.mjs";
import { launch, settle, skip as noBrowser } from "./fixtures/kit-browser.mjs";
import { repainted, pause, settled } from "./fixtures/wait.mjs";
import { defer } from "./fixtures/teardown.mjs";

// A store artifact's page keeps the person's place while it redraws: the numbered lines' own scroll and an unsent note, also when the file moves to another scope, and its notes count every note however many pages of them a read takes.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const FILE = "docs/requirements/billing.md";

// The workspace removes its folder in the first after hook that it adds, while an open page still polls the review app in that folder,
// which Windows refuses with EBUSY, so the teardown stack is added first: it closes the page's browser, then the review app, then the servers,
// and removes the folder retrying, since a Git process that the review app started can still be working in the checkout for a moment after it closed.
async function project(context) {
  let parent = null;
  defer(context, async () => {
    await closeServers();
    (await import("../../dist/server/workflow/record-store-sync.mjs")).cancelRecordSyncs();
    if (parent) await rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const place = await workspace(context);
  parent = place.parent;
  const api = await checkout(place, "api");
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api);
  const review = await reviewBrowser(context, api);
  const close = review.close.bind(review);
  let closing = null;
  review.close = () => (closing ??= close());
  defer(context, () => review.close());
  return { place, prism, review };
}

// A tab of the review page on the file that holds the review app's write session, as a tab that Prism opened holds it.
async function writableTab(context, review, width) {
  const browser = await launch(context);
  const tab = await browser.newContext({ viewport: { width, height: 900 } });
  await tab.addInitScript((token) => sessionStorage.setItem("prism-write-session", token), review.writeHeaders["X-Prism-Write"]);
  const page = await tab.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  await page.goto(`${review.baseUrl.replace(/\/$/, "")}/review?artifact=${encodeURIComponent(FILE)}`);
  await settle(page);
  await page.locator("prism-doc [data-block]").first().waitFor({ timeout: 15000 });
  return page;
}

// A comment from before notes, stored as the review app's former comment action stored it, which the page reads as an open note.
// Each comment takes a later time than the one before, so the comments list in the order they are made.
let lastAt = 0;
async function comment(review, version, line, text) {
  lastAt = Math.max(Date.now(), lastAt + 1);
  const at = new Date(lastAt).toISOString();
  const entry = { id: randomBytes(16).toString("hex"), action: "artifact.comment", target: `artifact:workspace:${FILE}`, before: null, after: { version, line, text }, at, by: { name: "Ada Reviewer", email: null, checkout: "acme/api" }, via: "review-app" };
  await commentOnArtifact(review.projectRoot, { path: FILE, label: "workspace", version, line, text, author: { name: "Ada Reviewer", host: os.hostname() }, entry });
}

// The header's note navigator counts the file's open notes.
const notesShown = (page, count) => page.waitForFunction((count) => document.querySelector("[data-artifact-notes] prism-note-nav")?.getAttribute("total") === String(count), count, { timeout: 15000 });
const scopeShown = (page, label) => page.waitForFunction((label) => [...document.querySelectorAll(".artifact-review prism-chip")].some((chip) => chip.textContent.trim() === label), label, { timeout: 15000 });

for (const width of [390, 1440]) {
  test(`at ${width} px an unsent note, its focus, and its cursor follow the file to another scope, and sending it writes the note there`, { skip: noBrowser, timeout: 120000 }, async (context) => {
    const { prism, review } = await project(context);
    const written = await writeArtifact(prism, FILE, requirementFile("Billing"));
    const page = await writableTab(context, review, width);
    const block = page.locator("prism-doc [data-block='3']");
    await block.click({ position: { x: 4, y: 4 } });
    await block.getByRole("button", { name: "Note on this block" }).click();
    const box = page.locator(".note-composer textarea").first();
    await box.waitFor({ timeout: 10000 });
    const form = () => page.evaluate(() => {
      const text = document.querySelector(".note-composer textarea");
      return { text: text?.value, focused: document.activeElement === text, cursor: [text?.selectionStart, text?.selectionEnd] };
    });
    await box.fill("Which currency do totals use?");
    await page.evaluate(() => { const text = document.querySelector(".note-composer textarea"); text.focus(); text.setSelectionRange(5, 5); });
    const typed = await form();

    ok(await prism.call("update_artifact", { operations: [{ op: "move_scope", path: FILE, expectedVersion: written.version, scope: "repository" }] }));
    await scopeShown(page, "api");
    await pause(1500, "a redraw that must not drop the draft leaves nothing to wait for, so the test gives the moved page time to redraw");
    assert.deepEqual(await form(), typed, "the unsent note stays in the form with its focus and cursor");
    if (process.env.PRISM_SHOTS) await page.screenshot({ path: `${process.env.PRISM_SHOTS}/draft-moved-${width}.png`, fullPage: true });

    await page.locator(".note-composer").getByRole("button", { name: "Add note" }).click();
    const read = await eventually(async () => { const value = ok(await prism.call("get_artifact", { path: FILE })); return value.totalNotes ? value : null; }, 15000, "the note being stored");
    assert.equal(read.scope.label, "api");
    assert.deepEqual(read.notes.map((item) => [item.block.index, item.text]), [[3, "Which currency do totals use?"]], "the note is written on the file in its new scope");
    assert.deepEqual(page.errors, []);
  });

  test(`at ${width} px the numbered lines keep the line the person scrolled to while a note arrives and the file changes`, { skip: noBrowser, timeout: 120000 }, async (context) => {
    const { prism, review } = await project(context);
    const content = `${requirementFile("Billing")}${Array.from({ length: 400 }, (_, index) => `Sentence ${index + 1} of the billing rules.`).join("\n")}\n`;
    let current = await writeArtifact(prism, FILE, content);
    const page = await writableTab(context, review, width);
    await page.getByRole("button", { name: "Lines of the current version" }).click();
    await page.locator("#L250").waitFor({ timeout: 10000 });
    // The line at the top of the list's own scroll box, by its number.
    const topLine = () => page.evaluate(() => {
      const box = document.querySelector(".artifact-lines-scroll");
      const top = box.getBoundingClientRect().top;
      return [...box.querySelectorAll(".artifact-line")].find((line) => line.getBoundingClientRect().bottom > top + 1)?.id ?? null;
    });
    await page.evaluate(() => { const box = document.querySelector(".artifact-lines-scroll"); box.scrollTop += document.getElementById("L250").getBoundingClientRect().top - box.getBoundingClientRect().top; });
    const before = await settled(topLine, "L250");
    assert.equal(before, "L250");

    await comment(review, current.version, 250, "Round this total?");
    await notesShown(page, 1);
    await repainted(page);
    assert.equal(await topLine(), before, "an arriving note leaves the same line at the top of the list");

    current = ok(await prism.call("get_artifact", { path: FILE }));
    ok(await prism.call("update_artifact", { operations: [{ op: "edit", path: FILE, expectedVersion: current.version, edits: [{ oldText: "Sentence 300 of the billing rules.", newText: "Sentence 300 of the billing rules, in euros." }] }] }));
    await page.waitForFunction(() => document.querySelector(".artifact-lines")?.textContent.includes("in euros."), null, { timeout: 15000 });
    await repainted(page);
    assert.equal(await topLine(), before, "an edit of the file leaves the same line at the top of the list");
    if (process.env.PRISM_SHOTS) await page.screenshot({ path: `${process.env.PRISM_SHOTS}/lines-${width}.png` });
    assert.deepEqual(page.errors, []);
  });

  test(`at ${width} px the open-note count holds every note past the first read's 20 while notes arrive and go`, { skip: noBrowser, timeout: 240000 }, async (context) => {
    const { place, prism, review } = await project(context);
    const written = await writeArtifact(prism, FILE, requirementFile("Billing"));
    const commentOn = (text) => comment(review, written.version, 3, text);
    for (let index = 1; index <= 41; index += 1) await commentOn(`Comment ${index}.`);
    const page = await writableTab(context, review, width);
    await notesShown(page, 41);

    await commentOn("Comment 42.");
    await notesShown(page, 42);

    // A sync brings a comment made earlier on another machine, and then one goes.
    const folder = path.join(place.store, "artifact-comments", "requirements", "billing.md");
    const names = (await readdir(folder)).sort();
    const tenth = JSON.parse(await readFile(path.join(folder, names[9]), "utf8"));
    const at = new Date(Date.parse(tenth.at) + 1).toISOString();
    await writeFile(path.join(folder, `${at.replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.json`), `${JSON.stringify({ ...tenth, text: "Synced late.", at, entry: randomBytes(16).toString("hex") })}\n`);
    await notesShown(page, 43);
    await rm(path.join(folder, names[4]));
    await notesShown(page, 42);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, "the page does not scroll sideways");
    if (process.env.PRISM_SHOTS) await page.screenshot({ path: `${process.env.PRISM_SHOTS}/notes-${width}.png` });
    assert.deepEqual(page.errors, []);
  });

  test(`at ${width} px the page never starts a poll while its last poll still runs`, { skip: noBrowser, timeout: 120000 }, async (context) => {
    const { prism, review } = await project(context);
    await writeArtifact(prism, FILE, requirementFile("Billing"));
    const page = await writableTab(context, review, width);
    const counts = { index: { now: 0, most: 0, started: 0 }, artifact: { now: 0, most: 0, started: 0 } };
    const kind = (request) => { const name = new URL(request.url()).pathname; return name.endsWith("/api/index") ? "index" : name.endsWith("/api/artifact") ? "artifact" : null; };
    page.on("request", (request) => { const count = counts[kind(request)]; if (count) { count.now += 1; count.started += 1; count.most = Math.max(count.most, count.now); } });
    const done = (request) => { const count = counts[kind(request)]; if (count) count.now -= 1; };
    page.on("requestfinished", done);
    page.on("requestfailed", done);
    // Each poll's first request answers only after 4 s, far longer than the 1.5 s between polls.
    await page.route((url) => url.pathname.endsWith("/api/index"), async (route) => { await new Promise((resolve) => setTimeout(resolve, 4000)); await route.continue().catch(() => {}); });
    await pause(13000, "the polling rhythm over time is what this checks");
    assert.ok(counts.index.started >= 2, `the page went on polling: ${JSON.stringify(counts)}`);
    assert.equal(counts.index.most, 1, `polls never overlap: ${JSON.stringify(counts)}`);
    assert.ok(counts.artifact.most <= 1, `reads of the open file never overlap: ${JSON.stringify(counts)}`);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    assert.deepEqual(page.errors, []);
  });
}
