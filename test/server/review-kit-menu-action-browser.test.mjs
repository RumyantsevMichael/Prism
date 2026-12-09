import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { launch, openPage, ROOT, serveProject, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { repainted, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/project-settings.md §20, §26.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 54 and 55; each test names the clauses it checks at the start of its title.
// The kit gains a trailing action on a menu item, which the context selector's settings gear uses,
// and a chip list, which the settings window's issue labels, commit scopes, and a component's uses edit.
// Both are exercised on the served catalog page, where the kit loads as it ships.

async function catalog(context) {
  await useAppDirectory(context);
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-kit-menu-action-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), "## Paths\n- Plans: docs/plans/\n");
  const { base } = await serveProject(context, root);
  const browser = await launch(context);
  const page = await openPage(browser, `${base}/kit/catalog`, { viewport: { width: 1280, height: 800 } });
  await page.waitForFunction(() => customElements.get("prism-menu-item") !== undefined, null, { timeout: 5000 });
  return page;
}

async function mount(page, html) {
  await page.evaluate((html) => {
    document.querySelector("#fixture")?.remove();
    const region = document.createElement("div");
    region.id = "fixture";
    region.style.setProperty("padding", "16px");
    region.style.setProperty("width", "320px");
    region.innerHTML = html;
    document.body.prepend(region);
    window.scrollTo(0, 0);
    window.__events = [];
    for (const name of ["prism-select", "prism-action", "change"]) region.addEventListener(name, (event) => window.__events.push({ name, detail: event.detail ?? null }));
  }, html);
  await repainted(page);
}

const LONG = "A workspace whose name is far longer than the menu is wide, so that its text has to shorten before the button";
const action = (name) => `<prism-button slot="action" value="settings" variant="ghost" size="sm" shape="square" label="Settings of ${name}"><prism-icon name="settings" size="sm"></prism-icon></prism-button>`;
const MENU = `<prism-button id="trigger">Workspaces</prism-button>
<prism-menu id="menu" for="trigger">
  <prism-menu-item type="radio" value="alpha" checked>Alpha${action("Alpha")}</prism-menu-item>
  <prism-menu-item type="radio" value="long">${LONG}${action("long")}</prism-menu-item>
  <prism-menu-item value="add">Add workspace…</prism-menu-item>
</prism-menu>`;
const events = (page) => page.evaluate(() => window.__events.filter((event) => event.name !== "change"));
const changes = (page) => page.evaluate(() => window.__events.filter((event) => event.name === "change").map((event) => event.detail?.values ?? null));
const menu = (page) => page.locator("#menu");

test("clause 55: the kit documents a menu item's trailing action with a specimen of its state, including long text", { skip }, async (context) => {
  const kit = await import(pathToFileURL(path.join(ROOT, "dist/server/review/public/kit/kit.js")).href);
  const item = kit.KIT_ELEMENTS.find((element) => element.tag === "prism-menu-item");
  assert.ok(item.catalog.options.some((option) => option.name === "slot=\"action\""), "the catalog documents the action slot");
  assert.ok(item.catalog.states.includes("action"), "the catalog lists the action state");
  const page = await catalog(context);
  assert.ok(await page.locator("prism-menu-item [slot=action]").count() >= 1, "the catalog shows a specimen with an action");
});

test("clause 55: a click on an item's action sends prism-action, not prism-select, and closes the menu", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, MENU);
  await page.locator("#trigger").click();
  await page.getByRole("button", { name: "Settings of Alpha", exact: true }).click();
  assert.deepEqual(await settled(() => events(page), (value) => value.length > 0), [{ name: "prism-action", detail: { value: "alpha", action: "settings" } }]);
  assert.equal(await settled(() => menu(page).evaluate((element) => element.isOpen), false), false);
  await page.locator("#trigger").click();
  await page.getByRole("menuitem", { name: /^Add workspace/ }).click();
  assert.deepEqual((await events(page)).map((event) => event.name), ["prism-action", "prism-select"], "choosing an item still selects it");
});

