import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { contrastFailures, launch, openPage, rootToken, serveProject, shownTooltip, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { repainted, settled } from "./fixtures/wait.mjs";

// The kit pieces that settings advice uses: a status button's tone, caption, and badge on its icon, the advised marker of a menu or
// tree item, and a toast with one action. Contract: the harness-setup scope of plugin-through-server, clauses 17 to 19.
// They are exercised through their public attributes and methods on the served catalog page, where the kit loads as it ships.

async function catalog(context, { colorScheme = "light", viewport = { width: 1280, height: 800 } } = {}) {
  await useAppDirectory(context);
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-kit-advice-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), "## Paths\n- Plans: docs/plans/\n");
  const { base } = await serveProject(context, root);
  const browser = await launch(context);
  const page = await openPage(browser, `${base}/kit/catalog`, { colorScheme, viewport });
  await page.waitForFunction(() => ["prism-button", "prism-toast", "prism-tree-item", "prism-menu-item"].every((tag) => customElements.get(tag) !== undefined), null, { timeout: 5000 });
  return page;
}

async function mount(page, html) {
  await page.evaluate((html) => {
    document.querySelector("#fixture")?.remove();
    const region = document.createElement("div");
    region.id = "fixture";
    region.style.setProperty("padding", "16px");
    region.innerHTML = html;
    document.body.prepend(region);
    window.scrollTo(0, 0);
  }, html);
  await repainted(page);
}

const GEAR = (attributes = "") => `<footer style="display:flex"><prism-button id="gear" variant="status" shape="square" label="Settings" tip="Settings (Ctrl ,)"${attributes}><prism-icon name="settings" size="sm"></prism-icon></prism-button></footer>`;

// The resolved color of a token, as the browser computes `color` from it.
const tokenColor = (page, token) => page.evaluate((token) => {
  const probe = document.createElement("span");
  probe.style.color = `var(${token})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}, token);

// The color of the gear's words and of its fill, which the status variant paints on its native button or on that button's ::before.
const gearColors = (page) => page.evaluate(() => {
  const control = document.getElementById("gear").shadowRoot.querySelector("button");
  const painted = [getComputedStyle(control, "::before").backgroundColor, getComputedStyle(control).backgroundColor].find((color) => !/^rgba\(0, 0, 0, 0\)$|^transparent$/.test(color));
  return { color: getComputedStyle(control).color, fill: painted ?? "transparent" };
});

test("§17 a status button's caption shows only while set, names the button, and widens a square button", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, GEAR());
  const gear = page.locator("#gear");
  assert.equal(await page.locator("#fixture").getByRole("button", { name: "Settings", exact: true }).count(), 1, "without a caption the label names it");
  const plain = await gear.boundingBox();
  assert.ok(Math.abs(plain.width - plain.height) <= 1, "without a caption a square button stays square");
  await gear.evaluate((element) => { element.setAttribute("caption", "Update Prism plugins"); element.setAttribute("caption-short", "Update plugins"); });
  await repainted(page);
  assert.equal(await page.locator("#fixture").getByRole("button", { name: "Settings: Update Prism plugins", exact: true }).count(), 1, "the label and the caption name the button");
  assert.equal(await page.locator("#fixture").getByRole("button", { name: "Settings", exact: true }).count(), 0);
  assert.ok(await gear.getByText("Update Prism plugins", { exact: true }).isVisible(), "the caption shows after the icon");
  assert.equal(await gear.getByText("Update plugins", { exact: true }).isVisible().catch(() => false), false, "the short form waits for a narrow window");
  const captioned = await gear.boundingBox();
  assert.ok(captioned.width > captioned.height * 3, `a captioned square button is as wide as its content: ${captioned.width}`);
  const icon = await gear.locator("prism-icon").boundingBox();
  const words = await gear.getByText("Update Prism plugins", { exact: true }).boundingBox();
  assert.ok(words.x >= icon.x + icon.width, "the caption follows the button's own content");
  await gear.evaluate((element) => { element.removeAttribute("caption"); element.removeAttribute("caption-short"); });
  await repainted(page);
  assert.equal(await page.locator("#fixture").getByRole("button", { name: "Settings", exact: true }).count(), 1, "removing the caption brings the icon-only button back");
  const again = await gear.boundingBox();
  assert.ok(Math.abs(again.width - again.height) <= 1);
  assert.deepEqual(page.errors, []);
});

test("§17 in a narrow window a status button shows its short caption and keeps the whole caption as its name", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context, { viewport: { width: 390, height: 800 } });
  await mount(page, GEAR(' caption="Update Prism plugins" caption-short="Update plugins"'));
  const gear = page.locator("#gear");
  assert.ok(await gear.getByText("Update plugins", { exact: true }).isVisible());
  assert.equal(await gear.getByText("Update Prism plugins", { exact: true }).isVisible().catch(() => false), false);
  assert.equal(await page.locator("#fixture").getByRole("button", { name: "Settings: Update Prism plugins", exact: true }).count(), 1);
  await mount(page, GEAR(' caption="Align Prism plugins"'));
  assert.ok(await page.locator("#gear").getByText("Align Prism plugins", { exact: true }).isVisible(), "without a short form the caption shows in a narrow window too");
});

for (const colorScheme of ["light", "dark"]) {
  test(`§17 a status button's tone colors its words and its fill, at the kit's contrast, in the ${colorScheme} theme`, { skip, timeout: 60000 }, async (context) => {
    const page = await catalog(context, { colorScheme });
    await mount(page, GEAR(' caption="Update Prism plugins"'));
    const neutral = await gearColors(page);
    for (const [tone, text, soft] of [["accent", "--prism-color-accent-text", "--prism-color-accent-soft"], ["warning", "--prism-color-warning", "--prism-color-warning-soft"]]) {
      await mount(page, GEAR(` caption="Update Prism plugins" tone="${tone}"`));
      const colors = await gearColors(page);
      assert.equal(colors.color, await tokenColor(page, text), `${tone} draws the words in its text color`);
      assert.equal(colors.fill, await tokenColor(page, soft), `${tone} draws the fill in its soft color`);
      assert.notEqual(colors.color, neutral.color);
      assert.deepEqual(await contrastFailures(page, "#fixture"), [], `${tone} keeps the kit's contrast`);
      await page.locator("#gear").hover();
      await repainted(page);
      assert.equal((await gearColors(page)).fill, await tokenColor(page, soft), `${tone} keeps its fill on hover`);
      await page.mouse.move(0, 0);
    }
    await mount(page, GEAR(' caption="Update Prism plugins" tone="neutral"'));
    assert.deepEqual(await gearColors(page), neutral, "neutral is the default tone");
  });
}

