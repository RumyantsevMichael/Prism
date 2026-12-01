import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { checkout, closeServers, git, isolateGit, ok, requirementFile, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { escapes, launch, settle, skip as noBrowser } from "./fixtures/kit-browser.mjs";
import { repainted, settled } from "./fixtures/wait.mjs";
import { defer } from "./fixtures/teardown.mjs";

// Contract clauses 3, 31 to 39, 41, and 48 of the notes on documents design: the document page shows each note at its block.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";
const DOC = "# Billing\n\nInvoices go out late.\n\n- First item.\n- Second item.\n\nRequirement: The system shall send invoices on the first day.\n";
const SESSION = "7b1d7e2a-6c3f-4a8e-9d21-7f0c3b9e4a16";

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
  const prism = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: SESSION }, client: { name: "claude-code", version: "2.1.330" } });
  const review = await reviewBrowser(context, api);
  const close = review.close.bind(review);
  let closing = null;
  review.close = () => (closing ??= close());
  defer(context, () => review.close());
  const roadmap = ok(await prism.call("get_roadmap", {}));
  ok(await prism.call("update_roadmap", { expectedRevision: roadmap.revision ?? null, operations: [{ op: "add_initiative", id: "billing", title: "Billing on time", intent: "Send invoices on time.", band: "Next" }] }));
  const written = await writeArtifact(prism, PLAN, DOC);
  return { place, prism, review, version: written.version };
}

async function tab(context, review, ref, { width = 1440, colorScheme = "light" } = {}) {
  const browser = await launch(context);
  const tabContext = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, hasTouch: width < 500 });
  await tabContext.addInitScript((token) => sessionStorage.setItem("prism-write-session", token), review.writeHeaders["X-Prism-Write"]);
  const page = await tabContext.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  await page.goto(`${review.baseUrl.replace(/\/$/, "")}/review?artifact=${encodeURIComponent(ref)}`);
  await settle(page);
  await page.locator("prism-doc [data-block]").first().waitFor({ timeout: 15000 });
  return page;
}
const write = (prism, version, line, text, extra = {}) => prism.call("update_notes", { path: PLAN, operations: [{ op: "write", version, line, text }], ...extra }).then(ok).then((result) => result.results[0].note);
// The data-block index of the block element that a note element directly follows, skipping other notes of that block.
const blockBefore = (page, text) => page.evaluate((text) => {
  const note = [...document.querySelectorAll("prism-note")].find((element) => element.textContent.includes(text));
  let node = note?.previousElementSibling;
  while (node && node.tagName === "PRISM-NOTE") node = node.previousElementSibling;
  return node?.closest("[data-block]")?.getAttribute("data-block") ?? null;
}, text);

for (const [width, colorScheme] of [[1440, "light"], [1440, "dark"], [390, "light"]]) {
  test(`clauses 3, 31, 32, and 33 at ${width} px ${colorScheme}: each note shows right after its block with its author, and the review card counts notes instead of listing comments`, { skip: noBrowser, timeout: 120000 }, async (context) => {
    const { prism, review, version } = await project(context);
    await write(prism, version, 3, "How late? ".repeat(60) + "https://example.invalid/a-very-long-unbroken-link-that-must-wrap-inside-the-note-and-never-push-the-page-wider-than-the-window", { initiative: "billing" });
    await write(prism, version, 8, "Which day exactly?");
    const page = await tab(context, review, PLAN, { width, colorScheme });
    assert.deepEqual(await page.locator("prism-doc [data-block]").evaluateAll((elements) => elements.map((element) => element.getAttribute("data-block"))), ["0", "1", "2", "3", "4"]);
    assert.equal(await blockBefore(page, "How late?"), "1");
    assert.equal(await blockBefore(page, "Which day exactly?"), "4");
    const author = await page.locator("prism-note").first().innerText();
    assert.match(author, /Billing on time/, "an agent note names its work item");
    assert.ok(await page.locator("prism-note").first().getByRole("link", { name: /Session/ }).count(), "an agent note links to its session");
    for (const name of ["Reply", "Mark addressed"]) assert.ok(await page.locator("prism-note").first().getByRole("button", { name }).count(), `${name} shows`);
    assert.equal(await page.locator("[data-comment-form]").count(), 0, "the comment form is gone");
    assert.match(await page.locator(".artifact-review").innerText(), /2 open/);
    assert.deepEqual(await escapes(page, "prism-doc"), [], "long notes wrap inside the window");
    assert.deepEqual(page.errors, []);
  });
}

test("clauses 34 and 35: an addressed note shows collapsed until opened, and a changed note shows Text changed since with its earlier text folded", { skip: noBrowser, timeout: 120000 }, async (context) => {
  const { prism, review, version } = await project(context);
  const addressed = await write(prism, version, 5, "Sort the items.");
  ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "set_state", note: addressed, state: "addressed" }] }));
  await write(prism, version, 3, "How late?");
  await writeArtifact(prism, PLAN, DOC.replace("Invoices go out late.", "Invoices go out late every month."), { expectedVersion: version });
  const page = await tab(context, review, PLAN);
  const collapsed = page.locator("prism-note[collapsed]");
  assert.equal(await collapsed.count(), 1);
  assert.match(await collapsed.innerText(), /Sort the items\./);
  await collapsed.getByRole("button", { name: "Open the whole thread" }).click();
  await repainted(page);
  assert.ok(await page.locator("prism-note", { hasText: "Sort the items." }).getByRole("button", { name: "Reopen" }).count());
  const changed = page.locator("prism-note[changed]");
  assert.match(await changed.innerText(), /Text changed since/);
  assert.equal(await changed.getByText("Invoices go out late.", { exact: true }).isVisible(), false, "the earlier text is folded by default");
});

