import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { escapes, launch, openPage, ROOT, rootToken, serveProject, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { repainted } from "./fixtures/wait.mjs";

// Contract clauses 71 to 77 of the notes on documents design, with clauses 38 to 41, 47, 51, and 54 that the elements carry: the notes mode of prism-doc, prism-note-marker, prism-note-nav, the anchored prism-popover, prism-note, prism-mention, and prism-mention-picker on the served catalog page.

async function catalog(context, viewport = { width: 1440, height: 900 }) {
  await useAppDirectory(context);
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-kit-notes-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), "## Paths\n- Plans: docs/plans/\n");
  const { base } = await serveProject(context, root);
  const browser = await launch(context);
  const page = await openPage(browser, `${base}/kit/catalog`, { viewport });
  await page.waitForFunction(() => customElements.get("prism-button") !== undefined, null, { timeout: 5000 });
  return page;
}

async function mount(page, html) {
  await page.evaluate((html) => {
    document.querySelector("#fixture")?.remove();
    const region = document.createElement("div");
    region.id = "fixture";
    region.innerHTML = html;
    // The catalog's policy refuses inline style attributes, so each one is applied through the CSSOM, which the policy allows.
    for (const element of region.querySelectorAll("[style]")) element.style.cssText = element.getAttribute("style");
    document.body.prepend(region);
    window.scrollTo(0, 0);
    window.__events = [];
    for (const type of ["toggle", "change"]) region.addEventListener(type, (event) => window.__events.push({ type, tag: event.target.tagName.toLowerCase(), detail: event.detail ?? null }));
  }, html);
  await repainted(page);
}
// The catalog renders a live specimen of every kit element, so every locator is scoped to the mounted fixture.
const fixture = (page) => page.locator("#fixture");
const events = (page, tag) => page.evaluate((tag) => window.__events.filter((event) => event.tag === tag), tag);
const box = (locator) => locator.boundingBox();
const px = (value) => Number.parseFloat(value);

const LONG = "An addressed note whose text runs far past one line, with https://wiki.example.invalid/teams/payments/exports/service-level-agreement-for-signed-activity-report-exports-v2-final in it, so the one-line form must cut it.";

test("clauses 71 to 77: the kit registers the notes elements and documents their options in the catalog", { skip }, async () => {
  const kit = await import(pathToFileURL(path.join(ROOT, "dist/server/review/public/kit/kit.js")).href);
  const options = {
    "prism-doc": ["notes"],
    "prism-note-marker": ["count", "state", "current", "label"],
    "prism-note-nav": ["index", "total"],
    "prism-popover": ["anchorTo(anchor, column)"],
    "prism-note": ["type", "state", "collapsed", "changed", "slot=\"author\"", "slot=\"on\"", "slot=\"earlier\"", "slot=\"thread\"", "slot=\"composer\"", "slot=\"actions\""],
    "prism-mention": ["kind", "state", "reason"],
    "prism-mention-picker": ["for"],
    "prism-mention-kind": ["value", "label", "hint"]
  };
  for (const [tag, names] of Object.entries(options)) {
    const element = kit.KIT_ELEMENTS.find((item) => item.tag === tag);
    assert.ok(element, `KIT_ELEMENTS lists ${tag}`);
    for (const name of names) assert.ok(element.catalog.options.some((option) => option.name === name), `${tag} documents ${name}`);
  }
});

const DOC = `<prism-doc notes style="display:block; width: 640px">
  <h2 data-block="0">1. Signed export</h2>
  <p data-block="1">Requirement: the system shall produce a report <mark data-notes="n-1">signed with the <mark data-notes="n-1 n-2">service key</mark></mark> within one minute.</p>
  <p data-block="2" data-notes="n-3">Rationale: a signature lets a reader check the report.</p>
  <p data-block="3" data-notes="n-4" data-tone="changed">Requirement: downloads need a fresh sign-in.</p>
</prism-doc>`;

