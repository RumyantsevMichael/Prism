import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { browserRequest, checkout, closeServers, git, isolateGit, ok, requirementFile, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { escapes, launch, settle, skip as noBrowser } from "./fixtures/kit-browser.mjs";
import { repainted, settled } from "./fixtures/wait.mjs";
import { defer } from "./fixtures/teardown.mjs";

// Contract clauses 3, 33 to 48, 50, 52, 53, and 60 of the notes on documents design: on a wide window the document page highlights the text that has notes, counts them in markers, opens them in popovers beside the text, writes notes on selected words or whole blocks, and shows changed and gone notes.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";
const TWIN = "docs/plans/billing/twin.md";
const DOC = "# Billing\n\n## 1. Send invoices\n\nInvoices go out late, and the payer waits for a signed report.\n\n- First item.\n- Second item.\n\nRequirement: The system shall send invoices on the first day.\n";
const SHOWN = "Invoices go out late, and the payer waits for a signed report.";
const SESSION = "7b1d7e2a-6c3f-4a8e-9d21-7f0c3b9e4a16";
const OTHER_SESSION = "7b1d7e2a-0000-4a8e-9d21-7f0c3b9e4a16";
const CLIENT = { name: "claude-code", version: "2.1.330" };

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
  const prism = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: SESSION }, client: CLIENT });
  const other = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: OTHER_SESSION }, client: CLIENT });
  const review = await reviewBrowser(context, api);
  const close = review.close.bind(review);
  let closing = null;
  review.close = () => (closing ??= close());
  defer(context, () => review.close());
  const roadmap = ok(await prism.call("get_roadmap", {}));
  ok(await prism.call("update_roadmap", { expectedRevision: roadmap.revision ?? null, operations: [{ op: "add_initiative", id: "billing", title: "Billing on time", intent: "Send invoices on time.", band: "Next" }] }));
  const written = await writeArtifact(prism, PLAN, DOC);
  return { place, prism, other, review, version: written.version };
}

async function tab(context, review, ref, { width = 1440, height = 900, colorScheme = "light", ready = "prism-doc [data-block]" } = {}) {
  const browser = await launch(context);
  const tabContext = await browser.newContext({ viewport: { width, height }, colorScheme });
  await tabContext.addInitScript((token) => sessionStorage.setItem("prism-write-session", token), review.writeHeaders["X-Prism-Write"]);
  const page = await tabContext.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  await page.goto(`${review.baseUrl.replace(/\/$/, "")}/review?artifact=${encodeURIComponent(ref)}`);
  await settle(page);
  await page.locator(ready).first().waitFor({ timeout: 15000 });
  return page;
}
const write = (prism, version, line, text, extra = {}, call = {}) => prism.call("update_notes", { path: PLAN, operations: [{ op: "write", version, line, text, ...extra }], ...call }).then(ok).then((result) => result.results[0].note);
const notesOf = async (prism) => ok(await prism.call("get_artifact", { path: PLAN })).notes;
const boxes = (page) => page.locator("prism-doc [data-block]").evaluateAll((elements) => elements.map((element) => { const box = element.getBoundingClientRect(); return [element.getAttribute("data-block"), Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)]; }));
const scrollSizes = (page) => page.evaluate(() => [document.scrollingElement, document.querySelector("prism-doc")?.closest(".document-sheet, #workspace, main")].filter(Boolean).map((element) => [element.scrollWidth, element.scrollHeight]));
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const textColumn = (page) => page.locator("prism-doc").evaluate((doc) => Math.max(...[...doc.querySelectorAll("[data-block]")].map((element) => element.getBoundingClientRect().right)));

