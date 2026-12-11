// Generated from src/server/workflow/component-dependencies.mts by scripts/native-build/compile.mjs.
import path from "node:path";
import os from "node:os";
import { execGitAsync } from "../git.mjs";
import { blobBytes, treeEntries } from "../repository-intelligence/commit-source.mjs";
import { importLanguage, pythonRoots, resolveImport } from "./code-references.mjs";
import { componentOf, findComponent, readComponents } from "./components.mjs";
import { readCargoManifest, readGoManifest, readPackageManifest, Unreadable } from "./workspace-manifests.mjs";
import { workflowConfigOf } from "./workflow-config.mjs";
const MANIFESTS = /* @__PURE__ */ new Set(["package.json", "Cargo.toml", "go.mod"]);
const MANIFEST_MAX_BYTES = 1024 * 1024;
const EVIDENCE_PER_KIND = 5;
const KIND_ORDER = ["manifest", "code", "runtime"];
const CONFIG_FILES = [".prism/workflow.yaml", ".prism/workflow.md"];
const byCodePoint = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const excluded = (file) => file.split("/").slice(0, -1).some((segment) => segment === "node_modules" || segment.startsWith("."));
async function declarationAt(root, commit, entries) {
  const files = CONFIG_FILES.map((file) => entries.find((item) => item.path === file && item.type === "blob") ?? null);
  const blobs = await blobBytes(root, files.filter((entry) => entry !== null));
  const [yaml, markdown] = files.map((entry) => {
    if (entry === null) return null;
    const bytes = blobs.get(entry.object);
    if (bytes === void 0) throw new Error(`Git could not read ${entry.path} at the commit ${commit}.`);
    return bytes;
  });
  const { config } = workflowConfigOf(yaml, markdown);
  const recorded = config.format === "yaml" ? config.yaml.data.runtimeDependencies : null;
  const runtime = Array.isArray(recorded) ? recorded.map(({ component, dependsOn, file, evidence }) => ({ component, dependsOn, file, evidence })) : [];
  return { declaration: readComponents(config), runtime };
}
async function runtimeDependencies(root, owned, entries, recorded) {
  const counted = [];
  const dropped = [];
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const fileOf = (file) => {
    const entry = byPath.get(path.posix.normalize(file.trim().replaceAll("\\", "/")));
    return entry && entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755") ? entry : null;
  };
  const files = await blobBytes(root, recorded.map((item) => fileOf(item.file)).filter((entry) => entry !== null));
  for (const item of recorded) {
    const component = findComponent(owned, item.component);
    const dependsOn = findComponent(owned, item.dependsOn);
    const entry = fileOf(item.file);
    const bytes = entry === null ? void 0 : files.get(entry.object);
    const reason = component === null || dependsOn === null ? "component_unknown" : bytes === void 0 ? "file_missing" : !bytes.toString("utf8").includes(item.evidence) ? "evidence_missing" : null;
    if (reason !== null) dropped.push({ ...item, reason });
    else counted.push({ component, dependsOn, evidence: { kind: "runtime", file: item.file, detail: item.evidence } });
  }
  return { counted, dropped };
}
async function resolveCommit(root, revision = "HEAD") {
  const { stdout } = await execGitAsync(["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`], { cwd: root });
  return stdout.trim();
}
async function deriveDependencies({ root, commit, code = null }) {
  const entries = await treeEntries(root, commit);
  const { declaration: owned, runtime: recorded } = await declarationAt(root, commit, entries);
  const skipped = [];
  const packages = [];
  const crates = [];
  const modules = [];
  const manifests = entries.filter((item) => MANIFESTS.has(path.posix.basename(item.path)) && !excluded(item.path)).sort((left, right) => byCodePoint(left.path, right.path));
  const readable = (entry) => entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755") && entry.size <= MANIFEST_MAX_BYTES;
  const blobs = await blobBytes(root, manifests.filter(readable));
  for (const entry of manifests) {
    const file = entry.path;
    const owner = componentOf(owned, file);
    const folder = path.posix.dirname(file) === "." ? "" : path.posix.dirname(file);
    try {
      if (entry.type !== "blob" || entry.mode !== "100644" && entry.mode !== "100755") throw new Unreadable("is not a regular file.");
      if (entry.size > MANIFEST_MAX_BYTES) throw new Unreadable("is larger than 1 MiB.");
      const bytes = blobs.get(entry.object);
      if (bytes === void 0) throw new Unreadable("could not be read from the commit.");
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
  const found = /* @__PURE__ */ new Map();
  const add = (component, dependsOn, evidence) => {
    if (component.identity === dependsOn.identity) return;
    const targets = found.get(component.identity) ?? /* @__PURE__ */ new Map();
    found.set(component.identity, targets);
    const items = targets.get(dependsOn.identity) ?? /* @__PURE__ */ new Map();
    targets.set(dependsOn.identity, items);
    const key = `${evidence.kind}\0${evidence.file}\0${evidence.detail}`;
    if (!items.has(key)) items.set(key, evidence);
  };
  const index = (items, keyOf) => {
    const keyed = /* @__PURE__ */ new Map();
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
      const used = /* @__PURE__ */ new Set([...dependency.path === null ? [] : cratesByFolder.get(dependency.path) ?? [], ...cratesByName.get(dependency.crate) ?? []]);
      for (const item of used) add(user.owner, item.owner, { kind: "manifest", file: user.file, detail: dependency.key });
    }
  }
  const modulesByPath = index(modules, (item) => item.module);
  for (const user of modules) {
    for (const required of user.requires) {
      for (const used of modulesByPath.get(required) ?? []) add(user.owner, used.owner, { kind: "manifest", file: user.file, detail: required });
    }
  }
  let unreadCode = [];
  if (code) {
    const repository = {
      files: new Set(entries.map((entry) => entry.path)),
      packages: packages.flatMap((item) => item.name === null ? [] : [{ file: item.file, name: item.name }]),
      modules: modules.flatMap((item) => item.module === null ? [] : [{ file: item.file, folder: path.posix.dirname(item.file) === "." ? "" : path.posix.dirname(item.file), module: item.module }]),
      crates: crates.flatMap((item) => item.name === null ? [] : [{ file: item.file, name: item.name }]),
      pythonRoots: pythonRoots(entries.filter((entry) => !excluded(entry.path)).map((entry) => entry.path))
    };
    const read = await readImports(root, commit, owned, entries, code);
    unreadCode = read.unread;
    for (const { file, specifier } of read.imports) {
      const target = resolveImport(file, specifier, repository);
      if (target !== null) add(componentOf(owned, file), componentOf(owned, target), { kind: "code", file, detail: specifier });
    }
  }
  const runtime = await runtimeDependencies(root, owned, entries, recorded);
  for (const { component, dependsOn, evidence } of runtime.counted) add(component, dependsOn, evidence);
  const position = new Map(owned.components.map((component, index2) => [component.identity, index2]));
  const dependencies = [];
  for (const component of [...found.keys()].sort(byCodePoint)) {
    const targets = found.get(component);
    for (const dependsOn of [...targets.keys()].sort((left, right) => position.get(left) - position.get(right))) {
      dependencies.push({ component, dependsOn, ...limitedEvidence([...targets.get(dependsOn).values()]) });
    }
  }
  return { commit, declaration: owned, dependencies, skipped, unreadCode, droppedRuntime: runtime.dropped };
}
function graphWaitPeriod(minutes = process.env.PRISM_DEPENDENTS_GRAPH_WAIT_MINUTES) {
  const value = Number(minutes);
  return (Number.isFinite(value) && value >= 1 && value <= 1440 ? value : 10) * 60 * 1e3;
}
const minutesOf = (ms) => {
  const minutes = ms / 6e4;
  return minutes >= 1 ? String(Math.round(minutes * 100) / 100) : String(Number(minutes.toPrecision(2)));
};
async function readImports(root, commit, owned, entries, { runtime, waitMs }) {
  const { commitComponentSources, prepareComponents } = await import("../repository-intelligence/component-indexes.mjs");
  const deadline = Date.now() + waitMs;
  const directory = path.join(runtime.directory ?? path.join(os.tmpdir(), "prism-native-intelligence"), "commit-files");
  const reasons = /* @__PURE__ */ new Map();
  const imports = [];
  let sources;
  try {
    sources = await commitComponentSources(root, commit, owned, directory, { entries, accepts: (file) => importLanguage(file) !== null && !excluded(file) });
  } catch (error) {
    const reason = error.message || "Prism could not read the commit's files.";
    return { imports, unread: owned.components.map((component) => ({ component: component.identity, reason })) };
  }
  const held = [];
  for (const entry of sources) if ((await entry.source.snapshot()).files.length) held.push(entry);
  let pending = held;
  while (pending.length) {
    let preparations;
    try {
      preparations = await prepareComponents(runtime, pending, Math.max(0, deadline - Date.now()), { siblings: pending, structure: true, structureSuffices: true });
    } catch (error) {
      for (const entry of pending) reasons.set(entry.component, error.message || "Its code graph could not be started.");
      pending = [];
      break;
    }
    pending = pending.filter((entry, index) => {
      const preparation = preparations[index];
      if (preparation.status === "ready" && preparation.prepared) {
        for (const unit of preparation.prepared.index.units) if (unit.kind === "import" && typeof unit.name === "string") imports.push({ file: unit.file, specifier: unit.name });
        return false;
      }
      if (preparation.status === "degraded") {
        reasons.set(entry.component, preparation.failure?.message ?? preparation.diagnostics[0]?.message ?? "Its code graph could not be prepared.");
        return false;
      }
      return true;
    });
    if (Date.now() >= deadline) break;
  }
  for (const entry of pending) reasons.set(entry.component, `Its code graph was not ready within ${minutesOf(waitMs)} minutes.`);
  const unread = owned.components.filter((component) => reasons.has(component.identity)).map((component) => ({ component: component.identity, reason: reasons.get(component.identity) }));
  return { imports, unread };
}
function limitedEvidence(items) {
  const sorted = [...items].sort((left, right) => KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) || byCodePoint(left.file, right.file) || byCodePoint(left.detail, right.detail));
  const kept = [];
  const perKind = /* @__PURE__ */ new Map();
  let omitted = 0;
  for (const item of sorted) {
    const count = perKind.get(item.kind) ?? 0;
    perKind.set(item.kind, count + 1);
    if (count < EVIDENCE_PER_KIND) kept.push(item);
    else omitted += 1;
  }
  return { evidence: kept, omitted };
}
function reachedBy(derived) {
  const direct = /* @__PURE__ */ new Map();
  for (const item of derived.dependencies) direct.set(item.component, [...direct.get(item.component) ?? [], item.dependsOn]);
  const reached = /* @__PURE__ */ new Map();
  for (const component of derived.declaration.components) {
    const seen = /* @__PURE__ */ new Set();
    const pending = [...direct.get(component.identity) ?? []];
    while (pending.length) {
      const next = pending.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(...direct.get(next) ?? []);
    }
    reached.set(component.identity, seen);
  }
  return reached;
}
function dependencyOrder(derived) {
  const { components } = derived.declaration;
  const reached = reachedBy(derived);
  const group = (component) => components.filter((other) => other.identity === component.identity || reached.get(component.identity).has(other.identity) && reached.get(other.identity).has(component.identity));
  const placed = /* @__PURE__ */ new Set();
  const order = [];
  while (order.length < components.length) {
    const next = components.find((component) => {
      if (placed.has(component.identity)) return false;
      const members = new Set(group(component).map((member) => member.identity));
      return [...members].every((identity) => [...reached.get(identity)].every((dependency) => members.has(dependency) || placed.has(dependency)));
    });
    if (!next) break;
    for (const member of group(next)) {
      placed.add(member.identity);
      order.push(member);
    }
  }
  return order;
}
function dependentsOf(derived, components) {
  const given = new Set(components.map((component) => typeof component === "string" ? findComponent(derived.declaration, component)?.identity ?? component : component.identity));
  const reached = reachedBy(derived);
  return dependencyOrder(derived).filter((component) => [...reached.get(component.identity)].some((dependency) => dependency !== component.identity && given.has(dependency)));
}
export {
  dependencyOrder,
  dependentsOf,
  deriveDependencies,
  graphWaitPeriod,
  resolveCommit
};