test("clauses 33, 34, and 71: prism-doc notes keeps the fold gutter, fills highlights from kit tokens, deepens nested marks, and underlines nothing", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, DOC);
  const gutter = await page.evaluate(() => {
    const doc = document.querySelector("#fixture prism-doc[notes]");
    return doc.querySelector("p").getBoundingClientRect().left - doc.getBoundingClientRect().left;
  });
  const expected = px(await rootToken(page, "--prism-control-height-sm")) + px(await rootToken(page, "--prism-space-1"));
  assert.ok(Math.abs(gutter - expected) <= 0.5, `the notes mode keeps a gutter of ${expected}px without fold toggles, was ${gutter}px`);
  const fills = await page.evaluate(() => {
    const read = (element) => { const style = getComputedStyle(element); return { fill: style.backgroundColor, line: style.textDecorationLine }; };
    const outer = document.querySelector("#fixture mark[data-notes='n-1']");
    const inner = document.querySelector("#fixture mark[data-notes='n-1 n-2']");
    const block = document.querySelector("#fixture [data-block='2']");
    const changed = document.querySelector("#fixture [data-block='3']");
    return { outer: read(outer), inner: read(inner), block: read(block), changed: read(changed) };
  });
  for (const [name, value] of Object.entries(fills)) {
    assert.notEqual(value.fill, "rgba(0, 0, 0, 0)", `${name} is filled`);
    assert.equal(value.line, "none", `${name} has no underline`);
  }
  assert.notEqual(fills.inner.fill, fills.outer.fill, "words two notes share take a deeper fill");
  assert.notEqual(fills.changed.fill, fills.block.fill, "a block whose note's words are gone takes the warning fill");
});

test("clause 72: prism-note-marker is an exact circle for one digit, a pill from two, round except its lower start corner, and muted when addressed", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<prism-note-marker count="1" state="open" label="1 open note"></prism-note-marker>
    <prism-note-marker count="12" state="open" label="12 open notes"></prism-note-marker>
    <prism-note-marker count="2" state="addressed" label="2 addressed notes"></prism-note-marker>`);
  const height = px(await rootToken(page, "--prism-control-height-sm"));
  const one = fixture(page).getByRole("button", { name: "1 open note", exact: true });
  const oneBox = await box(one);
  assert.ok(Math.abs(oneBox.width - height) <= 0.5 && Math.abs(oneBox.height - height) <= 0.5, `one digit is ${height}px square, was ${oneBox.width}x${oneBox.height}`);
  const corners = await one.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(Number.parseFloat);
  });
  for (const corner of corners.slice(0, 3)) assert.ok(corner >= height / 2 - 0.5, `three corners are fully round, were ${corners}`);
  assert.ok(corners[3] < height / 2 - 1, `the lower start corner is not, was ${corners[3]}`);
  const twelve = await box(fixture(page).getByRole("button", { name: "12 open notes" }));
  assert.ok(twelve.width > twelve.height + 1, "two digits make a pill");
  const fill = (name) => fixture(page).getByRole("button", { name, exact: true }).evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.notEqual(await fill("2 addressed notes"), await fill("1 open note"), "an addressed marker is muted");
});

test("clauses 41 and 73: prism-note-nav shows the open-note count in one weight, steps with equal insets, and is disabled with no open notes", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<prism-note-nav total="4"></prism-note-nav>`);
  const nav = page.locator("#fixture prism-note-nav");
  assert.match(await nav.innerText(), /^\s*4 open notes\s*$/m);
  await nav.evaluate((element) => element.setAttribute("index", "2"));
  await repainted(page);
  assert.match(await nav.innerText(), /2 of 4 open notes/);
  const weights = await nav.evaluate((element) => {
    const walker = document.createTreeWalker(element.shadowRoot ?? element, NodeFilter.SHOW_TEXT);
    const found = new Set();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim()) found.add(getComputedStyle(node.parentElement).fontWeight);
    return [...found];
  });
  assert.deepEqual(weights, ["400"], "the count has one plain weight");
  const outer = await box(nav);
  const previous = await box(fixture(page).getByRole("button", { name: "Previous open note" }));
  const next = await box(fixture(page).getByRole("button", { name: "Next open note" }));
  const insets = [previous.y - outer.y, outer.y + outer.height - previous.y - previous.height, previous.x - outer.x, outer.x + outer.width - next.x - next.width];
  for (const inset of insets) assert.ok(Math.abs(inset - insets[0]) <= 0.5, `the buttons sit an equal inset from every edge, were ${insets}`);
  await fixture(page).getByRole("button", { name: "Next open note" }).click();
  await fixture(page).getByRole("button", { name: "Previous open note" }).click();
  assert.deepEqual((await events(page, "prism-note-nav")).map((event) => event.detail), [{ step: 1 }, { step: -1 }]);
  await nav.evaluate((element) => { element.setAttribute("total", "0"); element.removeAttribute("index"); });
  await repainted(page);
  assert.match(await nav.innerText(), /No open notes/);
  assert.equal(await fixture(page).getByRole("button", { name: "Next open note" }).isDisabled(), true);
});