// Drags the mouse from the start of `from` in block `fromBlock` to the end of `to` in block `toBlock`, as a person selects words.
async function dragSelect(page, fromBlock, from, toBlock = fromBlock, to = from) {
  const points = await page.evaluate(({ fromBlock, from, toBlock, to }) => {
    const point = (blockIndex, words, atEnd) => {
      const block = document.querySelector(`prism-doc [data-block='${blockIndex}']`);
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent.indexOf(words);
        if (at < 0) continue;
        const range = document.createRange();
        const offset = atEnd ? at + words.length : at;
        range.setStart(node, atEnd ? offset - 1 : offset);
        range.setEnd(node, atEnd ? offset : offset + 1);
        const rect = range.getBoundingClientRect();
        return { x: atEnd ? rect.right - 0.5 : rect.left + 0.5, y: rect.top + rect.height / 2 };
      }
      return null;
    };
    return [point(fromBlock, from, false), point(toBlock, to, true)];
  }, { fromBlock, from, toBlock, to });
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  await page.mouse.move(points[1].x, points[1].y, { steps: 8 });
  await page.mouse.up();
  await repainted(page);
}

for (const [width, colorScheme] of [[1440, "light"], [1440, "dark"], [1024, "light"]]) {
  test(`clauses 3, 33, 34, and 35 at ${width} px ${colorScheme}: notes highlight their words or block and count in markers without moving any block`, { skip: noBrowser, timeout: 180000 }, async (context) => {
    const { prism, other, review, version } = await project(context);
    await writeArtifact(prism, TWIN, DOC);
    const onWords = await write(prism, version, 5, "Signed with which key? ".repeat(40), { words: "signed report" }, { initiative: "billing" });
    const onBlock = await write(other, version, 10, "Which day exactly?");
    const addressed = await write(prism, version, 7, "Sort the items.");
    ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "set_state", note: addressed, state: "addressed" }] }));
    // Every window of one review app shares its tabs, so opening PLAN takes over the window that shows TWIN: measure the twin first.
    const twin = await tab(context, review, TWIN, { width, colorScheme });
    const without = await boxes(twin);
    const page = await tab(context, review, PLAN, { width, colorScheme });
    assert.deepEqual(await page.locator("prism-doc [data-block]").evaluateAll((elements) => elements.map((element) => element.getAttribute("data-block"))), ["0", "1", "2", "3", "4", "5"]);
    assert.equal(await page.locator("prism-doc [data-block='2']").evaluate((element) => element.textContent.replace(/\s+/g, " ").trim()).then((text) => text.includes(SHOWN)), true);
    await page.locator("prism-doc [data-notes]").first().waitFor({ timeout: 15000 });
    assert.deepEqual(await boxes(page), without, "every block has the same box with notes as without");
    assert.equal(await page.locator("prism-doc prism-note").count(), 0, "no note sits inside the document");
    const gutter = await page.locator("prism-doc").evaluate((doc) => Number.parseFloat(getComputedStyle(doc).paddingInlineStart));
    assert.equal(gutter, 20, "the document keeps the 20 px fold gutter");
    const mark = page.locator(`prism-doc mark[data-notes~='${onWords}']`);
    assert.equal((await mark.innerText()).trim(), "signed report");
    assert.ok(await page.locator(`prism-doc [data-block='5'][data-notes~='${onBlock}']`).count(), "a block note highlights its whole block");
    assert.equal(await page.locator(`prism-doc [data-notes~='${addressed}']`).count(), 0, "an addressed note highlights nothing");
    for (const line of await page.locator("prism-doc mark[data-notes]").evaluateAll((marks) => marks.map((element) => getComputedStyle(element).textDecorationLine))) assert.equal(line, "none");
    const column = await textColumn(page);
    for (const [name, block] of [["1 open note", 2], ["1 open note", 5], ["1 addressed note", 3]]) {
      const marker = page.locator(`prism-doc [data-block='${block}'] prism-note-marker`).first();
      assert.equal(await marker.getAttribute("label"), name);
      const box = await marker.boundingBox();
      assert.ok(box.x >= column - 0.5, `the marker of block ${block} sits past the text column`);
    }
    assert.deepEqual(await escapes(page, "prism-doc"), [], "nothing in the document escapes it");
    assert.deepEqual(page.errors, []);
  });
}

