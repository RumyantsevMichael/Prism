// Generated from src/server/review/public/views/approval-panel.ts by scripts/native-build/compile.mjs.
import { answerList } from "./attention.js";
import { escapeHtml, plural } from "./util.js";
const approvalItem = (gate, data) => ({ id: gate.id, kind: "approval", status: gate.status, question: gate.question, context: gate.context ?? null, askedAt: gate.askedAt ?? null, answer: null, artifact: { path: data.path, scope: data.artifact?.scope ?? null }, changed: gate.changed === true });
const openNotes = (data) => (data.artifact?.notes ?? []).filter((note) => note.state === "open").length;
function notesLine(count) {
  const words = plural(count, "open note");
  if (!count) return `<p class="muted document-approval-notes" data-open-notes><strong>${escapeHtml(words)}</strong> on this file.</p>`;
  const tail = count === 1 ? "Approving leaves it open; it does not block the approval." : "Approving leaves them open; they do not block the approval.";
  return `<prism-inline-note class="document-approval-notes" tone="warning" role="note" data-open-notes><prism-icon slot="start" name="info" size="xs" aria-hidden="true"></prism-icon><span><strong>${escapeHtml(words)}</strong> on this file. ${tail}</span></prism-inline-note>`;
}
function approvalPanelHtml(data) {
  const gates = data.artifact?.approvals ?? [];
  if (!gates.length) return "";
  const count = openNotes(data);
  const bodies = gates.map((gate) => `<div class="document-approval-body" data-approval-gate="${escapeHtml(gate.id)}">
      <div class="document-approval-ask">
        <p class="document-approval-question">${escapeHtml(gate.question)}</p>
        ${gate.context ? `<p class="muted document-approval-context">${escapeHtml(gate.context)}</p>` : ""}
        ${notesLine(count)}
        ${gate.changed ? '<p class="notice">The file changed since this approval was asked, so approving it is refused. The agent asks again for the current version.</p>' : ""}
      </div>
      <div class="document-approval-answer" data-approval-answer="${escapeHtml(gate.id)}"><p class="muted action-loading">Loading\u2026</p></div>
    </div>`).join("");
  return `<prism-panel class="view-section document-approval" heading="Waiting for your approval" data-approval>${bodies}</prism-panel>`;
}
function mountApprovalPanel(root, { data, api, state, renderMarkdown = null, refresh }) {
  if (!api) return [];
  const drafts = state.approvalDrafts ??= {};
  const lists = [];
  for (const gate of data.artifact?.approvals ?? []) {
    const slot = root.querySelector(`[data-approval-answer="${CSS.escape(gate.id)}"]`);
    if (!slot) continue;
    lists.push(answerList({ root: slot, item: approvalItem(gate, data), api, drafts, renderMarkdown, rerender: refresh, submitLabel: "Send answer", onApplied: () => refresh() }));
  }
  return lists;
}
export {
  approvalPanelHtml,
  mountApprovalPanel
};
