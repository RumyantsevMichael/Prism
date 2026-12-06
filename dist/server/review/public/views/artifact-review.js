// Generated from src/server/review/public/views/artifact-review.ts by scripts/native-build/compile.mjs.
import { blockDiff } from "./block-diff.js";
import { diffHtml } from "./line-diff.js";
import { badge, chip, emptyNote, escapeHtml, keyValues, plural } from "./util.js";
function acceptance(review) {
  if (!review.accepted) return badge("Never accepted", "warning");
  return review.changed ? badge("Changed since accepted", "warning") : badge("Matches the accepted version", "success");
}
function artifactChangesView(data, state, render) {
  const review = data.artifact;
  if (!review) return { row: "", body: null };
  if (review.accepted && review.accepted.content === null) {
    return { row: '<p class="notice artifact-changes-notice">The record store no longer holds the accepted version of this file, so its changes cannot be shown.</p>', body: null };
  }
  if (review.accepted && !review.changed) return { row: "", body: null };
  const before = review.accepted ? review.accepted.content : "";
  const diff = blockDiff(render(before), render(data.content));
  const shown = state.changesShown === true;
  const as = state.changesAs === "source" || !diff ? "source" : "rendered";
  const label = shown ? "Hide changes" : diff ? `Show ${plural(diff.changes, "change")}` : "Show changes";
  const choice = shown && diff ? `<prism-segmented label="Changes as" value="${as}" data-changes-as><span value="rendered">Rendered</span><span value="source">Source lines</span></prism-segmented>` : "";
  const legend = shown && as === "rendered" ? '<p class="artifact-diff-legend muted"><span class="artifact-diff-key" data-diff="added">Added</span><span class="artifact-diff-key" data-diff="changed">Changed</span><span class="artifact-diff-key" data-diff="removed">Removed</span></p>' : "";
  const row = `<div class="artifact-changes" data-artifact-changes>
    ${badge(review.accepted ? "Changed since the accepted version" : "Never accepted, so every block is new", "warning")}
    <prism-button size="sm" pressed="${shown}" data-changes-toggle><prism-icon name="eye" size="xs" aria-hidden="true"></prism-icon><span>${escapeHtml(label)}</span></prism-button>
    ${choice}
  </div>${legend}`;
  if (!shown) return { row, body: null };
  const labels = review.accepted ? { beforeLabel: "accepted version", afterLabel: "current version" } : { beforeLabel: "nothing accepted yet", afterLabel: "whole file" };
  const body = as === "rendered" ? `<prism-doc class="document-content" data-diff-view>${diff.html}</prism-doc>` : `<div class="artifact-source-diff" data-diff-view>${diffHtml(before, data.content, labels)}</div>`;
  return { row, body };
}
const linesOf = (content) => (String(content ?? "").match(/[^\n]*\n|[^\n]+$/g) ?? []).map((line) => line.replace(/\r?\n$/, ""));
function numberedLines(data, open) {
  const lines = linesOf(data.content);
  const rows = lines.map((line, index) => `<li class="artifact-line" id="L${index + 1}"><span class="artifact-line-number">${index + 1}</span><span class="artifact-line-text">${escapeHtml(line)}</span></li>`).join("");
  return `<prism-disclosure class="artifact-review-lines" summary="Lines of the current version" data-artifact-lines${open ? " open" : ""}>
    ${lines.length ? `<div class="artifact-lines-scroll"><ol class="artifact-lines">${rows}</ol></div>` : emptyNote("The file holds no lines.")}
  </prism-disclosure>`;
}
function topLine(box) {
  const lines = box.querySelectorAll(".artifact-line");
  if (!lines.length) return null;
  const boxTop = box.getBoundingClientRect().top;
  let low = 0, high = lines.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lines[middle].getBoundingClientRect().top - boxTop <= 0) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, offset: boxTop - lines[low].getBoundingClientRect().top };
}
function keepLinesInView(box, state) {
  if (!box) return;
  const kept = state.artifactLinesScroll;
  const restore = () => {
    const line = box.querySelector(`#L${kept.line}`);
    box.scrollTop = line ? line.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + kept.offset : kept.top;
  };
  const staged = () => box.closest(".artifact-stage") !== null;
  const settle = () => {
    if (!box.isConnected) return;
    if (staged()) requestAnimationFrame(settle);
    else if (box.clientHeight) restore();
  };
  if (kept) {
    if (box.clientHeight && !staged()) restore();
    else requestAnimationFrame(settle);
  }
  let pending = false;
  box.addEventListener("scroll", () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (!box.isConnected) return;
      const found = topLine(box);
      state.artifactLinesScroll = found ? { ...found, top: box.scrollTop } : null;
    });
  });
}
function artifactReviewHtml(data, state = {}) {
  const review = data.artifact;
  if (!review) return "";
  return `<prism-panel class="view-section artifact-review" heading="Review">
    ${keyValues([["Scope", chip(escapeHtml(review.scope?.label ?? "workspace"), { attributes: " data-scope-label" })], ["Accepted", acceptance(review)]])}
    ${numberedLines(data, state.artifactLinesOpen === true)}
  </prism-panel>`;
}
function mountArtifactReview(root, state) {
  root.querySelector("[data-artifact-lines]")?.addEventListener("toggle", (event) => {
    state.artifactLinesOpen = event.detail.open === true;
  });
  keepLinesInView(root.querySelector(".artifact-lines-scroll"), state);
}
export {
  artifactChangesView,
  artifactReviewHtml,
  mountArtifactReview
};
