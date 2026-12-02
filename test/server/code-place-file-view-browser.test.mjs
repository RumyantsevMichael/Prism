import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { eventually as waitFor, isolateGit } from "./fixtures/workspace-view.mjs";
import { launch, ROOT, skip } from "./fixtures/kit-browser.mjs";
import { open } from "./fixtures/places-browser.mjs";
import { applySteps, codePlaceWorkspace } from "./fixtures/code-place.mjs";
import { repainted } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/code-place.md §32 to §40.
// Contract: docs/plans/code-place/code-file-view/slice.md clauses 1 to 14, through the review page of the Code place's workspace in a browser,
// its versions route, and node scripts/review-demo/code-compare.mjs.
const environment = await isolateGit();

const cleanups = [];
const suite = { after: (cleanup) => cleanups.push(cleanup) };
// The app and the browser close before their Git settings and data folder go, since Windows refuses to delete a file that a running Git process holds.
test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(environment, { recursive: true, force: true });
});
const TIMEOUT = { skip, timeout: 600000 };

// A long file on api's main, 1999 lines, and a colleague's branch that changes line 10 and inserts a line after line 1900, so its version holds 2000 lines.
const LONG = Array.from({ length: 1999 }, (_, index) => {
  const line = index + 1;
  return line % 10 === 1 ? `// Section ${line} explains the values below it.` : `export const value${line} = compute(${line}, "text ${line}");`;
});
const LONG_TIP = [...LONG];
LONG_TIP[9] = "export const value10 = computeAgain(10, \"text 10\");";
LONG_TIP.splice(1900, 0, "export const inserted = \"the inserted line\";");
const LONG_PATH = "src/retry/long.ts";

let shared = null;
const workspace = () => (shared ??= codePlaceWorkspace(suite).then(async (built) => {
  await built.ready("place");
  await applySteps(built.owner.root, [
    { branch: "main", files: { [LONG_PATH]: `${LONG.join("\n")}\n` } },
    { branch: "feature/long", author: "Dana Kim", files: { [LONG_PATH]: `${LONG_TIP.join("\n")}\n` } }
  ]);
  await waitFor(async () => {
    const place = (await built.ready("place")).json;
    return place?.branches?.some((line) => line.branch === "feature/long") ? place : null;
  }, 60000, "the pushed branch feature/long");
  await waitFor(async () => {
    const listed = (await built.ready("files?scope=all&folder=api%2Fsrc%2Fretry")).json;
    return listed?.entries?.some((entry) => entry.path === `api/${LONG_PATH}` && entry.change) ? listed : null;
  }, 60000, "long.ts with its version in the tree");
  return { ...built, base: `${built.prism.viewer}/w/${built.id}`, browser: await launch(suite) };
}));
// Each test closes the pages it opened, since every open page reads its tree again after each check.
test.afterEach(async () => {
  const built = await shared?.catch(() => null);
  for (const context of built?.browser.contexts() ?? []) await context.close();
});

const tree = (page) => page.getByRole("tree", { name: "Files of every repository" });
const treeRow = (page, name) => tree(page).getByRole("treeitem", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) }).first();
const chips = (page) => page.getByRole("group", { name: "Versions of this file" });