test("§17 with a caption a badge sits on the corner of the leading icon, and without one on the button's corner", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<footer style="display:flex"><prism-button id="gear" variant="status" caption="2 suggested changes" tone="accent"><prism-icon name="settings" size="sm"></prism-icon><prism-badge slot="badge" solid size="sm">2</prism-badge></prism-button></footer>`);
  const gear = page.locator("#gear");
  assert.equal(await page.locator("#fixture").getByRole("button", { name: "2 suggested changes", exact: true }).count(), 1, "without a label the caption alone names the button");
  const [button, icon, badge] = [await gear.boundingBox(), await gear.locator("prism-icon").boundingBox(), await gear.locator("prism-badge").boundingBox()];
  const centre = badge.x + badge.width / 2;
  assert.ok(centre >= icon.x && centre <= icon.x + icon.width + badge.width, `the badge's centre ${centre} sits by the icon at ${icon.x}..${icon.x + icon.width}`);
  assert.ok(badge.y <= icon.y, "the badge sits on the icon's top corner");
  assert.ok(button.x + button.width - (badge.x + badge.width) > badge.width, "the badge is not on the button's end corner");
  await gear.evaluate((element) => element.removeAttribute("caption"));
  await gear.evaluate((element) => element.setAttribute("label", "Settings"));
  await repainted(page);
  const [plainButton, plainBadge] = [await gear.boundingBox(), await gear.locator("prism-badge").boundingBox()];
  assert.ok(Math.abs(plainButton.x + plainButton.width - (plainBadge.x + plainBadge.width)) <= 1, "without a caption the badge keeps the button's end corner");
});

