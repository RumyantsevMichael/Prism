import assert from "node:assert/strict";
import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { demoProject, launch, openPage, reviewUrl, skip, useAppDirectory, waitForView } from "./fixtures/kit-browser.mjs";
import { repainted } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/review-app-ui-kit.md §2.
// A refresh of the project's records redraws the page, the sidebar, and the tab strip, and every box the person scrolled stays where they left it.

const TABS = ["attention", "roadmap", "requirements", "decisions", "glossary", "docs/roadmap.md", "docs/Glossary.md", "docs/requirements/retries.md", "docs/requirements/search.md", "docs/requirements/reports.md", "docs/requirements/audit-log.md", "initiative:retry-hardening", "slice:retry-hardening/timeout-retries"];

const BOXES = { list: "#artifact .attention-list", detail: "#artifact .attention-detail", sidebar: "#sidebar", strip: "#open-tabs" };

test("a refresh keeps the scroll position of Attention's list and detail, the sidebar, and the tab strip", { skip, timeout: 90000 }, async (context) => {
  await useAppDirectory(context);
  const root = await demoProject(context);
  if (!process.env.PLUGIN_DATA) process.env.PLUGIN_DATA = path.join(path.dirname(root), "data");
  const { startReviewServer } = await import("../../dist/server/review/review-server.mjs");
  const review = await startReviewServer({ projectRoot: root, openBrowser: async () => false });
  context.after(() => review.close());
  const base = review.baseUrl.replace(/\/$/, "");
  await fetch(`${base}/api/session`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ openTabs: TABS, activeTab: "attention" }) });
  // A short window makes every one of these boxes scroll.
  const page = await openPage(await launch(context), reviewUrl(base, "attention"), { viewport: { width: 1300, height: 360 } });
  await waitForView(page);
  await page.waitForFunction((count) => document.querySelectorAll("#open-tabs prism-doc-tab").length === count, TABS.length);
  await repainted(page);
  // Each box goes to the middle of its scroll range, away from where the page would put it on its own: the strip away from the selected first tab.
  const before = await page.evaluate((boxes) => Object.fromEntries(Object.entries(boxes).map(([name, selector]) => {
    const box = document.querySelector(selector);
    box.scrollTop = Math.round((box.scrollHeight - box.clientHeight) / 2);
    box.scrollLeft = Math.round((box.scrollWidth - box.clientWidth) / 2);
    return [name, [box.scrollTop, box.scrollLeft]];
  })), BOXES);
  for (const [name, [top, left]] of Object.entries(before)) assert.ok(top > 0 || left > 0, `${name} scrolls in this window`);
  await page.evaluate(() => {
    window.oldList = document.querySelector("#artifact .attention-list");
    window.oldRows = document.querySelector("#nav").firstElementChild;
  });
  // A changed record and a new one, so the page and the sidebar both redraw.
  await appendFile(path.join(root, "docs/roadmap.md"), "\n\nA later line.\n");
  await writeFile(path.join(root, "docs/requirements/later.md"), "# Later\n\nA new requirement.\n");
  await page.waitForFunction(() => document.querySelector("#artifact .attention-list") !== window.oldList && document.querySelector("#nav").firstElementChild !== window.oldRows, null, { timeout: 30000 });
  await repainted(page);
  const after = await page.evaluate((boxes) => Object.fromEntries(Object.entries(boxes).map(([name, selector]) => {
    const box = document.querySelector(selector);
    return [name, [box.scrollTop, box.scrollLeft]];
  })), BOXES);
  assert.deepEqual(after, before);
  assert.deepEqual(page.errors, []);
});

test("a tab that the person switches away from and back to opens where they left it, with its current section marked", { skip, timeout: 90000 }, async (context) => {
  await useAppDirectory(context);
  const root = await demoProject(context);
  const lines = ["# Long", ""];
  for (let index = 1; index <= 40; index += 1) lines.push(`## Section ${index}`, "", ...Array.from({ length: 6 }, (_, line) => `Line ${line} of section ${index}.\n`));
  await writeFile(path.join(root, "docs/long.md"), lines.join("\n"));
  if (!process.env.PLUGIN_DATA) process.env.PLUGIN_DATA = path.join(path.dirname(root), "data");
  const { startReviewServer } = await import("../../dist/server/review/review-server.mjs");
  const review = await startReviewServer({ projectRoot: root, openBrowser: async () => false });
  context.after(() => review.close());
  const base = review.baseUrl.replace(/\/$/, "");
  await fetch(`${base}/api/session`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ openTabs: ["docs/long.md", "roadmap"], activeTab: "docs/long.md" }) });
  const page = await openPage(await launch(context), reviewUrl(base, "docs/long.md"), { viewport: { width: 1440, height: 600 } });
  await waitForView(page);
  // The page that opened first shows its first section as current, measured once the page is shown.
  assert.equal(await page.evaluate(() => document.querySelector("#workspace prism-contents a[aria-current]")?.textContent), "Long");
  await page.evaluate(() => { document.getElementById("workspace").scrollTop = 3000; });
  await repainted(page);
  const current = await page.evaluate(() => document.querySelector("#workspace prism-contents a[aria-current]")?.textContent);
  const shown = (ref) => page.waitForFunction((ref) => new URL(location.href).searchParams.get("artifact") === ref && document.querySelector("#artifact")?.getAttribute("aria-busy") === "false", ref, { timeout: 15000 });
  await page.click('#open-tabs prism-doc-tab[value="roadmap"]');
  await shown("roadmap");
  await page.click('#open-tabs prism-doc-tab[value="docs/long.md"]');
  await shown("docs/long.md");
  await repainted(page);
  assert.deepEqual(await page.evaluate(() => [document.getElementById("workspace").scrollTop, document.querySelector("#workspace prism-contents a[aria-current]")?.textContent]), [3000, current]);
  assert.deepEqual(page.errors, []);
});
