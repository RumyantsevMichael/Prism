import { listInitiatives, recordStoreOf } from "../workflow/record-store.mjs";
import { readInitiative } from "../workflow/initiative.mjs";
import { syncRecordStoreNow } from "../workflow/record-store-sync.mjs";
import { addressWithoutCredentials, withoutCredentials } from "../workflow/remote-url.mjs";
import { portableRepositoryName, readStoreRegistrations, registerConfirmed, REPOSITORY_NAME_RULE, sameRemote, syncConfirms, writeRegistration } from "../workflow/repository-names.mjs";
import { readRoadmapRecord } from "../workflow/roadmap.mjs";
import { defaultTip } from "../workflow/settings-clone.mjs";
import { projectRecordOf, repositoryEntry, type WorkspaceSettingsAccess } from "./workspace-settings.mjs";

// Adding and removing a repository of a workspace in its settings window. An add checks the address and the name before any Git command,
// clones the repository into Prism's own folder, and only then writes its registration to the store; a removal is refused while an unshipped work item
// holds a slice in the repository, and otherwise ends the registration with removedAt, keeping it and every record that names the repository, after which the clone goes.
// Git runs only through the clones that Prism keeps and the store's own sync, and no answer names a credential.

type Fail = (code: string, message: string, details?: any) => Error;