test("§18 the advised marker is an accent dot at the end of a tree item or a menu item, named and tipped by its author", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  const marker = (slot) => `<span slot="${slot}" class="prism-advised" role="img" aria-label="Suggested change" tip="Suggested change"></span>`;
  await mount(page, `<prism-tree label="Sections"><prism-tree-item value="harnesses" label="Harnesses">${marker("end")}</prism-tree-item></prism-tree>
    <prism-menu label="Sections menu" open><prism-menu-item id="advised-menu-item">Harnesses${marker("hint")}</prism-menu-item></prism-menu>`);
  const dots = page.locator("#fixture").getByRole("img", { name: "Suggested change" });
  assert.equal(await dots.count(), 2);
  const size = parseFloat(await rootToken(page, "--prism-dot-size"));
  const accent = await tokenColor(page, "--prism-color-accent");
  for (let index = 0; index < 2; index += 1) {
    const box = await dots.nth(index).boundingBox();
    assert.ok(Math.abs(box.width - size) <= 0.5 && Math.abs(box.height - size) <= 0.5, `the dot is ${size} pixels: ${box.width} by ${box.height}`);
    assert.equal(await dots.nth(index).evaluate((dot) => getComputedStyle(dot).backgroundColor), accent);
    assert.equal(await dots.nth(index).evaluate((dot) => getComputedStyle(dot).borderTopLeftRadius !== "0px"), true, "the dot is round");
  }
  const item = await page.locator("#fixture prism-tree-item").boundingBox();
  const dot = await dots.first().boundingBox();
  assert.ok(dot.x > item.x + item.width / 2, "the marker sits at the item's end");
  await dots.first().hover();
  assert.equal(await settled(() => shownTooltip(page), "Suggested change"), "Suggested change");
  const catalogs = await page.evaluate(() => ["prism-tree-item", "prism-menu-item"].map((tag) => JSON.stringify(customElements.get(tag).catalog)));
  for (const entry of catalogs) assert.ok(entry.includes("prism-advised"), "the item's catalog names the marker");
});

test("§19 a toast with an action takes the pointer, runs the action, and hides; one without an action lets the pointer pass", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  await page.evaluate(() => {
    window.ran = 0;
    document.querySelector("prism-toast").show("Prism updated to release 0.33.0", { tone: "info", action: { text: "Update plugins", run: () => { window.ran += 1; } } });
  });
  const toast = page.locator("prism-toast[shown]");
  await toast.waitFor();
  const action = toast.getByRole("button", { name: "Update plugins", exact: true });
  assert.equal(await action.count(), 1, "the toast holds one button with the action's text");
  assert.notEqual(await toast.evaluate((element) => getComputedStyle(element).pointerEvents), "none", "a toast with an action takes the pointer");
  const [message, button] = [await toast.getByText("Prism updated to release 0.33.0").boundingBox(), await action.boundingBox()];
  assert.ok(button.y >= message.y || button.x >= message.x + message.width, "the action follows the message");
  await action.focus();
  assert.equal(await page.evaluate(() => {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element?.closest?.("prism-toast") !== null || element?.getRootNode()?.host?.closest?.("prism-toast") !== null;
  }), true, "the action takes focus");
  await action.click();
  assert.equal(await page.evaluate(() => window.ran), 1, "activating the action runs it once");
  assert.equal(await page.locator("prism-toast[shown]").count(), 0, "the action hides the toast");
  await page.evaluate(() => {
    const element = document.querySelector("prism-toast");
    element.show("First", { action: { text: "Open", run: () => {} } });
    element.show("A plain message", { tone: "success" });
  });
  const plain = page.locator("prism-toast[shown]");
  await plain.waitFor();
  assert.equal(await plain.getByRole("button").count(), 0, "a later show without an action drops the earlier action");
  assert.equal(await plain.evaluate((element) => getComputedStyle(element).pointerEvents), "none", "a message without an action lets the pointer pass");
  const options = await page.evaluate(() => JSON.stringify(customElements.get("prism-toast").catalog.options));
  assert.ok(options.includes("action"), "the toast's catalog names the action");
  assert.deepEqual(page.errors, []);
});

test("§17 the status button's catalog names its tone, caption, and short caption", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  const names = await page.evaluate(() => customElements.get("prism-button").catalog.options.map((option) => option.name));
  for (const name of ["tone", "caption", "caption-short"]) assert.ok(names.includes(name), `${name} is in the catalog`);
});
