import path from "node:path";
import { execGitAsync } from "../git.mjs";
import { componentOf, findComponent, readComponents } from "./components.mjs";
import type { Component, ComponentDeclaration } from "./components.mjs";
import { readCargoManifest, readGoManifest, readPackageManifest, Unreadable } from "./workspace-manifests.mjs";
import { workflowConfigOf } from "./workflow-config.mjs";

// The dependencies between a repository's components, derived afresh from the content of one commit: its configuration, which says who owns each file,
// and its package.json, Cargo.toml, and go.mod manifests outside node_modules and dot folders.
// Nothing here reads the work tree, the hand-written dependencies the configuration may still hold, earlier runs, or any per-checkout state,
// so the same commit gives the same dependencies on every machine and checkout.

export type Evidence = { kind: "manifest" | "code" | "runtime"; file: string; detail: string };
export type Dependency = { component: string; dependsOn: string; evidence: Evidence[]; omitted: number };
export type Skipped = { path: string; reason: string };
export type DerivedDependencies = {
  commit: string;
  declaration: ComponentDeclaration;
  dependencies: Dependency[];
  skipped: Skipped[];
  unreadCode: { component: string; reason: string }[];
  droppedRuntime: { component: string; dependsOn: string; file: string; evidence: string; reason: string }[];
};

const MANIFESTS = new Set(["package.json", "Cargo.toml", "go.mod"]);
const MANIFEST_MAX_BYTES = 1024 * 1024;
const BATCH_BYTES_MAX = 48 * 1024 * 1024;
const EVIDENCE_PER_KIND = 5;
const KIND_ORDER = ["manifest", "code", "runtime"];
const CONFIG_FILES = [".prism/workflow.yaml", ".prism/workflow.md"];
const byCodePoint = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const excluded = (file: string) => file.split("/").slice(0, -1).some((segment) => segment === "node_modules" || segment.startsWith("."));

type Entry = { mode: string; type: string; object: string; size: number; path: string };