// The version picker in the file's head, its options' labels with their meta and whether each is chosen, and a choice of one option by its place.
const versionPicker = (page) => chips(page).locator("prism-picker");
// The options join the picker's list when it first opens; reading their labels moves them there without opening it.
async function versionLabels(page) {
  const picker = versionPicker(page);
  return picker.evaluate(async (node) => {
    node.render();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return node.items.map((item) => `${item.querySelector(".prism-list-label")?.textContent ?? ""} ${item.querySelector(".prism-list-meta")?.textContent ?? ""}`.replace(/\s+/g, " ").trim());
  });
}
const versionChosen = (page) => versionPicker(page).evaluate((picker) => picker.items.map((item) => String(item.getAttribute("value") === picker.getAttribute("value"))));
async function chooseVersion(page, index) {
  const picker = versionPicker(page);
  if (!await picker.evaluate((node) => node.isOpen)) await picker.locator(".prism-picker-button").click();
  await picker.locator(".prism-picker-options prism-list-item").nth(index).click();
}
const pane = (page) => page.locator("#artifact section.code-place-file");
const head = (page) => pane(page).locator(".code-place-head");
const code = (page) => pane(page).locator("prism-code[rows]");
const rows = (page) => code(page).locator(".prism-code-row");
const strip = (page) => pane(page).locator("prism-scroll-map");
const marks = (page) => strip(page).locator(':scope > [data-kind]:not([data-kind="view"])');
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

async function codePage(ref = "code", options = {}) {
  const { browser, base } = await workspace();
  const page = await open(browser, base, ref, options);
  await tree(page).waitFor({ timeout: 20000 });
  return page;
}

async function expand(page, ...names) {
  for (const name of names) {
    const row = treeRow(page, name);
    if (await row.getAttribute("aria-expanded") !== "true") await row.locator(":scope > a").first().click();
    await page.waitForFunction((label) => [...document.querySelectorAll("prism-tree-item")].some((node) => node.getAttribute("label") === label && node.hasAttribute("expanded")), name);
  }
}

// Waits until the file pane names the file in its head and draws its rows.
async function shown(page, name, count) {
  await page.waitForFunction(({ name, count }) => {
    const section = document.querySelector("#artifact section.code-place-file");
    const named = section?.querySelector(".code-place-head .code-place-name")?.textContent.trim() === name;
    return named && section.querySelectorAll("prism-code[rows] .prism-code-row").length === count && section.querySelector('[aria-label="Versions of this file"]');
  }, { name, count }, { timeout: 30000 });
}

async function openFile(page, folders, file, count) {
  await expand(page, ...folders);
  await treeRow(page, file).locator(":scope > a").first().click();
  await shown(page, file, count);
}

const STRATEGY_ROWS = 14;
const LONG_ROWS = 2001;

// The computed color of a token, in the form getComputedStyle reports colors, for a CSS property named as CSS names it, such as background-color.
const token = (page, name, property = "color") => page.evaluate(({ name, property }) => {
  const probe = document.createElement("span");
  probe.style.setProperty(property, `var(${name})`);
  document.body.append(probe);
  const value = getComputedStyle(probe).getPropertyValue(property);
  probe.remove();
  return value;
}, { name, property });

// A row's parts: its op, numbers, mark, text, whether it is in conflict, and the tops of its numbers and text.
const rowParts = (row) => ({
  op: row.dataset.op,
  numbers: [...row.querySelectorAll(".prism-code-number")].map((node) => node.textContent.trim()),
  mark: row.querySelector(".prism-code-mark")?.textContent.trim() ?? null,
  text: row.querySelector(".prism-code-text")?.textContent ?? null,
  conflict: row.hasAttribute("data-conflict")
});

