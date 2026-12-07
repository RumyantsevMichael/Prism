import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { rm } from "node:fs/promises";
import test from "node:test";
import { alias, bareRemote, eventually, isolateGit, networkStore, place, startApp, storeCheckout, workspaceId } from "./fixtures/workspace-view.mjs";
import { launch, shownTooltip, skip } from "./fixtures/kit-browser.mjs";
import { open } from "./fixtures/places-browser.mjs";
import { repainted } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/workspace-view.md §40, §41.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 1 and 7, through the Code place of a workspace in a browser.
// Each test names the clauses it checks at the start of its title.
const environment = await isolateGit();

const cleanups = [];
const suite = { after: (cleanup) => cleanups.push(cleanup) };
// The app and the browser close before their Git settings and data folder go, since Windows refuses to delete a file that a running Git process holds.
test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(environment, { recursive: true, force: true });
});
const TIMEOUT = { skip, timeout: 600000 };

const tree = (page) => page.getByRole("tree", { name: "Files of every repository" });
const treeRow = (page, name) => tree(page).getByRole("treeitem", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) }).first();
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const flat = (value) => String(value).replace(/\s+/g, " ").trim();

/**
 * A smart HTTP Git remote for the bare repositories in root that holds every request until release() is called, as a host that accepts a connection
 * and answers late does, so a first clone stays under way for as long as the test needs: { url(name), release(), requests() }.
 */