test("clause 55: ArrowRight moves from an item to its action, ArrowLeft back, and Enter on the action sends prism-action", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, MENU);
  await page.locator("#trigger").focus();
  await page.keyboard.press("ArrowDown");
  const focusedAction = () => page.getByRole("button", { name: "Settings of Alpha", exact: true }).evaluate((button) => button.matches(":focus-within") || button === document.activeElement);
  await page.keyboard.press("ArrowRight");
  assert.equal(await focusedAction(), true);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focusedAction(), false);
  assert.equal(await page.getByRole("menuitemradio", { name: /^Alpha/ }).evaluate((item) => item === document.activeElement), true, "focus returns to the item");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  assert.deepEqual(await settled(() => events(page), (value) => value.length > 0), [{ name: "prism-action", detail: { value: "alpha", action: "settings" } }]);
});

test("clause 55: a long item text shortens before its action, which stays inside the item", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, MENU);
  await page.locator("#trigger").click();
  const item = page.getByRole("menuitemradio", { name: /^A workspace whose name/ });
  const button = page.getByRole("button", { name: "Settings of long", exact: true });
  await button.waitFor();
  const [outer, inner] = [await item.boundingBox(), await button.boundingBox()];
  assert.ok(inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width + 0.5, `the action stays inside its item: ${JSON.stringify({ outer, inner })}`);
  assert.ok(inner.width > 0 && inner.height > 0, "the action shows without hovering, so a touch screen can reach it");
});

const CHIPS = `<prism-chip-list id="chips" label="Issue labels" placeholder="Add a label"></prism-chip-list>`;
const chips = (page) => page.locator("#chips");
const valuesOf = (page) => chips(page).evaluate((element) => element.values);

test("clause 54: the kit documents the chip list with its states, including long text", { skip }, async (context) => {
  const kit = await import(pathToFileURL(path.join(ROOT, "dist/server/review/public/kit/kit.js")).href);
  const element = kit.KIT_ELEMENTS.find((item) => item.tag === "prism-chip-list");
  assert.ok(element, "the kit lists prism-chip-list");
  for (const state of ["default", "empty", "disabled", "invalid"]) assert.ok(element.catalog.states.includes(state), `the catalog lists ${state}`);
  const page = await catalog(context);
  assert.ok(await page.locator("prism-chip-list").count() >= 4, "the catalog shows a specimen of each state");
});

test("clause 54: Enter adds a trimmed new value, a duplicate or empty text adds nothing, a chip's button and Backspace remove values, and each change is sent", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, CHIPS);
  await chips(page).evaluate((element) => { element.values = ["type:bug"]; });
  const field = page.getByRole("textbox", { name: "Issue labels" });
  assert.equal(await field.getAttribute("placeholder"), "Add a label");
  await field.fill("  area:exports  ");
  await field.press("Enter");
  assert.deepEqual(await valuesOf(page), ["type:bug", "area:exports"]);
  assert.equal(await field.inputValue(), "", "the field empties once its text is added");
  for (const typed of ["type:bug", "   "]) {
    await field.fill(typed);
    await field.press("Enter");
  }
  assert.deepEqual(await valuesOf(page), ["type:bug", "area:exports"], "a listed or empty value is not added");
  await page.getByRole("button", { name: "Remove type:bug", exact: true }).click();
  assert.deepEqual(await valuesOf(page), ["area:exports"]);
  await field.fill("");
  await field.press("Backspace");
  assert.deepEqual(await valuesOf(page), []);
  assert.deepEqual(await changes(page), [["type:bug", "area:exports"], ["area:exports"], []], "one change event per change, carrying the list");
});

