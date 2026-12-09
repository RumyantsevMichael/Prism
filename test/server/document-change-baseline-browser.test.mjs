import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { answerGate, browserRequest, checkout, git, isolateGit, ok, reviewBrowser, server, version, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { launch, openPage, skip } from "./fixtures/kit-browser.mjs";

// Requirements: docs/requirements/document-changes.md §1, §2, §3, §4, §5, §10; contract clauses 1 to 9 of docs/plans/document-change-view/slice.md.
// A store document's page compares it with the version the reader last decided on: the accepted version, else the version last answered at a gate, else nothing,
// names that version above the text, shows the change marks and the notes on one rendered document, and offers a pending approval's answer on the page.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const FILE = "docs/requirements/retries.md";
const DRAFT = `# Retries

Status: Draft
Created: 2026-11-07
Approved: n/a

## Problem

When a request times out, the client shall retry it until the total deadline elapses, at most three times.

When a connection drops, the client shall retry the request.

## Goals

- Recover from short failures.

## Non-goals

- n/a

## Design questions

- n/a

<a id="1"></a>
## 1. Total deadline

Pattern: Ubiquitous

Disposition: Active

Requirement: The client shall stop retrying at the total deadline.

Rationale: A bound keeps connections free.

Related: n/a
`;
const SENTENCE = "When a request times out, the client shall retry it until the total deadline elapses, at most three times.";
const EDITED = "When a request times out, the client shall retry it until the total deadline, counted from the first attempt, elapses.";
// One sentence changes and one is added, both in the free sections, which the format leaves open.
const changed = (content) => content.replace(SENTENCE, EDITED).replace("## Goals", "Each retry waits a random interval.\n\n## Goals");

const pageUrl = (review) => `${review.baseUrl.replace(/\/$/, "")}/review?artifact=${encodeURIComponent(FILE)}`;
const lineOf = (content, text) => content.split("\n").findIndex((line) => line.includes(text)) + 1;

async function project(context) {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api);
  const review = await reviewBrowser(context, api);
  return { prism, review };
}

const ask = async (prism) => ok(await prism.call("update_artifact", { operations: [{ op: "ask_approval", path: FILE, context: "Retries for the client." }] })).artifacts[0].gate;
const write = async (prism, content) => {
  const current = ok(await prism.call("get_artifact", { path: FILE }));
  return ok(await prism.call("update_artifact", { operations: [{ op: "write", path: FILE, content, expectedVersion: current.version }] })).artifacts[0];
};
const reviewed = async (review) => (await browserRequest(review, `/api/artifact?path=${encodeURIComponent(FILE)}`)).body.artifact;

// A file approved once, then changed and asked again: its accepted version is the baseline.
async function acceptedThenAskedAgain(context, { askAgain = true } = {}) {
  const { prism, review } = await project(context);
  await writeArtifact(prism, FILE, DRAFT);
  assert.equal((await answerGate(review, { id: await ask(prism), choice: "approve" })).status, 200);
  const approved = ok(await prism.call("get_artifact", { path: FILE }));
  const written = await write(prism, changed(approved.content));
  if (askAgain) await ask(prism);
  return { prism, review, approved, written };
}

async function opened(context, review, width = 1280) {
  const browser = await launch(context);
  const page = await openPage(browser, pageUrl(review), { viewport: { width, height: 900 } });
  await page.locator("#artifact [data-baseline]").waitFor({ timeout: 15000 });
  return page;
}

test("clauses 2, 3: the artifact answer names the accepted version as the baseline, with its text, time, and approver", { timeout: 120000 }, async (context) => {
  const { review, approved } = await acceptedThenAskedAgain(context);
  const baseline = await reviewed(review);
  assert.equal(baseline?.baseline?.kind, "accepted", "an accepted file compares with its accepted version");
  assert.equal(baseline.baseline.version, approved.version);
  assert.equal(baseline.baseline.content, approved.content);
  assert.equal(baseline.baseline.held, true);
  assert.equal(baseline.baseline.by?.name, "Ada Reviewer");
  assert.equal(typeof baseline.baseline.at, "string");
});

test("clauses 1, 5, 8, 9: a document waiting at an approval opens with its marks shown, names its baseline, carries notes on the same document, and offers the approval with its open notes", { skip, timeout: 120000 }, async (context) => {
  const { prism, review, written } = await acceptedThenAskedAgain(context);
  const content = changed(ok(await prism.call("get_artifact", { path: FILE })).content);
  ok(await prism.call("update_notes", { path: FILE, operations: [{ op: "write", version: written.version, line: lineOf(content, "counted from the first attempt"), text: "The deadline now counts from the first attempt." }] }));
  const page = await opened(context, review);
  const line = await page.locator("#artifact [data-baseline]").innerText();
  assert.match(line, /Compared with the accepted version/);
  assert.match(line, /accepted .* by Ada Reviewer/);
  const doc = page.locator("#artifact prism-doc[notes]");
  await doc.locator('[data-diff="changed"]').first().waitFor({ timeout: 10000 });
  assert.equal(await doc.locator('[data-diff="added"]').count(), 1, "the added sentence is marked on the notes document, shown at once at an approval");
  assert.equal(await doc.locator('[data-diff="changed"] prism-note-marker').count(), 1, "the agent's note sits at the changed block it is about");
  assert.equal(await doc.locator('[data-diff="changed"] ins').count() >= 1, true, "the changed words show as inserted text");
  assert.equal(await page.locator("#artifact [data-changes-toggle]").getAttribute("aria-pressed"), "true");
  assert.match(await page.locator("#artifact [data-changes-toggle]").innerText(), /Hide changes/);
  const approval = page.locator("#artifact [data-approval]");
  assert.match(await approval.innerText(), /1 open note/);
  assert.equal(await approval.getByRole("radio", { name: /Approve/ }).count(), 1, "the approval's choices are on the page");
  assert.equal(await approval.getByRole("radio", { name: /Request changes/ }).count(), 1);
  assert.equal(await approval.getByRole("button", { name: "Send answer" }).count(), 1, "an open note never takes the answer away");
  assert.deepEqual(page.errors, []);
});

