import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { escapes, launch, openPage, serveProject, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { repainted } from "./fixtures/wait.mjs";

// A shrinking button shortens a name written in a strong as it shortens a span of text, so its avatar and trailing chevron stay inside a narrow button.

async function catalogPage(context, colorScheme) {
  await useAppDirectory(context);
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-kit-shrink-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), "## Paths\n- Plans: docs/plans/\n");
  const { base } = await serveProject(context, root);
  const page = await openPage(await launch(context), `${base}/kit/catalog`, { colorScheme });
  await page.waitForFunction(() => customElements.get("prism-button") !== undefined, null, { timeout: 5000 });
  return page;
}

for (const colorScheme of ["light", "dark"]) {
  test(`a shrinking button shortens its strong name and keeps its avatar and chevron inside, in the ${colorScheme} theme`, { skip }, async (context) => {
    const page = await catalogPage(context, colorScheme);
    const specimen = '#entry-prism-button [data-specimen="shrink-name"]';
    await page.locator(`${specimen} prism-button`).waitFor();
    await repainted(page);
    const layout = await page.evaluate((selector) => {
      const button = document.querySelector(`${selector} prism-button`);
      const box = button.getBoundingClientRect();
      const inside = (element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5;
      };
      const strong = button.querySelector("strong");
      const style = getComputedStyle(strong);
      return {
        narrowed: box.width <= button.parentElement.getBoundingClientRect().width + 0.5,
        avatar: inside(button.querySelector("prism-avatar")),
        chevron: inside(button.querySelector("prism-icon")),
        shortened: strong.scrollWidth > strong.clientWidth,
        ellipsis: style.textOverflow
      };
    }, specimen);
    assert.deepEqual(layout, { narrowed: true, avatar: true, chevron: true, shortened: true, ellipsis: "ellipsis" });
    assert.deepEqual(await escapes(page, specimen), []);
  });
}
