import assert from "node:assert/strict";
import { mkdir, readFile, realpath, rename } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { bareRemote, git, isolateGit, place } from "./fixtures/workspace-view.mjs";

// Requirements: docs/requirements/project-settings.md §28, §29.
// A record store whose sync is off is this computer's alone: adding and removing a repository decide on its records, never commit or push them,
// and never fail because its upstream cannot be reached.

await isolateGit();

const WEB = { schemaVersion: 1, name: "web", remotes: ["https://github.com/acme/web.git"], root: null, registeredAt: "2026-11-01T00:00:00.000Z" };

test("with the store's sync off, an add and a removal succeed without pushing, even while the store's upstream cannot be reached", async (context) => {
  const where = await place(context);
  const upstream = await bareRemote(where.parent, "store-remote.git", { files: { "README.md": "Prism store\n", "repositories/web.json": `${JSON.stringify(WEB, null, 2)}\n` } });
  const base = `${upstream}.work`;
  const head = git(upstream, "rev-parse", "main");
  const root = path.join(where.parent, "store-root");
  await mkdir(root);
  const { useStoreWithoutCheckout, forgetStoreWithoutCheckout } = await import("../../dist/server/workflow/record-store.mjs");
  await useStoreWithoutCheckout(root, { base, label: "store", sync: false });
  context.after(() => forgetStoreWithoutCheckout(root));
  const projectRoot = await realpath(root);
  const { addRepository, checkAdd, checkRemove, removeRepository } = await import("../../dist/server/review/workspace-repositories.mjs");
  const fail = (code, message, details = {}) => Object.assign(new Error(message), { code, ...details });
  const access = {
    add: async () => ({ ok: true, reason: null, settle: async () => {} }),
    clone: async () => null,
    follow: async () => new Map(),
    state: async () => ({ state: "preparing" }),
    address: () => null,
    registrations: async () => new Map(),
    directory: where.app
  };
  const away = `${upstream}.away`;
  await rename(upstream, away);
  try {
    const address = "https://github.com/acme/billing-worker.git";
    await checkAdd({ projectRoot, address, name: "billing-worker", fail });
    const entry = await addRepository({ projectRoot, access, address, name: "billing-worker", fail });
    assert.equal(entry.name, "billing-worker");
    const written = JSON.parse(await readFile(path.join(base, "repositories", "billing-worker.json"), "utf8"));
    assert.deepEqual(written.remotes, [address]);
    await checkRemove({ projectRoot, name: "web", fail });
    await removeRepository({ projectRoot, access, name: "web", fail });
    assert.ok(JSON.parse(await readFile(path.join(base, "repositories", "web.json"), "utf8")).removedAt, "web's registration is ended");
  } finally {
    await rename(away, upstream);
  }
  assert.equal(git(upstream, "rev-parse", "main"), head, "the upstream received no push");
  assert.equal(git(base, "status", "--porcelain").includes("repositories/"), true, "the changes stay uncommitted in the store");
});