const THREAD = Array.from({ length: 40 }, (_, index) => `<p>Reply ${index + 1} in a long thread.</p>`).join("");
async function anchored(page, { columnWidth, thread = "" }) {
  await mount(page, `<div id="column" style="width:${columnWidth}px; margin-left: 40px">${"<p>Filler text.</p>".repeat(8)}<p id="target">Requirement: the report is <span id="words">signed with the service key</span> within one minute.</p>${"<p>Filler text.</p>".repeat(40)}</div>
    <prism-popover heading="Note on 1. Signed export"><p>One note.</p>${thread}</prism-popover>`);
  const before = await page.evaluate(() => [document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight]);
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("words"));
    document.querySelector("#fixture prism-popover").anchorTo(range, document.getElementById("column"));
  });
  await repainted(page);
  const after = await page.evaluate(() => [document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight]);
  assert.deepEqual(after, before, "opening the popover never changes the page's scroll size");
  const dialog = fixture(page).getByRole("dialog", { name: "Note on 1. Signed export" });
  return { dialog, popover: await box(dialog), words: await box(fixture(page).locator("#words")), column: await box(fixture(page).locator("#column")) };
}

test("clauses 38, 39, and 74: an anchored popover sits in the margin beside its words when the margin is wide enough, and covers no text", { skip }, async (context) => {
  const page = await catalog(context);
  const { popover, words, column } = await anchored(page, { columnWidth: 640 });
  assert.ok(popover.x >= column.x + column.width, "it starts past the text column");
  assert.ok(popover.y < words.y + words.height && popover.y + popover.height > words.y, "it sits beside its words");
  assert.ok(popover.x + popover.width <= 1440, "it stays inside the window");
  await page.evaluate(() => window.scrollBy(0, 120));
  await repainted(page);
  const moved = await box(fixture(page).getByRole("dialog", { name: "Note on 1. Signed export" }));
  const wordsAfter = await box(fixture(page).locator("#words"));
  assert.ok(Math.abs((moved.y - wordsAfter.y) - (popover.y - words.y)) <= 1, "it keeps its place beside its words while the page scrolls");
});

test("clause 39: with a margin narrower than the list width the popover falls back to below its words", { skip }, async (context) => {
  const page = await catalog(context, { width: 1024, height: 800 });
  const { popover, words } = await anchored(page, { columnWidth: 760 });
  assert.ok(popover.y >= words.y + words.height - 0.5, "it sits below its words");
  assert.ok(popover.x >= 0 && popover.x + popover.width <= 1024);
});

