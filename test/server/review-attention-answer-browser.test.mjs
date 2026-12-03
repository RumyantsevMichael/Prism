import assert from "node:assert/strict";
import test from "node:test";
import { openPage, reviewUrl, skip, waitForView } from "./fixtures/kit-browser.mjs";
import { prepareAttention } from "./fixtures/places-attention.mjs";
import { placesDemo } from "./fixtures/places-browser.mjs";

// The decision area scrolls as one: the question and the answer scroll together in the detail, and neither scrolls inside itself.

// The detail keeps other items' sheets hidden beside the shown one, so the answer is the one outside a hidden sheet.
const SHOWN = ".attention-detail .gate-answer:not([hidden] .gate-answer)";
// The answer's submit button ends its Deliver group, after Withdraw.
const SEND = ".gate-answer-form .gate-deliver > .action-submit > [data-apply]";
// Makes the question and the answer tall, and reports which parts of the decision area scroll and whether Send can be scrolled into view.
const scrolling = (page) => page.evaluate(async ([shown, send]) => {
  const answer = document.querySelector(shown);
  const main = answer.closest(".gate-body").querySelector(".gate-main");
  const detail = answer.closest(".attention-detail");
  for (let index = 0; index < 25; index++) {
    const paragraph = document.createElement("p");
    paragraph.textContent = "A long context paragraph that keeps the question tall, so the detail scrolls. ".repeat(4);
    main.append(paragraph);
  }
  answer.querySelector("prism-field").value = "A line of a long answer.\n".repeat(60);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const scrollers = [detail, ...detail.querySelectorAll("*")].filter((node) => !node.closest("[hidden]") && /(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1 && !node.closest("prism-field"));
  const submit = answer.querySelector(send);
  submit.scrollIntoView({ block: "nearest", behavior: "instant" });
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const frame = detail.getBoundingClientRect();
  const button = submit.getBoundingClientRect();
  return { position: getComputedStyle(answer).position, scrollers: scrollers.map((node) => node.className), send: button.top >= frame.top - 1 && button.bottom <= frame.bottom + 1 };
}, [SHOWN, SEND]);

test("the decision area scrolls as one, with the question and the answer together, and Send stays reachable", { skip, timeout: 60000 }, async (context) => {
  const { base, browser } = await placesDemo(context, { prepare: prepareAttention });
  for (const width of [1440, 820]) {
    const page = await openPage(browser, reviewUrl(base, "attention"), { viewport: { width, height: 900 } });
    await waitForView(page);
    await page.locator(`${SHOWN} ${SEND}`).waitFor();
    assert.deepEqual(await scrolling(page), { position: "static", scrollers: ["attention-detail"], send: true }, `at ${width}px only the detail scrolls`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});
