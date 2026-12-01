import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { escapes, launch, openPage, ROOT, serveProject, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { repainted } from "./fixtures/wait.mjs";

// Contract clauses 59 to 62 of the notes on documents design, with clauses 34, 40, and 42 that the elements carry: prism-note, prism-mention, and prism-mention-picker on the served catalog page.

async function catalog(context, viewport = { width: 1280, height: 800 }) {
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
    document.body.prepend(region);
    window.scrollTo(0, 0);
    window.__events = [];
    for (const type of ["toggle", "change"]) region.addEventListener(type, (event) => window.__events.push({ type, tag: event.target.tagName.toLowerCase(), detail: event.detail ?? null }));
  }, html);
  await repainted(page);
}

const LONG = "An addressed note whose text runs far past one line, with https://wiki.example.invalid/teams/payments/exports/service-level-agreement-for-signed-activity-report-exports-v2-final in it, so the one-line form must cut it.";

test("clauses 59 to 61: the kit registers prism-note, prism-mention, prism-mention-picker, and prism-mention-kind with catalog entries", { skip }, async () => {
  const kit = await import(pathToFileURL(path.join(ROOT, "dist/server/review/public/kit/kit.js")).href);
  const options = {
    "prism-note": ["type", "state", "collapsed", "changed", "slot=\"author\"", "slot=\"earlier\"", "slot=\"thread\"", "slot=\"actions\""],
    "prism-mention": ["kind", "state", "reason"],
    "prism-mention-picker": ["for", "open", "heading"],
    "prism-mention-kind": ["value", "label"]
  };
  for (const [tag, names] of Object.entries(options)) {
    const element = kit.KIT_ELEMENTS.find((item) => item.tag === tag);
    assert.ok(element, `KIT_ELEMENTS lists ${tag}`);
    for (const name of names) assert.ok(element.catalog.options.some((option) => option.name === name), `${tag} documents ${name}`);
  }
});

test("clause 59 and clause 34: a collapsed prism-note shows one line and opens its thread with a toggle", { skip }, async (context) => {
  const page = await catalog(context, { width: 390, height: 844 });
  await mount(page, `<prism-note type="comment" state="addressed" collapsed>
      <span slot="author">Dana Okafor-Lindqvist</span>${LONG}
      <ol slot="thread"><li>A reply that only the open thread shows.</li></ol>
    </prism-note>`);
  const note = page.locator("prism-note");
  const box = await note.boundingBox();
  assert.ok(box.height < 64, `a collapsed note is one line, was ${box.height}px`);
  assert.deepEqual(await escapes(page, "#fixture"), [], "the cut text stays inside the window at 390 px");
  assert.equal(await page.getByText("A reply that only the open thread shows.").isVisible(), false);
  await page.getByRole("button", { name: "Open the whole thread" }).click();
  await repainted(page);
  assert.equal(await note.evaluate((element) => element.hasAttribute("collapsed")), false);
  assert.equal(await page.getByText("A reply that only the open thread shows.").isVisible(), true);
  const events = await page.evaluate(() => window.__events);
  assert.deepEqual(events.filter((event) => event.tag === "prism-note"), [{ type: "toggle", tag: "prism-note", detail: { open: true } }]);
});

test("clause 59: an open prism-note shows its author, text, earlier text, thread, and actions, and a changed one marks it", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<prism-note type="question" state="open" changed>
      <span slot="author">Claude</span><p>Should links expire after one hour?</p>
      <blockquote slot="earlier">Requirement: links expire.</blockquote>
      <ol slot="thread"><li>Reply one.</li></ol>
      <div slot="actions"><prism-button size="sm">Reply</prism-button></div>
    </prism-note>`);
  for (const text of ["Claude", "Should links expire after one hour?", "Reply one.", "Reply"]) assert.equal(await page.locator("#fixture").getByText(text, { exact: true }).first().isVisible(), true, `${text} shows`);
  assert.match(await page.locator("prism-note").innerText(), /Text changed since/);
});

test("clause 60 and clause 42: prism-mention names its target and its delivery state in its accessible name", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<prism-mention kind="item">Export activity reports</prism-mention>
    <prism-mention kind="session" state="delivered">Claude · Authorize report access</prism-mention>
    <prism-mention kind="session" state="pending">Claude · Review</prism-mention>
    <prism-mention kind="session" state="not-reached" reason="The session ended.">Claude · Retries</prism-mention>`);
  const names = await page.locator("prism-mention").evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label") ?? element.textContent.trim()));
  assert.match(names[0], /Export activity reports/);
  assert.match(names[1], /reached/);
  assert.match(names[2], /waits for the session/);
  assert.match(names[3], /did not reach/);
  assert.match(await page.locator("prism-mention").nth(3).innerText(), /The session ended\./);
});

const PICKER = `<prism-button id="mention-button">Mention</prism-button>
  <prism-mention-picker for="mention-button" heading="Mention">
    <prism-mention-kind value="item" label="Work item">
      <prism-list-item value="billing">Billing</prism-list-item>
      <prism-list-item value="reports">Export activity reports</prism-list-item>
    </prism-mention-kind>
    <prism-mention-kind value="session" label="Agent session">
      <prism-list-item value="session-0123456789abcdef">Claude · Authorize report access</prism-list-item>
    </prism-mention-kind>
  </prism-mention-picker>`;

test("clauses 61 and 62 and clause 40: the mention picker lists kinds first, then only one kind's targets with a filter and a way back, and sends the chosen target", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, PICKER);
  await page.getByRole("button", { name: "Mention" }).click();
  await repainted(page);
  const dialog = page.getByRole("dialog", { name: "Mention" });
  const options = async () => (await dialog.getByRole("option").allInnerTexts()).map((text) => text.split("\n")[0].trim());
  const kinds = await options();
  assert.equal(kinds.length, 2);
  assert.match(kinds[0], /Work item/);
  assert.match(kinds[1], /Agent session/);
  assert.match((await dialog.getByRole("option").first().innerText()), /2/, "a kind shows its target count");
  await dialog.getByRole("option", { name: /Agent session/ }).click();
  await repainted(page);
  assert.deepEqual(await options(), ["Claude · Authorize report access"], "only the chosen kind's targets show");
  assert.equal(await dialog.getByRole("searchbox").isVisible(), true);
  await dialog.getByRole("button", { name: "Back to kinds" }).click();
  await repainted(page);
  assert.equal((await options()).length, 2);
  await dialog.getByRole("option", { name: /Work item/ }).click();
  await dialog.getByRole("searchbox").fill("expo");
  await repainted(page);
  assert.deepEqual(await options(), ["Export activity reports"]);
  await dialog.getByRole("option", { name: "Export activity reports" }).click();
  await repainted(page);
  const events = await page.evaluate(() => window.__events.filter((event) => event.tag === "prism-mention-picker"));
  assert.deepEqual(events, [{ type: "change", tag: "prism-mention-picker", detail: { kind: "item", id: "reports" } }]);
  assert.equal(await dialog.isVisible(), false, "choosing closes the picker");
});

test("clause 62: Escape closes the mention picker and returns focus to its button", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, PICKER);
  await page.getByRole("button", { name: "Mention" }).click();
  await repainted(page);
  assert.equal(await page.getByRole("dialog", { name: "Mention" }).isVisible(), true, "the button opens the picker");
  await page.keyboard.press("Escape");
  await repainted(page);
  assert.equal(await page.getByRole("dialog", { name: "Mention" }).isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "mention-button");
});
