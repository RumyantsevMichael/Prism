import { createHash } from "node:crypto";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { listComponents } from "../workflow/components.mjs";
import { listMachineCheckouts } from "../workflow/machine-checkouts.mjs";
import { managedStoresDirectory, remoteLabel, storeIdentity } from "../workflow/remote-url.mjs";
import { REPOSITORIES, REPOSITORY_NAME, portableRepositoryName, readRegistrationFile } from "../workflow/repository-names.mjs";
import { readStoreWorkspaceName, readWorkspaceName } from "../workflow/roadmap.mjs";
import { parseStoreJson } from "../workflow/store-json.mjs";
import { readWorkflowConfig } from "../workflow/workflow-config.mjs";
import { workspaceTitle } from "./workspace-identity.mjs";
import { loadAttention } from "./workspace-model.mjs";
import { withRecordReads } from "../workflow/record-store.mjs";

// A workspace is one record store on this machine: every registered checkout whose configuration names a store of one identity belongs to it,
// and a checkout that names no store is a workspace of its own.

const sha16 = (value: any) => createHash("sha256").update(value).digest("hex").slice(0, 16);

/** The id of the workspace of a store identity, or of a checkout without a store by its real path. */
export const storeWorkspaceId = (identity: string) => sha16(`store:${identity}`);
export const projectWorkspaceId = (root: string) => sha16(`project:${root}`);

/**
 * The workspace a checkout belongs to: { id, kind, identity, url, repository }, kind "store" with the store's identity and the value its configuration names it by,
 * or kind "project" with identity and url null when it names no store or a value that is no store.
 */
export async function checkoutWorkspace(root: string) {
  const workspace = (await readWorkflowConfig(root).catch(() => null))?.workspace ?? null;
  const configured = workspace?.store ?? null;
  const repository = typeof workspace?.repository === "string" && workspace.repository ? workspace.repository : null;
  const identity = configured === null ? null : await storeIdentity(configured, { root }).catch(() => null);
  if (identity === null) return { id: projectWorkspaceId(root), kind: "project", identity: null, url: null, repository };
  return { id: storeWorkspaceId(identity), kind: "store", identity, url: configured, repository };
}

const real = (target: string) => realpath(target).catch(() => path.resolve(target));

/** The folder that holds a store's records on this machine: a folder store's real path, or the managed clone of a network store. */
export async function storeFolder(identity: string, env = process.env) {
  if (identity.startsWith("file:")) return identity.slice("file:".length);
  return real(path.join(managedStoresDirectory(env), sha16(identity)));
}

// The registrations read last, by file path, with the version of the file they were read from, so a request reads again only a registration that changed.
const REGISTRATIONS_KEPT = 1024;
// How many registration files a read of a store folder has open at once.
const REGISTRATION_READS = 16;
// A registration that a store sync is writing as it is read, which Git writes in place, can read as empty or cut short, or, on Windows, be refused while Git holds it open,
// so such a read is tried again after a short wait, up to twice, before the registration counts as one that cannot be read.
const REGISTRATION_RETRIES = 2;
const REGISTRATION_RETRY_MS = 100;
const TRANSIENT_READ_ERRORS = new Set(["EBUSY", "EPERM", "EACCES"]);
const keptRegistrations = new Map<string, { version: string; removed: boolean; unreadable: boolean; remotes: string[] }>();

/**
 * The registrations of a store folder as read now: remotes, the registered remotes of each repository that holds no removedAt, by name in name order,
 * the remotes its registration lists, in order, or none when it lists none; and unreadable, the names whose registration is there but could not be read now or is one the store's own reader sets aside, such as a file over its size limit or one without a remotes array.
 * Null when the folder's repositories/ is there but cannot be read, or is a link or no folder, which is never followed, so a caller keeps what it read before rather than reading every registration as gone.
 */
