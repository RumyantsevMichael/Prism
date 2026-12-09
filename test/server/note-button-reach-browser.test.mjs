import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { checkout, closeServers, git, isolateGit, ok, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { launch, settle, skip } from "./fixtures/kit-browser.mjs";

// A block's note button sits in the gutter left of the block, so the pointer that moves from the text to the button must keep it shown on the way,
// and a collapsed addressed note on the page keeps its text to one cut line although a note's text keeps its line breaks when open.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";
const DOC = "# Billing\n\nInvoices go out late, and the payer waits for a signed report.\n\n- First item.\n- Second item.\n";

async function page(context) {
  context.after(() => closeServers());
  const place = await workspace(context);
  const api = await checkout(place, "api");
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api);
  const review = await reviewBrowser(context, api);
  const { version } = await writeArtifact(prism, PLAN, DOC);
  const browser = await launch(context);
  const tab = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await tab.addInitScript((token) => sessionStorage.setItem("prism-write-session", token), review.writeHeaders["X-Prism-Write"]);
  const opened = await tab.newPage();
  return { prism, version, review, opened };
}

async function open(review, opened) {
  await opened.goto(`${review.baseUrl.replace(/\/$/, "")}/review?artifact=${encodeURIComponent(PLAN)}`);
  await settle(opened);
  await opened.locator("prism-doc [data-block]").first().waitFor({ timeout: 15000 });
}

test("the pointer moving from a paragraph or a list item to its note button keeps the button shown, and a press opens a new note", { skip }, async (context) => {
  const { review, opened } = await page(context);
  await open(review, opened);
  for (const selector of ["p[data-block]", "li[data-block]"]) {
    const block = opened.locator(`prism-doc ${selector}`).first();
    const box = await block.boundingBox();
    const from = { x: box.x + 20, y: box.y + box.height / 2 };
    await opened.mouse.move(from.x, from.y);
    const button = block.locator(":scope > .md-note");
    const target = await button.boundingBox();
    const to = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
    const steps = Math.ceil(from.x - to.x);
    for (let step = 1; step <= steps; step++) {
      await opened.mouse.move(from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps);
      assert.equal(await button.evaluate((element) => getComputedStyle(element).visibility), "visible", `${selector}: shown ${step} of ${steps} px on the way`);
    }
    assert.equal(await opened.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".md-note"), to), true, `${selector}: the pointer is on the button`);
  }
  await opened.mouse.down();
  await opened.mouse.up();
  await opened.getByRole("textbox").first().waitFor({ timeout: 5000 });
});

test("a collapsed addressed note in the addressed popover is one line however long its text", { skip }, async (context) => {
  const { prism, version, review, opened } = await page(context);
  const note = ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "write", version, line: 3, text: "Is late defined anywhere? The payer waits for a signed report, which may take a week, and nobody says who signs it." }] })).results[0].note;
  ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "set_state", note, state: "addressed" }] }));
  await open(review, opened);
  await opened.locator("prism-note-marker").first().click();
  const collapsed = opened.locator("prism-note[collapsed]").first();
  await collapsed.waitFor({ timeout: 5000 });
  const lines = await collapsed.locator(".prism-note-text").evaluate((element) => Math.round(element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight)));
  assert.equal(lines, 1);
});
