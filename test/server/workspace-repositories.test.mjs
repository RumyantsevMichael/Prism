import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createInitiative } from "./fixtures/repository-checkouts.mjs";
import { alias, bareRemote, eventually, exists, git, isolateGit, pushToRemote, server, sha16 } from "./fixtures/workspace-view.mjs";
import { settingsWorkspace } from "./fixtures/workspace-settings.mjs";

// Requirements: docs/requirements/project-settings.md §28, §29; docs/requirements/review-app-actions.md §19.
// Contract: docs/plans/workspace-management/repository-change-screen/slice.md clauses 1 to 7; each test names the clauses it checks at the start of its title.
// A workspace's repositories are added by their address alone, cloned into Prism's own folder first, and removed only while no unshipped work item holds a slice in them.

await isolateGit();

const registrationOf = (store, name) => {
  try { return JSON.parse(git(store.bare, "show", `main:repositories/${name}.json`)); } catch { return null; }
};
const cloneOf = (where, identity) => path.join(where.app, "code", `${sha16(identity)}.git`);

async function withBilling(context, options) {
  const opened = await settingsWorkspace(context, options);
  const billing = await bareRemote(opened.where.parent, "billing-code.git", { files: { "src/bill.go": "package bill\n" } });
  alias("https://github.com/acme/billing-worker.git", billing);
  const add = (input, more) => opened.apply("repository.add", input, more);
  const remove = (name, more) => opened.apply("repository.remove", { name }, more);
  return { ...opened, billing, add, remove };
}

test("clause 1: the workspace target offers adding and removing a repository, each asking for confirmation", async (context) => {
  const { list, add, remove } = await withBilling(context);
  const actions = Object.fromEntries((await list()).map((action) => [action.id, action]));
  assert.deepEqual(actions["repository.add"]?.fields.map((field) => field.name), ["address", "name"]);
  assert.deepEqual(actions["repository.remove"]?.fields.map((field) => field.name), ["name"]);
  for (const action of ["repository.add", "repository.remove"]) assert.equal(actions[action].revision, "workspace");
  const unconfirmed = await add({ address: "https://github.com/acme/billing-worker.git", name: "billing-worker" }, { confirmed: false });
  assert.deepEqual([unconfirmed.status, unconfirmed.json?.code, unconfirmed.json?.message], [409, "confirmation_required", "Prism clones https://github.com/acme/billing-worker.git with this computer's Git credentials and adds it to this workspace as billing-worker."]);
  const unremoved = await remove("web", { confirmed: false });
  assert.deepEqual([unremoved.status, unremoved.json?.code, unremoved.json?.message], [409, "confirmation_required", "Prism removes web from this workspace. Its records stay, and Prism deletes its own copy of web's code."]);
});

test("clauses 2, 3: an added repository is cloned first, then registered with its address and root commit, and listed with no configuration", async (context) => {
  const { where, store, billing, add, repository } = await withBilling(context);
  const answer = await add({ address: "https://github.com/acme/billing-worker.git", name: "billing-worker" });
  assert.equal(answer.status, 200, answer.body);
  assert.equal(answer.json.repository.name, "billing-worker");
  assert.equal(await exists(cloneOf(where, "github.com/acme/billing-worker")), true, "the clone is in Prism's code folder");
  const registration = await eventually(async () => registrationOf(store, "billing-worker"), 30000, "the registration in the store");
  assert.deepEqual(registration.remotes, ["https://github.com/acme/billing-worker.git"]);
  assert.equal(registration.root, git(billing, "rev-list", "--max-parents=0", "main"));
  assert.equal(registration.removedAt, undefined);
  const listed = await eventually(async () => { const entry = await repository("billing-worker"); return entry?.state === "on" ? entry : null; }, 30000, "billing-worker listed");
  assert.deepEqual([listed.format, listed.revision, listed.languages], ["none", "none", ["Go"]]);
});