test("clause 9: Approve on the document page records the approval as Attention does", { skip, timeout: 120000 }, async (context) => {
  const { prism, review } = await acceptedThenAskedAgain(context);
  const browser = await launch(context);
  const tab = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await tab.addInitScript((token) => sessionStorage.setItem("prism-write-session", token), review.writeHeaders["X-Prism-Write"]);
  const page = await tab.newPage();
  await page.goto(pageUrl(review));
  const approval = page.locator("#artifact [data-approval]");
  await approval.waitFor({ timeout: 15000 });
  await approval.getByRole("radio", { name: /Approve/ }).check();
  await approval.getByRole("button", { name: "Send answer" }).click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: /Approve|Confirm|Send/ });
  if (await confirm.count()) await confirm.first().click();
  await approval.waitFor({ state: "detached", timeout: 15000 });
  const read = ok(await prism.call("get_artifact", { path: FILE }));
  assert.equal(read.latestAnswer?.choice, "approve");
  assert.equal(read.changedSinceAccepted, false);
});

test("clauses 2, 3, 5: a Draft asked again after a request for changes compares with the version the person answered", { skip, timeout: 120000 }, async (context) => {
  const { prism, review } = await project(context);
  await writeArtifact(prism, FILE, DRAFT);
  const gate = await ask(prism);
  assert.equal((await answerGate(review, { id: gate, choice: "request-changes", note: "Count the deadline from the first attempt." })).status, 200);
  await write(prism, changed(DRAFT));
  await ask(prism);
  const baseline = (await reviewed(review))?.baseline;
  assert.equal(baseline?.kind, "answered", "a file never accepted compares with the version answered at a gate");
  assert.equal(baseline.gate, gate);
  assert.equal(baseline.version, version(DRAFT));
  assert.equal(baseline.content, DRAFT);
  assert.equal(baseline.by?.name, "Ada Reviewer");
  const page = await opened(context, review);
  const line = await page.locator("#artifact [data-baseline]").innerText();
  assert.match(line, /Compared with the version answered at a gate/);
  assert.match(line, /Changes requested .* by Ada Reviewer/);
  const doc = page.locator("#artifact prism-doc[notes]");
  await doc.locator("[data-diff]").first().waitFor({ timeout: 10000 });
  assert.equal(await doc.locator('[data-diff="changed"]').count(), 1, "only what changed since the request is marked");
  assert.equal(await doc.locator('[data-diff="added"]').count(), 1);
  assert.deepEqual(page.errors, []);
});

test("clauses 4, 6: a new Draft with no gate shows no marks and says it has nothing to compare with", { skip, timeout: 120000 }, async (context) => {
  const { prism, review } = await project(context);
  await writeArtifact(prism, FILE, DRAFT);
  const baseline = (await reviewed(review))?.baseline;
  assert.deepEqual(baseline, { kind: "none", version: null, content: null, at: null, by: null, gate: null, held: false });
  const page = await opened(context, review);
  assert.match(await page.locator("#artifact [data-baseline]").innerText(), /No earlier version to compare with/);
  assert.equal(await page.locator("#artifact [data-changes-toggle]").count(), 0);
  assert.equal(await page.locator("#artifact [data-diff]").count(), 0);
  assert.equal(await page.locator("#artifact [data-approval]").count(), 0);
  assert.deepEqual(page.errors, []);
});

test("clauses 7, 8: a changed file with no pending approval opens with its marks hidden, and the one toggle shows and hides them", { skip, timeout: 120000 }, async (context) => {
  const { review } = await acceptedThenAskedAgain(context, { askAgain: false });
  const page = await opened(context, review);
  const toggle = page.locator("#artifact [data-baseline] [data-changes-toggle]");
  assert.equal((await toggle.innerText()).trim(), "Show 2 changes");
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  assert.equal(await page.locator("#artifact [data-diff]").count(), 0);
  await toggle.click();
  await page.locator('#artifact prism-doc[notes] [data-diff="changed"]').waitFor({ timeout: 10000 });
  assert.equal((await toggle.innerText()).trim(), "Hide changes");
  await toggle.click();
  await page.locator("#artifact [data-diff]").first().waitFor({ state: "detached", timeout: 10000 });
  assert.deepEqual(page.errors, []);
});

test("clause 6: a file that matches its accepted version says so and offers no toggle", { skip, timeout: 120000 }, async (context) => {
  const { prism, review } = await project(context);
  await writeArtifact(prism, FILE, DRAFT);
  assert.equal((await answerGate(review, { id: await ask(prism), choice: "approve" })).status, 200);
  const page = await opened(context, review);
  assert.match(await page.locator("#artifact [data-baseline]").innerText(), /No changes since .*accepted/i);
  assert.equal(await page.locator("#artifact [data-changes-toggle]").count(), 0);
});