async function heldRemote(root) {
  const waiting = [];
  let released = false;
  let seen = 0;
  const serve = (request, response) => {
    const address = new URL(request.url, "http://127.0.0.1");
    const backend = spawn("git", ["http-backend"], { env: {
      ...process.env,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: address.pathname,
      QUERY_STRING: address.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers["content-type"] ?? "",
      HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
      HTTP_GIT_PROTOCOL: request.headers["git-protocol"] ?? "",
      GIT_PROTOCOL: request.headers["git-protocol"] ?? "",
      REMOTE_ADDR: "127.0.0.1"
    } });
    request.pipe(backend.stdin);
    let head = Buffer.alloc(0);
    let started = false;
    backend.stdout.on("data", (chunk) => {
      if (started) return void response.write(chunk);
      head = Buffer.concat([head, chunk]);
      const text = head.toString("latin1");
      const crlf = text.indexOf("\r\n\r\n");
      const lf = text.indexOf("\n\n");
      const end = crlf >= 0 && (lf < 0 || crlf < lf) ? { at: crlf, length: 4 } : lf >= 0 ? { at: lf, length: 2 } : null;
      if (!end) return;
      started = true;
      let status = 200;
      const headers = {};
      for (const line of text.slice(0, end.at).split(/\r?\n/)) {
        const colon = line.indexOf(":");
        if (colon < 0) continue;
        const name = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (name.toLowerCase() === "status") status = Number.parseInt(value, 10);
        else headers[name] = value;
      }
      response.writeHead(status, headers);
      response.write(head.subarray(end.at + end.length));
    });
    backend.stdout.on("end", () => response.end());
    backend.on("error", () => response.destroy());
  };
  const server = http.createServer((request, response) => {
    seen += 1;
    if (released) serve(request, response);
    else waiting.push(() => serve(request, response));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  suite.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  const { port } = server.address();
  return {
    url: (name) => `http://127.0.0.1:${port}/${name}`,
    release() {
      released = true;
      for (const next of waiting.splice(0)) next();
    },
    requests: () => seen
  };
}

// A store workspace that registers api, whose code remote answers at once, and one more repository whose remote the caller names; nothing turns code content on.
async function workspace(name, remoteOf) {
  const where = await place(suite);
  const store = await networkStore(where);
  alias("https://github.com/acme/api.git", await bareRemote(where.parent, "api-code.git", { files: { "src/total.js": "export const total = 1;\n" } }));
  alias(`https://github.com/acme/${name}.git`, await remoteOf(where));
  await storeCheckout(suite, where, "api", store.url);
  await storeCheckout(suite, where, name, store.url);
  const prism = await startApp(suite, where, { workspaceFetchMs: 300 });
  await prism.grant();
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  const id = workspaceId(store.identity);
  const states = async () => Object.fromEntries(((await prism.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  return { where, prism, id, base: `${prism.viewer}/w/${id}`, states, browser: await launch(suite) };
}

test("clauses 1 and 7: a repository whose first clone is under way shows Preparing, holds no other repository, and opens without a reload once cloned", TIMEOUT, async () => {
  let remote = null;
  const { browser, base, states } = await workspace("mobile", async (where) => {
    await bareRemote(where.parent, "mobile-code.git", { files: { "app.swift": "app\n" } });
    remote = await heldRemote(where.parent);
    return remote.url("mobile-code.git");
  });
  try {
    await eventually(async () => remote.requests() > 0, 30000, "mobile's first clone reached its remote");
    const page = await open(browser, base, "code");
    await tree(page).waitFor({ timeout: 20000 });
    const mobile = treeRow(page, "mobile");
    await eventually(async () => /Preparing/.test(await text(mobile)), 30000, "mobile's row shows Preparing");
    assert.equal((await states()).mobile?.state, "preparing", "the index gives the state that the row shows");
    assert.doesNotMatch(await text(mobile), /\bOff\b/);
    assert.equal(await page.getByRole("button", { name: "Turn code content on" }).count(), 0, "no row offers a switch");
    // The clone that waits holds no other repository: api's files open while mobile's clone is still under way.
    await treeRow(page, "api").locator(":scope > a").first().click();
    await treeRow(page, "src").waitFor({ timeout: 20000 });
    // Opening api renders the tree again, so mobile's row is read once it is drawn again rather than while it is empty.
    assert.match(await eventually(async () => (await text(mobile)) || null, 20000, "mobile's row drawn again"), /Preparing/, "mobile is still being cloned");
    // A mark on the page's window survives only while the page is not loaded again.
    await page.evaluate(() => { window.keptSincePreparing = true; });
    remote.release();
    await eventually(async () => !/Preparing/.test(await text(mobile)), 60000, "mobile's row once its clone ended");
    await mobile.locator(":scope > a").first().click();
    await treeRow(page, "app.swift").waitFor({ timeout: 20000 });
    assert.equal(await page.evaluate(() => window.keptSincePreparing === true), true, "the page showed mobile's files without a reload");
    assert.deepEqual(page.errors, []);
  } finally {
    remote?.release();
  }
});

test("clause 7: a repository whose first clone failed shows Unreachable with Git's reason, is a leaf, and a file address shows the reason", TIMEOUT, async () => {
  const { browser, base, states } = await workspace("web", async (where) => path.join(where.parent, "missing.git"));
  const web = await eventually(async () => {
    const state = (await states()).web;
    return state?.state === "unreachable" ? state : null;
  }, 30000, "web unreachable");
  assert.equal(typeof web.message, "string");
  const reason = flat(web.message);
  const page = await open(browser, base, "code");
  await tree(page).waitFor({ timeout: 20000 });
  const row = treeRow(page, "web");
  await eventually(async () => /Unreachable/.test(await text(row)), 30000, "web's row shows Unreachable");
  assert.doesNotMatch(await text(row), /\bOff\b|Preparing/);
  assert.equal(await page.getByRole("button", { name: "Turn code content on" }).count(), 0, "no row offers a switch");
  await row.locator(":scope > a").first().hover();
  const tip = await eventually(async () => {
    const shown = await shownTooltip(page);
    return shown && /Unreachable/.test(shown) ? shown : null;
  }, 10000, "the tip of web's row");
  assert.ok(flat(tip).includes(reason), `the tip gives Git's reason: ${tip}`);
  await row.locator(":scope > a").first().click();
  await repainted(page);
  assert.equal(await row.getByRole("treeitem").count(), 0, "the row of a repository that was never cloned holds no child, not even Loading…");
  assert.equal(await row.locator("prism-spinner").count(), 0, "the row shows no spinner");
  assert.equal(await row.getAttribute("aria-expanded"), null, "the row is a leaf");

  const file = await open(browser, base, "code:web:README.md");
  const view = file.locator("#artifact");
  await eventually(async () => flat(await view.innerText()).includes(reason), 30000, "the file view gives Git's reason");
  assert.match(await text(view), /Unreachable/, "the file view names the state");
  assert.doesNotMatch(await text(view), /code content is off/i, "the file view shows no checkout copy or note about code content");
  assert.equal(await view.locator("prism-spinner").count(), 0, "the file view shows no spinner that never ends");
  assert.deepEqual(file.errors, []);
});
