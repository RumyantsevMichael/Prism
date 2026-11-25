import assert from "node:assert/strict";
import test from "node:test";
import { startApp, stateFolder } from "./fixtures/personal-server.mjs";
import { launch, openPage, settle, skip as noBrowser } from "./fixtures/kit-browser.mjs";
import { POSIX, RELEASE, harnessMachine, pageUrl, readmeInstall, seedSetup, writeSession } from "./fixtures/harness-tools.mjs";

// Settings shows each harness that the personal server lists with the Prism plugin it has and the change it offers, and the page offers
// to align plugins of another release after an update or when it finds one, changing nothing until the person confirms.

const skip = noBrowser || (POSIX ? false : "the stub harnesses and dialogs are POSIX scripts");
const OLD = "0.0.1";

async function opened(context, machine, { setup = null, writable = true } = {}) {
  const folder = await stateFolder(context);
  if (setup) await seedSetup(folder, setup);
  const discovery = await startApp(folder, machine.env);
  const url = writable ? `${pageUrl(discovery)}#write=${encodeURIComponent(await writeSession(discovery))}` : pageUrl(discovery);
  const browser = await launch(context);
  const page = await openPage(browser, url);
  await settle(page);
  return { page, discovery, folder };
}

async function harnessesSection(page) {
  await page.locator("#statusbar").getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.waitFor();
  await dialog.getByRole("treeitem", { name: "Harnesses" }).click();
  await settle(page);
  return dialog.getByRole("region", { name: "Harnesses" });
}

const rowOf = (section, name) => section.locator("prism-row").filter({ hasText: name });

test("§12 Settings lists each harness in the route's order with its folder, its release, and the change it offers", { skip, timeout: 120000 }, async (context) => {
  const machine = await harnessMachine(context);
  await machine.setState("claude", readmeInstall(OLD));
  await machine.setState("codex", readmeInstall(RELEASE));
  const { page } = await opened(context, machine);
  const section = await harnessesSection(page);
  const rows = section.locator("prism-row");
  assert.equal(await rows.count(), 2);
  const claude = rowOf(section, "Claude Code");
  const text = await claude.innerText();
  assert.ok(text.includes(machine.folders["claude-code"]), text);
  assert.ok(text.includes(`Release ${OLD}`), text);
  assert.ok(text.includes(`This harness has the Prism plugin of release ${OLD}, and this app runs release ${RELEASE}.`), text);
  assert.equal(await claude.getByRole("button", { name: `Align to release ${RELEASE}` }).count(), 1);
  const codex = rowOf(section, "Codex");
  assert.ok((await codex.innerText()).includes(`Release ${RELEASE}`));
  assert.equal(await codex.getByRole("button").count(), 0, "an aligned harness offers no change");
  assert.equal(await section.getByRole("button", { name: "Set up every harness" }).count(), 0, "one change offers no button for all");
});

test("§12 the section draws whatever harnesses the route lists, and offers one button for several changes", { skip, timeout: 120000 }, async (context) => {
  const machine = await harnessMachine(context);
  const { page } = await opened(context, machine);
  const listed = {
    release: RELEASE, updatedFrom: null, offer: false,
    harnesses: [
      { id: "claude-code", name: "Claude Code", folder: "/home/you/.claude", state: "not-installed", plugin: null, installedByPrism: false, reason: null, change: { to: RELEASE, commands: [["claude", "plugin", "install", "prism@prism"]] } },
      { id: "codex", name: "Codex", folder: "/home/you/.codex", state: "unavailable", plugin: null, installedByPrism: false, reason: "Codex was not found: no codex executable on PATH.", change: null },
      { id: "gemini-cli", name: "Gemini CLI", folder: "/home/you/.gemini", state: "unreadable", plugin: null, installedByPrism: false, reason: "Prism cannot read which Prism plugin Gemini CLI has: its plugin list is not JSON.", change: null },
      { id: "opencode", name: "OpenCode", folder: "/home/you/.opencode", state: "other-release", plugin: { release: OLD, enabled: false }, installedByPrism: true, reason: null, change: { to: RELEASE, commands: [["opencode", "plugin", "update"]] } }
    ]
  };
  await page.route("**/api/harnesses", (route) => route.request().method() === "GET" ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(listed) }) : route.continue());
  const section = await harnessesSection(page);
  assert.deepEqual(await section.locator("prism-row").evaluateAll((rows) => rows.map((row) => row.dataset.harness)), ["claude-code", "codex", "gemini-cli", "opencode"]);
  assert.ok((await rowOf(section, "Claude Code").innerText()).includes("Not installed"));
  assert.equal(await rowOf(section, "Claude Code").getByRole("button", { name: `Install release ${RELEASE}` }).count(), 1);
  const codex = await rowOf(section, "Codex").innerText();
  assert.ok(codex.includes("Not found") && codex.includes("Codex was not found: no codex executable on PATH."), codex);
  assert.ok((await rowOf(section, "Gemini CLI").innerText()).includes("Cannot read"));
  const other = await rowOf(section, "OpenCode").innerText();
  assert.ok(other.includes(`Release ${OLD}`) && other.includes("It is turned off in OpenCode.") && other.includes("Installed by Prism."), other);
  assert.equal(await section.getByRole("button", { name: "Set up every harness" }).count(), 1);
});

