import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { isolateGit, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { skip as noBrowser } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { openInPanel, panel, project, tab } from "./fixtures/side-panel-notes.mjs";

// Where notes in the side panel draw around the document: a heading the panel scrolls to stops below the sticky document toolbar.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const LONG = "docs/plans/billing/long.md";
const LONG_DOC = `# Long plan\n\n${Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1} of the plan before its contract, long enough to wrap on a phone.`).join("\n\n")}\n\n## Contract\n\nThe contract follows.\n\n${Array.from({ length: 30 }, (_, index) => `Clause ${index + 1} of the contract.`).join("\n\n")}\n`;
const LINKS = "# Billing links\n\nRead [the contract](long.md#contract) first.\n";
const LINKS_PATH = "docs/plans/billing/links.md";

for (const width of [1440, 390]) {
  test(`at ${width} px a heading the panel scrolls to stops wholly below the document toolbar`, { skip: noBrowser, timeout: 180000 }, async (context) => {
    const { prism, review } = await project(context);
    await writeArtifact(prism, LONG, LONG_DOC);
    await writeArtifact(prism, LINKS_PATH, LINKS);
    const page = await tab(context, review, LINKS_PATH, { width });
    await openInPanel(page, "the contract");
    await panel(page).locator("prism-doc-toolbar prism-note-nav").waitFor({ timeout: 15000 });
    const place = () => page.evaluate(() => {
      const body = document.getElementById("side-panel-body");
      const toolbar = body.querySelector("prism-doc-toolbar").getBoundingClientRect();
      const heading = [...body.querySelectorAll("prism-doc h2")].find((element) => element.textContent.trim() === "Contract").getBoundingClientRect();
      return { toolbarBottom: toolbar.bottom, headingTop: heading.top, headingBottom: heading.bottom, bodyBottom: body.getBoundingClientRect().bottom, scrolled: body.scrollTop };
    });
    const at = await settled(place, (value) => value.scrolled > 0);
    assert.ok(at.scrolled > 0, "the panel scrolls to the heading");
    assert.ok(at.headingTop >= at.toolbarBottom, `the heading's top (${at.headingTop}) is below the toolbar's bottom (${at.toolbarBottom})`);
    assert.ok(at.headingBottom <= at.bodyBottom, "the heading is in view");
    const padding = await panel(page).evaluate((body) => getComputedStyle(body).scrollPaddingTop);
    assert.ok(Number.parseFloat(padding) >= at.toolbarBottom - (await panel(page).evaluate((body) => body.getBoundingClientRect().top)) - 1, "the body's scroll padding clears the toolbar for a control brought into view");
    assert.deepEqual(page.errors, []);
  });
}
