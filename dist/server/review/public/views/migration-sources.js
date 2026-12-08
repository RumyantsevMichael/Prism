// Generated from src/server/review/public/views/migration-sources.ts by scripts/native-build/compile.mjs.
import { escapeHtml } from "./util.js";
import { make, PRISM, questionBody } from "./migration-notes.js";
const link = (path, text) => `<a href="./review?artifact=${encodeURIComponent(path)}" data-doc-link="${escapeHtml(path)}">${escapeHtml(text)}</a>`;
function migrationSourcesHtml(data) {
  const sources = data.artifact?.sources ?? [];
  if (!sources.length) return "";
  const names = sources.map((source) => {
    if (source.path === data.path) return link(source.path, "this file before the migration");
    if (source.removed) return `<span class="artifact-source-removed">${escapeHtml(source.path)} <span class="muted">(removed)</span></span>`;
    return link(source.path, source.path);
  });
  return `<p class="artifact-sources" data-sources><span class="label-caps">Made from</span>${names.join("")}</p>`;
}
function migrationTargetsHtml(data) {
  const targets = data.artifact?.sourceOf?.targets ?? [];
  if (!targets.length) return "";
  return `<p class="artifact-sources" data-moves-to><span class="label-caps">Text moves to</span>${targets.map((target) => link(target.path, target.path)).join("")}</p>`;
}
function prismNote(point, question, at, run, ctx) {
  const note = make("prism-note", { type: "question", state: point.open ? "open" : "addressed", "data-migration-question": point.id });
  const author = make("span", { slot: "author" }, make("prism-avatar", { kind: "prism", name: PRISM.name }), make("strong", {}, PRISM.name));
  if (at) author.append(make("prism-time", { datetime: at }));
  note.append(author, make("p", { class: "note-text" }, question), ...questionBody(point, run, ctx));
  return note;
}
function settledNote(point, at) {
  const note = make("prism-note", { type: "comment", state: "addressed", "data-migration-question": point.id });
  const author = make("span", { slot: "author" }, make("prism-avatar", { kind: "prism", name: PRISM.name }), make("strong", {}, PRISM.name));
  if (at) author.append(make("prism-time", { datetime: at }));
  note.append(author, make("p", { class: "note-text" }, point.home ? `Moves to ${point.home}.` : "Prism settled where this goes."));
  if (point.settled?.reason) note.append(make("p", { class: "note-gate-context" }, point.settled.reason));
  return note;
}
function mountMigrationSource(root, data, ctx) {
  const source = data.artifact?.sourceOf;
  if (!source) return;
  if (source.removal) {
    const panel = make("prism-panel", { class: "view-section artifact-remove-source", heading: "Prism asks about this file", "data-remove-source": "" });
    panel.append(make("div", { class: "artifact-remove-source-body" }, prismNote(source.removal, "Remove the source document?", source.proposedAt, source.run, ctx)));
    const head = root.querySelector(".artifact-header");
    if (head) head.after(panel);
  }
  if (!source.leftovers?.length) return;
  const section = make("section", { class: "artifact-leftovers", "data-leftovers": "", "aria-labelledby": "artifact-leftovers-heading" });
  const into = (source.targets ?? []).map((target) => target.path).join(" and ");
  section.append(
    make("h2", { class: "artifact-leftovers-heading", id: "artifact-leftovers-heading" }, "Text with no place in the new files"),
    make("p", { class: "muted" }, source.applied ? `The format migration placed every other statement of this file${into ? ` in ${into}` : ""}.` : `The format migration places every other statement of this file${into ? ` in ${into}` : ""}. These stay here until you say where they go.`)
  );
  for (const point of source.leftovers) {
    const item = make("div", { class: "artifact-leftover", "data-leftover": point.id });
    item.append(make("blockquote", { class: "artifact-leftover-text" }, point.statement));
    item.append(point.settled ? settledNote(point, source.proposedAt) : prismNote(point, "Where does this text belong?", source.proposedAt, source.run, ctx));
    section.append(item);
  }
  const sheet = root.querySelector(".document-sheet");
  if (sheet) sheet.append(section);
}
export {
  migrationSourcesHtml,
  migrationTargetsHtml,
  mountMigrationSource
};