test("clauses 40 and 74: a popover is capped at the dialog height and the window, and its long content scrolls inside it", { skip }, async (context) => {
  const page = await catalog(context, { width: 1440, height: 900 });
  const { popover, dialog } = await anchored(page, { columnWidth: 640, thread: THREAD });
  const cap = Math.min(px(await rootToken(page, "--prism-dialog-height")), 900);
  assert.ok(popover.height <= cap + 0.5, `at most ${cap}px tall, was ${popover.height}`);
  assert.ok(popover.y >= 0 && popover.y + popover.height <= 900, "inside the window");
  const scrolls = await dialog.evaluate((element) => [...element.querySelectorAll("*"), element].some((node) => node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) || (element.shadowRoot && [...element.shadowRoot.querySelectorAll("*")].some((node) => node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY))));
  assert.equal(scrolls, true, "the thread scrolls inside the popover");
});

test("clauses 47 and 75: a collapsed prism-note shows one line and opens its thread with a toggle", { skip }, async (context) => {
  const page = await catalog(context, { width: 390, height: 844 });
  await mount(page, `<prism-note type="comment" state="addressed" collapsed>
      <span slot="author"><prism-avatar name="Dana Okafor-Lindqvist"></prism-avatar><strong>Dana Okafor-Lindqvist</strong></span>${LONG}
      <ol slot="thread"><li>A reply that only the open thread shows.</li></ol>
    </prism-note>`);
  const note = fixture(page).locator("prism-note");
  const height = (await box(note)).height;
  assert.ok(height < 64, `a collapsed note is one line, was ${height}px`);
  assert.deepEqual(await escapes(page, "#fixture"), [], "the cut text stays inside the window at 390 px");
  assert.equal(await fixture(page).getByText("A reply that only the open thread shows.").isVisible(), false);
  await fixture(page).getByRole("button", { name: "Open the whole thread" }).click();
  await repainted(page);
  assert.equal(await note.evaluate((element) => element.hasAttribute("collapsed")), false);
  assert.equal(await fixture(page).getByText("A reply that only the open thread shows.").isVisible(), true);
  assert.deepEqual(await events(page, "prism-note"), [{ type: "toggle", tag: "prism-note", detail: { open: true } }]);
});

test("clause 75: an open prism-note aligns its content with the author's name past the avatar, and a changed one says so", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<prism-note type="question" state="open" changed style="display:block; width: 400px">
      <span slot="author"><prism-avatar name="Claude"></prism-avatar><strong>Claude</strong><span>Authorize report access</span></span>
      <p id="note-text">Should links expire after one hour?</p>
      <p slot="on">Written on “links expire”</p>
      <blockquote slot="earlier">Requirement: links expire.</blockquote>
      <ol slot="thread"><li>Reply one.</li></ol>
      <div slot="actions"><prism-button size="sm">Reply</prism-button></div>
    </prism-note>`);
  for (const text of ["Claude", "Should links expire after one hour?", "Reply one.", "Reply"]) assert.equal(await page.locator("#fixture").getByText(text, { exact: true }).first().isVisible(), true, `${text} shows`);
  assert.match(await fixture(page).locator("prism-note").innerText(), /Text changed since/);
  const name = await box(page.locator("#fixture strong"));
  const text = await box(fixture(page).locator("#note-text"));
  assert.ok(Math.abs(text.x - name.x) <= 1, `the text starts under the name, ${text.x} against ${name.x}`);
});

test("clauses 54 and 76: prism-mention is one chip that names its target and its delivery state", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<p style="width: 600px">Please check <prism-mention kind="item" state="reached">Export activity reports</prism-mention>,
    <prism-mention kind="item" state="kept">Audit follow-up</prism-mention>,
    <prism-mention kind="session" state="delivered">Claude · Authorize report access</prism-mention>,
    <prism-mention kind="session" state="pending">Claude · Review</prism-mention>, and
    <prism-mention kind="session" state="not-reached" reason="The session ended.">Claude · Retries</prism-mention>.</p>`);
  const names = await fixture(page).locator("prism-mention").evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label") ?? element.textContent.trim()));
  assert.match(names[0], /Export activity reports.*reached its running session/);
  assert.match(names[1], /kept for agents that start on it/);
  assert.match(names[2], /reached/);
  assert.match(names[3], /waits for the session/);
  assert.match(names[4], /did not reach/);
  const glyphs = await fixture(page).locator("prism-mention").evaluateAll((elements) => elements.map((element) => (element.shadowRoot ?? element).querySelectorAll("prism-icon").length));
  for (const count of glyphs) assert.ok(count >= 2, "a chip draws the kind's glyph and its delivery glyph");
  const first = await box(fixture(page).locator("prism-mention").first());
  assert.ok(first.height < 28, "a chip sits within the line of text");
});

