import { listRecordEntries } from "../workflow/record-store.mjs";
import { loadRoadmapView } from "./workspace-model.mjs";

// A slice's files after verification: the files its latest passing run recorded, shown at the verified commit while a branch of the repository's code clone holds it,
// else at the commit recorded at ship, each marked as the same as verified or changed after it by comparing blob hashes, so no record holds file bytes.
// Only a commit that a branch of a code clone holds is read, so unpushed work never shows as content.

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const hashOrNull = (value: any) => (typeof value === "string" && HASH.test(value) ? value : null);

/** The latest passing verification run of a slice, or null. */
export async function latestPassingRun(projectRoot: string, initiative: string, slice: string) {
  const entries = await listRecordEntries(projectRoot, { kind: "runs", initiative, slice }).catch(() => []);
  return entries.filter((item) => item.entry?.kind === "verification" && item.entry.passed === true).at(-1)?.entry ?? null;
}

// The commit that ship recorded for a slice, or null when its initiative has not shipped or no commit qualified.
export async function shippedCommit(projectRoot: string, initiative: string, slice: string) {
  const roadmap = await loadRoadmapView(projectRoot).catch(() => null);
  const decision = roadmap?.items?.find((item: any) => item.id === initiative)?.decision;
  const recorded = decision?.kind === "shipped" ? decision.slices?.[slice] : null;
  return hashOrNull(recorded?.shipped);
}

// Where the shown commit is, with shippedOnDefault whether the default branch holds the commit recorded at ship,
// so files shown at a verified commit that a kept feature branch still holds do not read as missing from the default branch after a squash merge.
async function heldAt(code: any, repository: string, commit: string, shipped: any) {
  const where = (at: string) => code.branchesHolding ? code.branchesHolding(repository, at).catch(() => null) : null;
  const held = await where(commit);
  if (!held) return null;
  const shippedOnDefault = !shipped ? false : shipped === commit ? held.onDefault : (await where(shipped))?.onDefault === true;
  return { ...held, shippedOnDefault };
}

/**
 * The answer of /api/slice-files: { initiative, slice, repository, verified, shipped, shown, held, files, message },
 * with held where the shown commit is, { defaultBranch, onDefault, branches, branchCount, shippedOnDefault }, so the page says when the files are not on the default branch yet, or null.
 * code reads the workspace's code clones, { state(repository), reachable(repository, commit), branchesHolding(repository, commit), blobs(repository, commit, paths) }, or is null where there are none.
 */
export async function sliceFiles(projectRoot: string, initiative: string, slice: string, code: any = null) {
  const run = await latestPassingRun(projectRoot, initiative, slice);
  if (!run) return { initiative, slice, repository: null, verified: null, shipped: null, shown: null, files: [], message: "The slice has no passing verification run yet, so it has no verified files to show." };
  const repository = typeof run.checkout?.repository === "string" ? run.checkout.repository : null;
  const verified = hashOrNull(run.checkout?.head);
  const shipped = await shippedCommit(projectRoot, initiative, slice);
  const recorded = (Array.isArray(run.files) ? run.files : []).filter((file: any) => typeof file?.path === "string").map((file: any) => ({ path: file.path, blob: hashOrNull(file.blob) }));
  const answer = (shown: any, blobs: any, message: any, held: any = null) => ({
    initiative, slice, repository, verified, shipped, shown, held,
    files: recorded.map((file: any) => {
      if (!shown) return { ...file, shownBlob: null, state: "not available" };
      const shownBlob = blobs.get(file.path) ?? null;
      return { ...file, shownBlob, state: shownBlob === file.blob ? "same as verified" : "changed after verification" };
    }),
    message,
    ...(run.filesTruncated === true ? { filesTruncated: true } : {})
  });
  // An unreachable repository still answers from the clone it fetched last, so only a clone still under way or one that never succeeded withholds the files.
  const known = code && repository ? await code.state(repository).catch(() => null) : null;
  const named = repository ?? "the slice's repository";
  if (known?.state === "preparing") return answer(null, null, `Prism is still cloning the code of ${named}, so the review app cannot show the slice's files yet.`);
  if (!known || (known.state === "unreachable" && !known.branches?.length)) {
    const why = known?.message ?? (repository ? `Prism keeps no clone of ${repository} on this page.` : "The slice's passing run names no repository.");
    return answer(null, null, `The code of ${named} is unreachable, so the review app cannot show the slice's files: ${why}`);
  }
  const paths = recorded.map((file: any) => file.path);
  for (const [commit, source] of [[verified, "verified"], [shipped, "ship"]]) {
    if (!commit || !(await code!.reachable(repository, commit))) continue;
    const blobs = await code!.blobs(repository, commit, paths);
    if (blobs) return answer({ commit, source }, blobs, null, await heldAt(code, repository, commit, shipped));
  }
  return answer(null, null, `Neither the verified commit nor a commit recorded at ship is in the code clone of ${repository}, so the review app cannot show the slice's files; work that was never pushed shows only as its presence.`);
}
