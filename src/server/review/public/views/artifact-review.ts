import { blockDiff } from "./block-diff.js";
import { diffHtml } from "./line-diff.js";
import { badge, chip, emptyNote, escapeHtml, keyValues, plural } from "./util.js";

// The review view of a store artifact, shown above its content: its scope, and its lines against the version a person last accepted.
// People's notes on the file show on the document itself and in the header's navigator, which the document notes view draws.

function acceptance(review: any) {
  if (!review.accepted) return badge("Never accepted", "warning");
  return review.changed ? badge("Changed since accepted", "warning") : badge("Matches the accepted version", "success");
}

// The changes of a store artifact's text against the version a person last accepted, or against nothing when no version was accepted yet.
// A line above the text says that it changed and shows or hides the changes, which the text then shows on its rendered blocks or as numbered source lines.

/**
 * The line above a store artifact's text, and the text's body while its changes show, as { row, body }, with body null when the text shows as it is.
 * render(content) renders a version of the file as the page renders the file; state keeps whether the changes show and how.
 */
export function artifactChangesView(data: any, state: any, render: any) {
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
  const body = as === "rendered" ? `<prism-doc class="document-content" data-diff-view>${diff!.html}</prism-doc>` : `<div class="artifact-source-diff" data-diff-view>${diffHtml(before, data.content, labels)}</div>`;
  return { row, body };
}

// The lines of a text as get_artifact numbers them for offset: each ends at a line feed, and a last line without one still counts.
const linesOf = (content: any) => (String(content ?? "").match(/[^\n]*\n|[^\n]+$/g) ?? []).map((line) => line.replace(/\r?\n$/, ""));

// Every line of the current version with its number, also when the file matches its accepted version and for the lines the changes leave out,
// so the person reads here each line's number as the tools give it; it opens as the person left it, and is closed when the page opens.
function numberedLines(data: any, open: any) {
  const lines = linesOf(data.content);
  const rows = lines.map((line, index) => `<li class="artifact-line" id="L${index + 1}"><span class="artifact-line-number">${index + 1}</span><span class="artifact-line-text">${escapeHtml(line)}</span></li>`).join("");
  return `<prism-disclosure class="artifact-review-lines" summary="Lines of the current version" data-artifact-lines${open ? " open" : ""}>
    ${lines.length ? `<div class="artifact-lines-scroll"><ol class="artifact-lines">${rows}</ol></div>` : emptyNote("The file holds no lines.")}
  </prism-disclosure>`;
}

// The line at the top of the numbered lines' own scroll box, as { line, offset } with offset the pixels the box has scrolled past that line's top, found by halving.
function topLine(box: any) {
  const lines = box.querySelectorAll(".artifact-line");
  if (!lines.length) return null;
  const boxTop = box.getBoundingClientRect().top;
  let low = 0, high = lines.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lines[middle].getBoundingClientRect().top - boxTop <= 0) low = middle; else high = middle - 1;
  }
  return { line: low + 1, offset: boxTop - lines[low].getBoundingClientRect().top };
}

// The page redraws the card for a changed file or an arriving note, so the numbered lines' scroll box shows the line the person scrolled to again,
// as the page keeps its own scroll; a line that no longer exists leaves the box where it was.
function keepLinesInView(box: any, state: any) {
  if (!box) return;
  const kept = state.artifactLinesScroll;
  const restore = () => {
    const line = box.querySelector(`#L${kept.line}`);
    box.scrollTop = line ? line.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + kept.offset : kept.top;
  };
  // A box that is not shown yet, as while its disclosure still renders or while the page builds the view out of sight, takes its place once it is shown,
  // since moving the box into the page drops its scroll; a box that leaves the page first is left alone.
  const staged = () => box.closest(".artifact-stage") !== null;
  const settle = () => {
    if (!box.isConnected) return;
    if (staged()) requestAnimationFrame(settle);
    else if (box.clientHeight) restore();
  };
  if (kept) { if (box.clientHeight && !staged()) restore(); else requestAnimationFrame(settle); }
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

/** The review view's markup for an artifact the record store serves, or "" for any other file; state is the page's view state of the file, which keeps the numbered lines open or closed. */
export function artifactReviewHtml(data: any, state: any = {}) {
  const review = data.artifact;
  if (!review) return "";
  return `<prism-panel class="view-section artifact-review" heading="Review">
    ${keyValues([["Scope", chip(escapeHtml(review.scope?.label ?? "workspace"), { attributes: " data-scope-label" })], ["Accepted", acceptance(review)]])}
    ${numberedLines(data, state.artifactLinesOpen === true)}
  </prism-panel>`;
}

/** Keeps the numbered lines of a rendered review view open or closed, and at the line the person scrolled to, across the page's redraws. */
export function mountArtifactReview(root: any, state: any) {
  root.querySelector("[data-artifact-lines]")?.addEventListener("toggle", (event: any) => { state.artifactLinesOpen = event.detail.open === true; });
  keepLinesInView(root.querySelector(".artifact-lines-scroll"), state);
}