test("clause 1: opening a file swaps only the file pane, keeping the tree's elements, open folders, selection, and scroll position", TIMEOUT, async () => {
  const page = await codePage("code", { height: 560 });
  await openFile(page, ["api", "src", "retry", "http"], "strategy.ts", STRATEGY_ROWS);
  const before = await page.evaluate(() => {
    const scroller = document.querySelector("#artifact .code-place-files");
    const files = scroller.querySelector('prism-tree[label="Files of every repository"]');
    files.fileViewProbe = true;
    scroller.fileViewProbe = true;
    scroller.scrollTop = scroller.scrollHeight;
    return { top: scroller.scrollTop, expanded: [...files.querySelectorAll("prism-tree-item[expanded]")].map((node) => node.getAttribute("value")) };
  });
  assert.ok(before.top > 0, "the tree scrolls in a short window");
  await treeRow(page, "long.ts").locator(":scope > a").first().click();
  await shown(page, "long.ts", LONG_ROWS);
  const after = await page.evaluate(() => {
    const scroller = document.querySelector("#artifact .code-place-files");
    const files = scroller.querySelector('prism-tree[label="Files of every repository"]');
    return {
      same: Boolean(scroller.fileViewProbe && files?.fileViewProbe && files.isConnected),
      top: scroller.scrollTop,
      expanded: [...files.querySelectorAll("prism-tree-item[expanded]")].map((node) => node.getAttribute("value")),
      selected: [...files.querySelectorAll("prism-tree-item[selected]")].map((node) => node.getAttribute("value"))
    };
  });
  assert.equal(after.same, true, "the tree and its scroller are the same elements");
  assert.equal(after.top, before.top, "the tree keeps its scroll position");
  assert.deepEqual(after.expanded, before.expanded, "the tree keeps its open folders");
  assert.deepEqual(after.selected, ["api/src/retry/long.ts"], "the opened file is the tree's selection");
});

test("clause 2: opening a file reads its versions and its first difference in one request, and never the diff route", TIMEOUT, async () => {
  const page = await codePage();
  await openFile(page, ["api", "src", "retry"], "strategy.ts", STRATEGY_ROWS);
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.includes("/api/code/")) requests.push(url);
  });
  await treeRow(page, "long.ts").locator(":scope > a").first().click();
  await shown(page, "long.ts", LONG_ROWS);
  const reads = requests.filter((url) => url.searchParams.get("path") === LONG_PATH);
  assert.ok(reads.some((url) => url.pathname.endsWith("/api/code/versions") && url.searchParams.has("diff")), `the file is read with its difference: ${reads.map(String).join(" | ")}`);
  assert.equal(requests.filter((url) => url.pathname.endsWith("/api/code/diff")).length, 0, "the page asks the diff route nothing");
});

test("clause 3: the versions route answers the difference that diff names, the first one for first or an unknown id, and an error for a file it does not show", TIMEOUT, async () => {
  const { ready } = await workspace();
  const route = (file, diff) => `versions?scope=all&repository=api&path=${encodeURIComponent(file)}${diff === undefined ? "" : `&diff=${encodeURIComponent(diff)}`}`;
  const plain = (await ready(route("src/retry/strategy.ts"))).json;
  assert.equal("diff" in plain, false, "without diff the answer is unchanged");
  const first = plain.versions.find((version) => version.owners.length);
  const separate = (await ready(`diff?repository=api&path=src%2Fretry%2Fstrategy.ts&branch=${encodeURIComponent(first.branches[0].branch)}`)).json;
  const answer = await ready(route("src/retry/strategy.ts", "first"));
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.json.versions.map((version) => version.id), plain.versions.map((version) => version.id));
  assert.equal(answer.json.diff.version, first.id);
  assert.deepEqual([answer.json.diff.branch, answer.json.diff.base, answer.json.diff.fork, answer.json.diff.rows], [separate.branch, separate.base, separate.fork, separate.rows]);
  const tidy = plain.versions.find((version) => version.owners.some((owner) => owner.slice === "tidy"));
  const named = (await ready(route("src/retry/strategy.ts", tidy.id))).json.diff;
  assert.equal(named.version, tidy.id);
  assert.deepEqual(named.rows.filter((row) => row.op !== "same").map((row) => [row.op, row.before, row.after]), [["del", 9, null], ["add", null, 9]]);
  const base = (await ready(route("src/retry/strategy.ts", "base:main"))).json.diff;
  assert.equal(base.version, "base:main");
  assert.ok(base.rows.length === 11 && base.rows.every((row) => row.op === "same"), "a base's difference is the file");
  const unknown = (await ready(route("src/retry/strategy.ts", "no-such-version"))).json.diff;
  assert.equal(unknown.version, first.id, "an unknown id opens the first version");
  const binary = await ready(route("assets/logo.bin", "first"));
  assert.equal(binary.status, 200);
  assert.equal(binary.json.diff.version, "base:main");
  assert.deepEqual([binary.json.diff.error?.code, binary.json.diff.error?.reason, "rows" in binary.json.diff], ["file_not_shown", "binary", false]);
});