export async function readRegistrations(folder: string): Promise<{ remotes: Map<string, string[]>; unreadable: Set<string> } | null> {
  const remotes = new Map<string, string[]>();
  const unreadable = new Set<string>();
  if (!folder) return { remotes, unreadable };
  const registrations = path.join(folder, REPOSITORIES);
  // The store's own reader refuses a repositories/ that is a link or no folder, so it is never followed and reads as a folder that cannot be read.
  const location = async () => {
    const info = await lstat(registrations, { bigint: true });
    return info.isDirectory() && !info.isSymbolicLink() ? `${info.dev}:${info.ino}` : null;
  };
  let names: string[];
  let at: string | null;
  try {
    at = await location();
    if (at === null) return null;
    names = await readdir(registrations);
  } catch (error) {
    // A store that registers nothing has no repositories/ folder.
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return { remotes, unreadable };
    return null;
  }
  // The registrations are read REGISTRATION_READS at a time rather than one after another, since every Code request reads them and a busy machine makes each file read wait,
  // while a store with many registrations holds no more than that many files open at once.
  const files = names.filter((name) => name.endsWith(".json") && REPOSITORY_NAME.test(name.slice(0, -".json".length))).sort();
  const read: ([string, string[]] | [string, null] | null)[] = new Array(files.length);
  let next = 0;
  const readOne = async (file: string, attempt = 0): Promise<[string, string[]] | [string, null] | null> => {
    const name = file.slice(0, -".json".length);
    let listed: string[] = [];
    const target = path.join(folder, REPOSITORIES, file);
    try {
      // The store's own reader opens the file: a link, a FIFO, or a device is no registration Prism reads, and no more than its size limit is read.
      const version = (info: any) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
      const kept = keptRegistrations.get(target);
      // A file whose identity, size, and change times are the ones read before holds the same registration, so it is not read again.
      const opened = await readRegistrationFile(target, (info) => kept?.version === version(info));
      if (!opened) return [name, null] as [string, null];
      if (kept?.version === version(opened.info)) {
        if (kept.unreadable) return [name, null] as [string, null];
        if (kept.removed) return null;
        return [name, [...kept.remotes]] as [string, string[]];
      }
      const portable = portableRepositoryName(name);
      // The store's own reader sets aside a registration larger than its size limit, one that is no JSON or nests too deep, and one that gives no object with a remotes array,
      // so such a file is unreadable here too, never one that lists no network remote, and a removedAt it holds removes nothing.
      // A name that is no portable repository name stays outside the clones whatever its file holds.
      let unreadable = portable && !opened.bytes;
      let removed = false;
      if (opened.bytes) {
        let parsed: any = null;
        try { parsed = parseStoreJson(opened.bytes.toString("utf8")); }
        catch (error) { if (portable) unreadable = true; else throw error; }
        const valid = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray(parsed.remotes);
        if (portable && !unreadable && !valid) unreadable = true;
        removed = !unreadable && Boolean(parsed && typeof parsed === "object" && parsed.removedAt !== undefined && parsed.removedAt !== null);
        if (!removed && !unreadable && portable) listed = parsed.remotes.filter((remote: any) => typeof remote === "string" && remote);
      }
      if (opened.bytes || unreadable) {
        keptRegistrations.delete(target);
        keptRegistrations.set(target, { version: version(opened.info), removed, unreadable, remotes: listed });
        while (keptRegistrations.size > REGISTRATIONS_KEPT) keptRegistrations.delete(keptRegistrations.keys().next().value!);
      }
      if (unreadable && attempt < REGISTRATION_RETRIES) return await again(file, attempt);
      if (unreadable) return [name, null] as [string, null];
      if (removed) return null;
    } catch (error) {
      // A registration that left the folder since it was listed is gone; one that is there but cannot be read now is unreadable.
      if (error?.code === "ENOENT") return null;
      if (TRANSIENT_READ_ERRORS.has(error?.code) && attempt < REGISTRATION_RETRIES) return await again(file, attempt);
      return [name, null] as [string, null];
    }
    return [name, listed] as [string, string[]];
  };
  // A read whose file changes before the next one is read afresh, while one whose file stays as it was answers the unreadable registration that the first read kept.
  const again = async (file: string, attempt: number) => {
    await new Promise((resolve) => setTimeout(resolve, REGISTRATION_RETRY_MS));
    return readOne(file, attempt + 1);
  };
  await Promise.all(Array.from({ length: Math.min(REGISTRATION_READS, files.length) }, async () => {
    while (next < files.length) {
      const at = next++;
      read[at] = await readOne(files[at]);
    }
  }));
  // A repositories/ that became a link or another folder while it was read may have given registrations the store does not hold, so the read stands for none of them.
  if (await location().catch((): null => null) !== at) return null;
  for (const item of read) {
    if (!item) continue;
    if (item[1] === null) unreadable.add(item[0]);
    else remotes.set(item[0], item[1]);
  }
  return { remotes, unreadable };
}