test("clauses 36 to 40, 45, and 46: pressing highlighted words opens their note in the margin, covering no text and changing no scroll size", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review, version } = await project(context);
  const id = await write(prism, version, 5, "Signed with which key?", { words: "signed report" }, { initiative: "billing" });
  const [note] = await notesOf(prism);
  const page = await tab(context, review, PLAN);
  const before = await scrollSizes(page);
  await page.locator(`prism-doc mark[data-notes~='${id}']`).click();
  await repainted(page);
  const dialog = page.getByRole("dialog", { name: "Note on 1. Send invoices" });
  await dialog.waitFor();
  assert.deepEqual(await scrollSizes(page), before, "opening a popover changes no scroll size");
  const popover = await dialog.boundingBox();
  assert.ok(popover.x >= (await textColumn(page)) - 0.5, "it sits in the margin past the text column");
  for (const [, x, y, width, height] of await boxes(page)) assert.equal(overlaps(popover, { x, y, width, height }), false, "it covers no document text");
  assert.ok(popover.x + popover.width <= 1440 && popover.y >= 0 && popover.y + popover.height <= 900, "it stays inside the window");
  const text = await dialog.innerText();
  assert.match(text, /Signed with which key\?/);
  assert.match(text, new RegExp(note.author.name));
  assert.match(text, /Billing on time/, "an agent's line names its work item");
  assert.doesNotMatch(text, /Written on/, "a note whose words are where they were quotes nothing");
  for (const name of ["Reply", "Mark addressed", "Close"]) assert.ok(await dialog.getByRole("button", { name, exact: true }).count(), `${name} shows`);
  assert.ok(await dialog.getByRole("textbox").count(), "a reply box shows");
  assert.equal(await dialog.getByRole("button", { name: "Edit", exact: true }).count(), 0, "only the author may edit");
  assert.equal(await dialog.getByRole("link", { name: /Agents page|Session/ }).count(), 0, "the popover links to the Agents page nowhere but the hover card");
  const name = dialog.getByText(note.author.name, { exact: true }).first();
  const nameBox = await name.boundingBox();
  const textBox = await dialog.getByText("Signed with which key?").boundingBox();
  assert.ok(Math.abs(textBox.x - nameBox.x) <= 1, "the note's text lines up with the author's name");
  await name.hover();
  const card = page.locator("prism-hover-card").filter({ hasText: "Started by" });
  await card.waitFor();
  const facts = await card.innerText();
  for (const label of ["Harness", "Model", "Work item", "Started by", "Host"]) assert.match(facts, new RegExp(label));
  assert.ok(await card.getByRole("link", { name: "Open its session on the Agents page" }).count());
  await page.mouse.move(5, 5);
  await dialog.getByRole("button", { name: "Reply", exact: true }).focus();
  await page.keyboard.press("Escape");
  await repainted(page);
  assert.equal(await dialog.isVisible(), false, "Escape closes the popover");
  assert.deepEqual(page.errors, []);
});

test("clauses 36 and 40: a marker opens its block's notes stacked down the margin, and a long thread scrolls inside a capped popover with the reply box pinned", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, other, review, version } = await project(context);
  const first = await write(prism, version, 5, "First agent's view.", { words: "go out late" });
  await write(other, version, 5, "Second agent's view.", { words: "payer waits" });
  for (let index = 0; index < 14; index += 1) ok(await other.call("update_notes", { path: PLAN, operations: [{ op: "reply", note: first, text: `Reply ${index + 1}: ${"more words ".repeat(12)}` }] }));
  const page = await tab(context, review, PLAN);
  await page.locator("prism-doc [data-block='2'] prism-note-marker").first().click();
  await repainted(page);
  const dialogs = page.getByRole("dialog", { name: "Note on 1. Send invoices" });
  assert.equal(await dialogs.count(), 2, "one popover per open note of the block");
  const [a, b] = [await dialogs.nth(0).boundingBox(), await dialogs.nth(1).boundingBox()];
  assert.equal(overlaps(a, b), false, "stacked popovers do not overlap");
  const long = (await dialogs.nth(0).innerText()).includes("First agent's view.") ? dialogs.nth(0) : dialogs.nth(1);
  const box = await long.boundingBox();
  assert.ok(box.height <= 600.5 && box.y + box.height <= 900, `capped at 600 px and the window, was ${box.height}`);
  const reply = await long.getByRole("textbox").last().boundingBox();
  assert.ok(reply.y + reply.height <= box.y + box.height && reply.y >= box.y + box.height - 160, "the reply box is pinned at the popover's foot");
  assert.equal(await long.getByText("Reply 14:").isVisible(), true, "the thread starts at its newest reply");
});