test("clause 4: a file of 2000 lines opens from the tree within 500 milliseconds", TIMEOUT, async () => {
  const page = await codePage();
  await openFile(page, ["api", "src", "retry"], "strategy.ts", STRATEGY_ROWS);
  const times = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await treeRow(page, "strategy.ts").locator(":scope > a").first().click();
    await shown(page, "strategy.ts", STRATEGY_ROWS);
    await repainted(page);
    const started = Date.now();
    await treeRow(page, "long.ts").locator(":scope > a").first().click();
    await shown(page, "long.ts", LONG_ROWS);
    times.push(Date.now() - started);
  }
  assert.ok(Math.min(...times) <= 500, `the fastest of three opens took ${Math.min(...times)} ms: ${times.join(", ")}`);
});

test("clauses 5 and 6: a difference and a base show in one prism-code element, a row per line with its numbers on that row and the language's colours", TIMEOUT, async () => {
  const page = await codePage();
  await openFile(page, ["api", "src", "retry"], "long.ts", LONG_ROWS);
  assert.equal(await code(page).count(), 1, "one code element shows the difference");
  assert.equal(await pane(page).locator("table").count(), 0, "no table draws the difference");
  const diff = await rows(page).evaluateAll((nodes, parts) => nodes.map(new Function(`return ${parts}`)()), rowParts.toString());
  assert.deepEqual(diff[8], { op: "same", numbers: ["9", "9"], mark: "", text: "export const value9 = compute(9, \"text 9\");", conflict: false });
  assert.deepEqual(diff[9], { op: "del", numbers: ["10", ""], mark: "−", text: "export const value10 = compute(10, \"text 10\");", conflict: false });
  assert.deepEqual(diff[10], { op: "add", numbers: ["", "10"], mark: "+", text: "export const value10 = computeAgain(10, \"text 10\");", conflict: false });
  assert.deepEqual(diff[1901], { op: "add", numbers: ["", "1901"], mark: "+", text: "export const inserted = \"the inserted line\";", conflict: false });
  assert.deepEqual(diff.at(-1).numbers, ["1999", "2000"]);
  const [added, removed] = [await token(page, "--prism-color-diff-added-soft", "background-color"), await token(page, "--prism-color-diff-removed-soft", "background-color")];
  const background = (index) => rows(page).nth(index).locator(".prism-code-text").evaluate((node) => getComputedStyle(node).backgroundColor);
  assert.equal(await background(10), added, "an added row is set apart");
  assert.equal(await background(9), removed, "a removed row is set apart");
  assert.notEqual(await background(8), added);
  // Every row's numbers stand on the row of its text, also at the end of a long file.
  const aligned = async () => {
    for (const where of ["top", "bottom"]) {
      await pane(page).evaluate((node, where) => { node.scrollTop = where === "top" ? 0 : node.scrollHeight; }, where);
      await repainted(page);
      const off = await code(page).evaluate((element) => {
        const box = element.closest("section").getBoundingClientRect();
        return [...element.querySelectorAll(".prism-code-row")].filter((row) => {
          const own = row.querySelector(".prism-code-text").getBoundingClientRect();
          return own.bottom > box.top && own.top < box.bottom;
        }).flatMap((row) => {
          const top = row.querySelector(".prism-code-text").getBoundingClientRect().top;
          return [...row.querySelectorAll(".prism-code-number, .prism-code-mark")].filter((part) => Math.abs(part.getBoundingClientRect().top - top) > 1).map(() => row.querySelector(".prism-code-number").textContent);
        });
      });
      assert.deepEqual(off, [], `rows whose numbers drift at the ${where}`);
    }
  };
  await aligned();
  const keyword = await token(page, "--prism-color-syntax-keyword");
  const comment = await token(page, "--prism-color-syntax-comment");
  assert.equal(await rows(page).nth(9).locator(".prism-code-text .tok-keyword").first().evaluate((node) => getComputedStyle(node).color), keyword, "a difference shows keywords in the keyword colour");
  assert.equal(await rows(page).nth(0).locator(".prism-code-text .tok-comment").first().evaluate((node) => getComputedStyle(node).color), comment, "a difference shows comments in the comment colour");
  const diffHeight = await rows(page).nth(8).evaluate((row) => row.querySelector(".prism-code-text").getBoundingClientRect().height);
  await chooseVersion(page, 0);
  await waitFor(async () => (await versionChosen(page))[0] === "true" && await rows(page).count() === 1999, 20000, "the base shown");
  await pane(page).evaluate((node) => { node.scrollTop = 0; });
  assert.equal(await code(page).count(), 1, "one code element shows the base");
  const plain = await rows(page).evaluateAll((nodes, parts) => nodes.slice(0, 12).map(new Function(`return ${parts}`)()), rowParts.toString());
  assert.deepEqual(plain[9], { op: "same", numbers: ["10"], mark: null, text: "export const value10 = compute(10, \"text 10\");", conflict: false });
  assert.ok(plain.every((row, index) => row.numbers.length === 1 && row.numbers[0] === String(index + 1) && row.mark === null), "a base shows one number and no mark per line");
  await aligned();
  assert.equal(await rows(page).nth(9).locator(".prism-code-text .tok-keyword").first().evaluate((node) => getComputedStyle(node).color), keyword, "a base shows keywords in the keyword colour");
  assert.equal(await rows(page).nth(8).evaluate((row) => row.querySelector(".prism-code-text").getBoundingClientRect().height), diffHeight, "a base's line is as tall as a difference's line");
});