const PICKER = `<div id="composer" style="width: 400px">
    <prism-field id="note-text" type="textarea" label="Your note"></prism-field>
    <prism-mention-picker for="note-text">
      <prism-mention-kind value="item" label="Work item" hint="Reaches the sessions working on it now">
        <prism-list-item value="billing">Billing</prism-list-item>
        <prism-list-item value="reports">Export activity reports</prism-list-item>
      </prism-mention-kind>
      <prism-mention-kind value="session" label="Agent session" hint="Continues that session's work">
        <prism-list-item value="session-0123456789abcdef">Claude · Authorize report access</prism-list-item>
        <prism-list-item value="session-fedcba9876543210">Codex · Retry timed-out requests</prism-list-item>
      </prism-mention-kind>
    </prism-mention-picker>
  </div>`;
const options = async (page) => (await fixture(page).locator("#composer").getByRole("option").allInnerTexts()).map((text) => text.split("\n")[0].trim());

test("clauses 51 and 77: typing @ opens the picker inside the composer under the text box, kinds first, then the names that match what follows the @", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, PICKER);
  const field = fixture(page).locator("#composer").getByRole("textbox", { name: "Your note" });
  await field.click();
  await field.pressSequentially("Look @");
  await repainted(page);
  const kinds = await options(page);
  assert.equal(kinds.length, 2);
  assert.match(kinds[0], /Work item/);
  assert.match(kinds[1], /Agent session/);
  assert.match(await fixture(page).locator("#composer").getByRole("option").first().innerText(), /2/, "a kind shows its target count");
  const picker = await box(fixture(page).locator("prism-mention-picker"));
  const fieldBox = await box(fixture(page).locator("#note-text"));
  const composer = await box(fixture(page).locator("#composer"));
  assert.ok(picker.y >= fieldBox.y + fieldBox.height - 0.5, "the picker sits under the text box");
  assert.ok(picker.x >= composer.x - 0.5 && picker.x + picker.width <= composer.x + composer.width + 0.5, "inside the composer");
  assert.equal(await fixture(page).locator("prism-mention-picker").evaluate((element) => getComputedStyle(element).position), "static", "not another floating layer");
  assert.equal(await fixture(page).getByRole("button", { name: "Mention" }).count(), 0, "there is no Mention button");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await repainted(page);
  assert.equal((await options(page)).length, 2, "only the chosen kind's targets show");
  await page.keyboard.type("codex");
  await repainted(page);
  assert.deepEqual(await options(page), ["Codex · Retry timed-out requests"]);
  assert.match(await fixture(page).locator("#composer").innerText(), /Agent session matching “codex”/);
  await page.keyboard.press("Enter");
  await repainted(page);
  assert.deepEqual((await events(page, "prism-mention-picker")).map((event) => event.detail), [{ kind: "session", id: "session-fedcba9876543210", query: "codex" }]);
  assert.equal(await fixture(page).locator("#composer").getByRole("option").count(), 0, "choosing closes the picker");
});

test("clause 77: Escape closes the picker and keeps the focus in the text box", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, PICKER);
  const field = fixture(page).locator("#composer").getByRole("textbox", { name: "Your note" });
  await field.click();
  await field.pressSequentially("@");
  await repainted(page);
  assert.equal(await fixture(page).locator("#composer").getByRole("option").count(), 2);
  await page.keyboard.press("Escape");
  await repainted(page);
  assert.equal(await fixture(page).locator("#composer").getByRole("option").count(), 0);
  assert.equal(await field.evaluate((element) => element === document.activeElement || element.getRootNode().activeElement === element), true);
});
