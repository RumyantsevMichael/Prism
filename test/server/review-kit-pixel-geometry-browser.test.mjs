import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { launch, openPage, serveProject, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { repainted } from "./fixtures/wait.mjs";

// An icon centered in a kit control lands on whole pixels at every density, so a glyph such as a plus stays centered in its button;
// two initials stay on one line in the smallest avatar, and a keycap draws one even stroke on every side.

async function catalog(context) {
  await useAppDirectory(context);
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-kit-geometry-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), "## Paths\n- Plans: docs/plans/\n");
  const { base } = await serveProject(context, root);
  const browser = await launch(context);
  const page = await openPage(browser, `${base}/kit/catalog`);
  await page.waitForFunction(() => customElements.get("prism-button") !== undefined, null, { timeout: 5000 });
  return page;
}

const SIZES = ["xs", "sm", ""];
const CONTROLS = ["sm", ""];

test("kit icons sit on whole pixels inside controls, initials stay on one line, and a keycap's strokes are even, at both densities", { skip, timeout: 60000 }, async (context) => {
  const page = await catalog(context);
  for (const density of ["compact", "comfortable"]) {
    const html = CONTROLS.flatMap((control) => SIZES.map((size) => `<prism-button variant="ghost"${control ? ` size="${control}"` : ""} label="Add" data-case="button ${control || "md"} icon ${size || "md"}"><prism-icon name="plus"${size ? ` size="${size}"` : ""}></prism-icon></prism-button>`)).join("")
      + '<prism-avatar size="sm" kind="person" name="Sam Ortiz"></prism-avatar><prism-avatar kind="person" name="William Wong"></prism-avatar><prism-kbd>Esc</prism-kbd>';
    await page.evaluate(([html, density]) => {
      document.documentElement.dataset.density = density;
      document.querySelector("#fixture")?.remove();
      const region = document.createElement("div");
      region.id = "fixture";
      region.style.cssText = "position: absolute; left: 0; top: 0; display: flex; gap: 8px; align-items: center";
      region.innerHTML = html;
      document.body.prepend(region);
    }, [html, density]);
    await repainted(page);
    const found = await page.evaluate(() => {
      const whole = (value) => Math.abs(value - Math.round(value)) < 0.01;
      const offsets = [...document.querySelectorAll("#fixture [data-case]")].map((button) => {
        const box = button.getBoundingClientRect();
        const icon = button.querySelector("prism-icon").getBoundingClientRect();
        const values = [icon.left - box.left, icon.top - box.top, icon.width, icon.height, box.width, box.height];
        return values.every(whole) ? null : `${button.dataset.case}: ${values.map((value) => Math.round(value * 100) / 100).join(", ")}`;
      }).filter(Boolean);
      const avatars = [...document.querySelectorAll("#fixture prism-avatar")].map((avatar) => {
        const face = avatar.shadowRoot.querySelector("[part~=face]");
        const range = document.createRange();
        range.selectNodeContents(face.querySelector(".initials"));
        const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
        return lines.size <= 1 ? null : `${avatar.getAttribute("name")} wraps`;
      }).filter(Boolean);
      const key = getComputedStyle(document.querySelector("#fixture prism-kbd").shadowRoot.querySelector("kbd"));
      return { offsets, avatars, strokes: [key.borderTopWidth, key.borderBottomWidth] };
    });
    assert.deepEqual(found.offsets, [], `${density}: every icon sits on whole pixels`);
    assert.deepEqual(found.avatars, [], `${density}: initials stay on one line`);
    assert.equal(found.strokes[0], found.strokes[1], `${density}: the keycap's top and bottom strokes match`);
  }
  assert.deepEqual(page.errors, []);
});