test("clause 39: at 1024 pixels the margin is too narrow, so a popover falls back to below its words", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review, version } = await project(context);
  const id = await write(prism, version, 5, "Which key?", { words: "signed report" });
  const page = await tab(context, review, PLAN, { width: 1024, height: 800 });
  const mark = page.locator(`prism-doc mark[data-notes~='${id}']`);
  await mark.click();
  const dialog = page.getByRole("dialog", { name: "Note on 1. Send invoices" });
  await dialog.waitFor();
  const words = await mark.boundingBox();
  const popover = await dialog.boundingBox();
  assert.ok(popover.y >= words.y + words.height - 0.5 || popover.y + popover.height <= words.y + 0.5, "it sits below or above its words");
  assert.equal(overlaps(popover, words), false);
});

test("clause 41: the header steps through open notes in document order and counts the addressed ones", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, other, review, version } = await project(context);
  await write(prism, version, 10, "On the requirement.");
  await write(other, version, 5, "On the payer.", { words: "payer waits" });
  const addressed = await write(other, version, 7, "Sort them.");
  ok(await other.call("update_notes", { path: PLAN, operations: [{ op: "set_state", note: addressed, state: "addressed" }] }));
  const page = await tab(context, review, PLAN);
  const nav = page.locator("prism-note-nav");
  assert.match(await nav.innerText(), /2 open notes/);
  assert.match(await page.locator(".artifact-header, header").filter({ has: nav }).first().innerText(), /1 addressed/);
  await page.getByRole("button", { name: "Next open note" }).click();
  await repainted(page);
  assert.match(await nav.innerText(), /1 of 2 open notes/);
  assert.match(await page.getByRole("dialog").first().innerText(), /On the payer\./, "the first open note in document order");
  await page.getByRole("button", { name: "Next open note" }).click();
  await repainted(page);
  assert.match(await nav.innerText(), /2 of 2 open notes/);
  assert.match(await page.getByRole("dialog").first().innerText(), /On the requirement\./);
});

test("clause 42: selecting words in one block opens a quiet new-note popover that stores nothing until Add note, and then stores the words", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review } = await project(context);
  const page = await tab(context, review, PLAN);
  await dragSelect(page, 2, "payer waits");
  const dialog = page.getByRole("dialog", { name: "New note on 1. Send invoices" });
  await dialog.waitFor();
  assert.equal(await page.getByRole("button", { name: "Add a note" }).count(), 0, "no Add note step comes first");
  const box = dialog.getByRole("textbox");
  assert.equal(await box.evaluate((element) => element === document.activeElement || element.matches(":focus-within")), false, "the text box is not focused");
  assert.equal(await dialog.getByRole("button", { name: "Add note" }).isDisabled(), true);
  await page.keyboard.press("Escape");
  await repainted(page);
  assert.equal(await dialog.isVisible(), false, "Escape closes it");
  assert.deepEqual(await notesOf(prism), [], "nothing is stored");
  await dragSelect(page, 2, "payer waits");
  await dialog.waitFor();
  await dialog.getByRole("textbox").click();
  await dialog.getByRole("textbox").fill("Waits how long?");
  await dialog.getByRole("button", { name: "Add note" }).click();
  const stored = await settled(() => notesOf(prism), (notes) => notes.length === 1);
  assert.equal(stored[0].text, "Waits how long?");
  assert.equal(stored[0].block.index, 2);
  assert.deepEqual(stored[0].words, { text: "payer waits", start: SHOWN.indexOf("payer waits") });
  assert.equal(stored[0].author.name, "Ada Reviewer");
  await dragSelect(page, 5, "first day");
  await page.mouse.click(5, 450);
  await repainted(page);
  assert.equal(await page.getByRole("dialog", { name: "New note on 1. Send invoices" }).count(), 0, "a press outside closes it");
});

test("clause 43: a selection across two blocks gets no note, only the message that a note covers words within one block", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review } = await project(context);
  const page = await tab(context, review, PLAN);
  await dragSelect(page, 2, "payer waits", 3, "First item.");
  const message = page.getByText("A note covers words within one block.");
  await message.waitFor();
  const dialog = page.getByRole("dialog").filter({ has: message });
  assert.equal(await dialog.getByRole("textbox").count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "Add note" }).count(), 0);
  assert.deepEqual(await notesOf(prism), []);
});

