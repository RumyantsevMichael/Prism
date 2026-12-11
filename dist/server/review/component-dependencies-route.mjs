// Generated from src/server/review/component-dependencies-route.mts by scripts/native-build/compile.mjs.
import path from "node:path";
import { treeEntries } from "../repository-intelligence/commit-source.mjs";
import { importLanguage } from "../workflow/code-references.mjs";
import { deriveDependencies } from "../workflow/component-dependencies.mjs";
import { ComponentError, readComponents } from "../workflow/components.mjs";
import { configurationAt, defaultTip } from "../workflow/settings-clone.mjs";
import { workflowConfigOf } from "../workflow/workflow-config.mjs";
const MANIFESTS = /* @__PURE__ */ new Set(["package.json", "Cargo.toml", "go.mod"]);
const MANIFEST_MAX_BYTES = 1024 * 1024;
const CODE_MAX_BYTES = 2 * 1024 * 1024;
const LOAD_WAIT_MS = 1e4;
const NOT_READY = "No index of its code at this commit is ready on this machine.";
const excluded = (file) => file.split("/").slice(0, -1).some((segment) => segment === "node_modules" || segment.startsWith("."));
const regular = (entry) => entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755");
async function fetchBlobs(clone, entries) {
  const objects = [...new Set(entries.map((entry) => entry.object))];
  if (!objects.length) return;
  const fetched = await clone.git(["cat-file", "--batch-check"], { connects: true, input: objects.map((object) => `${object}
`).join("") });
  if (!fetched.ok) throw new Error(fetched.stderr.trim() || "Git could not fetch the files from the repository's remote.");
}
function storedOnly(runtime, stored, read) {
  return {
    ...runtime.directory ? { directory: runtime.directory } : {},
    prepare: (...args) => runtime.prepare(...args),
    search: (...args) => runtime.search(...args),
    async prepareComponents(entries, waitMs, options) {
      const fingerprints = await Promise.all(entries.map(async (entry) => (await entry.source.snapshot()).sourceFingerprint));
      const ready = entries.filter((entry, index) => stored.get(entry.component.identity)?.has(fingerprints[index]));
      const loaded = ready.length ? await runtime.prepareComponents(ready, waitMs, options) : [];
      return entries.map((entry, index) => {
        const at = ready.indexOf(entry);
        if (at >= 0) {
          if (loaded[at].status === "ready" && loaded[at].prepared) read.add(entry.component.identity);
          return loaded[at];
        }
        return { status: "degraded", preparationId: "", snapshot: fingerprints[index], diagnostics: [], component: entry.component.identity, failure: { code: "index_not_ready", message: NOT_READY } };
      });
    }
  };
}
async function componentDependencies({ access, repository, runtime }) {
  const registrations = await access.registrations();
  if (!registrations.has(repository)) return { status: 404, body: { code: "repository_unknown", message: "The workspace has no repository of that name." } };
  const known = await access.state(repository);
  const clone = known.state === "on" ? await access.clone(repository) : null;
  const tip = clone ? await defaultTip(clone) : null;
  if (!clone || !tip) return { status: 409, body: { code: "repository_unreachable", message: known.message ?? `Prism keeps no clone of ${repository} with a default branch that it can read now, so it cannot show its dependencies.` } };
  try {
    const entries = await treeEntries(clone.folder, tip.tip);
    const files = await configurationAt(clone, tip.tip);
    if (files.unsafe) return { status: 409, body: { code: "config_unsafe", message: `The .prism folder or configuration file of ${repository} on ${tip.branch} is a symbolic link or not a regular file, so Prism reads no components from it.` } };
    const { config } = workflowConfigOf(files.yaml, files.markdown);
    const declaration = readComponents(config);
    const recorded = config.format === "yaml" ? config.yaml.data.runtimeDependencies : null;
    const runtimeFiles = new Set((Array.isArray(recorded) ? recorded : []).map((item) => typeof item?.file === "string" ? path.posix.normalize(item.file.trim().replaceAll("\\", "/")) : null));
    await fetchBlobs(clone, entries.filter((entry) => regular(entry) && (runtimeFiles.has(entry.path) || MANIFESTS.has(path.posix.basename(entry.path)) && !excluded(entry.path) && entry.size <= MANIFEST_MAX_BYTES)));
    const stored = /* @__PURE__ */ new Map();
    for (const component of declaration.components) stored.set(component.identity, await runtime.storedFingerprints(clone.folder, component));
    const read = /* @__PURE__ */ new Set();
    let code = null;
    if ([...stored.values()].some((fingerprints) => fingerprints.size > 0)) {
      await fetchBlobs(clone, entries.filter((entry) => regular(entry) && entry.size <= CODE_MAX_BYTES && importLanguage(entry.path) !== null && !excluded(entry.path)));
      code = { runtime: storedOnly(runtime, stored, read), waitMs: LOAD_WAIT_MS };
    }
    const derived = await deriveDependencies({ root: clone.folder, commit: tip.tip, code });
    const reasons = new Map(derived.unreadCode.map((item) => [item.component, item.reason]));
    return {
      status: 200,
      body: {
        repository,
        commit: derived.commit,
        components: derived.declaration.components.map((component) => ({
          component: component.identity,
          dependencies: derived.dependencies.filter((item) => item.component === component.identity).map(({ dependsOn, evidence, omitted }) => ({ dependsOn, evidence, omitted }))
        })),
        unreadCode: derived.declaration.components.filter((component) => !read.has(component.identity)).map((component) => ({ component: component.identity, reason: reasons.get(component.identity) ?? NOT_READY })),
        skipped: derived.skipped,
        droppedRuntime: derived.droppedRuntime
      }
    };
  } catch (error) {
    if (error instanceof ComponentError) return { status: 409, body: { code: error.code, message: error.message } };
    return { status: 409, body: { code: "dependencies_unreadable", message: `Prism cannot read the dependencies of ${repository} on ${tip.branch}: ${error.message}` } };
  }
}
export {
  componentDependencies
};
