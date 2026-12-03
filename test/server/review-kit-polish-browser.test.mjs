import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { launch, openPage, serveProject, shownTooltip, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { pause, repainted, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/review-app-ui-kit.md §2, §5.
// The tab strip's scroll arrows, the mark loader, and the inbox kind tile's tooltip, exercised on the served catalog page.

async function emptyProject(context) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-kit-polish-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), "## Paths\n- Plans: docs/plans/\n");
  return root;
}

async function catalog(context, options = {}) {
  await useAppDirectory(context);
  const { base } = await serveProject(context, await emptyProject(context));
  const browser = await launch(context);
  const page = await openPage(browser, `${base}/kit/catalog`, options);
  await page.waitForFunction(() => customElements.get("prism-doc-tabs") !== undefined, null, { timeout: 5000 });
  return page;
}

async function mount(page, html, width = "600px") {
  await page.evaluate(([html, width]) => {
    document.querySelector("#fixture")?.remove();
    const region = document.createElement("div");
    region.id = "fixture";
    region.style.setProperty("width", width);
    region.innerHTML = html;
    document.body.prepend(region);
    window.scrollTo(0, 0);
  }, [html, width]);
  await repainted(page);
}

const strip = (page) => page.evaluate(() => {
  const tabs = document.querySelector("#fixture prism-doc-tabs");
  const arrows = tabs.querySelector(".prism-doc-tabs-arrows");
  const box = arrows.getBoundingClientRect();
  const selected = tabs.selectedTab()?.getBoundingClientRect();
  return {
    overflowing: tabs.hasAttribute("overflowing"),
    shown: !arrows.hidden && box.width > 0,
    last: tabs.lastElementChild === arrows,
    back: !arrows.children[0].hasAttribute("disabled"),
    on: !arrows.children[1].hasAttribute("disabled"),
    scrolled: tabs.scrollLeft,
    hidden: arrows.getAttribute("aria-hidden"),
    selectedClear: selected ? selected.right <= box.left + 1 || arrows.hidden : true
  };
});

test("a tab strip whose tabs do not fit shows two arrows at its end that scroll it, each enabled only while tabs wait on its side", { skip }, async (context) => {
  const page = await catalog(context);
  const tabs = Array.from({ length: 12 }, (_, index) => `<prism-doc-tab value="t${index}" label="Document number ${index}">Document number ${index}</prism-doc-tab>`).join("");
  await mount(page, `<prism-doc-tabs label="Open">${tabs}</prism-doc-tabs>`);
  await page.evaluate(() => document.querySelector("#fixture prism-doc-tabs").fade());
  let state = await strip(page);
  assert.equal(state.overflowing, true, "the strip says its tabs do not fit");
  assert.equal(state.shown, true, "the arrows show");
  assert.equal(state.last, true, "the arrows are the strip's last child");
  assert.equal(state.hidden, "true", "the arrows stay out of the tab list's accessibility tree");
  assert.deepEqual([state.back, state.on], [false, true], "at the start only the forward arrow is enabled");
  await page.locator("#fixture .prism-doc-tabs-arrows prism-button[data-scroll='1']").click();
  state = await settled(() => strip(page), (value) => value.scrolled > 0 && value.back);
  assert.ok(state.scrolled > 0, "the forward arrow scrolls the strip");
  assert.equal(state.back, true, "once scrolled, the back arrow is enabled");
  // The page replaces the tabs, as the app does on every change; the arrows stay at the end.
  await page.evaluate(() => {
    const tabs = document.querySelector("#fixture prism-doc-tabs");
    tabs.setTabs(Array.from({ length: 12 }, (_, index) => ({ value: `t${index}`, label: `Document number ${index}`, selected: index === 11 })));
  });
  state = await settled(() => strip(page), (value) => value.last && !value.on);
  assert.equal(state.last, true, "new tabs go before the arrows");
  assert.equal(state.selectedClear, true, "the selected last tab shows whole, left of the arrows");
  assert.equal(state.on, false, "at the end the forward arrow is disabled");
  await page.evaluate(() => document.querySelector("#fixture prism-doc-tabs").setTabs([{ value: "one", label: "One", selected: true }]));
  state = await settled(() => strip(page), (value) => !value.overflowing);
  assert.deepEqual([state.overflowing, state.shown], [false, false], "a strip whose tabs fit shows no arrows");
});