// An SSH address in Git's short form, user@host:path or host:path, whose path is no option and holds no query or fragment.
const SCP_ADDRESS = /^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):(?!\/\/)([^\s?#]+)$/;

/** Why an address is no https or SSH Git address Prism clones from, or null when it is one: no credential beyond an SSH login, no query, and no fragment. */
export function addressProblem(address: string) {
  const plain = "The repository address must be an https or SSH Git address, such as https://github.com/acme/api.git or git@github.com:acme/api.git.";
  if (!address || address.length > 2000 || /[\s\0-\x1f\x7f]/.test(address) || address.startsWith("-")) return plain;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
    let parsed: URL;
    try { parsed = new URL(address); } catch { return plain; }
    const scheme = parsed.protocol.toLowerCase();
    if (scheme !== "https:" && scheme !== "ssh:") return plain;
    if (!parsed.hostname || parsed.pathname.replace(/\/+/g, "") === "") return plain;
    if (parsed.password || (scheme === "https:" && parsed.username)) return "The repository address must not hold a user name, password, or token. Prism clones with this computer's own Git credentials.";
    if (parsed.search || parsed.hash || address.includes("?") || address.includes("#")) return "The repository address must not hold a query or a fragment.";
    return null;
  }
  const short = SCP_ADDRESS.exec(address);
  if (!short || short[3].startsWith("-")) return plain;
  return null;
}

/** The name an address suggests: its last path segment without .git, as the window fills it in. */
export function nameOfAddress(address: string) {
  const tail = String(address ?? "").replace(/[?#].*$/, "").replace(/\/+$/, "").split(/[/:]/).at(-1) ?? "";
  return tail.replace(/\.git$/i, "");
}

const removed = (registration: any) => registration.document?.removedAt !== undefined && registration.document?.removedAt !== null;
// The registrations that hold their name: every one without removedAt, and every one Prism cannot read.
const holding = (registrations: any[]) => registrations.filter((registration) => registration.unreadable || !removed(registration));

// The refusals of an add's address and name against the registrations as read now, before any Git command.
function refuseAdd(registrations: any[], address: string, name: string, fail: Fail) {
  const held = holding(registrations);
  if (held.some((registration) => registration.name === name)) throw fail("repository_exists", `This workspace already has a repository named ${name}. Choose another name.`, { field: "name" });
  const owner = held.find((registration) => !registration.unreadable && registration.remotes.some((remote: string) => sameRemote(remote, address)));
  if (owner) throw fail("repository_registered", `${addressWithoutCredentials(address)} is already in this workspace as ${owner.name}.`, { field: "address", repository: owner.name });
}

// The root commit of a clone's default branch, the first in sorted order, or null when the clone has no default branch yet.
async function rootOf(access: WorkspaceSettingsAccess, name: string) {
  const clone = await access.clone(name);
  const tip = clone ? await defaultTip(clone) : null;
  if (!clone || !tip) return null;
  const roots = await clone.git(["rev-list", "--max-parents=0", tip.tip]);
  return roots.ok ? roots.text.split(/\s+/).filter(Boolean).sort()[0] ?? null : null;
}

// The store's folder and whether its sync is on; a store whose sync is off is never synced here, as no other record write syncs it.
async function storeOf(projectRoot: string) {
  const { base, sync } = await recordStoreOf(projectRoot);
  return { base, sync };
}
const storeBase = async (projectRoot: string) => (await storeOf(projectRoot)).base;

// A sync of the store that never fails the action: the store's own sync tries again later.
const syncQuietly = (store: { base: string; sync: boolean }) => (store.sync ? syncRecordStoreNow(store.base).catch(() => null) : Promise.resolve(null));

// Why a sync could not reach the store's remote, without credentials, for a refusal that changed nothing.
const syncReason = (status: any) => withoutCredentials(String(status?.message ?? status?.state ?? "the sync failed").replace(/\s+/g, " ").trim().slice(0, 300));

/**
 * Check an add of address as name before any Git command: refused with address_invalid, name_invalid, repository_exists, or repository_registered,
 * each with field. Answers the address as given and the name.
 */
export async function checkAdd({ projectRoot, address, name, fail }: { projectRoot: string; address: string; name: string; fail: Fail }) {
  const problem = addressProblem(address);
  if (problem) throw fail("address_invalid", problem, { field: "address" });
  if (!portableRepositoryName(name)) throw fail("name_invalid", REPOSITORY_NAME_RULE, { field: "name" });
  refuseAdd(await readStoreRegistrations(await storeBase(projectRoot), fail), address, name, fail);
  return { address, name };
}

/**
 * Add a checked repository: clone it into Prism's own folder, then write repositories/<name>.json, { schemaVersion: 1, name, remotes: [address], root, registeredAt },
 * after checking the name and address again against the registrations then, and sync the store. A clone that fails is refused with clone_failed and Git's reason,
 * leaving no clone and no registration. Answers the repository's entry of the window's read.
 */
export async function addRepository({ projectRoot, access, address, name, fail }: { projectRoot: string; access: WorkspaceSettingsAccess; address: string; name: string; fail: Fail }) {
  const cloned = await access.add(name, address);
  if (!cloned.ok) {
    const reason = withoutCredentials(String(cloned.reason ?? "Git could not clone the repository."));
    throw fail("clone_failed", `Prism could not clone ${addressWithoutCredentials(address)}: ${reason}`, { reason, field: "address" });
  }
  const store = await storeOf(projectRoot);
  const base = store.base;
  try {
    // The store is brought up to date first, so a teammate's registration of the same name or address since the check refuses this one.
    await syncQuietly(store);
    const root = await rootOf(access, name);
    // The registration is confirmed with the store's remote as a checkout's new registration is, so a teammate's registration that wins the race refuses this add,
    // and a store whose remote cannot be reached keeps no registration that only this computer holds.
    await registerConfirmed(base, name, (registrations) => {
      refuseAdd(registrations, address, name, fail);
      return { schemaVersion: 1, name, remotes: [address], root, registeredAt: new Date().toISOString() };
    }, fail, (status) => fail("store_unreachable", `Prism could not share ${name} with this workspace's record store (${syncReason(status)}), so it did not add it. Try again once the store can be reached.`, { reason: syncReason(status) }), { sync: store.sync });
  } finally {
    await cloned.settle();
    // The registrations are followed now, so a refused add's clone goes and an added one stays as a registered repository's.
    await access.follow().catch(() => null);
  }
  const { record } = await projectRecordOf(projectRoot);
  return repositoryEntry(access, name, (await access.follow()).get(name) ?? [address], record);
}

/** The unshipped initiatives in which a slice records a component of the repository, as <name>/<component>, in name order. */
export async function initiativesHolding(projectRoot: string, name: string) {
  const roadmap = await readRoadmapRecord(projectRoot).catch(() => null);
  const shipped = new Set<string>((roadmap?.record?.initiatives ?? []).filter((item: any) => item?.decision?.kind === "shipped").map((item: any) => item.id));
  const holding: string[] = [];
  for (const initiative of await listInitiatives(projectRoot)) {
    if (shipped.has(initiative)) continue;
    // A record that cannot be read may hold a slice in the repository, so it counts as holding one.
    const loaded = await readInitiative(projectRoot, initiative).then(({ loaded }) => loaded, () => null);
    if (!loaded || (loaded.exists && (!loaded.record || typeof loaded.record !== "object" || (loaded.record.slices !== undefined && (typeof loaded.record.slices !== "object" || loaded.record.slices === null))))) {
      holding.push(initiative);
      continue;
    }
    const slices = Object.values(loaded.record?.slices ?? {}) as any[];
    if (slices.some((slice) => typeof slice?.component === "string" && slice.component.startsWith(`${name}/`))) holding.push(initiative);
  }
  return holding.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

// The refusal of a removal while unshipped initiatives hold slices in the repository.
async function refuseInUse(projectRoot: string, name: string, fail: Fail) {
  const initiatives = await initiativesHolding(projectRoot, name);
  if (initiatives.length) {
    const which = initiatives.length === 1 ? "which is not shipped yet" : "which are not shipped yet";
    throw fail("repository_in_use", `${name} holds slices of ${initiatives.join(", ")}, ${which}, so it stays in this workspace.`, { initiatives });
  }
}

/**
 * Check a removal of name after bringing the store up to date: refused with store_unreachable when the store's remote cannot be reached, since a teammate's slice
 * in the repository may be there alone, with repository_unknown when no registration without removedAt holds the name,
 * and with repository_in_use and initiatives while an unshipped initiative's slice records a component of it or its record cannot be read.
 */
export async function checkRemove({ projectRoot, name, fail }: { projectRoot: string; name: string; fail: Fail }) {
  const { base, sync } = await storeOf(projectRoot);
  // With the store's sync off, this computer's store is the workspace's, so its records decide alone.
  const status = sync ? await syncRecordStoreNow(base).catch((error) => ({ state: "sync_failed", message: error?.message })) : { state: "ok" };
  if (!syncConfirms(status)) throw fail("store_unreachable", `Prism could not bring this workspace's record store up to date (${syncReason(status)}), so it cannot tell whether work in ${name} is still open, and ${name} stays. Try again once the store can be reached.`, { reason: syncReason(status) });
  const registrations = await readStoreRegistrations(base, fail);
  if (!registrations.some((registration) => registration.name === name && !registration.unreadable && !removed(registration))) {
    throw fail("repository_unknown", `This workspace has no repository named ${name}.`, { field: "name" });
  }
  await refuseInUse(projectRoot, name, fail);
}

/** End a checked repository's registration: add removedAt and keep every other field, sync the store, and follow the registrations, which deletes Prism's clone. */
export async function removeRepository({ projectRoot, access, name, fail }: { projectRoot: string; access: WorkspaceSettingsAccess; name: string; fail: Fail }) {
  const base = await storeBase(projectRoot);
  const written = await writeRegistration(base, name, async (registrations) => {
    const registration = registrations.find((item) => item.name === name);
    if (!registration || registration.unreadable || removed(registration)) throw fail("repository_unknown", `This workspace has no repository named ${name}.`, { field: "name" });
    // The work items are read again while the lock is held, so a slice recorded since the check keeps the repository too.
    await refuseInUse(projectRoot, name, fail);
    return { ...registration.document, removedAt: new Date().toISOString() };
  }, fail);
  await access.follow().catch(() => null);
  await syncQuietly(await storeOf(projectRoot));
  return written;
}