test("clause 54: disabled turns every control off, and invalid with an error marks the list as a field is marked", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, `${CHIPS}<prism-field id="reference" label="Reference" error="Labels must differ."><input></prism-field>`);
  await chips(page).evaluate((element) => { element.values = ["type:bug"]; element.disabled = true; });
  await repainted(page);
  assert.equal(await page.getByRole("textbox", { name: "Issue labels" }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Remove type:bug", exact: true }).isDisabled(), true);
  await chips(page).evaluate((element) => { element.disabled = false; element.invalid = true; element.error = "Labels must differ."; });
  await repainted(page);
  const field = page.getByRole("textbox", { name: "Issue labels" });
  assert.equal(await field.getAttribute("aria-invalid"), "true");
  assert.match(await chips(page).innerText(), /Labels must differ\./);
  const describedBy = await field.getAttribute("aria-describedby");
  assert.ok(describedBy, "the error describes the field");
});

test("clause 54: a long value wraps inside the list, which stays inside its container", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, CHIPS);
  await chips(page).evaluate((element) => { element.values = ["a label whose text is far longer than the list is wide, so that it has to wrap", "short"]; });
  await repainted(page);
  assert.equal(await chips(page).locator("prism-chip").count(), 2, "each value shows as a chip");
  const [outer, inner] = [await page.locator("#fixture").boundingBox(), await chips(page).boundingBox()];
  assert.ok(inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width + 0.5, `the list stays inside: ${JSON.stringify({ outer, inner })}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});

const remove = (name) => `<prism-button slot="action" value="remove" variant="ghost" size="sm" shape="square" label="Remove ${name}"><prism-icon name="close" size="sm"></prism-icon></prism-button>`;
const TWO = `<prism-button id="trigger">Workspaces</prism-button>
<prism-menu id="menu" for="trigger">
  <prism-menu-item type="radio" value="alpha" checked>Alpha${action("Alpha")}${remove("Alpha")}</prism-menu-item>
  <prism-menu-item type="radio" value="long">${LONG}${action("long")}${remove("long")}</prism-menu-item>
</prism-menu>`;

test("an item holds two actions side by side inside it, each sending its own prism-action, and the side arrows move through them in order", { skip, timeout: 60000 }, async (context) => {
  const kit = await import(pathToFileURL(path.join(ROOT, "dist/server/review/public/kit/kit.js")).href);
  assert.ok(kit.KIT_ELEMENTS.find((element) => element.tag === "prism-menu-item").catalog.states.includes("actions"), "the catalog lists the actions state");
  const page = await catalog(context);
  await mount(page, TWO);
  await page.locator("#trigger").click();
  const item = page.getByRole("menuitemradio", { name: /^A workspace whose name/ });
  const gear = page.getByRole("button", { name: "Settings of long", exact: true });
  const cross = page.getByRole("button", { name: "Remove long", exact: true });
  await cross.waitFor();
  const [outer, first, second] = [await item.boundingBox(), await gear.boundingBox(), await cross.boundingBox()];
  assert.ok(first.x + first.width <= second.x + 0.5, `the actions sit side by side in their order: ${JSON.stringify({ first, second })}`);
  assert.ok(first.x >= outer.x && second.x + second.width <= outer.x + outer.width + 0.5, `both stay inside their item: ${JSON.stringify({ outer, first, second })}`);
  await page.getByRole("button", { name: "Remove Alpha", exact: true }).click();
  assert.deepEqual(await settled(() => events(page), (value) => value.length > 0), [{ name: "prism-action", detail: { value: "alpha", action: "remove" } }]);
  await page.locator("#trigger").focus();
  await page.keyboard.press("ArrowDown");
  const focused = () => page.evaluate(() => {
    const active = document.activeElement;
    return active?.getAttribute("label") ?? active?.getAttribute("value") ?? null;
  });
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "Settings of Alpha");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "Remove Alpha");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "Remove Alpha", "the last action keeps focus");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), "Settings of Alpha");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), "alpha", "focus returns to the item");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  assert.deepEqual((await settled(() => events(page), (value) => value.length > 1)).at(-1), { name: "prism-action", detail: { value: "alpha", action: "remove" } });
});
