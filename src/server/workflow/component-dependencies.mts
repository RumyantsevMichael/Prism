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

async function blobText(root: string, object: string) {
  const { stdout } = await execGitAsync(["cat-file", "blob", object], { cwd: root, encoding: "buffer", maxBuffer: 2 * MANIFEST_MAX_BYTES });
  return stdout.toString("utf8");
}

// The components a commit's configuration declares, or the given declaration when the commit holds no configuration.
async function declarationAt(root: string, entries: Entry[], fallback: ComponentDeclaration) {
  const bytes: (Buffer | null)[] = [];
  for (const file of CONFIG_FILES) {
    const entry = entries.find((item) => item.path === file && item.type === "blob");
    bytes.push(entry ? Buffer.from(await blobText(root, entry.object), "utf8") : null);
  }
  if (bytes.every((item) => item === null)) return fallback;
  return readComponents(workflowConfigOf(bytes[0], bytes[1]).config);
}

/** The full commit that a revision of the checkout names, such as HEAD. */
export async function resolveCommit(root: string, revision = "HEAD") {
  const { stdout } = await execGitAsync(["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`], { cwd: root });
  return stdout.trim();
}

/**
 * Derive the dependencies between the components of the repository at root from the content of one commit: { commit, declaration, dependencies, skipped, unreadCode, droppedRuntime },
 * where declaration holds the components that the commit's configuration declares, or the given declaration when the commit holds none,
 * dependencies lists every derived dependency as { component, dependsOn, evidence, omitted } sorted by component and then by dependency in declaration order,
 * evidence lists { kind, file, detail } ordered by kind, file, and detail, at most 5 of each kind, omitted counting those left out,
 * and skipped lists each manifest Prism could not read as { path, reason }, which gives no dependency.
 */
export async function deriveDependencies({ root, commit, declaration }: { root: string; commit: string; declaration: ComponentDeclaration }): Promise<DerivedDependencies> {
  const entries = await treeEntries(root, commit);
  const owned = await declarationAt(root, entries, declaration);
  const skipped: Skipped[] = [];
  const packages: { file: string; owner: Component; name: string | null; dependencies: string[] }[] = [];
  const crates: { file: string; folder: string; owner: Component; name: string | null; dependencies: { key: string; crate: string; path: string | null }[] }[] = [];
  const modules: { file: string; owner: Component; module: string | null; requires: string[] }[] = [];
  for (const entry of entries.filter((item) => MANIFESTS.has(path.posix.basename(item.path)) && !excluded(item.path)).sort((left, right) => byCodePoint(left.path, right.path))) {
    const file = entry.path;
    const owner = componentOf(owned, file);
    const folder = path.posix.dirname(file) === "." ? "" : path.posix.dirname(file);
    try {
      if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) throw new Unreadable("is not a regular file.");
      if (entry.size > MANIFEST_MAX_BYTES) throw new Unreadable("is larger than 1 MiB.");
      const text = await blobText(root, entry.object);
      const base = path.posix.basename(file);
      if (base === "package.json") packages.push({ file, owner, ...readPackageManifest(text) });
      else if (base === "Cargo.toml") crates.push({ file, folder, owner, ...readCargoManifest(text, folder) });
      else modules.push({ file, owner, ...readGoManifest(text) });
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      skipped.push({ path: file, reason: `${file} ${error.message}` });
    }
  }

  const found = new Map<string, Map<string, Evidence[]>>();
  const add = (component: Component, dependsOn: Component, evidence: Evidence) => {
    if (component.identity === dependsOn.identity) return;
    const targets = found.get(component.identity) ?? new Map<string, Evidence[]>();
    found.set(component.identity, targets);
    const items = targets.get(dependsOn.identity) ?? [];
    targets.set(dependsOn.identity, items);
    if (!items.some((item) => item.kind === evidence.kind && item.file === evidence.file && item.detail === evidence.detail)) items.push(evidence);
  };

  for (const user of packages) {
    for (const name of user.dependencies) {
      for (const used of packages.filter((item) => item.name === name)) add(user.owner, used.owner, { kind: "manifest", file: user.file, detail: name });
    }
  }
  for (const user of crates) {
    for (const dependency of user.dependencies) {
      for (const used of crates.filter((item) => (dependency.path !== null && item.folder === dependency.path) || (item.name !== null && item.name === dependency.crate))) {
        add(user.owner, used.owner, { kind: "manifest", file: user.file, detail: dependency.key });
      }
    }
  }
  for (const user of modules) {
    for (const required of user.requires) {
      for (const used of modules.filter((item) => item.module === required)) add(user.owner, used.owner, { kind: "manifest", file: user.file, detail: required });
    }
  }

  const position = new Map(owned.components.map((component, index) => [component.identity, index]));
  const dependencies: Dependency[] = [];
  for (const component of [...found.keys()].sort(byCodePoint)) {
    const targets = found.get(component)!;
    for (const dependsOn of [...targets.keys()].sort((left, right) => position.get(left)! - position.get(right)!)) {
      dependencies.push({ component, dependsOn, ...limitedEvidence(targets.get(dependsOn)!) });
    }
  }
  return { commit, declaration: owned, dependencies, skipped, unreadCode: [], droppedRuntime: [] };
}

// Evidence ordered by kind, file, and detail, keeping at most 5 items of each kind and counting the rest.
function limitedEvidence(items: Evidence[]) {
  const sorted = [...items].sort((left, right) => KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) || byCodePoint(left.file, right.file) || byCodePoint(left.detail, right.detail));
  const kept: Evidence[] = [];
  let omitted = 0;
  for (const item of sorted) {
    if (kept.filter((other) => other.kind === item.kind).length < EVIDENCE_PER_KIND) kept.push(item);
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
