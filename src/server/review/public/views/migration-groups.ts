// A format migration on Attention: one item for each group of linked migrations that asks the person or failed, named by its first file,
// whose sheet lists every file of the group as a row that opens that file's page, and a failed group's rerun of its run. A run itself has no page.
// Every path and reason from a run is set as text.
import { artifactLink, badge, chip, escapeHtml, plural } from "./util.js";

const e = escapeHtml;

// The words for each artifact type, as a group's sheet names its files' format.
const TYPE_WORDS: Readonly<Record<string, string>> = Object.freeze({ requirements: "requirements", adr: "ADR", glossary: "glossary", feature: "feature file" });
const TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({ requirements: "Requirements", adr: "ADR", glossary: "Glossary", feature: "Feature file" });

/** Where a run's files are: the store scope that holds them, or this checkout. */
export const whereChip = (scope: any) => scope?.label ? chip(e(`Scope ${scope.label}`), { tip: "The record store scope that holds these files" }) : chip("Checkout", { tip: "Files in this checkout" });

/** A group's title: Format migration with its first file, and how many other files it reads or writes. */
export function groupTitle(item: any) {
  const files = item.files ?? [];
  const first = files[0]?.path ?? item.label ?? "";
  return `Format migration · ${first}${files.length > 1 ? ` and ${files.length - 1} more` : ""}`;
}

/** The file a group's item opens: the first file that holds an open point, else its first file. */
export const groupFile = (item: any) => ((item.files ?? []).find((file: any) => file.points > 0) ?? (item.files ?? [])[0])?.path ?? null;

const baseName = (path: string) => path.split("/").pop() ?? path;

// How a group uses a file: rewritten in place, read and written, written, or read with the files its text moves into.
function roleOf(file: any, alone: boolean) {
  if (file.source && file.target) return alone ? "rewritten in place" : "source and target";
  if (file.target) return "target";
  return file.into?.length ? `source, its text moves into ${file.into.map(baseName).join(" and ")}` : "source";
}

// One file of a group: a link to its page, its format and role, its open points, and the side panel's open.
function fileRow(file: any, item: any, ctx: any, tone: string) {
  const description = [TYPE_LABELS[item.artifactType] ?? item.label, roleOf(file, (item.files ?? []).length === 1), file.points ? plural(file.points, "open point") : ""].filter(Boolean).join(" · ");
  const linked = ctx.hasArtifact(file.path);
  const count = file.points ? `<prism-badge slot="kind" tone="accent">${file.points}</prism-badge>` : "";
  const open = linked ? `<prism-button slot="action" variant="ghost" shape="square" size="sm" icon="panel" label="${e(`Open ${file.path} in the side panel`)}" tip="Open in side panel" data-side-artifact="${e(file.path)}"></prism-button>` : "";
  return `<prism-row wrap reveal icon="document" tone="${tone}" data-file-row>${artifactLink(file.path, ctx)}<span slot="description">${e(description)}</span>${count}${open}</prism-row>`;
}

function filesBlock(item: any, ctx: any, tone: string) {
  const files = item.files ?? [];
  return `<div class="gate-block"><p class="label-caps">Files · ${files.length}</p><div class="prism-rows" role="list" aria-label="Files of this group">${files.map((file: any) => fileRow(file, item, ctx, tone)).join("")}</div></div>`;
}

/** An asking group's sheet: why it asks, its files with their open points, and the open of its first file that asks. */
export function askingSheet(item: any, ctx: any) {
  const many = (item.files ?? []).length > 1;
  const note = `Prism rewrote ${many ? "these files" : "this file"} into the ${TYPE_WORDS[item.artifactType] ?? item.label} format and could not settle ${plural(item.points, "point")} of ${many ? "theirs" : "its"}. Answer each one where it is, on the file's page, or accept Prism's recommendations for the file there; Prism applies ${many ? "them" : "it"} once the last point is answered.`;
  const file = groupFile(item);
  const open = file && ctx.hasArtifact(file) ? `<div class="gate-actions"><prism-button variant="primary" data-artifact="${e(file)}">Open the file</prism-button></div>` : "";
  return { head: badge("Format migration asks you", "accent"), body: `<p class="attention-note">${e(note)}</p>${filesBlock(item, ctx, "accent")}${open}` };
}

/** A failed group's sheet: the reason, what of the run applied, its files, and the rerun of its run. */
export function failedSheet(item: any, ctx: any) {
  const count = (item.files ?? []).length;
  const still = count === 1 ? "Its file still breaks" : count === 2 ? "Both files still break" : `Its ${count} files still break`;
  const outcome = `Nothing of this group was applied. ${still} the format${item.applied > 0 ? "; the run's other files applied" : ""}.`;
  return {
    head: badge("Format migration failed", "danger"),
    body: `<p class="attention-note run-reason">${e(item.reason ?? "The run failed without a reason.")}</p><p class="muted">${e(outcome)}</p>${filesBlock(item, ctx, "neutral")}<div class="gate-actions"><prism-button variant="primary" data-migration-rerun="${e(item.run)}">Run again</prism-button></div>`
  };
}

/**
 * Runs a failed run again through its rerun action, after the person confirms it in the page's dialog; resolves true once it started.
 * A refusal shows as a toast, since the run's state, not the person's input, refused it.
 */
export async function rerunRun(ctx: any, run: string) {
  const target = `migration-run:${run}`;
  let action;
  try {
    action = ((await ctx.actionApi.list(target)).actions ?? []).find((item: any) => item.id === "migration-run.rerun");
  } catch (error) {
    ctx.showToast(error.message);
    return false;
  }
  if (!action?.available) {
    ctx.showToast(action?.reason ?? "This run cannot run again.");
    return false;
  }
  if (!(await ctx.actionApi.confirm({ title: "Run the format migration again?", message: action.confirm?.message ?? action.effect }))) return false;
  const answer = await ctx.actionApi.apply({ action: action.id, target, input: {}, revision: action.revision, confirmed: true });
  if (answer.status !== 200) {
    ctx.showToast(answer.json?.reason ?? answer.json?.message ?? "The run did not start again.");
    return false;
  }
  ctx.showToast("Prism started the format migration again. Its new run appears on Attention.");
  return true;
}
