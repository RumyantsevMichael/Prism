// Generated from src/server/review/slice-files.mts by scripts/native-build/compile.mjs.
import { listRecordEntries } from "../workflow/record-store.mjs";
import { loadRoadmapView } from "./workspace-model.mjs";
const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const hashOrNull = (value) => typeof value === "string" && HASH.test(value) ? value : null;
async function latestPassingRun(projectRoot, initiative, slice) {
  const entries = await listRecordEntries(projectRoot, { kind: "runs", initiative, slice }).catch(() => []);
  return entries.filter((item) => item.entry?.kind === "verification" && item.entry.passed === true).at(-1)?.entry ?? null;
}
async function shippedCommit(projectRoot, initiative, slice) {
  const roadmap = await loadRoadmapView(projectRoot).catch(() => null);
  const decision = roadmap?.items?.find((item) => item.id === initiative)?.decision;
  const recorded = decision?.kind === "shipped" ? decision.slices?.[slice] : null;
  return hashOrNull(recorded?.shipped);
}
async function heldAt(code, repository, commit, shipped) {
  const where = (at) => code.branchesHolding ? code.branchesHolding(repository, at).catch(() => null) : null;
  const held = await where(commit);
  if (!held) return null;
  const shippedOnDefault = !shipped ? false : shipped === commit ? held.onDefault : (await where(shipped))?.onDefault === true;
  return { ...held, shippedOnDefault };
}
async function sliceFiles(projectRoot, initiative, slice, code = null) {
  const run = await latestPassingRun(projectRoot, initiative, slice);
  if (!run) return { initiative, slice, repository: null, verified: null, shipped: null, shown: null, files: [], message: "The slice has no passing verification run yet, so it has no verified files to show." };
  const repository = typeof run.checkout?.repository === "string" ? run.checkout.repository : null;
  const verified = hashOrNull(run.checkout?.head);
  const shipped = await shippedCommit(projectRoot, initiative, slice);
  const recorded = (Array.isArray(run.files) ? run.files : []).filter((file) => typeof file?.path === "string").map((file) => ({ path: file.path, blob: hashOrNull(file.blob) }));
  const answer = (shown, blobs, message, held = null) => ({
    initiative,
    slice,
    repository,
    verified,
    shipped,
    shown,
    held,
    files: recorded.map((file) => {
      if (!shown) return { ...file, shownBlob: null, state: "not available" };
      const shownBlob = blobs.get(file.path) ?? null;
      return { ...file, shownBlob, state: shownBlob === file.blob ? "same as verified" : "changed after verification" };
    }),
    message,
    ...run.filesTruncated === true ? { filesTruncated: true } : {}
  });
  const known = code && repository ? await code.state(repository).catch(() => null) : null;
  const named = repository ?? "the slice's repository";
  if (known?.state === "preparing") return answer(null, null, `Prism is still cloning the code of ${named}, so the review app cannot show the slice's files yet.`);
  if (!known || known.state === "unreachable" && !known.branches?.length) {
    const why = known?.message ?? (repository ? `Prism keeps no clone of ${repository} on this page.` : "The slice's passing run names no repository.");
    return answer(null, null, `The code of ${named} is unreachable, so the review app cannot show the slice's files: ${why}`);
  }
  const paths = recorded.map((file) => file.path);
  for (const [commit, source] of [[verified, "verified"], [shipped, "ship"]]) {
    if (!commit || !await code.reachable(repository, commit)) continue;
    const blobs = await code.blobs(repository, commit, paths);
    if (blobs) return answer({ commit, source }, blobs, null, await heldAt(code, repository, commit, shipped));
  }
  return answer(null, null, `Neither the verified commit nor a commit recorded at ship is in the code clone of ${repository}, so the review app cannot show the slice's files; work that was never pushed shows only as its presence.`);
}
export {
  latestPassingRun,
  shippedCommit,
  sliceFiles
};