/**
 * The registered remotes of each repository of a store folder that holds no removedAt, by name in name order: the remotes its registration lists, in order,
 * or none when it lists none or cannot be read; a registration that gains removedAt leaves the store's repositories, and a folder that cannot be read lists none.
 */
export async function registeredRemotes(folder: string) {
  const read = await readRegistrations(folder);
  if (!read) return new Map<string, string[]>();
  for (const name of read.unreadable) read.remotes.set(name, []);
  return new Map([...read.remotes].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
}

// The repository names that the store registers without removedAt, in name order, or none while it cannot be read.
export async function registeredRepositories(folder: string) {
  return [...(await registeredRemotes(folder)).keys()];
}

// A checkout folder that is gone or records that cannot be read give an unknown count rather than a misleading zero.
async function gateCount(root: string) {
  if (!root || !(await stat(root).then((info) => info.isDirectory(), () => false))) return null;
  // A count read in the background is one burst of reads, so the store is brought in and synced once, not once for each record it reads.
  return withRecordReads(() => loadAttention(root)).then((attention: any) => attention.gateCount, () => null);
}

/** A workspace's name: the workspace name its store's roadmap record holds, else its store's last segment, else its checkout's folder. */
// A workspace that a person added and that no checkout here serves reads the name from its store's folder.
export async function nameOfWorkspace(view: any, env = process.env) {
  const workspaceName = view.kind !== "store" ? null : view.root ? await readWorkspaceName(view.root) : await readStoreWorkspaceName(await storeFolder(view.identity, env));
  return workspaceTitle({ workspaceName, identity: view.identity, root: view.root });
}

// A folder counts as gone only when nothing is at its path or the path is no folder, as when it was deleted or its drive is not mounted;
// a folder that is there but cannot be read now is not gone.
export async function folderGone(root: string) {
  return stat(root).then((info) => !info.isDirectory(), (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR");
}

const byText = (left: any, right: any) => (left < right ? -1 : left > right ? 1 : 0);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * The review app's workspace entries, live workspaces first, then by most recent use, then by name.
 * Each view is { id, kind, identity, urls, root, members, live, lastSeen, added }: members lists its registered checkouts as { root, repository }, root is the checkout it reads records through or null for an added workspace without one,
 * and added is whether a person added it from its store URL.
 * Each entry's missingCheckouts lists, in order, its registered checkouts whose folder is gone, and missing is whether it has registered checkouts and every one is gone
 * while no person added it, since an added workspace reads through its store's clone; such an entry lists as before once a folder is back.
 * urlOf(id) gives the absolute URL of the workspace's page; no field of an entry names a URL of a checkout, repository, or component.
 */
export async function listWorkspaces(views: any, { urlOf, env = process.env }: any = {}) {
  const machine = await listMachineCheckouts(env).catch(() => []);
  const entries = await Promise.all(views.map(async (view: any) => {
    const registered = view.members.map((member: any) => member.root);
    const gone = (await Promise.all(registered.map(async (root: string) => (await folderGone(root)) ? root : null))).filter(Boolean);
    const byRepository = new Map();
    const note = (name: string, root: any) => {
      if (!name) return;
      if (!byRepository.has(name)) byRepository.set(name, new Set());
      if (root) byRepository.get(name).add(root);
    };
    for (const member of view.members) note(member.repository, member.root);
    let checkouts = registered;
    let store = null;
    if (view.kind === "store") {
      const folder = await storeFolder(view.identity, env);
      for (const name of await registeredRepositories(folder)) note(name, null);
      const listed = machine.filter((entry) => entry.store === folder);
      for (const entry of listed) note(entry.repository, entry.path);
      checkouts = [...new Set([...registered, ...listed.map((entry) => entry.path)])];
      store = { identity: view.identity, label: remoteLabel(view.urls[0]) ?? view.urls[0] ?? view.identity, urls: [...view.urls] };
    }
    return {
      entry: {
        id: view.id,
        name: await nameOfWorkspace(view, env),
        kind: view.kind,
        added: view.added === true,
        missing: view.added !== true && registered.length > 0 && gone.length === registered.length,
        missingCheckouts: gone,
        live: view.live,
        gates: await gateCount(view.root),
        store,
        repositories: [...byRepository].sort(([left], [right]) => byText(left, right)).map(([name, roots]) => ({ name, checkouts: [...roots].sort(byText) })),
        checkouts,
        url: urlOf(view.id)
      },
      lastSeen: view.lastSeen
    };
  }));
  entries.sort((left, right) => Number(right.entry.live) - Number(left.entry.live) || right.lastSeen - left.lastSeen || collator.compare(left.entry.name, right.entry.name));
  return entries.map(({ entry }) => entry);
}

/**
 * A workspace's checkouts on this machine, each { root, repository } once by its real path: the given registered checkouts in their order,
 * then the entries of the machine's checkout list for the store folder whose folder still holds a configuration that names that store and repository.
 */
export async function checkoutsOnMachine(registered: any, folder: string, env = process.env) {
  const listed = folder === null ? [] : (await listMachineCheckouts(env).catch(() => [])).filter((entry) => entry.store === folder).map((entry) => ({ root: entry.path, repository: entry.repository }));
  const seen = new Map();
  for (const checkout of [...registered, ...listed]) {
    const root = await real(checkout.root);
    if (!seen.has(root)) seen.set(root, { root, repository: checkout.repository ?? null });
  }
  return [...seen.values()];
}

/**
 * The components a workspace knows, sorted by identity, each { identity, repository, root }: the components of each checkout on this machine, root the first checkout that declares it,
 * each code clone's declared components and each component scope folder of the store, root null, and the root component <repository>/<repository> of each repository.
 * checkouts lists { root } of this machine's checkouts, repositories the workspace's repository names, scopes the store's scopes, and clones(repository), when code content exists,
 * the clone's declared components as code/components answers them, or null without a clone.
 */
export async function knownComponents({ checkouts = [], repositories = [], scopes = [], clones = null }: any) {
  const known = new Map();
  const note = (identity: string, root = null) => {
    const [repository, component] = identity.split("/");
    if (!REPOSITORY_NAME.test(repository ?? "") || !REPOSITORY_NAME.test(component ?? "")) return;
    const entry = known.get(identity);
    if (!entry) known.set(identity, { identity, repository, root });
    else if (entry.root === null && root !== null) entry.root = root;
  };
  for (const { root } of checkouts) {
    const listed = listComponents(await readWorkflowConfig(root).catch(() => null));
    const repository = listed.repository ?? "root";
    note(`${repository}/${repository}`, root);
    for (const component of listed.declared) note(component.component, root);
  }
  for (const scope of scopes) if (scope.kind === "component" && scope.repository && scope.component) note(`${scope.repository}/${scope.component}`);
  const names = new Set([...repositories, ...[...known.values()].map((entry) => entry.repository)]);
  if (clones) {
    for (const repository of names) for (const component of (await Promise.resolve(clones(repository)).catch(() => null))?.components ?? []) note(component.identity);
  }
  for (const repository of names) note(`${repository}/${repository}`);
  return [...known.values()].sort((left, right) => byText(left.identity, right.identity));
}
