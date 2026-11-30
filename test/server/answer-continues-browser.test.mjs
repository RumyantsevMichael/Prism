import assert from "node:assert/strict";
import test from "node:test";
import { CLOUD_ENV, MACHINE, answerNow, askedGate, card } from "./fixtures/answer-continues.mjs";
import { contrastFailures, escapes, launch, openPage, reviewUrl, skip as noBrowser, waitForView } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §25, §32, §33.
// Contract: docs/plans/answer-continues-work/slice.md clause 12.
// The card of an answered gate says what continued its work and when, or why it did not continue with Try again, in both themes
// and inside its card.

const skip = process.platform === "win32" ? "the stub hosts are POSIX scripts" : noBrowser;
const REFUSAL = "Error: session cse_01LateGateCloudSession7 belongs to another account";

async function continued(t, wake) {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  await s.setWake(wake);
  assert.equal((await answerNow(review, id)).status, 200);
  await settled(async () => (await card(review, id))?.continuation, Boolean);
  return { review };
}

async function continuationLine(t, review, colorScheme) {
  const browser = await launch(t);
  const page = await openPage(browser, reviewUrl(review.base, "attention"), { colorScheme, viewport: { width: 1440, height: 900 } });
  await waitForView(page);
  const line = page.locator(".attention-detail [data-continuation]");
  await line.waitFor();
  return { page, line, text: (await line.innerText()).trim() };
}

for (const colorScheme of ["light", "dark"]) {
  test(`the card of a continued gate says what continued it, when, and where, ${colorScheme}`, { skip, timeout: 90000 }, async (t) => {
    const { review } = await continued(t, { code: 0 });
    const { page, line, text } = await continuationLine(t, review, colorScheme);
    assert.equal(await line.getAttribute("data-continuation"), "delivered");
    assert.match(text, new RegExp(`^Continued \\S.*: Woke the cloud session that asked on ${MACHINE}$`));
    assert.deepEqual(await contrastFailures(page, ".attention-detail [data-continuation]"), []);
    assert.deepEqual(page.errors, []);
  });

  test(`the card of a gate whose continuation failed says why and offers Try again, ${colorScheme}`, { skip, timeout: 90000 }, async (t) => {
    const { review } = await continued(t, { code: 1, stderr: REFUSAL });
    const { page, line, text } = await continuationLine(t, review, colorScheme);
    assert.equal(await line.getAttribute("data-continuation"), "failed");
    assert.equal(text, `The work did not continue: ${REFUSAL}`);
    await page.getByRole("button", { name: "Try again" }).waitFor();
    assert.deepEqual(await escapes(page, ".attention-detail"), []);
    assert.deepEqual(page.errors, []);
  });
}
