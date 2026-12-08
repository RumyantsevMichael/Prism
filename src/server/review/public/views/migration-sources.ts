// What a store artifact's page shows of the format migrations that link it to other files: the page head's Made from row of a file a migration writes, naming each file it was made from,
// and on a source file's page the Text moves to row, Prism's question whether to remove the file, and, after the document, the text with no place in the new files,
// each statement with Prism's question about its home, its settled home, or its answer. Every text from the run or the file is set as text, never as markup.
import { escapeHtml } from "./util.js";
import { make, PRISM, questionBody, type Context } from "./migration-notes.js";

const link = (path: string, text: string) => `<a href="./review?artifact=${encodeURIComponent(path)}" data-doc-link="${escapeHtml(path)}">${escapeHtml(text)}</a>`;

/**
 * The page head's Made from row of a file that a format migration writes or wrote, or "" when no migration names its sources:
 * each source as a link to its page, the file itself as this file before the migration, and a removed source as text marked removed.
 */
export function migrationSourcesHtml(data: any) {
  const sources = data.artifact?.sources ?? [];
  if (!sources.length) return "";
  const names = sources.map((source: any) => {
    if (source.path === data.path) return link(source.path, "this file before the migration");
    if (source.removed) return `<span class="artifact-source-removed">${escapeHtml(source.path)} <span class="muted">(removed)</span></span>`;
    return link(source.path, source.path);
  });
  return `<p class="artifact-sources" data-sources><span class="label-caps">Made from</span>${names.join("")}</p>`;
}

/** The page head's Text moves to row of a file whose text a format migration moves into other files, or "". */
export function migrationTargetsHtml(data: any) {
  const targets = data.artifact?.sourceOf?.targets ?? [];
  if (!targets.length) return "";
  return `<p class="artifact-sources" data-moves-to><span class="label-caps">Text moves to</span>${targets.map((target: any) => link(target.path, target.path)).join("")}</p>`;
}

// Prism's note at a source file's question: its author, the question, and the point's body with the answer control while it takes one.
function prismNote(point: any, question: string, at: string | null, run: string, ctx: Context) {
  const note: any = make("prism-note", { type: "question", state: point.open ? "open" : "addressed", "data-migration-question": point.id });
  const author = make("span", { slot: "author" }, make("prism-avatar", { kind: "prism", name: PRISM.name }), make("strong", {}, PRISM.name));
  if (at) author.append(make("prism-time", { datetime: at }));
  note.append(author, make("p", { class: "note-text" }, question), ...questionBody(point, run, ctx));
  return note;
}

// A statement that Prism placed without asking: its home and Prism's reason, as an addressed note by Prism.
function settledNote(point: any, at: string | null) {
  const note: any = make("prism-note", { type: "comment", state: "addressed", "data-migration-question": point.id });
  const author = make("span", { slot: "author" }, make("prism-avatar", { kind: "prism", name: PRISM.name }), make("strong", {}, PRISM.name));
  if (at) author.append(make("prism-time", { datetime: at }));
  note.append(author, make("p", { class: "note-text" }, point.home ? `Moves to ${point.home}.` : "Prism settled where this goes."));
  if (point.settled?.reason) note.append(make("p", { class: "note-gate-context" }, point.settled.reason));
  return note;
}

/**
 * Builds a source file's parts on a rendered page: the question whether to remove the file, below the page head, and the text with no place in the new files after the document.
 * Each answer goes through the run's migration-run.answer action for that one point, and the page reads the file again once it is recorded.
 */
export function mountMigrationSource(root: any, data: any, ctx: Context) {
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
  const into = (source.targets ?? []).map((target: any) => target.path).join(" and ");
  section.append(
    make("h2", { class: "artifact-leftovers-heading", id: "artifact-leftovers-heading" }, "Text with no place in the new files"),
    make("p", { class: "muted" }, source.applied
      ? `The format migration placed every other statement of this file${into ? ` in ${into}` : ""}.`
      : `The format migration places every other statement of this file${into ? ` in ${into}` : ""}. These stay here until you say where they go.`)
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
