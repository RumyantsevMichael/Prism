import assert from "node:assert/strict";
import { launch, openPage, reviewUrl, settle } from "./kit-browser.mjs";
import { settingsWorkspace } from "./workspace-settings.mjs";

// The workspace settings window in the review app, on a store workspace whose repositories Prism keeps clones of.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 31 to 50.

export const READ_ONLY = "This tab can only read. To make changes, run prism review in this project, or ask the agent to present the review.";
export const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
export const escaped = (value) => new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

/**
 * The settings workspace of workspace-settings.mjs, open in a browser on its attention page, writable through the app's write grant unless writable is false.
 * It returns the workspace's fields and { base, page, browser, window(), region(), openSelector(), openWindow(), openSection(), note() }.
 */
export async function settingsPage(context, { width = 1440, colorScheme = "light", writable = true, ...options } = {}) {
  const browser = await launch(context);
  const page = await openPage(browser, "about:blank", { viewport: { width, height: 900 }, colorScheme });
  // The app gives one write grant at its opening, so a writable page takes it and the tests write with the page's own session.
  // A page that is not writable leaves the grant to the tests' own requests.
  const session = async (prism) => {
    if (!writable) return prism.grant();
    const presented = await prism.control("present", { method: "POST", body: { open: true, acceptsGrant: true } });
    assert.equal(presented.status, 200, presented.body);
    const exchanged = page.waitForResponse((response) => response.url().endsWith("/api/write-session"));
    await page.goto(`${prism.viewer}/#write=${presented.json.writeGrant}`);
    const answer = await exchanged;
    assert.equal(answer.status(), 200);
    return { "X-Prism-Write": (await answer.json()).token };
  };
  const workspace = await settingsWorkspace(context, { ...options, session });
  const { prism, id } = workspace;
  const base = `${prism.viewer}/w/${id}`;
  await page.goto(reviewUrl(base, "attention"));
  await settle(page);
  const window = () => page.getByRole("dialog", { name: "Workspace settings" });
  const region = (name) => window().getByRole("region", { name, exact: true });
  const openSelector = async () => {
    await page.waitForFunction(() => document.getElementById("project-button")?.hasAttribute("disabled") === false);
    await page.locator("#project-button").click();
  };
  const openWindow = async (name = workspace.store.name) => {
    await openSelector();
    await page.locator("#project-menu").getByRole("button", { name: `Settings of ${name}`, exact: true }).click();
    await window().waitFor();
  };
  const openSection = async (item, tree = item === "Project" || item === "Repositories" ? "Sections" : "Repositories") => {
    if (!(await window().isVisible())) await openWindow();
    const items = window().getByRole("tree", { name: tree, exact: true }).getByRole("treeitem", { name: item, exact: true });
    if (!(await items.isVisible())) await window().getByRole("button", { name: "All sections", exact: true }).click();
    await items.click();
    await region(item).waitFor();
    return region(item);
  };
  const note = () => text(window().locator("[slot=footer-note]"));
  return { ...workspace, base, browser, page, window, region, openSelector, openWindow, openSection, note };
}