test("clause 7: the rows of a change that meets another version's lines are marked as in conflict, and a version without a conflict marks none", TIMEOUT, async () => {
  const page = await codePage();
  await openFile(page, ["api", "src", "retry"], "strategy.ts", STRATEGY_ROWS);
  const marked = await rows(page).evaluateAll((nodes, parts) => nodes.map(new Function(`return ${parts}`)()).filter((row) => row.conflict).map((row) => [row.op, ...row.numbers]), rowParts.toString());
  assert.deepEqual(marked, [["del", "2", ""], ["add", "", "2"], ["del", "4", ""], ["add", "", "4"], ["add", "", "5"]]);
  await chooseVersion(page, 2);
  await waitFor(async () => (await versionChosen(page))[2] === "true" && await rows(page).count() === 12, 20000, "the tidy version shown");
  assert.equal(await code(page).locator(".prism-code-row[data-conflict]").count(), 0, "a version without a conflict marks no row");
});

test("clause 8: the file head with the name, badges, version picker, and conflict note stays at the top of the pane while the file scrolls", TIMEOUT, async () => {
  const page = await codePage();
  await openFile(page, ["api", "src", "retry"], "strategy.ts", STRATEGY_ROWS);
  assert.equal(await head(page).locator('[aria-label="Versions of this file"]').count(), 1, "the version picker is in the head");
  assert.equal(await head(page).locator('prism-inline-note[tone="warning"]').count(), 1, "on a wide window the conflict note is in the head");
  assert.equal(await text(head(page).locator(".code-place-name")), "strategy.ts");
  assert.match(await text(head(page).locator(".prism-picker-button")), /Retry timed-out requests until a deadline · \+3 −2 · 4 versions/, "the picker names the open version");
  await treeRow(page, "long.ts").locator(":scope > a").first().click();
  await shown(page, "long.ts", LONG_ROWS);
  await pane(page).evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await repainted(page);
  const [box, headBox, group] = [await pane(page).boundingBox(), await head(page).boundingBox(), await chips(page).boundingBox()];
  assert.ok(Math.abs(headBox.y - box.y) <= 1, `the head stays at the pane's top: head ${headBox.y}, pane ${box.y}`);
  assert.ok(group.y >= box.y && group.y + group.height <= box.y + box.height, "the version picker stays in view");
  const lastRow = await rows(page).last().locator(".prism-code-text").boundingBox();
  assert.ok(lastRow.y >= headBox.y + headBox.height - 1, "the head covers no line that the pane scrolled to");
});

