import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { answerGate, checkout, closeServers, git, isolateGit, ok, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { skip as noBrowser } from "./fixtures/kit-browser.mjs";
import { repainted } from "./fixtures/wait.mjs";
import { defer } from "./fixtures/teardown.mjs";
import { openInPanel, panel, tab } from "./fixtures/side-panel-notes.mjs";

// A keyboard user who shows or hides a panel document's changes keeps focus on the toggle that the panel draws again,
// and a redraw after a check of the store keeps focus on the same control.
// The approval banner that the redraw adds keeps the kit banner's own layout.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const FILE = "docs/requirements/retries.md";
const OTHER = "docs/requirements/timeouts.md";
const req = (title, body) => `# ${title}\n\nStatus: Draft\nCreated: 2026-11-07\nApproved: n/a\n\n## Problem\n\n${body}\n\n## Goals\n\n- Recover from short failures.\n\n## Non-goals\n\n- n/a\n\n## Design questions\n\n- n/a\n\n<a id="1"></a>\n## 1. ${title} bound\n\nPattern: Ubiquitous\n\nDisposition: Active\n\nRequirement: The client shall stop at the total deadline.\n\nRationale: A bound keeps connections free.\n\nRelated: n/a\n`;
const SENTENCE = "When a request times out, the client shall retry it at most three times.";

async function project(context) {
  defer(context, async () => {
    await closeServers();
    (await import("../../dist/server/workflow/record-store-sync.mjs")).cancelRecordSyncs();
  });
  const place = await workspace(context);
  defer(context, () => rm(place.parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const api = await checkout(place, "api", { paths: ["- Requirements: docs/requirements"] });
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: "0b6f3c1e-2d47-4f9a-8c15-3e7a9d2b5f60" }, client: { name: "claude-code", version: "2.1.330" } });
  const saved = process.env.PRISM_REVIEW_APP_DIR;
  process.env.PRISM_REVIEW_APP_DIR = place.app;
  defer(context, () => { if (saved === undefined) delete process.env.PRISM_REVIEW_APP_DIR; else process.env.PRISM_REVIEW_APP_DIR = saved; });
  const review = await reviewBrowser(context, api);
  await writeArtifact(prism, FILE, req("Retries", SENTENCE));
  await writeArtifact(prism, OTHER, req("Timeouts", "The [retry rules](retries.md) decide what happens after a timeout."));
  const ask = async () => ok(await prism.call("update_artifact", { operations: [{ op: "ask_approval", path: FILE, context: "Retries for the client." }] })).artifacts[0].gate;
  assert.equal((await answerGate(review, { id: await ask(), choice: "approve" })).status, 200);
  const approved = ok(await prism.call("get_artifact", { path: FILE }));
  ok(await prism.call("update_artifact", { operations: [{ op: "write", path: FILE, content: approved.content.replace("at most three times", "until the deadline"), expectedVersion: approved.version }] }));
  return { review, ask };
}

const toggle = (page) => panel(page).locator("prism-doc-toolbar [data-panel-changes-toggle]");
/** Whether the focused element is the panel's changes toggle, and its pressed state. */
const focusedToggle = (page) => page.evaluate(() => {
  const active = document.activeElement;
  const isToggle = Boolean(active?.matches?.("#side-panel-body [data-panel-changes-toggle]"));
  return { isToggle, pressed: isToggle ? active.getAttribute("aria-pressed") : null, tag: active?.tagName ?? null };
});
const pressedIs = (page, pressed) => panel(page).locator(`prism-doc-toolbar [data-panel-changes-toggle][aria-pressed="${pressed}"]`).waitFor({ timeout: 15000 });

test("the panel's changes toggle keeps keyboard focus after Enter and Space, and through a redraw after a check of the store", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { review, ask } = await project(context);
  const page = await tab(context, review, OTHER);
  await openInPanel(page, "retry rules");
  await toggle(page).waitFor({ timeout: 20000 });
  await repainted(page);
  await toggle(page).focus();
  await page.keyboard.press("Enter");
  await pressedIs(page, "true");
  assert.deepEqual(await focusedToggle(page), { isToggle: true, pressed: "true", tag: "PRISM-BUTTON" }, "Enter keeps focus on the redrawn toggle");
  await page.keyboard.press(" ");
  await pressedIs(page, "false");
  assert.deepEqual(await focusedToggle(page), { isToggle: true, pressed: "false", tag: "PRISM-BUTTON" }, "Space keeps focus on the redrawn toggle");
  // An approval asked while the document shows redraws the panel with its banner on the next check of the store, and focus stays on the toggle.
  await ask();
  await panel(page).locator("prism-banner[data-panel-gate]").waitFor({ timeout: 30000 });
  assert.deepEqual(await focusedToggle(page), { isToggle: true, pressed: "false", tag: "PRISM-BUTTON" }, "a redraw after a store check keeps focus on the same control");
  // The banner keeps the kit banner's grid, with its icon beside the heading and the text and action in the column beside it.
  assert.equal(await panel(page).locator("prism-banner[data-panel-gate]").evaluate((banner) => getComputedStyle(banner).display), "grid");
  assert.deepEqual(page.errors, []);
});