test("clause 44: a hovered block shows Note on this block in the fold toggle's gutter slot, a heading shows it after its text, and it notes the whole block", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review } = await project(context);
  const page = await tab(context, review, PLAN);
  const fold = await page.locator("prism-doc [data-block='1'] .md-fold, prism-doc [data-block='1'] prism-button[aria-expanded]").first().boundingBox();
  const block = page.locator("prism-doc [data-block='5']");
  await block.hover();
  const button = page.getByRole("button", { name: "Note on this block" }).filter({ visible: true });
  await button.first().waitFor();
  const slot = await button.first().boundingBox();
  assert.ok(Math.abs(slot.x - fold.x) <= 1 && Math.abs(slot.width - fold.width) <= 1, "the same slot and size as the fold toggle");
  const heading = page.locator("prism-doc [data-block='1']");
  await heading.hover();
  await repainted(page);
  const headingEnd = await heading.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim() && !node.parentElement.closest("prism-button")) last = node;
    const range = document.createRange();
    range.selectNodeContents(last);
    return range.getBoundingClientRect().right;
  });
  const onHeading = await page.getByRole("button", { name: "Note on this block" }).filter({ visible: true }).first().boundingBox();
  assert.ok(onHeading.x >= headingEnd - 0.5, "on a heading it follows the text");
  const foldAfter = await page.locator("prism-doc [data-block='1'] .md-fold, prism-doc [data-block='1'] prism-button[aria-expanded]").first().boundingBox();
  assert.deepEqual(foldAfter, fold, "the heading's fold toggle keeps its slot");
  await block.hover();
  await page.getByRole("button", { name: "Note on this block" }).filter({ visible: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New note on 1. Send invoices" });
  await dialog.getByRole("textbox").fill("Name the day.");
  await dialog.getByRole("button", { name: "Add note" }).click();
  const stored = await settled(() => notesOf(prism), (notes) => notes.length === 1);
  assert.equal(stored[0].block.index, 5);
  assert.equal(stored[0].words, null);
});

test("clause 47: changed, words-gone, addressed, and edited notes show what changed, and an addressed note opens to its thread with Reopen", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, other, review, version } = await project(context);
  const changed = await write(prism, version, 10, "Which day?", { words: "first day" });
  const goneWords = await write(prism, version, 5, "Which report?", { words: "signed report" });
  const addressed = await write(other, version, 7, "Sort the items.");
  ok(await other.call("update_notes", { path: PLAN, operations: [{ op: "reply", note: addressed, text: "Done." }, { op: "set_state", note: addressed, state: "addressed" }, { op: "edit", note: addressed, text: "Sort the items by date." }] }));
  // The requirement block keeps the words "first day" but changes around them, so its note is placed changed with its words kept and stays highlighted.
  await writeArtifact(prism, PLAN, DOC.replace("on the first day.", "on the first day of each month.").replace("a signed report.", "a sealed statement."), { expectedVersion: version });
  const page = await tab(context, review, PLAN);
  await page.locator(`prism-doc mark[data-notes~='${changed}']`).click();
  let dialog = page.getByRole("dialog").filter({ hasText: "Which day?" });
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Text changed since/);
  assert.match(await dialog.innerText(), /send invoices on the first day\./, "the block text it was written on");
  await page.keyboard.press("Escape");
  const goneBlock = page.locator(`prism-doc [data-block='2'][data-notes~='${goneWords}']`);
  assert.equal(await goneBlock.getAttribute("data-tone"), "changed", "words gone highlight the whole block in the warning tone");
  await goneBlock.click({ position: { x: 4, y: 4 } });
  dialog = page.getByRole("dialog").filter({ hasText: "Which report?" });
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Written on “signed report”/);
  assert.equal(await dialog.getByText("signed report", { exact: true }).first().evaluate((element) => getComputedStyle(element).textDecorationLine), "line-through");
  await page.keyboard.press("Escape");
  await page.locator("prism-doc [data-block='3'] prism-note-marker").first().click();
  dialog = page.getByRole("dialog", { name: /1 addressed note(s)? on 1\. Send invoices/ });
  await dialog.waitFor();
  const collapsed = dialog.locator("prism-note[collapsed]");
  assert.match(await collapsed.innerText(), /Addressed/);
  await collapsed.getByRole("button", { name: "Open the whole thread" }).click();
  await repainted(page);
  assert.ok(await dialog.getByRole("button", { name: "Reopen" }).count());
  assert.match(await dialog.innerText(), /Done\./);
  assert.match(await dialog.innerText(), /Edited/);
  assert.equal(await dialog.getByText("Sort the items.", { exact: true }).isVisible().catch(() => false), false, "the earlier text waits until asked for");
  await dialog.getByText(/Edited/).first().click();
  await repainted(page);
  assert.equal(await dialog.getByText("Sort the items.", { exact: true }).isVisible(), true);
});