test("clause 9: on a phone the version picker takes its own row under the name, and the conflict note sits above the code, outside the head", TIMEOUT, async () => {
  const page = await codePage("code", { width: 390, height: 844 });
  await page.evaluate(() => { document.querySelector("#artifact .code-place-files").fileViewProbe = true; });
  await openFile(page, ["api", "src", "retry"], "strategy.ts", STRATEGY_ROWS);
  const [nameBox, pickerBox, headWidth] = [await head(page).locator(".code-place-name").boundingBox(), await versionPicker(page).locator(".prism-picker-button").boundingBox(), await head(page).evaluate((node) => node.clientWidth)];
  assert.ok(pickerBox.y >= nameBox.y + nameBox.height - 1, `the picker sits under the name: name ${nameBox.y}+${nameBox.height}, picker ${pickerBox.y}`);
  assert.ok(pickerBox.width >= headWidth / 2, `the picker takes the row: ${pickerBox.width} of ${headWidth}`);
  const note = pane(page).locator('prism-inline-note[tone="warning"]');
  assert.equal(await note.count(), 1);
  assert.equal(await head(page).locator('prism-inline-note[tone="warning"]').count(), 0, "the note is outside the head");
  const [noteBox, headBox, codeBox] = [await note.boundingBox(), await head(page).boundingBox(), await code(page).boundingBox()];
  assert.ok(headBox.y + headBox.height <= noteBox.y + 1 && noteBox.y + noteBox.height <= codeBox.y + 1, "the note sits between the head and the code");
  await page.locator("[data-code-back]").click();
  await tree(page).waitFor({ timeout: 20000 });
  assert.equal(await page.evaluate(() => document.querySelector("#artifact .code-place-files")?.fileViewProbe === true), true, "Files returns to the same tree");
});

// The strip's box, its marks' kinds, tops, and heights relative to the strip, and its view box.
const stripShape = (page) => strip(page).evaluate((element) => {
  const box = element.getBoundingClientRect();
  const of = (node) => {
    const own = node.getBoundingClientRect();
    return { kind: node.dataset.kind, top: own.top - box.top, height: own.height, color: getComputedStyle(node).backgroundColor };
  };
  const section = element.closest("section");
  const rowsOf = [...section.querySelectorAll("prism-code[rows] .prism-code-row")];
  return {
    box: { top: box.top, bottom: box.bottom, right: box.right, height: box.height },
    hidden: element.getAttribute("aria-hidden"),
    marks: [...element.children].filter((node) => node.dataset.kind && node.dataset.kind !== "view").map(of),
    view: element.querySelector(':scope > [data-kind="view"]') ? of(element.querySelector(':scope > [data-kind="view"]')) : null,
    pane: { top: section.getBoundingClientRect().top, bottom: section.getBoundingClientRect().bottom, clientRight: section.getBoundingClientRect().left + section.clientLeft + section.clientWidth, scrollTop: section.scrollTop, scrollHeight: section.scrollHeight, clientHeight: section.clientHeight },
    head: section.querySelector(".code-place-head").getBoundingClientRect().bottom,
    count: rowsOf.length,
    firsts: { line10: rowsOf.findIndex((row) => row.dataset.op === "del"), inserted: rowsOf.findIndex((row) => row.textContent.includes("the inserted line")) }
  };
});

