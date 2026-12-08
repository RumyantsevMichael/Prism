// Generated from src/server/review/public/views/migration-groups.ts by scripts/native-build/compile.mjs.
import { artifactLink, badge, chip, escapeHtml, plural } from "./util.js";
const e = escapeHtml;
const TYPE_WORDS = Object.freeze({ requirements: "requirements", adr: "ADR", glossary: "glossary", feature: "feature file" });
const TYPE_LABELS = Object.freeze({ requirements: "Requirements", adr: "ADR", glossary: "Glossary", feature: "Feature file" });
const whereChip = (scope) => scope?.label ? chip(e(`Scope ${scope.label}`), { tip: "The record store scope that holds these files" }) : chip("Checkout", { tip: "Files in this checkout" });
function groupTitle(item) {
  const files = item.files ?? [];
  const first = files[0]?.path ?? item.label ?? "";
  return `Format migration \xB7 ${first}${files.length > 1 ? ` and ${files.length - 1} more` : ""}`;
}
const groupFile = (item) => ((item.files ?? []).find((file) => file.points > 0) ?? (item.files ?? [])[0])?.path ?? null;
const baseName = (path) => path.split("/").pop() ?? path;
function roleOf(file, alone) {
  if (file.source && file.target) return alone ? "rewritten in place" : "source and target";
  if (file.target) return "target";
  return file.into?.length ? `source, its text moves into ${file.into.map(baseName).join(" and ")}` : "source";
}
function fileRow(file, item, ctx, tone) {
  const description = [TYPE_LABELS[item.artifactType] ?? item.label, roleOf(file, (item.files ?? []).length === 1), file.points ? plural(file.points, "open point") : ""].filter(Boolean).join(" \xB7 ");
  const linked = ctx.hasArtifact(file.path);
  const count = file.points ? `<prism-badge slot="kind" tone="accent">${file.points}</prism-badge>` : "";
  const open = linked ? `<prism-button slot="action" variant="ghost" shape="square" size="sm" icon="panel" label="${e(`Open ${file.path} in the side panel`)}" tip="Open in side panel" data-side-artifact="${e(file.path)}"></prism-button>` : "";
  return `<prism-row wrap reveal icon="document" tone="${tone}" data-file-row>${artifactLink(file.path, ctx)}<span slot="description">${e(description)}</span>${count}${open}</prism-row>`;
}
function filesBlock(item, ctx, tone) {
  const files = item.files ?? [];
  return `<div class="gate-block"><p class="label-caps">Files \xB7 ${files.length}</p><div class="prism-rows" role="list" aria-label="Files of this group">${files.map((file) => fileRow(file, item, ctx, tone)).join("")}</div></div>`;
}
function askingSheet(item, ctx) {
  const many = (item.files ?? []).length > 1;
  const note = `Prism rewrote ${many ? "these files" : "this file"} into the ${TYPE_WORDS[item.artifactType] ?? item.label} format and could not settle ${plural(item.points, "point")} of ${many ? "theirs" : "its"}. Answer each one where it is, on the file's page, or accept Prism's recommendations for the file there; Prism applies ${many ? "them" : "it"} once the last point is answered.`;
  const file = groupFile(item);
  const open = file && ctx.hasArtifact(file) ? `<div class="gate-actions"><prism-button variant="primary" data-artifact="${e(file)}">Open the file</prism-button></div>` : "";
  return { head: badge("Format migration asks you", "accent"), body: `<p class="attention-note">${e(note)}</p>${filesBlock(item, ctx, "accent")}${open}` };
}
function failedSheet(item, ctx) {
  const count = (item.files ?? []).length;
  const still = count === 1 ? "Its file still breaks" : count === 2 ? "Both files still break" : `Its ${count} files still break`;
  const outcome = `Nothing of this group was applied. ${still} the format${item.applied > 0 ? "; the run's other files applied" : ""}.`;
  return {
    head: badge("Format migration failed", "danger"),
    body: `<p class="attention-note run-reason">${e(item.reason ?? "The run failed without a reason.")}</p><p class="muted">${e(outcome)}</p>${filesBlock(item, ctx, "neutral")}<div class="gate-actions"><prism-button variant="primary" data-migration-rerun="${e(item.run)}">Run again</prism-button></div>`
  };
}
async function rerunRun(ctx, run) {
  const target = `migration-run:${run}`;
  let action;
  try {
    action = ((await ctx.actionApi.list(target)).actions ?? []).find((item) => item.id === "migration-run.rerun");
  } catch (error) {
    ctx.showToast(error.message);
    return false;
  }
  if (!action?.available) {
    ctx.showToast(action?.reason ?? "This run cannot run again.");
    return false;
  }
  if (!await ctx.actionApi.confirm({ title: "Run the format migration again?", message: action.confirm?.message ?? action.effect })) return false;
  const answer = await ctx.actionApi.apply({ action: action.id, target, input: {}, revision: action.revision, confirmed: true });
  if (answer.status !== 200) {
    ctx.showToast(answer.json?.reason ?? answer.json?.message ?? "The run did not start again.");
    return false;
  }
  ctx.showToast("Prism started the format migration again. Its new run appears on Attention.");
  return true;
}
export {
  askingSheet,
  failedSheet,
  groupFile,
  groupTitle,
  rerunRun,
  whereChip
};
