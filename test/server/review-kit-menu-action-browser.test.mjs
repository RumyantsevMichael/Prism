import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { launch, openPage, ROOT, serveProject, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { repainted, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/project-settings.md §18, §19.
// Contract: docs/plans/workspace-management/slice.md clauses 61 and 62; each test names the clauses it checks at the start of its title.
// The kit gains a trailing action on a menu item, which the context selector's Configure button uses,
// and steps without a phase in a horizontal stepper, which the Add workspace window's two steps use.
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
    for (const name of ["prism-select", "prism-action"]) region.addEventListener(name, (event) => window.__events.push({ name, detail: event.detail ?? null }));
  }, html);
  await repainted(page);
}

const LONG = "A workspace whose name is far longer than the menu is wide, so that its text has to shorten before the button";
const action = (name) => `<prism-button slot="action" value="configure" variant="ghost" size="sm" shape="square" label="Configure ${name}"><prism-icon name="settings" size="sm"></prism-icon></prism-button>`;
const MENU = `<prism-button id="trigger">Workspaces</prism-button>
<prism-menu id="menu" for="trigger">
  <prism-menu-item type="radio" value="alpha" checked>Alpha${action("Alpha")}</prism-menu-item>
  <prism-menu-item type="radio" value="long">${LONG}${action("long")}</prism-menu-item>
  <prism-menu-item value="add">Add workspace…</prism-menu-item>
</prism-menu>`;
const events = (page) => page.evaluate(() => window.__events);
const menu = (page) => page.locator("#menu");

test("clause 61: the kit documents a menu item's trailing action with a specimen of its state, including long text", { skip }, async (context) => {
  const kit = await import(pathToFileURL(path.join(ROOT, "dist/server/review/public/kit/kit.js")).href);
  const item = kit.KIT_ELEMENTS.find((element) => element.tag === "prism-menu-item");
  assert.ok(item.catalog.options.some((option) => option.name === "slot=\"action\""), "the catalog documents the action slot");
  assert.ok(item.catalog.states.includes("action"), "the catalog lists the action state");
  const page = await catalog(context);
  assert.ok(await page.locator("prism-menu-item [slot=action]").count() >= 1, "the catalog shows a specimen with an action");
});

test("clause 61: a click on an item's action sends prism-action, not prism-select, and closes the menu", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, MENU);
  await page.locator("#trigger").click();
  await page.getByRole("button", { name: "Configure Alpha", exact: true }).click();
  assert.deepEqual(await settled(() => events(page), (value) => value.length > 0), [{ name: "prism-action", detail: { value: "alpha", action: "configure" } }]);
  assert.equal(await settled(() => menu(page).evaluate((element) => element.isOpen), false), false);
  await page.locator("#trigger").click();
  await page.getByRole("menuitem", { name: /^Add workspace/ }).click();
  assert.deepEqual((await events(page)).map((event) => event.name), ["prism-action", "prism-select"], "choosing an item still selects it");
});

test("clause 61: ArrowRight moves from an item to its action, ArrowLeft back, and Enter on the action sends prism-action", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, MENU);
  await page.locator("#trigger").focus();
  await page.keyboard.press("ArrowDown");
  const focusedAction = () => page.getByRole("button", { name: "Configure Alpha", exact: true }).evaluate((button) => button.matches(":focus-within") || button === document.activeElement);
  await page.keyboard.press("ArrowRight");
  assert.equal(await focusedAction(), true);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focusedAction(), false);
  assert.equal(await page.getByRole("menuitemradio", { name: /^Alpha/ }).evaluate((item) => item === document.activeElement), true, "focus returns to the item");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  assert.deepEqual(await settled(() => events(page), (value) => value.length > 0), [{ name: "prism-action", detail: { value: "alpha", action: "configure" } }]);
});

test("clause 61: a long item text shortens before its action, which stays inside the item", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, MENU);
  await page.locator("#trigger").click();
  const item = page.getByRole("menuitemradio", { name: /^A workspace whose name/ });
  const button = page.getByRole("button", { name: "Configure long", exact: true });
  await button.waitFor();
  const [outer, inner] = [await item.boundingBox(), await button.boundingBox()];
  assert.ok(inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width + 0.5, `the action stays inside its item: ${JSON.stringify({ outer, inner })}`);
  assert.ok(inner.width > 0 && inner.height > 0, "the action shows without hovering, so a touch screen can reach it");
});

test("clause 62: a horizontal stepper's steps without a phase draw done in the success color and current in the accent, and the catalog shows them", { skip, timeout: 60000 }, async (context) => {
  const kit = await import(pathToFileURL(path.join(ROOT, "dist/server/review/public/kit/kit.js")).href);
  assert.ok(kit.KIT_ELEMENTS.find((element) => element.tag === "prism-stepper").catalog.states.includes("process"), "the catalog lists the process state");
  const page = await catalog(context);
  await mount(page, `<prism-stepper label="Add a workspace"><prism-step state="done">Store address</prism-step><prism-step state="current">Configuration</prism-step></prism-stepper>
<span id="success" style="background: var(--prism-color-success)"></span><span id="accent" style="background: var(--prism-color-accent)"></span>`);
  const colors = await page.evaluate(() => {
    const bars = [...document.querySelectorAll("#fixture prism-step .prism-step-bar")].map((bar) => getComputedStyle(bar).backgroundColor);
    const token = (id) => getComputedStyle(document.getElementById(id)).backgroundColor;
    return { bars, success: token("success"), accent: token("accent") };
  });
  assert.deepEqual(colors.bars, [colors.success, colors.accent]);
  assert.equal(await page.getByRole("list", { name: "Add a workspace" }).getByRole("listitem").nth(1).getAttribute("aria-current"), "step");
});