test("clause 10: a difference shows a strip beside the pane's scrollbar that marks added, removed, and conflicting lines and the part in view", TIMEOUT, async () => {
  const page = await codePage();
  await openFile(page, ["api", "src", "retry"], "long.ts", LONG_ROWS);
  await repainted(page);
  let shape = await stripShape(page);
  assert.equal(await strip(page).count(), 1);
  assert.equal(shape.hidden, "true", "the strip is a picture of the difference, hidden from assistive technology");
  assert.ok(Math.abs(shape.box.right - shape.pane.clientRight) <= 2, `the strip stands against the scrollbar: ${shape.box.right} and ${shape.pane.clientRight}`);
  assert.ok(Math.abs(shape.box.top - shape.head) <= 2 && Math.abs(shape.box.bottom - shape.pane.bottom) <= 2, "the strip runs from the head to the pane's bottom");
  assert.deepEqual(shape.marks.map((mark) => mark.kind), ["del", "add", "add"]);
  const at = (index) => (shape.box.height * index) / shape.count;
  for (const [mark, index] of [[shape.marks[0], shape.firsts.line10], [shape.marks[1], shape.firsts.line10 + 1], [shape.marks[2], shape.firsts.inserted]]) {
    assert.ok(Math.abs(mark.top - at(index)) <= 2, `a ${mark.kind} mark stands where its row is: ${mark.top} and ${at(index)}`);
    assert.ok(mark.height >= 3, "a mark is at least 3 pixels tall");
  }
  assert.equal(shape.marks[0].color, await token(page, "--prism-color-diff-removed", "background-color"));
  assert.equal(shape.marks[1].color, await token(page, "--prism-color-diff-added", "background-color"));
  assert.ok(shape.view && Math.abs(shape.view.top) <= 2, "the view box starts at the top");
  assert.ok(Math.abs(shape.view.height - (shape.box.height * shape.pane.clientHeight) / shape.pane.scrollHeight) <= 2, "the view box is as tall as the part in view");
  await pane(page).evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await repainted(page);
  shape = await stripShape(page);
  assert.ok(Math.abs(shape.view.top + shape.view.height - shape.box.height) <= 2, "the view box follows the scroll to the end");
  await treeRow(page, "strategy.ts").locator(":scope > a").first().click();
  await shown(page, "strategy.ts", STRATEGY_ROWS);
  await repainted(page);
  shape = await stripShape(page);
  assert.deepEqual(shape.marks.map((mark) => mark.kind), ["conflict", "conflict"], "a run of conflicting rows is one conflict mark");
  assert.equal(shape.marks[0].color, await token(page, "--prism-color-warning", "background-color"));
  await chooseVersion(page, 0);
  await waitFor(async () => (await versionChosen(page))[0] === "true" && await rows(page).count() === 11, 20000, "the base shown");
  await repainted(page);
  shape = await stripShape(page);
  assert.deepEqual(shape.marks, [], "a base's strip marks no change");
  assert.ok(shape.view, "a base's strip shows the part in view");
});

test("clause 11: clicking a mark in the strip scrolls the difference to the lines it stands for", TIMEOUT, async () => {
  const page = await codePage();
  await openFile(page, ["api", "src", "retry"], "long.ts", LONG_ROWS);
  await repainted(page);
  const inView = (index) => page.evaluate((index) => {
    const section = document.querySelector("#artifact section.code-place-file");
    const row = section.querySelectorAll("prism-code[rows] .prism-code-row")[index].querySelector(".prism-code-text").getBoundingClientRect();
    const head = section.querySelector(".code-place-head").getBoundingClientRect();
    return row.top >= head.bottom - 1 && row.bottom <= section.getBoundingClientRect().bottom + 1;
  }, index);
  const { firsts } = await stripShape(page);
  assert.equal(await inView(firsts.inserted), false, "the inserted line starts out of view");
  await marks(page).nth(2).click();
  await waitFor(() => inView(firsts.inserted), 10000, "the inserted line in view");
  assert.equal(await inView(firsts.line10), false);
  await marks(page).first().click();
  await waitFor(() => inView(firsts.line10), 10000, "line 10 in view");
});