test("clause 4: an address with credentials, a name taken or of another form, and a remote already registered are refused, registering nothing", async (context) => {
  const { store, add } = await withBilling(context);
  const head = git(store.bare, "rev-parse", "main");
  const refusals = [
    [{ address: "https://user:token@github.com/acme/billing-worker.git", name: "billing-worker" }, 400, "address_invalid", "address"],
    [{ address: "not an address", name: "billing-worker" }, 400, "address_invalid", "address"],
    [{ address: "https://github.com/acme/billing-worker.git", name: "Billing Worker" }, 400, "name_invalid", "name"],
    [{ address: "https://github.com/acme/billing-worker.git", name: "web" }, 409, "repository_exists", "name"],
    [{ address: "https://github.com/acme/api.git", name: "api-again" }, 409, "repository_registered", "address"]
  ];
  for (const [input, status, code, field] of refusals) {
    const answer = await add(input);
    assert.deepEqual([answer.status, answer.json?.code, answer.json?.field], [status, code, field], `${JSON.stringify(input)}: ${answer.body}`);
    assert.equal(answer.body.includes("token@"), false);
  }
  assert.equal(git(store.bare, "rev-parse", "main"), head, "nothing reaches the store");
});

test("clause 5: a repository that cannot be cloned is refused with Git's reason and leaves no clone and no registration", async (context) => {
  const { where, store, add } = await withBilling(context);
  alias("https://github.com/acme/missing.git", path.join(where.parent, "missing.git"));
  const answer = await add({ address: "https://github.com/acme/missing.git", name: "missing" });
  assert.deepEqual([answer.status, answer.json?.code], [409, "clone_failed"], answer.body);
  assert.equal(typeof answer.json.reason, "string");
  assert.equal(await exists(cloneOf(where, "github.com/acme/missing")), false);
  assert.equal(registrationOf(store, "missing"), null);
});

test("clause 6: a repository that holds a slice of an unshipped work item is not removed, and the refusal names the work items", async (context) => {
  const { where, store, remove, repository } = await withBilling(context);
  const reader = await server(context, where, path.join(where.parent, "api"));
  const created = await createInitiative(reader, "exports", { claim: false });
  assert.equal(created.error, undefined, JSON.stringify(created.error));
  await reader.close();
  await eventually(async () => { try { return git(store.bare, "show", "main:initiatives/exports/initiative.json"); } catch { return null; } }, 30000, "the work item in the store");
  const record = JSON.parse(git(store.bare, "show", "main:initiatives/exports/initiative.json"));
  record.slices.exports.component = "api/server";
  await pushToRemote(where, store.bare, { "initiatives/exports/initiative.json": `${JSON.stringify(record, null, 2)}\n` }, "a slice in api");
  const refused = await remove("api");
  assert.deepEqual([refused.status, refused.json?.code], [409, "repository_in_use"], refused.body);
  assert.deepEqual(refused.json.initiatives, ["exports"]);
  assert.equal(refused.json.message, "api holds slices of exports, which is not shipped yet, so it stays in this workspace.");
  assert.equal(registrationOf(store, "api").removedAt, undefined);
  assert.equal((await repository("api"))?.name, "api");
});

test("clause 7: removing a repository ends its registration, keeps its records, and deletes Prism's clone", async (context) => {
  const { where, store, remove, settings } = await withBilling(context);
  const before = registrationOf(store, "web");
  const answer = await remove("web");
  assert.equal(answer.status, 200, answer.body);
  const after = await eventually(async () => { const registration = registrationOf(store, "web"); return registration?.removedAt ? registration : null; }, 30000, "removedAt in the store");
  assert.ok(!Number.isNaN(Date.parse(after.removedAt)));
  assert.deepEqual({ ...after, removedAt: undefined }, { ...before, removedAt: undefined }, "the registration is kept with every other field");
  await eventually(async () => !(await exists(cloneOf(where, "github.com/acme/web"))), 30000, "web's clone deleted");
  assert.deepEqual((await settings()).repositories.map((entry) => entry.name), ["api"]);
  const unknown = await remove("web");
  assert.deepEqual([unknown.status, unknown.json?.code], [404, "repository_unknown"], unknown.body);
});
