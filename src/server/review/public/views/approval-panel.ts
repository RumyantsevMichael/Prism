// The approval panel of a store document's page: each approval that waits on the file, with its question and context, the count of the file's open notes,
// and the answer form that Attention shows for it, so the person reads the changes and answers on one page; open notes never take the answer away.
import { answerList } from "./attention.js";
import { escapeHtml, plural } from "./util.js";

// A pending gate of the file as an Attention item of kind approval, which the shared answer form reads.
const approvalItem = (gate: any, data: any) => ({ id: gate.id, kind: "approval", status: gate.status, question: gate.question, context: gate.context ?? null, askedAt: gate.askedAt ?? null, answer: null, artifact: { path: data.path, scope: data.artifact?.scope ?? null }, changed: gate.changed === true });

const openNotes = (data: any) => (data.artifact?.notes ?? []).filter((note: any) => note.state === "open").length;

function notesLine(count: number) {
  const words = plural(count, "open note");
  if (!count) return `<p class="muted document-approval-notes" data-open-notes><strong>${escapeHtml(words)}</strong> on this file.</p>`;
  const tail = count === 1 ? "Approving leaves it open; it does not block the approval." : "Approving leaves them open; they do not block the approval.";
  return `<prism-inline-note class="document-approval-notes" tone="warning" role="note" data-open-notes><prism-icon slot="start" name="info" size="xs" aria-hidden="true"></prism-icon><span><strong>${escapeHtml(words)}</strong> on this file. ${tail}</span></prism-inline-note>`;
}

/** The panel's markup above a store document, or "" when no approval waits on it. */
export function approvalPanelHtml(data: any) {
  const gates = data.artifact?.approvals ?? [];
  if (!gates.length) return "";
  const count = openNotes(data);
  const bodies = gates.map((gate: any) => `<div class="document-approval-body" data-approval-gate="${escapeHtml(gate.id)}">
      <div class="document-approval-ask">
        <p class="document-approval-question">${escapeHtml(gate.question)}</p>
        ${gate.context ? `<p class="muted document-approval-context">${escapeHtml(gate.context)}</p>` : ""}
        ${notesLine(count)}
        ${gate.changed ? '<p class="notice">The file changed since this approval was asked, so approving it is refused. The agent asks again for the current version.</p>' : ""}
      </div>
      <div class="document-approval-answer" data-approval-answer="${escapeHtml(gate.id)}"><p class="muted action-loading">Loading…</p></div>
    </div>`).join("");
  return `<prism-panel class="view-section document-approval" heading="Waiting for your approval" data-approval>${bodies}</prism-panel>`;
}

/**
 * Draws each approval's answer form into the panel through the review app's gate.answer action, as Attention records it; refresh reads the page again once an answer is recorded or refused.
 * state keeps the person's unsent answers across the page's redraws.
 */
export function mountApprovalPanel(root: any, { data, api, state, renderMarkdown = null, refresh }: { data: any; api: any; state: any; renderMarkdown?: any; refresh: () => void }) {
  if (!api) return [];
  const drafts = (state.approvalDrafts ??= {});
  const lists = [];
  for (const gate of data.artifact?.approvals ?? []) {
    const slot = root.querySelector(`[data-approval-answer="${CSS.escape(gate.id)}"]`);
    if (!slot) continue;
    lists.push(answerList({ root: slot, item: approvalItem(gate, data), api, drafts, renderMarkdown, rerender: refresh, submitLabel: "Send answer", onApplied: () => refresh() }));
  }
  return lists;
}