test("clause 12: the trail names the open file by its repository, folders, and name, and the head names the file without its path", TIMEOUT, async () => {
  const page = await codePage();
  await openFile(page, ["api", "src", "retry"], "strategy.ts", STRATEGY_ROWS);
  const crumbs = await page.locator("#page-bar prism-breadcrumbs li.prism-breadcrumbs-item").evaluateAll((items) => items.map((item) => item.textContent.replace(/\s+/g, " ").trim()));
  assert.equal(crumbs[0], "Code");
  assert.equal(crumbs.at(-1), "api › src › retry › strategy.ts");
  assert.doesNotMatch(crumbs.join(" "), /code:api:/, "the trail shows no code link");
  assert.equal(await text(head(page).locator(".code-place-name")), "strategy.ts");
  assert.doesNotMatch(await text(head(page)), /src\/retry|api \//, "the head repeats no path");
});

test("clause 13: a file in the tree steps in one level further than the folder that holds it", TIMEOUT, async () => {
  const page = await codePage();
  await expand(page, "api", "src", "retry");
  const starts = await tree(page).evaluate((element) => Object.fromEntries(["api/src", "api/src/retry", "api/src/retry/backoff.ts", "api/README.md"].map((value) => {
    const item = [...element.querySelectorAll("prism-tree-item")].find((node) => node.getAttribute("value") === value);
    return [value, item.querySelector(":scope > .prism-tree-row .prism-tree-start").getBoundingClientRect().left];
  })));
  const step = starts["api/src/retry"] - starts["api/src"];
  assert.ok(step > 4, `a folder steps in under its folder: ${step}`);
  assert.ok(Math.abs(starts["api/src/retry/backoff.ts"] - starts["api/src/retry"] - step) <= 1, `a file steps in one level under its folder: ${JSON.stringify(starts)}`);
  assert.ok(Math.abs(starts["api/README.md"] - starts["api/src"]) <= 1, "a file beside folders lines up with them");
});

test("clause 14: the mockup comparison reads the file head's name, the code rows, and the strip, and the file view matches its approved mockups", { skip, timeout: 600000 }, async (context) => {
  const out = await mkdtemp(path.join(os.tmpdir(), "prism-code-file-view-"));
  context.after(() => rm(out, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [path.join(ROOT, "scripts/review-demo/code-compare.mjs"), "--out", out, "--scenes", "all,file", "--widths", "1440,390", "--themes", "light"], { cwd: ROOT, encoding: "utf8", timeout: 540000 });
  assert.equal(result.status, 0, `the comparison exits 0: ${result.stderr}${result.stdout}`);
  const wide = JSON.parse(await readFile(path.join(out, "all-1440-light.json"), "utf8"));
  const phone = JSON.parse(await readFile(path.join(out, "file-390-light.json"), "utf8"));
  for (const side of ["mockup", "app"]) {
    const file = wide[side].file;
    assert.deepEqual(file.head, { name: "strategy.ts", badges: ["api"] }, `the ${side}'s head names the file and its badge`);
    assert.equal(file.difference.length, STRATEGY_ROWS, `the ${side} lists every row`);
    assert.deepEqual(file.difference[1], { op: "del", before: "2", after: "", mark: "−", conflict: true });
    assert.deepEqual(file.difference[3], { op: "same", before: "3", after: "3", mark: "", conflict: false });
    assert.deepEqual(file.strip, ["conflict", "conflict"], `the ${side} lists the strip's marks`);
    assert.equal(file.notes.length, 1);
    assert.equal(phone[side].file.notes.length, 1, `the ${side}'s phone file view shows the conflict note`);
    assert.equal(phone[side].file.difference.length, STRATEGY_ROWS);
  }
});