test("§12 aligning a harness waits for the confirmation outside the browser and then shows the result in its row", { skip, timeout: 120000 }, async (context) => {
  const machine = await harnessMachine(context);
  await machine.setState("claude", readmeInstall(OLD));
  const { page } = await opened(context, machine);
  const section = await harnessesSection(page);
  await rowOf(section, "Claude Code").getByRole("button", { name: `Align to release ${RELEASE}` }).click();
  const done = rowOf(section, "Claude Code").getByText(`Claude Code now has the Prism plugin of release ${RELEASE}; start a new Claude Code session to use it.`);
  await done.waitFor();
  assert.equal(machine.dialogs().length, 1);
  assert.ok((await rowOf(section, "Claude Code").innerText()).includes(`Release ${RELEASE}`));
  assert.equal(await rowOf(section, "Claude Code").getByRole("button", { name: `Align to release ${RELEASE}` }).count(), 0);
});

test("§12 a cancelled confirmation shows its message and leaves the harness as it was", { skip, timeout: 120000 }, async (context) => {
  const machine = await harnessMachine(context, { dialog: { code: 1 } });
  await machine.setState("claude", readmeInstall(OLD));
  const { page } = await opened(context, machine);
  const section = await harnessesSection(page);
  await rowOf(section, "Claude Code").getByRole("button", { name: `Align to release ${RELEASE}` }).click();
  await section.getByRole("alert").filter({ hasText: "You cancelled the change in the confirmation, so no harness changed." }).waitFor();
  assert.equal(machine.state("claude").plugin.release, OLD);
  assert.ok((await rowOf(section, "Claude Code").innerText()).includes(`Release ${OLD}`));
});

test("§12 a tab that can only read says so and offers no change", { skip, timeout: 120000 }, async (context) => {
  const machine = await harnessMachine(context);
  await machine.setState("claude", readmeInstall(OLD));
  const { page } = await opened(context, machine, { writable: false });
  const section = await harnessesSection(page);
  await section.getByRole("note").filter({ hasText: "This tab can only read." }).waitFor();
  assert.equal(await section.getByRole("button", { name: `Align to release ${RELEASE}` }).count(), 0);
  assert.equal(await page.locator("#banners prism-banner[data-harness-offer]:not([hidden])").count(), 0);
});

test("§13 after an update the page offers to align each harness of another release, opens Harnesses, and Not now hides the offer for this release", { skip, timeout: 120000 }, async (context) => {
  const machine = await harnessMachine(context);
  await machine.setState("claude", readmeInstall(OLD));
  await machine.setState("codex", readmeInstall(RELEASE));
  const { page } = await opened(context, machine, { setup: { release: OLD, updatedFrom: null, dismissed: null, installed: {} } });
  const banner = page.locator("#banners prism-banner[data-harness-offer]");
  await banner.waitFor();
  assert.equal(await banner.getAttribute("heading"), `Prism updated from release ${OLD} to release ${RELEASE}`);
  const text = await banner.innerText();
  assert.ok(text.includes(`Claude Code has release ${OLD}.`), text);
  assert.ok(!text.includes("Codex has release"), "an aligned harness is not listed");
  await banner.getByRole("button", { name: "Review harnesses" }).click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("region", { name: "Harnesses" }).waitFor();
  await page.keyboard.press("Escape");
  await banner.getByRole("button", { name: "Not now" }).click();
  await banner.waitFor({ state: "hidden" });
  await page.reload();
  await settle(page);
  assert.equal(await page.locator("#banners prism-banner[data-harness-offer]:not([hidden])").count(), 0, "the dismissal holds after a reload");
});

test("§13 a harness found on another release without an update is offered under its own heading, and none is offered when all are aligned", { skip, timeout: 120000 }, async (context) => {
  const machine = await harnessMachine(context);
  await machine.setState("claude", readmeInstall(OLD));
  const { page } = await opened(context, machine);
  const banner = page.locator("#banners prism-banner[data-harness-offer]");
  await banner.waitFor();
  assert.equal(await banner.getAttribute("heading"), "A harness has another release of the Prism plugin");
  const aligned = await harnessMachine(context);
  await aligned.setState("claude", readmeInstall(RELEASE));
  const second = await opened(context, aligned);
  assert.equal(await second.page.locator("#banners prism-banner[data-harness-offer]:not([hidden])").count(), 0);
});