// Every file of a commit's tree as Git lists it, with its size.
async function treeEntries(root: string, commit: string) {
  const { stdout } = await execGitAsync(["ls-tree", "-r", "-z", "-l", "--full-tree", "--end-of-options", commit], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
  return stdout.split("\0").filter(Boolean).map((line): Entry => {
    const tab = line.indexOf("\t");
    const [mode, type, object, size] = line.slice(0, tab).split(/\s+/);
    return { mode, type, object, size: Number(size), path: line.slice(tab + 1) };
  });
}

// The bytes of blobs by object id, read through one git cat-file --batch for each 48 MiB of them, so the number of Git commands stays bounded however many manifests a commit holds;
// a blob that Git does not print is left out.
async function blobBytes(root: string, entries: Entry[]) {
  const found = new Map<string, Buffer>();
  const objects = [...new Map(entries.map((entry) => [entry.object, entry.size])).entries()];
  for (let first = 0; first < objects.length;) {
    let last = first;
    let bytes = 0;
    while (last < objects.length && (last === first || bytes + objects[last][1] <= BATCH_BYTES_MAX)) bytes += objects[last++][1];
    const batch = objects.slice(first, last);
    const { stdout } = await execGitAsync(["cat-file", "--batch"], { cwd: root, encoding: "buffer", input: batch.map(([object]) => `${object}\n`).join(""), maxBuffer: bytes + batch.length * 128 + 1024 });
    for (let at = 0; at < stdout.length;) {
      const end = stdout.indexOf(10, at);
      if (end === -1) break;
      const header = /^([0-9a-f]{40,64}) (\S+) (\d+)$/.exec(stdout.subarray(at, end).toString("latin1"));
      if (!header) { at = end + 1; continue; }
      const size = Number(header[3]);
      if (header[2] === "blob") found.set(header[1], stdout.subarray(end + 1, end + 1 + size));
      at = end + 1 + size + 1;
    }
    first = last;
  }
  return found;
}

// The components a commit's configuration declares; a commit that holds no configuration declares none, so its root component owns every file.
// The checkout's configuration is never read in its place, so the same commit gives the same ownership in every checkout.
async function declarationAt(root: string, commit: string, entries: Entry[]) {
  const files = CONFIG_FILES.map((file) => entries.find((item) => item.path === file && item.type === "blob") ?? null);
  const blobs = await blobBytes(root, files.filter((entry): entry is Entry => entry !== null));
  const [yaml, markdown] = files.map((entry) => {
    if (entry === null) return null;
    const bytes = blobs.get(entry.object);
    if (bytes === undefined) throw new Error(`Git could not read ${entry.path} at the commit ${commit}.`);
    return bytes;
  });
  return readComponents(workflowConfigOf(yaml, markdown).config);
}

/** The full commit that a revision of the checkout names, such as HEAD. */
export async function resolveCommit(root: string, revision = "HEAD") {
  const { stdout } = await execGitAsync(["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`], { cwd: root });
  return stdout.trim();
}

/**
 * Derive the dependencies between the components of the repository at root from the content of one commit: { commit, declaration, dependencies, skipped, unreadCode, droppedRuntime },
 * where declaration holds the components that the commit's configuration declares, only the root component when the commit holds none, whatever the given declaration says,
 * dependencies lists every derived dependency as { component, dependsOn, evidence, omitted } sorted by component and then by dependency in declaration order,
 * evidence lists { kind, file, detail } ordered by kind, file, and detail, at most 5 of each kind, omitted counting those left out,
 * and skipped lists each manifest Prism could not read as { path, reason }, which gives no dependency.
 */
export async function deriveDependencies({ root, commit }: { root: string; commit: string; declaration?: ComponentDeclaration }): Promise<DerivedDependencies> {
  const entries = await treeEntries(root, commit);
  const owned = await declarationAt(root, commit, entries);
  const skipped: Skipped[] = [];
  const packages: { file: string; owner: Component; name: string | null; dependencies: string[] }[] = [];
  const crates: { file: string; folder: string; owner: Component; name: string | null; dependencies: { key: string; crate: string; path: string | null }[] }[] = [];
  const modules: { file: string; owner: Component; module: string | null; requires: string[] }[] = [];
  const manifests = entries.filter((item) => MANIFESTS.has(path.posix.basename(item.path)) && !excluded(item.path)).sort((left, right) => byCodePoint(left.path, right.path));
  const readable = (entry: Entry) => entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755") && entry.size <= MANIFEST_MAX_BYTES;
  const blobs = await blobBytes(root, manifests.filter(readable));
  for (const entry of manifests) {
    const file = entry.path;
    const owner = componentOf(owned, file);
    const folder = path.posix.dirname(file) === "." ? "" : path.posix.dirname(file);
    try {
      if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) throw new Unreadable("is not a regular file.");
      if (entry.size > MANIFEST_MAX_BYTES) throw new Unreadable("is larger than 1 MiB.");
      const bytes = blobs.get(entry.object);
      if (bytes === undefined) throw new Unreadable("could not be read from the commit.");
      const text = bytes.toString("utf8");
      const base = path.posix.basename(file);
      if (base === "package.json") packages.push({ file, owner, ...readPackageManifest(text) });
      else if (base === "Cargo.toml") crates.push({ file, folder, owner, ...readCargoManifest(text, folder) });
      else modules.push({ file, owner, ...readGoManifest(text) });
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      skipped.push({ path: file, reason: `${file} ${error.message}` });
    }
  }

  // Evidence is kept by component, then dependency, then its kind, file, and detail, so each item is added once in constant time.
  const found = new Map<string, Map<string, Map<string, Evidence>>>();
  const add = (component: Component, dependsOn: Component, evidence: Evidence) => {
    if (component.identity === dependsOn.identity) return;
    const targets = found.get(component.identity) ?? new Map<string, Map<string, Evidence>>();
    found.set(component.identity, targets);
    const items = targets.get(dependsOn.identity) ?? new Map<string, Evidence>();
    targets.set(dependsOn.identity, items);
    const key = `${evidence.kind}\0${evidence.file}\0${evidence.detail}`;
    if (!items.has(key)) items.set(key, evidence);
  };
  const index = <T,>(items: T[], keyOf: (item: T) => string | null) => {
    const keyed = new Map<string, T[]>();
    for (const item of items) {
      const key = keyOf(item);
      if (key === null) continue;
      const list = keyed.get(key) ?? [];
      keyed.set(key, list);
      list.push(item);
    }
    return keyed;
  };

  const packagesByName = index(packages, (item) => item.name);
  for (const user of packages) {
    for (const name of user.dependencies) {
      for (const used of packagesByName.get(name) ?? []) add(user.owner, used.owner, { kind: "manifest", file: user.file, detail: name });
    }
  }
  const cratesByFolder = index(crates, (item) => item.folder);
  const cratesByName = index(crates, (item) => item.name);
  for (const user of crates) {
    for (const dependency of user.dependencies) {
      const used = new Set([...(dependency.path === null ? [] : cratesByFolder.get(dependency.path) ?? []), ...(cratesByName.get(dependency.crate) ?? [])]);
      for (const item of used) add(user.owner, item.owner, { kind: "manifest", file: user.file, detail: dependency.key });
    }
  }
  const modulesByPath = index(modules, (item) => item.module);
  for (const user of modules) {
    for (const required of user.requires) {
      for (const used of modulesByPath.get(required) ?? []) add(user.owner, used.owner, { kind: "manifest", file: user.file, detail: required });
    }
  }

  const position = new Map(owned.components.map((component, index) => [component.identity, index]));
  const dependencies: Dependency[] = [];
  for (const component of [...found.keys()].sort(byCodePoint)) {
    const targets = found.get(component)!;
    for (const dependsOn of [...targets.keys()].sort((left, right) => position.get(left)! - position.get(right)!)) {
      dependencies.push({ component, dependsOn, ...limitedEvidence([...targets.get(dependsOn)!.values()]) });
    }
  }
  return { commit, declaration: owned, dependencies, skipped, unreadCode: [], droppedRuntime: [] };
}

// Evidence ordered by kind, file, and detail, keeping at most 5 items of each kind and counting the rest.
function limitedEvidence(items: Evidence[]) {
  const sorted = [...items].sort((left, right) => KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) || byCodePoint(left.file, right.file) || byCodePoint(left.detail, right.detail));
  const kept: Evidence[] = [];
  const perKind = new Map<string, number>();
  let omitted = 0;
  for (const item of sorted) {
    const count = perKind.get(item.kind) ?? 0;
    perKind.set(item.kind, count + 1);
    if (count < EVIDENCE_PER_KIND) kept.push(item);
    else omitted += 1;
  }
  return { evidence: kept, omitted };
}

// The components each component reaches through its dependencies, itself excluded unless a cycle leads back to it.
function reachedBy(derived: Pick<DerivedDependencies, "declaration" | "dependencies">) {
  const direct = new Map<string, string[]>();
  for (const item of derived.dependencies) direct.set(item.component, [...(direct.get(item.component) ?? []), item.dependsOn]);
  const reached = new Map<string, Set<string>>();
  for (const component of derived.declaration.components) {
    const seen = new Set<string>();
    const pending = [...(direct.get(component.identity) ?? [])];
    while (pending.length) {
      const next = pending.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(...(direct.get(next) ?? []));
    }
    reached.set(component.identity, seen);
  }
  return reached;
}

/**
 * The repository's components in dependency order: every component after the components it depends on, the members of one cycle together in declaration order,
 * ties in declaration order, the root component first.
 */
export function dependencyOrder(derived: Pick<DerivedDependencies, "declaration" | "dependencies">) {
  const { components } = derived.declaration;
  const reached = reachedBy(derived);
  // A component's group is itself and every component in a cycle with it; a group is placed once every component its members depend on outside it is placed.
  const group = (component: Component) => components.filter((other) => other.identity === component.identity || (reached.get(component.identity)!.has(other.identity) && reached.get(other.identity)!.has(component.identity)));
  const placed = new Set<string>();
  const order: Component[] = [];
  while (order.length < components.length) {
    const next = components.find((component) => {
      if (placed.has(component.identity)) return false;
      const members = new Set(group(component).map((member) => member.identity));
      return [...members].every((identity) => [...reached.get(identity)!].every((dependency) => members.has(dependency) || placed.has(dependency)));
    });
    if (!next) break;
    for (const member of group(next)) {
      placed.add(member.identity);
      order.push(member);
    }
  }
  return order;
}

/**
 * The components that depend, directly or through other components, on any of the given components or identities, in dependency order,
 * where every member of a dependency cycle depends on every other member; a given component is listed only when it depends on another given one.
 */
export function dependentsOf(derived: Pick<DerivedDependencies, "declaration" | "dependencies">, components: (Component | string)[]) {
  const given = new Set(components.map((component) => typeof component === "string" ? findComponent(derived.declaration, component)?.identity ?? component : component.identity));
  const reached = reachedBy(derived);
  return dependencyOrder(derived).filter((component) => [...reached.get(component.identity)!].some((dependency) => dependency !== component.identity && given.has(dependency)));
}