test("clause 48: notes whose text is gone show after the document in its flow, under their own heading, marked Text gone with their text", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review, version } = await project(context);
  await write(prism, version, 7, "On the first item.");
  // Both items go, so no block of the item kind is left to place the note at.
  await writeArtifact(prism, PLAN, DOC.replace("- First item.\n- Second item.\n\n", ""), { expectedVersion: version });
  const page = await tab(context, review, PLAN);
  // The innermost section that holds the heading: the gone notes may sit inside the document sheet, after the document.
  const section = page.locator("section", { has: page.getByRole("heading", { name: /Notes whose text is gone/ }) }).last();
  const text = await section.innerText();
  assert.match(text, /On the first item\./);
  assert.match(text, /Text gone/);
  assert.match(text, /First item\./);
  assert.equal(await section.locator("xpath=ancestor-or-self::*[@role='dialog']").count(), 0, "not in a popover");
  const after = await page.evaluate(() => {
    const doc = document.querySelector("prism-doc");
    const heading = [...document.querySelectorAll("h2, h3")].find((element) => element.textContent.includes("Notes whose text is gone"));
    return Boolean(doc && heading && doc.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  assert.equal(after, true);
});

test("clause 50: a diagram view takes notes on the whole view only", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review } = await project(context);
  const file = "docs/plans/billing/model.puml";
  const written = await writeArtifact(prism, file, "@startuml\nclass Invoice\n@enduml\n");
  ok(await prism.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 2, text: "Add the payer." }] }));
  const page = await tab(context, review, file);
  await page.getByText("Add the payer.").waitFor({ timeout: 20000 });
  assert.equal(await page.locator("[data-block]").count(), 1);
  await page.locator("[data-block='0']").hover();
  assert.equal(await page.getByRole("button", { name: "Note on this block" }).count(), 1);
});

test("clause 50: a structured API view takes notes on the whole view only, shown after it", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review } = await project(context);
  const file = "docs/plans/billing/api.json";
  const spec = `${JSON.stringify({ openapi: "3.1.0", info: { title: "Billing", version: "1" }, paths: { "/invoices": { get: { summary: "List invoices", responses: { 200: { description: "The invoices" } } } } } }, null, 2)}\n`;
  const written = await writeArtifact(prism, file, spec);
  ok(await prism.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 2, text: "Name the payer field." }] }));
  const page = await tab(context, review, file, { ready: ".artifact-header" });
  const note = page.getByText("Name the payer field.");
  await note.waitFor({ timeout: 20000 });
  assert.equal(await page.locator("[data-block]").count(), 1, "the whole view is the one block 0");
  assert.equal(await note.evaluate((element) => Boolean(element.closest("[data-block]"))), false, "the note shows after the view, not inside it");
  await page.locator("[data-block='0']").hover();
  assert.equal(await page.getByRole("button", { name: "Note on this block" }).count(), 1);
});

