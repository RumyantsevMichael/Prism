import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { adrFile, checkout, commitFiles, isolateGit, ok, refused, requirementFile, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// A reader of a stored artifact follows each of its links by the location the read resolves for it, whichever scope holds the target, and a writer hears of a link that names nothing.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = [
  "# Billing plan",
  "",
  "Decision: [Bill monthly](../../ADRs/billing/monthly.md).",
  "Requirements: [billing.md§1](../../requirements/billing.md#1) and [shared](../../requirements/shared.md).",
  "Kept: [tests](kept-tests.json) and [gone](missing.md).",
  ""
].join("\n");

async function stores(context) {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  const web = await checkout(place, "web");
  const prism = await server(context, place, api);
  const other = await server(context, place, web);
  await writeArtifact(prism, "docs/requirements/billing.md", requirementFile("Billing"), { scope: "repository" });
  await writeArtifact(prism, "docs/ADRs/billing/monthly.md", adrFile("Bill monthly"), { scope: "repository" });
  await writeArtifact(prism, "docs/requirements/shared.md", requirementFile("Shared"), { scope: "repository" });
  await writeArtifact(other, "docs/requirements/shared.md", requirementFile("Shared"), { scope: "repository" });
  // A frozen file that the checkout keeps beside a plan, committed after the store took the checkout's artifacts.
  await commitFiles(api, { "docs/plans/billing/kept-tests.json": "[]\n" });
  return { prism };
}

test("a workspace plan's checkout-style links resolve to the one repository scope that holds each target, and several holders are ambiguous", async (context) => {
  const { prism } = await stores(context);
  const written = await writeArtifact(prism, "docs/plans/billing/slice.md", PLAN, { scope: "workspace" });
  const read = ok(await prism.call("get_artifact", { path: "docs/plans/billing/slice.md" }));
  assert.equal(read.location, "plans/billing/slice.md");
  const byHref = Object.fromEntries(read.links.map((link) => [link.href, link]));
  assert.deepEqual(byHref["../../ADRs/billing/monthly.md"], { line: 3, href: "../../ADRs/billing/monthly.md", location: "repositories/api/adrs/billing/monthly.md", scope: "api", path: "docs/ADRs/billing/monthly.md" });
  assert.equal(byHref["../../requirements/billing.md#1"].location, "repositories/api/requirements/billing.md");
  assert.deepEqual(byHref["../../requirements/shared.md"], { line: 4, href: "../../requirements/shared.md", location: null, reason: "ambiguous", candidates: ["repositories/api/requirements/shared.md", "repositories/web/requirements/shared.md"] });
  assert.deepEqual(byHref["kept-tests.json"], { line: 5, href: "kept-tests.json", file: "docs/plans/billing/kept-tests.json", repository: "api", exists: true }, "a file the checkout keeps beside a plan is followed there");
  assert.deepEqual(byHref["missing.md"], { line: 5, href: "missing.md", location: null, reason: "not_found" });
  // The followed location reads the target, as an agent reads it.
  assert.equal(ok(await prism.call("get_artifact", { location: byHref["../../ADRs/billing/monthly.md"].location })).scope.label, "api");
  // The write stood and named the links a reader cannot follow.
  assert.deepEqual(written.unresolvedLinks.map((link) => [link.href, link.reason]), [["../../requirements/shared.md", "ambiguous"], ["missing.md", "not_found"]]);
});

test("a read lists only the links of the lines it returns", async (context) => {
  const { prism } = await stores(context);
  await writeArtifact(prism, "docs/plans/billing/slice.md", PLAN, { scope: "workspace" });
  const first = ok(await prism.call("get_artifact", { path: "docs/plans/billing/slice.md", limit: 3 }));
  assert.deepEqual(first.links.map((link) => link.href), ["../../ADRs/billing/monthly.md"]);
  const rest = ok(await prism.call("get_artifact", { path: "docs/plans/billing/slice.md", offset: first.nextOffset }));
  assert.deepEqual(rest.links.map((link) => link.line), [4, 4, 5, 5]);
});

test("a write whose links all resolve carries no unresolvedLinks", async (context) => {
  const { prism } = await stores(context);
  const written = await writeArtifact(prism, "docs/plans/billing/slice.md", "# Plan\n\n[Bill monthly](../../ADRs/billing/monthly.md)\n", { scope: "workspace" });
  assert.equal(written.unresolvedLinks, undefined);
});

test("a path in the form of a store location is pointed at location, and any other non-artifact path at the read's links", async (context) => {
  const { prism } = await stores(context);
  const located = refused(await prism.call("get_artifact", { path: "repositories/api/adrs/billing/monthly.md" }), "not_an_artifact");
  assert.match(located.message, /read it with location "repositories\/api\/adrs\/billing\/monthly\.md" instead of path/);
  const followed = refused(await prism.call("get_artifact", { path: "ADRs/billing/monthly.md" }), "not_an_artifact");
  assert.match(followed.message, /follow that link by the location that the artifact's read lists for it under links/);
});
