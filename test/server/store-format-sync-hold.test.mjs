import assert from "node:assert/strict";
import { readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { checkout, exists, git, isolateGit, notes, ok, refused, remoteFile, server, syncedWorkspace } from "./fixtures/workspace-artifacts.mjs";

// A sync that meets an upstream of a newer store format holds this machine's changes, and a release that understands the format brings them in or names each one it saved.
// The machines run in this process, so each step sets PRISM_STORE_FORMAT, which Prism reads at each check: 0 plays the older release, and no value this release's format 1.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const RELEASE = JSON.parse(await readFile(new URL("../../.claude-plugin/plugin.json", import.meta.url), "utf8")).version;
const { cancelRecordSyncs, configureRecordSync, readSyncStatus, syncRecordStore } = await import("../../dist/server/workflow/record-store-sync.mjs");
const { forgetMigrations } = await import("../../dist/server/workflow/record-store.mjs");
const { updateInitiative } = await import("../../dist/server/workflow/initiative.mjs");
// Syncs run only when a test calls them.
configureRecordSync({ debounceMs: 3600000, pullIntervalMs: 1e15 });
test.after(() => cancelRecordSyncs());

const older = () => { process.env.PRISM_STORE_FORMAT = "0"; };
const current = () => { delete process.env.PRISM_STORE_FORMAT; };
const create = (projectRoot, slug, title = "Reports") => updateInitiative({ projectRoot, initiative: slug, expectedRevision: null, operations: [{ op: "create", slug, title, requirements: ["r.md#1"] }] });
const message = (heldRelease = RELEASE) => `This record store holds records of format 1, which Prism ${heldRelease} wrote, and this Prism ${RELEASE} understands format 0 and older, so it changes nothing in the store until you update Prism to ${heldRelease} or later. Reads keep working.`;
// The shared files that a store's branch changed since its last commit that the upstream holds, counted with Git alone.
const changedSince = (store) => git(store, "diff", "--name-only", git(store, "merge-base", "HEAD", "refs/remotes/origin/main"), "HEAD").split("\n").filter(Boolean).length;
const diskFile = (store, file) => readFile(path.join(store, file), "utf8").catch(() => null);

// Machine b, of the older release, makes two changes on its own clone; machine a, of this release, then pushes format 1 with its own version of one of them.
async function heldStore(context) {
  forgetMigrations();
  const place = await syncedWorkspace(context);
  const rootA = await checkout(place.a, "api");
  const rootB = await checkout(place.b, "web");
  older();
  await create(rootB, "web-work");
  await create(rootB, "shared", "Shared from b");
  current();
  await create(rootA, "shared", "Shared from a");
  assert.equal((await syncRecordStore(place.storeA)).state, "ok");
  assert.ok(remoteFile(place.remote, "store-format.json"), "machine a pushed the store's format");
  older();
  const held = await syncRecordStore(place.storeB);
  return { place, rootA, rootB, held };
}

test("§12 §13 a sync that fetches a newer format merges nothing, pushes nothing, changes no file on disk, and records what it holds", async (context) => {
  const { place, held } = await heldStore(context);
  const kept = changedSince(place.storeB);
  assert.ok(kept >= 2, "machine b's branch holds its two changes");
  assert.equal(held.state, "format_newer");
  assert.equal(held.message, message());
  assert.equal(held.storeFormat, 1);
  assert.equal(held.release, RELEASE);
  assert.equal(held.heldBy, RELEASE);
  assert.equal(held.heldChanges, kept);
  assert.deepEqual((await readSyncStatus(place.storeB)).heldChanges, kept);
  assert.equal(remoteFile(place.remote, "initiatives/web-work/initiative.json"), null, "nothing of machine b reached the remote");
  assert.match(remoteFile(place.remote, "initiatives/shared/initiative.json"), /Shared from a/);
  assert.match(await diskFile(place.storeB, "initiatives/shared/initiative.json"), /Shared from b/, "machine b's disk keeps its own version");
  assert.equal(await exists(path.join(place.storeB, "store-format.json")), false, "the newer format did not reach machine b's disk");
  assert.notEqual(git(place.storeB, "rev-parse", "HEAD"), git(place.storeB, "rev-parse", "refs/remotes/origin/main"));
});

test("§14 each later sync of the older release holds the same changes again, and a write there is refused with their count", async (context) => {
  const { place, rootB, held } = await heldStore(context);
  const again = await syncRecordStore(place.storeB);
  assert.equal(again.state, "format_newer");
  assert.equal(again.heldChanges, held.heldChanges);
  assert.equal(remoteFile(place.remote, "initiatives/web-work/initiative.json"), null);
  assert.match(await diskFile(place.storeB, "initiatives/web-work/initiative.json"), /Reports/);
  await assert.rejects(create(rootB, "more-work"), (error) => error.code === "store_format_newer");
  const prism = await server(context, place.b, rootB, { env: { PRISM_STORE_FORMAT: "0" } });
  const error = refused(await prism.call("update_initiative", { initiative: "more-work", expectedRevision: null, operations: [{ op: "create", slug: "more-work", title: "More", requirements: ["r.md#1"] }] }), "store_format_newer");
  assert.equal(error.data.heldChanges, held.heldChanges);
  assert.equal(error.message, message());
});

test("§15 §17 a sync of a release that understands the format brings every held change in or names each one it saved", async (context) => {
  const { place, rootB, held } = await heldStore(context);
  current();
  const brought = await syncRecordStore(place.storeB);
  assert.ok(["ok", "conflicts"].includes(brought.state), brought.message);
  assert.equal(brought.heldIn.release, RELEASE);
  assert.equal(brought.heldIn.applied + brought.heldIn.saved.length, held.heldChanges, "every kept change is applied or saved");
  assert.deepEqual(brought.heldIn.saved.map(({ path: file, reason }) => [file, reason]), [["initiatives/shared/initiative.json", "the upstream changed the same record"]]);
  const [saved] = brought.heldIn.saved;
  assert.match(await diskFile(place.storeB, saved.savedAs), /Shared from b/, "the saved copy holds machine b's version");
  assert.match(remoteFile(place.remote, "initiatives/web-work/initiative.json"), /Reports/, "the other held change reached the remote");
  assert.deepEqual(JSON.parse(remoteFile(place.remote, "store-format.json")).format, 1);
  const prism = await server(context, place.b, rootB);
  const first = await prism.call("get_roadmap", {});
  ok(first);
  const applied = brought.heldIn.applied;
  assert.match(notes(first), new RegExp(`${applied} local ${applied === 1 ? "change" : "changes"} that Prism ${RELEASE.replaceAll(".", "\\.")} kept while the store needed a newer Prism reached the store\\.`));
  assert.ok(notes(first).includes(`initiatives/shared/initiative.json was saved as ${saved.savedAs}, because the upstream changed the same record.`), notes(first));
  const second = await prism.call("get_roadmap", {});
  assert.doesNotMatch(notes(second), /kept while the store needed a newer Prism/);
});

test("§16 a sync that cannot fetch after a hold keeps the held changes and records nothing brought in until a later sync pushes them", async (context) => {
  const { place } = await heldStore(context);
  current();
  const hidden = `${place.remote}-away`;
  await rename(place.remote, hidden);
  const failed = await syncRecordStore(place.storeB);
  assert.notEqual(failed.state, "ok");
  assert.equal(failed.heldIn, undefined);
  assert.match(await diskFile(place.storeB, "initiatives/web-work/initiative.json"), /Reports/);
  await rename(hidden, place.remote);
  const brought = await syncRecordStore(place.storeB);
  assert.equal(brought.heldIn.release, RELEASE);
  assert.match(remoteFile(place.remote, "initiatives/web-work/initiative.json"), /Reports/);
});
