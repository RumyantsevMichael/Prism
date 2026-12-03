import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { isolateGit } from "./fixtures/workspace-view.mjs";
import { launch, skip } from "./fixtures/kit-browser.mjs";
import { open, placeButton } from "./fixtures/places-browser.mjs";
import { codeWorkspace } from "./fixtures/code-place.mjs";

// Requirements: docs/requirements/code-place.md §1.
// Contract: docs/plans/code-place/slice.md clause 1, through the review page of a workspace in a browser.
// It has a file of its own, since the review app finds its folder through the process's environment, which a second app in the same process takes over:
// beside the shared workspace of the other Code place browser tests, the first app's store sync would then look in the second app's folder and fail.
const environment = await isolateGit();

const cleanups = [];
const suite = { after: (cleanup) => cleanups.push(cleanup) };
// The app and the browser close before their Git settings and data folder go, since Windows refuses to delete a file that a running Git process holds.
test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(environment, { recursive: true, force: true });
});
const TIMEOUT = { skip, timeout: 600000 };

test("clause 1: a workspace whose store registers no repository has no Code place", TIMEOUT, async () => {
  const empty = await codeWorkspace(suite, { repositories: [] });
  const browser = await launch(suite);
  const page = await open(browser, `${empty.prism.viewer}/w/${empty.id}`, "roadmap");
  assert.equal(await placeButton(page, "Code").count(), 0);
  assert.equal(await placeButton(page, "History").count(), 1);
});