test("clause 36: notes whose text is gone show after the document under their own heading, with the text they were written on", { skip: noBrowser, timeout: 120000 }, async (context) => {
  const { prism, review, version } = await project(context);
  await write(prism, version, 5, "On the first item.");
  await writeArtifact(prism, PLAN, DOC.replace("- First item.\n", ""), { expectedVersion: version });
  const page = await tab(context, review, PLAN);
  const section = page.locator("section", { has: page.getByRole("heading", { name: "Notes whose text is gone" }) });
  assert.match(await section.innerText(), /On the first item\./);
  assert.match(await section.innerText(), /First item\./);
  const after = await page.evaluate(() => {
    const doc = document.querySelector("prism-doc");
    const heading = [...document.querySelectorAll("h2, h3")].find((element) => element.textContent.includes("Notes whose text is gone"));
    return Boolean(doc && heading && doc.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  assert.equal(after, true);
});

test("clause 37: a diagram view shows its notes after the whole view and offers Add note only on the whole view", { skip: noBrowser, timeout: 120000 }, async (context) => {
  const { prism, review } = await project(context);
  const file = "docs/plans/billing/model.puml";
  const written = await writeArtifact(prism, file, "@startuml\nclass Invoice\n@enduml\n");
  ok(await prism.call("update_notes", { path: file, operations: [{ op: "write", version: written.version, line: 2, text: "Add the payer." }] }));
  const browser = await launch(context);
  const tabContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await tabContext.addInitScript((token) => sessionStorage.setItem("prism-write-session", token), review.writeHeaders["X-Prism-Write"]);
  const page = await tabContext.newPage();
  await page.goto(`${review.baseUrl.replace(/\/$/, "")}/review?artifact=${encodeURIComponent(file)}`);
  await settle(page);
  await page.locator("prism-note").waitFor({ timeout: 20000 });
  assert.equal(await page.locator("[data-block]").count(), 1);
  assert.equal(await page.getByRole("button", { name: /Add a note/ }).count(), 1);
});

test("clauses 38, 40, and 41: Add note opens a composer under its block whose Mention picker lists kinds first, and sending stores the note with its mention", { skip: noBrowser, timeout: 120000 }, async (context) => {
  const { prism, review } = await project(context);
  const page = await tab(context, review, PLAN);
  const block = page.locator("prism-doc [data-block='4']");
  await block.hover();
  await block.getByRole("button", { name: /Add a note/ }).click();
  await repainted(page);
  const composer = page.locator("prism-doc textarea");
  await composer.fill("Name the day in the contract.");
  await page.getByRole("button", { name: "Mention" }).click();
  const dialog = page.getByRole("dialog", { name: "Mention" });
  await dialog.getByRole("option", { name: /Work item/ }).click();
  await dialog.getByRole("option", { name: "Billing on time" }).click();
  await page.getByRole("button", { name: "Add note" }).click();
  const stored = await settled(async () => ok(await prism.call("get_artifact", { path: PLAN })).notes, (notes) => notes.length === 1);
  assert.equal(stored[0].text, "Name the day in the contract.");
  assert.equal(stored[0].block.index, 4);
  assert.deepEqual(stored[0].mentions, [{ kind: "item", id: "billing" }]);
  assert.equal(stored[0].author.name, "Ada Reviewer");
});

test("clause 38: on a touch screen a tap on a block shows its Add note control", { skip: noBrowser, timeout: 120000 }, async (context) => {
  const { review } = await project(context);
  const page = await tab(context, review, PLAN, { width: 390 });
  const block = page.locator("prism-doc [data-block='1']");
  await block.tap();
  await repainted(page);
  assert.equal(await block.getByRole("button", { name: /Add a note/ }).isVisible(), true);
});

test("clause 39: an edited note shows Edited and its earlier text on request", { skip: noBrowser, timeout: 120000 }, async (context) => {
  const { prism, review, version } = await project(context);
  const id = await write(prism, version, 3, "First words.");
  ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "edit", note: id, text: "Second words." }] }));
  const page = await tab(context, review, PLAN);
  const note = page.locator("prism-note", { hasText: "Second words." });
  assert.match(await note.innerText(), /Edited/);
  assert.equal(await note.getByText("First words.").isVisible(), false);
  await note.getByText(/Edited/).first().click();
  await repainted(page);
  assert.equal(await note.getByText("First words.").isVisible(), true);
});

test("clause 48: an approval gate on a file with open notes shows how many are open beside its answer controls and still lets the person approve", { skip: noBrowser, timeout: 120000 }, async (context) => {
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
  assert.match(await card.innerText(), /2 notes are still open|2 open notes/);
  assert.ok(await card.getByRole("link", { name: /notes|Read them/ }).count(), "the count links to the notes");
  assert.equal(await card.getByRole("radio", { name: /Approve/ }).isDisabled(), false);
});