test("clause 52: the mention picker lists the agent sessions the Agents page lists, also one that wrote no note", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { place, review } = await project(context);
  // A live claim of a session that wrote no note, as the Agents page lists it.
  const holder = "session-0123456789abcdef";
  const now = Date.now();
  const at = (minutes) => new Date(now + minutes * 60000).toISOString();
  const folder = path.join(place.store, "initiatives", "billing");
  const claims = path.join(folder, "claims");
  await mkdir(claims, { recursive: true });
  await writeFile(path.join(folder, "initiative.json"), `${JSON.stringify({ schemaVersion: 1, id: "billing", slices: { billing: { title: "Billing on time", outcome: "Invoices go out on time.", status: "not-started", parent: null, requirements: [], dependencies: [] } }, history: [] }, null, 2)}\n`);
  await writeFile(path.join(claims, "billing.json"), `${JSON.stringify({ schemaVersion: 1, slug: "billing", holder, label: "Claude on build-2", harness: "claude-code", client: "Claude Code", activity: "design", claimedAt: at(-5), renewedAt: at(-1), expiresAt: at(25), nonce: "0123456789abcdef01234567" }, null, 2)}\n`);
  const agents = await settled(async () => (await browserRequest(review, "/api/agents")).body?.agents ?? [], (entries) => entries.length > 0);
  assert.ok(agents.length > 0, "the Agents page lists the claim's session");
  const page = await tab(context, review, PLAN);
  await dragSelect(page, 5, "first day");
  const dialog = page.getByRole("dialog", { name: "New note on 1. Send invoices" });
  const box = dialog.getByRole("textbox");
  await box.click();
  await box.pressSequentially("Ask @");
  await dialog.getByRole("option", { name: /Agent session/ }).click();
  const session = dialog.getByRole("option", { name: /Claude Code|Claude on build-2/ });
  await session.first().waitFor({ timeout: 15000 });
  await session.first().click();
  assert.match(await box.inputValue(), new RegExp(`Ask @session:${holder}`));
});

test("clause 53: typing @ in a new note mentions a work item, which the note's text shows as a chip", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review } = await project(context);
  const page = await tab(context, review, PLAN);
  await dragSelect(page, 5, "first day");
  const dialog = page.getByRole("dialog", { name: "New note on 1. Send invoices" });
  const box = dialog.getByRole("textbox");
  await box.click();
  await box.pressSequentially("Ask @");
  await dialog.getByRole("option", { name: /Work item/ }).click();
  await page.keyboard.type("bill");
  await dialog.getByRole("option", { name: /Billing on time/ }).click();
  assert.match(await box.inputValue(), /Ask @item:billing/);
  await dialog.getByRole("button", { name: "Add note" }).click();
  const [stored] = await settled(() => notesOf(prism), (notes) => notes.length === 1);
  assert.deepEqual(stored.mentions, [{ kind: "item", id: "billing" }]);
  await page.locator(`prism-doc mark[data-notes~='${stored.id}']`).click();
  const open = page.getByRole("dialog").filter({ hasText: "Ask" });
  const chip = open.locator("prism-mention");
  await chip.first().waitFor();
  assert.match(await chip.first().innerText(), /Billing on time/);
  assert.doesNotMatch(await open.innerText(), /@item:billing/, "the token shows as its chip");
});

test("clause 60: an approval gate on a file with open notes says how many are open beside its answer controls and still lets the person approve", { skip: noBrowser, timeout: 180000 }, async (context) => {
  const { prism, review } = await project(context);
  const file = "docs/requirements/billing.md";
  const written = await writeArtifact(prism, file, requirementFile("Billing"));
  ok(await prism.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 30, text: "Which thing?" }, { op: "write", version: written.version, line: 9, text: "Missing how?" }] }));
  ok(await prism.call("update_artifact", { operations: [{ op: "ask_approval", path: file, context: "Billing." }] }));
  const browser = await launch(context);
  const tabContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await tabContext.addInitScript((token) => sessionStorage.setItem("prism-write-session", token), review.writeHeaders["X-Prism-Write"]);
  const page = await tabContext.newPage();
  await page.goto(`${review.baseUrl.replace(/\/$/, "")}/review?artifact=attention`);
  await settle(page);
  const card = page.locator("article.gate-approval").first();
  await card.waitFor({ timeout: 20000 });
  assert.match(await card.innerText(), /2 notes are still open on this file\. Approving leaves them open; they do not block it\./);
  assert.ok(await card.getByRole("link", { name: "Read them in the file" }).count());
  assert.equal(await card.getByRole("radio", { name: /Approve/ }).isDisabled(), false);
});