test("the strip's first shown tab or group head rounds its top start corner with the island, and the mark moves when the order changes", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<prism-doc-tabs label="Open"></prism-doc-tabs>`);
  const corners = () => page.evaluate(() => [...document.querySelectorAll("#fixture prism-doc-tabs > :is(prism-doc-tab, prism-doc-tab-group)")].map((node) => {
    const surface = node.shadowRoot.querySelector(".tab, .group");
    return `${node.getAttribute("value") ?? node.getAttribute("name")}${node.hasAttribute("first") ? "*" : ""}:${getComputedStyle(surface).borderStartStartRadius}`;
  }));
  // The corner token resolved to a length, which the island's radius sets.
  const round = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.setProperty("width", "var(--prism-doc-tab-corner)");
    document.body.append(probe);
    const width = getComputedStyle(probe).width;
    probe.remove();
    return width;
  });
  assert.ok(parseFloat(round) > 0, `the corner is a radius, not ${round}`);
  const setTabs = (entries, groups = []) => page.evaluate(([entries, groups]) => document.querySelector("#fixture prism-doc-tabs").setTabs(entries, { groups }), [entries, groups]);
  await setTabs([{ value: "a", label: "A", selected: true }, { value: "b", label: "B" }]);
  assert.deepEqual(await settled(corners, (value) => value[0]?.startsWith("a*")), [`a*:${round}`, "b:0px"]);
  // A group that opens the strip rounds its head, and its tabs stay square.
  await setTabs([{ value: "a", label: "A", selected: true, group: "G" }, { value: "b", label: "B" }], [{ name: "G" }]);
  assert.deepEqual(await settled(corners, (value) => value[0]?.startsWith("G*")), [`G*:${round}`, "a:0px", "b:0px"]);
  await setTabs([{ value: "b", label: "B" }, { value: "a", label: "A", selected: true }]);
  assert.deepEqual(await settled(corners, (value) => value[0]?.startsWith("b*")), [`b*:${round}`, "a:0px"]);
});

test("the mark loader moves its pieces while it shows and stands still as the mark under reduced motion", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<prism-loader size="lg" label="Loading the page"></prism-loader>`);
  const clip = () => page.evaluate(() => getComputedStyle(document.querySelector("#fixture prism-loader").shadowRoot.querySelector(".mark")).clipPath);
  const first = await settled(clip, (value) => value.startsWith("path("));
  assert.ok(first.startsWith("path("), "the loader cuts the mark's pieces");
  assert.notEqual(await settled(clip, (value) => value !== first), first, "the pieces move");
  assert.equal(await page.evaluate(() => document.querySelector("#fixture prism-loader").getAttribute("role")), "status");
  assert.equal(await page.evaluate(() => document.querySelector("#fixture prism-loader").getAttribute("aria-label")), "Loading the page");

  const still = await catalog(context, { reducedMotion: "reduce" });
  await mount(still, `<prism-loader size="lg"></prism-loader>`);
  const read = () => still.evaluate(() => getComputedStyle(document.querySelector("#fixture prism-loader").shadowRoot.querySelector(".mark")).clipPath);
  const shown = await settled(read, (value) => value.startsWith("path("));
  await pause(400, "a still loader sends no event when it does not move, so the test waits a few frames");
  assert.equal(await read(), shown, "under reduced motion the mark does not move");
});

test("an inbox item's kind tile names its kind in the page's tooltip", { skip }, async (context) => {
  const page = await catalog(context);
  await mount(page, `<prism-inbox label="Questions"><prism-inbox-item value="a" icon="stamp" tone="accent" tile-tip="Approval">Approve the requirements<span slot="description">Approval</span></prism-inbox-item></prism-inbox>`);
  await page.locator("#fixture .prism-inbox-tile").hover();
  assert.equal(await settled(() => shownTooltip(page), "Approval"), "Approval", "hovering the tile shows its kind");
  await page.locator("#fixture .prism-inbox-title").hover();
  assert.equal(await settled(() => shownTooltip(page), null), null, "the title, which fits, shows no tooltip");
});
