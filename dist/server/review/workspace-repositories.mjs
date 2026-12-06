// Generated from src/server/review/workspace-repositories.mts by scripts/native-build/compile.mjs.
import { listInitiatives, recordStoreOf } from "../workflow/record-store.mjs";
import { readInitiative } from "../workflow/initiative.mjs";
import { syncRecordStoreNow } from "../workflow/record-store-sync.mjs";
import { addressWithoutCredentials, withoutCredentials } from "../workflow/remote-url.mjs";
import { portableRepositoryName, readStoreRegistrations, registerConfirmed, REPOSITORY_NAME_RULE, sameRemote, syncConfirms, writeRegistration } from "../workflow/repository-names.mjs";
import { readRoadmapRecord } from "../workflow/roadmap.mjs";
import { defaultTip } from "../workflow/settings-clone.mjs";
import { projectRecordOf, repositoryEntry } from "./workspace-settings.mjs";
const SCP_ADDRESS = /^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):(?!\/\/)([^\s?#]+)$/;
function addressProblem(address) {
  const plain = "The repository address must be an https or SSH Git address, such as https://github.com/acme/api.git or git@github.com:acme/api.git.";
  if (!address || address.length > 2e3 || /[\s\0-\x1f\x7f]/.test(address) || address.startsWith("-")) return plain;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
    let parsed;
    try {
      parsed = new URL(address);
    } catch {
      return plain;
    }
    const scheme = parsed.protocol.toLowerCase();
    if (scheme !== "https:" && scheme !== "ssh:") return plain;
    if (!parsed.hostname || parsed.pathname.replace(/\/+/g, "") === "") return plain;
    if (parsed.password || scheme === "https:" && parsed.username) return "The repository address must not hold a user name, password, or token. Prism clones with this computer's own Git credentials.";
    if (parsed.search || parsed.hash || address.includes("?") || address.includes("#")) return "The repository address must not hold a query or a fragment.";
    return null;
  }
  const short = SCP_ADDRESS.exec(address);
  if (!short || short[3].startsWith("-")) return plain;
  return null;
}
function nameOfAddress(address) {
  const tail = String(address ?? "").replace(/[?#].*$/, "").replace(/\/+$/, "").split(/[/:]/).at(-1) ?? "";
  return tail.replace(/\.git$/i, "");
}
const removed = (registration) => registration.document?.removedAt !== void 0 && registration.document?.removedAt !== null;
const holding = (registrations) => registrations.filter((registration) => registration.unreadable || !removed(registration));
function refuseAdd(registrations, address, name, fail) {
  const held = holding(registrations);
  if (held.some((registration) => registration.name === name)) throw fail("repository_exists", `This workspace already has a repository named ${name}. Choose another name.`, { field: "name" });
  const owner = held.find((registration) => !registration.unreadable && registration.remotes.some((remote) => sameRemote(remote, address)));
  if (owner) throw fail("repository_registered", `${addressWithoutCredentials(address)} is already in this workspace as ${owner.name}.`, { field: "address", repository: owner.name });
}
async function rootOf(access, name) {
  const clone = await access.clone(name);
  const tip = clone ? await defaultTip(clone) : null;
  if (!clone || !tip) return null;
  const roots = await clone.git(["rev-list", "--max-parents=0", tip.tip]);
  return roots.ok ? roots.text.split(/\s+/).filter(Boolean).sort()[0] ?? null : null;
}
async function storeOf(projectRoot) {
  const { base, sync } = await recordStoreOf(projectRoot);
  return { base, sync };
}
const storeBase = async (projectRoot) => (await storeOf(projectRoot)).base;
const syncQuietly = (store) => store.sync ? syncRecordStoreNow(store.base).catch(() => null) : Promise.resolve(null);
const syncReason = (status) => withoutCredentials(String(status?.message ?? status?.state ?? "the sync failed").replace(/\s+/g, " ").trim().slice(0, 300));
async function checkAdd({ projectRoot, address, name, fail }) {
  const problem = addressProblem(address);
  if (problem) throw fail("address_invalid", problem, { field: "address" });
  if (!portableRepositoryName(name)) throw fail("name_invalid", REPOSITORY_NAME_RULE, { field: "name" });
  refuseAdd(await readStoreRegistrations(await storeBase(projectRoot), fail), address, name, fail);
  return { address, name };
}
async function addRepository({ projectRoot, access, address, name, fail }) {
  const cloned = await access.add(name, address);
  if (!cloned.ok) {
    const reason = withoutCredentials(String(cloned.reason ?? "Git could not clone the repository."));
    throw fail("clone_failed", `Prism could not clone ${addressWithoutCredentials(address)}: ${reason}`, { reason, field: "address" });
  }
  const store = await storeOf(projectRoot);
  const base = store.base;
  try {
    await syncQuietly(store);
    const root = await rootOf(access, name);
    await registerConfirmed(base, name, (registrations) => {
      refuseAdd(registrations, address, name, fail);
      return { schemaVersion: 1, name, remotes: [address], root, registeredAt: (/* @__PURE__ */ new Date()).toISOString() };
    }, fail, (status) => fail("store_unreachable", `Prism could not share ${name} with this workspace's record store (${syncReason(status)}), so it did not add it. Try again once the store can be reached.`, { reason: syncReason(status) }), { sync: store.sync });
  } finally {
    await cloned.settle();
    await access.follow().catch(() => null);
  }
  const { record } = await projectRecordOf(projectRoot);
  return repositoryEntry(access, name, (await access.follow()).get(name) ?? [address], record);
}
async function initiativesHolding(projectRoot, name) {
  const roadmap = await readRoadmapRecord(projectRoot).catch(() => null);
  const shipped = new Set((roadmap?.record?.initiatives ?? []).filter((item) => item?.decision?.kind === "shipped").map((item) => item.id));
  const holding2 = [];
  for (const initiative of await listInitiatives(projectRoot)) {
    if (shipped.has(initiative)) continue;
    const loaded = await readInitiative(projectRoot, initiative).then(({ loaded: loaded2 }) => loaded2, () => null);
    if (!loaded || loaded.exists && (!loaded.record || typeof loaded.record !== "object" || loaded.record.slices !== void 0 && (typeof loaded.record.slices !== "object" || loaded.record.slices === null))) {
      holding2.push(initiative);
      continue;
    }
    const slices = Object.values(loaded.record?.slices ?? {});
    if (slices.some((slice) => typeof slice?.component === "string" && slice.component.startsWith(`${name}/`))) holding2.push(initiative);
  }
  return holding2.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}
async function refuseInUse(projectRoot, name, fail) {
  const initiatives = await initiativesHolding(projectRoot, name);
  if (initiatives.length) {
    const which = initiatives.length === 1 ? "which is not shipped yet" : "which are not shipped yet";
    throw fail("repository_in_use", `${name} holds slices of ${initiatives.join(", ")}, ${which}, so it stays in this workspace.`, { initiatives });
  }
}
async function checkRemove({ projectRoot, name, fail }) {
  const { base, sync } = await storeOf(projectRoot);
  const status = sync ? await syncRecordStoreNow(base).catch((error) => ({ state: "sync_failed", message: error?.message })) : { state: "ok" };
  if (!syncConfirms(status)) throw fail("store_unreachable", `Prism could not bring this workspace's record store up to date (${syncReason(status)}), so it cannot tell whether work in ${name} is still open, and ${name} stays. Try again once the store can be reached.`, { reason: syncReason(status) });
  const registrations = await readStoreRegistrations(base, fail);
  if (!registrations.some((registration) => registration.name === name && !registration.unreadable && !removed(registration))) {
    throw fail("repository_unknown", `This workspace has no repository named ${name}.`, { field: "name" });
  }
  await refuseInUse(projectRoot, name, fail);
}
async function removeRepository({ projectRoot, access, name, fail }) {
  const base = await storeBase(projectRoot);
  const written = await writeRegistration(base, name, async (registrations) => {
    const registration = registrations.find((item) => item.name === name);
    if (!registration || registration.unreadable || removed(registration)) throw fail("repository_unknown", `This workspace has no repository named ${name}.`, { field: "name" });
    await refuseInUse(projectRoot, name, fail);
    return { ...registration.document, removedAt: (/* @__PURE__ */ new Date()).toISOString() };
  }, fail);
  await access.follow().catch(() => null);
  await syncQuietly(await storeOf(projectRoot));
  return written;
}
export {
  addRepository,
  addressProblem,
  checkAdd,
  checkRemove,
  initiativesHolding,
  nameOfAddress,
  removeRepository
};
