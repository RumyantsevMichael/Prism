import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { checkout, closeServers, git, isolateGit, ok, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { escapes, launch, settle, skip as noBrowser } from "./fixtures/kit-browser.mjs";
import { repainted } from "./fixtures/wait.mjs";
import { defer } from "./fixtures/teardown.mjs";

// Contract clause 49 of the notes on documents design: on a phone each block's notes follow it in the document's flow, with their words still highlighted, and long threads fold their earlier replies.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";
const DOC = "# Billing\n\n## 1. Send invoices\n\nInvoices go out late, and the payer waits for a signed report.\n\n- First item.\n- Second item.\n\nRequirement: The system shall send invoices on the first day.\n";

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
  const prism = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: "5e1d7e2a-6c3f-4a8e-9d21-7f0c3b9e4a16" }, client: { name: "claude-code", version: "2.1.330" } });
  const review = await reviewBrowser(context, api);
  const close = review.close.bind(review);
  let closing = null;
  review.close = () => (closing ??= close());
  defer(context, () => review.close());
  const written = await writeArtifact(prism, PLAN, DOC);
  return { prism, review, version: written.version };
}

async function phone(context, review) {
  const browser = await launch(context);
  const tabContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await tabContext.addInitScript((token) => sessionStorage.setItem("prism-write-session", token), review.writeHeaders["X-Prism-Write"]);
  const page = await tabContext.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  await page.goto(`${review.baseUrl.replace(/\/$/, "")}/review?artifact=${encodeURIComponent(PLAN)}`);
  await settle(page);
  await page.locator("prism-doc [data-block]").first().waitFor({ timeout: 15000 });
  return page;
}
// The data-block index of the block element that a note element directly follows in the flow, skipping other notes of that block.
const blockBefore = (page, text) => page.evaluate((text) => {
  const note = [...document.querySelectorAll("prism-note")].find((element) => element.textContent.includes(text));
  let node = note?.previousElementSibling;
  while (node && node.tagName === "PRISM-NOTE") node = node.previousElementSibling;
  return node?.closest("[data-block]")?.getAttribute("data-block") ?? null;
}, text);

test("clause 49: on a phone notes follow their blocks in the flow with their words highlighted and quoted, and no popover or marker shows", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review, version } = await project(context);
  const onWords = ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "write", version, line: 5, text: "Which key signs it? ".repeat(30), words: "signed report" }] })).results[0].note;
  ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "write", version, line: 10, text: "Which day exactly?" }] }));
  const page = await phone(context, review);
  assert.equal(await blockBefore(page, "Which key signs it?"), "2");
  assert.equal(await blockBefore(page, "Which day exactly?"), "5");
  assert.equal((await page.locator(`prism-doc mark[data-notes~='${onWords}']`).innerText()).trim(), "signed report");
  assert.match(await page.locator("prism-note", { hasText: "Which key signs it?" }).innerText(), /Written on “signed report”/);
  assert.equal(await page.locator("prism-note-marker").filter({ visible: true }).count(), 0, "no marker shows on a phone");
  assert.equal(await page.getByRole("dialog").filter({ visible: true }).count(), 0, "no popover shows on a phone");
  assert.deepEqual(await escapes(page, "body"), [], "a long note wraps inside the window");
  assert.deepEqual(page.errors, []);
});

test("clause 49: on a phone a thread of more than three replies shows its three newest and folds the rest behind a button", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review, version } = await project(context);
  const id = ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "write", version, line: 10, text: "Which day exactly?" }] })).results[0].note;
  ok(await prism.call("update_notes", { path: PLAN, operations: Array.from({ length: 5 }, (_, index) => ({ op: "reply", note: id, text: `Reply number ${index + 1}.` })) }));
  const page = await phone(context, review);
  const note = page.locator("prism-note", { hasText: "Which day exactly?" });
  for (const index of [3, 4, 5]) assert.equal(await note.getByText(`Reply number ${index}.`).isVisible(), true);
  for (const index of [1, 2]) assert.equal(await note.getByText(`Reply number ${index}.`).isVisible().catch(() => false), false);
  await note.getByRole("button", { name: "2 earlier replies" }).click();
  await repainted(page);
  assert.equal(await note.getByText("Reply number 1.").isVisible(), true);
});

test("clause 49: on a phone a tap on a block shows its Note on this block button", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { review } = await project(context);
  const page = await phone(context, review);
  const block = page.locator("prism-doc [data-block='2']");
  await block.tap();
  await repainted(page);
  assert.equal(await block.getByRole("button", { name: "Note on this block" }).isVisible(), true);
});
