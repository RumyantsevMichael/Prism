import assert from "node:assert/strict";
import test from "node:test";
import { CLOUD_ENV, askedGate } from "./fixtures/answer-continues.mjs";
import { writeComputer } from "./fixtures/answer-targets.mjs";
import { launch, openPage, skip as noBrowser, waitForView } from "./fixtures/kit-browser.mjs";
import { repainted, settled } from "./fixtures/wait.mjs";
import { startActionReview } from "./fixtures/review-actions.mjs";

// The card's Goes to picker keeps the person's place: focus comes back to the picker's button after a pick.

const skip = process.platform === "win32" ? "the stub hosts are POSIX scripts" : noBrowser;
const SHEET = ".attention-sheet:not([hidden])";

// This machine's writable review page on Attention, opened through its own review server so it holds a write session.
async function writablePage(t, review, { colorScheme = "light" } = {}) {
  const tab = await startActionReview(t, review.review.projectRoot);
  await tab.review.open(["attention"]);
  const page = await openPage(await launch(t), tab.opened.at(-1), { colorScheme, viewport: { width: 1440, height: 900 } });
  await waitForView(page);
  await page.locator(`${SHEET} .gate-deliver`).first().waitFor();
  await repainted(page);
  return page;
}

async function cloudGate(t) {
  const asked = await askedGate(t, { env: CLOUD_ENV });
  const studio = await writeComputer(asked.s.root, { host: "studio", minutesAgo: 2 });
  await writeComputer(asked.s.root, { host: "mini", minutesAgo: 45 });
  return { ...asked, studio };
}

// The kit element that holds focus, through shadow roots, named by its tag and its text.
const focused = (page) => page.evaluate(() => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const host = active?.getRootNode?.().host ?? active;
  const element = host?.closest?.("prism-button, prism-choice-option, prism-menu-item") ?? host;
  return { tag: element?.localName ?? null, inPicker: Boolean(element?.closest?.("prism-menu-picker")), text: (element?.textContent ?? "").replace(/\s+/g, " ").trim() };
});

const pickerText = (page) => page.locator(`${SHEET} .gate-deliver prism-menu-picker`).innerText().then((text) => text.replace(/\s+/g, " ").trim());

for (const colorScheme of ["light", "dark"]) {
  test(`choosing a Goes to target with the keyboard keeps focus on the picker's button and Tab moves on to Withdraw, ${colorScheme}`, { skip, timeout: 90000 }, async (t) => {
    const { review } = await cloudGate(t);
    const page = await writablePage(t, review, { colorScheme });
    const sheet = page.locator(SHEET);
    await sheet.locator(".gate-deliver prism-menu-picker prism-button").focus();
    await page.keyboard.press("Enter");
    await page.locator("prism-menu[open]").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await settled(() => pickerText(page), (text) => !/Claude Code · cloud/.test(text));
    await repainted(page);
    const after = await focused(page);
    assert.deepEqual([after.tag, after.inPicker], ["prism-button", true], `focus stays on the picker's button: ${JSON.stringify(after)}`);
    await page.keyboard.press("Tab");
    const next = await focused(page);
    assert.deepEqual([next.tag, next.text], ["prism-button", "Withdraw"], `the next Tab reaches Withdraw: ${JSON.stringify(next)}`);
    assert.deepEqual(page.errors, []);
  });
}

test("choosing a Goes to target with the mouse returns focus to the picker's button", { skip, timeout: 90000 }, async (t) => {
  const { review } = await cloudGate(t);
  const page = await writablePage(t, review);
  const sheet = page.locator(SHEET);
  await sheet.locator(".gate-deliver prism-menu-picker prism-button").click();
  await page.locator("prism-menu[open]").waitFor();
  await page.locator("prism-menu[open] prism-menu-item").filter({ hasText: "studio" }).click();
  await settled(() => pickerText(page), (text) => /studio/.test(text));
  await repainted(page);
  const after = await focused(page);
  assert.deepEqual([after.tag, after.inPicker], ["prism-button", true], `focus is on the picker's button: ${JSON.stringify(after)}`);
  assert.deepEqual(page.errors, []);
});
