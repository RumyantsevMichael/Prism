import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createInitiative } from "./fixtures/repository-checkouts.mjs";
import { alias, bareRemote, eventually, exists, git, isolateGit, moveFolder, pushToRemote, server, sha16 } from "./fixtures/workspace-view.mjs";
import { settingsWorkspace } from "./fixtures/workspace-settings.mjs";

// Requirements: docs/requirements/project-settings.md §28, §29.
// Adding and removing a workspace's repository never acts on a record store it could not bring up to date: a removal is refused while the store's remote cannot be reached,
// while a work item's record cannot be read, and when a slice appears in the repository before the registration is written; an add whose registration cannot be confirmed
// with the store's remote registers nothing and keeps no clone.

await isolateGit();

const registrationOf = (store, name) => {
  try { return JSON.parse(git(store.bare, "show", `main:repositories/${name}.json`)); } catch { return null; }
};
const cloneOf = (where, identity) => path.join(where.app, "code", `${sha16(identity)}.git`);

// The store's remote stays unreachable while action runs, as when this computer is offline, and comes back after it.
async function offline(store, action) {
  const away = `${store.bare}.away`;
  await moveFolder(store.bare, away);
  try { return await action(); } finally { await moveFolder(away, store.bare); }
}

async function withSliceIn(context, opened, repository, initiative = "exports") {
  const reader = await server(context, opened.where, path.join(opened.where.parent, "api"));
  const created = await createInitiative(reader, initiative, { claim: false });
  assert.equal(created.error, undefined, JSON.stringify(created.error));
  await reader.close();
  const file = `initiatives/${initiative}/initiative.json`;
  await eventually(async () => { try { return git(opened.store.bare, "show", `main:${file}`); } catch { return null; } }, 30000, "the work item in the store");
  const record = JSON.parse(git(opened.store.bare, "show", `main:${file}`));
  for (const slice of Object.values(record.slices)) slice.component = `${repository}/server`;
  await pushToRemote(opened.where, opened.store.bare, { [file]: `${JSON.stringify(record, null, 2)}\n` }, "a slice in the repository");
}

test("a removal while the store's remote cannot be reached is refused and ends no registration", async (context) => {
  const opened = await settingsWorkspace(context);
  const refused = await offline(opened.store, () => opened.apply("repository.remove", { name: "web" }));
  assert.deepEqual([refused.status, refused.json?.code], [409, "store_unreachable"], refused.body);
  assert.match(refused.json.message, /web stays/);
  assert.equal(registrationOf(opened.store, "web").removedAt, undefined);
  assert.equal(await exists(cloneOf(opened.where, "github.com/acme/web")), true, "web's clone is kept");
  assert.equal((await opened.repository("web"))?.name, "web");
});

test("a work item whose record cannot be read keeps every repository from being removed", async (context) => {
  const opened = await settingsWorkspace(context);
  await pushToRemote(opened.where, opened.store.bare, { "initiatives/broken/initiative.json": "{ not json\n" }, "a damaged work item");
  const refused = await opened.apply("repository.remove", { name: "web" });
  assert.deepEqual([refused.status, refused.json?.code], [409, "repository_in_use"], refused.body);
  assert.deepEqual(refused.json.initiatives, ["broken"]);
  assert.equal(registrationOf(opened.store, "web").removedAt, undefined);
});

test("a slice that reaches the store before the registration is written keeps the repository", async (context) => {
  const opened = await settingsWorkspace(context);
  await withSliceIn(context, opened, "api");
  // The check before the confirmation brings this computer's store up to date, and refuses as the write would.
  const checked = await opened.apply("repository.remove", { name: "api" }, { confirmed: false });
  assert.deepEqual([checked.status, checked.json?.code], [409, "repository_in_use"], checked.body);
  // The write itself checks the work items again, under the registration lock, whatever check came before it.
  const { removeRepository } = await import("../../dist/server/review/workspace-repositories.mjs");
  const root = await realpath(path.join(opened.where.app, "store-roots", opened.id));
  const fail = (code, message, details = {}) => Object.assign(new Error(message), { code, ...details });
  await assert.rejects(removeRepository({ projectRoot: root, access: { follow: async () => new Map() }, name: "api", fail }), (error) => error.code === "repository_in_use" && error.initiatives?.includes("exports"));
  assert.equal(registrationOf(opened.store, "api").removedAt, undefined);
});

test("an add whose registration cannot be confirmed with the store's remote registers nothing and keeps no clone", async (context) => {
  const opened = await settingsWorkspace(context);
  const billing = await bareRemote(opened.where.parent, "billing-code.git", { files: { "src/bill.go": "package bill\n" } });
  alias("https://github.com/acme/billing-worker.git", billing);
  const refused = await offline(opened.store, () => opened.apply("repository.add", { address: "https://github.com/acme/billing-worker.git", name: "billing-worker" }));
  assert.deepEqual([refused.status, refused.json?.code], [409, "store_unreachable"], refused.body);
  assert.equal((await opened.settings()).repositories.some((entry) => entry.name === "billing-worker"), false, "the window lists no unconfirmed repository");
  await eventually(async () => !(await exists(cloneOf(opened.where, "github.com/acme/billing-worker"))), 30000, "the add's clone deleted");
  // A later add of the same repository is not refused by a registration that only this computer held.
  const again = await opened.apply("repository.add", { address: "https://github.com/acme/billing-worker.git", name: "billing-worker" });
  assert.equal(again.status, 200, again.body);
  assert.deepEqual((await eventually(async () => registrationOf(opened.store, "billing-worker"), 30000, "the registration shared")).remotes, ["https://github.com/acme/billing-worker.git"]);
});
