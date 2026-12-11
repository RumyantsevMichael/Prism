// Generated from src/server/review/public/views/artifact-review.ts by scripts/native-build/compile.mjs.
import { blockDiff } from "./block-diff.js";
import { diffHtml } from "./line-diff.js";
import { badge, chip, emptyNote, escapeHtml, keyValues, plural, shortDate } from "./util.js";
function acceptance(review) {
  if (!review.accepted) return badge("Never accepted", "warning");
  return review.changed ? badge("Changed since accepted", "warning") : badge("Matches the accepted version", "success");
}
const pad = (value) => String(value).padStart(2, "0");
function baselineTime(at, now = /* @__PURE__ */ new Date()) {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return "";
  const clock = `${pad(time.getHours())}:${pad(time.getMinutes())}`;
  if (time.toDateString() === now.toDateString()) return `Today ${clock}`;
  return `${shortDate(at, { now })}, ${clock}`;
}
const ANSWERS = { approve: "Approved", "request-changes": "Changes requested" };
function baselineWords(baseline) {
  const time = baseline.at ? baselineTime(baseline.at) : "";
  const who = baseline.by?.name ? `by ${baseline.by.name}` : "";
  const lead = baseline.kind === "accepted" ? "accepted" : baseline.kind === "source" ? time ? "proposed" : "" : ANSWERS[baseline.choice] ?? "Answered";
  const parts = baseline.kind === "source" ? [lead, time] : [lead, time, who];
  const detail = parts.filter(Boolean).join(" ");
  const detailHtml = parts.filter(Boolean).map((part) => part === time ? `<time datetime="${escapeHtml(baseline.at)}">${escapeHtml(time)}</time>` : escapeHtml(part)).join(" ");
  if (baseline.kind === "accepted") return { text: "the accepted version", detail, detailHtml, icon: "check-circle" };
  if (baseline.kind === "source") return { text: `${baseline.source?.path ?? "the source"} as the migration read it`, detail, detailHtml, icon: "layers" };
  return { text: "the version answered at a gate", detail, detailHtml, icon: "gate" };
}
const request = (baseline) => baseline.kind === "answered" && baseline.note ? `\u201C${baseline.note}\u201D` : "";
const quoted = (baseline) => request(baseline) ? `<prism-inline-note class="artifact-baseline-quote" tone="neutral"><prism-icon slot="start" name="note" size="xs" aria-hidden="true"></prism-icon><span>${escapeHtml(request(baseline))}</span></prism-inline-note>` : "";
function baselineLine(icon, text, detail, extra = "") {
  return `<div class="artifact-changes artifact-baseline" data-baseline>
    <prism-icon name="${icon}" size="sm" aria-hidden="true"></prism-icon>
    <p class="artifact-baseline-text"><strong>${escapeHtml(text)}</strong>${detail ? `<span class="muted"> \xB7 ${detail}</span>` : ""}</p>
    ${extra}
  </div>`;
}
function changesShownAtOpen(review) {
  const baseline = review?.baseline;
  return Boolean(review?.approvals?.length) && baseline?.kind !== "none" && baseline?.held === true && baseline.version !== review.version;
}
const GONE_NOTICE = "The record store no longer holds that version, so its changes cannot be shown.";
function artifactBaseline(data, render) {
  const review = data.artifact;
  if (!review) return null;
  const baseline = review.baseline ?? { kind: "none", held: false };
  const shownAtOpen = changesShownAtOpen(review);
  if (baseline.kind === "none") return { state: "none", icon: "info", text: "No earlier version to compare with", detail: "no version of this file was accepted or answered at a gate yet", detailHtml: "no version of this file was accepted or answered at a gate yet", request: "", diff: null, shownAtOpen };
  const words = baselineWords(baseline);
  const common = { icon: words.icon, detail: words.detail, detailHtml: words.detailHtml, request: request(baseline), shownAtOpen };
  if (!baseline.held) return { ...common, state: "gone", text: `Compared with ${words.text}`, diff: null };
  if (baseline.version === review.version) return { ...common, state: "same", text: `No changes since ${words.text}`, diff: null };
  return { ...common, state: "changed", text: `Compared with ${words.text}`, diff: blockDiff(render(baseline.content), render(data.content)) };
}
function changesToggleLabel(shown, diff) {
  return shown ? "Hide changes" : diff ? `Show ${plural(diff.changes, "change")}` : "Show changes";
}
function artifactChangesView(data, state, render) {
  const view = artifactBaseline(data, render);
  if (!view) return { row: "", marked: null, body: null };
  const baseline = data.artifact.baseline;
  if (view.state === "none") return { row: baselineLine(view.icon, view.text, view.detailHtml), marked: null, body: null };
  if (view.state === "gone") return { row: baselineLine(view.icon, view.text, view.detailHtml, `<p class="artifact-baseline-notice">${GONE_NOTICE}</p>`), marked: null, body: null };
  if (view.state === "same") return { row: baselineLine(view.icon, view.text, view.detailHtml, quoted(baseline)), marked: null, body: null };
  const diff = view.diff;
  const shown = state.changesShown ?? view.shownAtOpen;
  const as = state.changesAs === "source" || !diff ? "source" : "rendered";
  const label = changesToggleLabel(shown, diff);
  const toggle = `<prism-button size="sm" pressed="${shown}" aria-pressed="${shown}" data-changes-toggle><prism-icon name="eye" size="xs" aria-hidden="true"></prism-icon><span>${escapeHtml(label)}</span></prism-button>`;
  const choice = shown && diff ? `<prism-segmented label="Changes as" value="${as}" data-changes-as><span value="rendered">Rendered</span><span value="source">Source lines</span></prism-segmented>` : "";
  const legend = shown && as === "rendered" ? '<p class="artifact-diff-legend muted"><span class="artifact-diff-key" data-diff="added">Added</span><span class="artifact-diff-key" data-diff="changed">Changed</span><span class="artifact-diff-key" data-diff="removed">Removed</span></p>' : "";
  const row = `${baselineLine(view.icon, view.text, view.detailHtml, `${toggle}${choice}${quoted(baseline)}`)}${legend}`;
  if (!shown) return { row, marked: null, body: null };
  if (as === "rendered") return { row, marked: diff.html, body: null };
  const labels = baseline.kind === "accepted" ? { beforeLabel: "accepted version", afterLabel: "current version" } : baseline.kind === "source" ? { beforeLabel: "source as the migration read it", afterLabel: "proposed file" } : { beforeLabel: "answered version", afterLabel: "current version" };
  return { row, marked: null, body: `<div class="artifact-source-diff" data-diff-view>${diffHtml(baseline.content, data.content, labels)}</div>` };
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
function proposedBannerHtml(data) {
  const proposed = data.artifact?.proposed;
  if (!proposed) return "";
  const asked = (proposed.points ?? []).filter((point) => !point.settled).length;
  const state = proposed.open ? `Prism rewrote this file into its format and waits for your answers to ${proposed.open === asked ? plural(asked, "point") : `${proposed.open} of its ${plural(asked, "point")}`}. It applies the file, and the files linked to it, once the last point is answered.` : "Prism rewrote this file into its format and has every answer it asked for here. It applies the file once the files linked to it are answered too.";
  const accept = proposed.open ? `<prism-button slot="actions" variant="primary" size="sm" data-accept-recommendations>Accept Prism's recommendations</prism-button>` : "";
  return `<prism-banner class="artifact-proposed" tone="info" heading="Proposed by a format migration, not applied yet" data-proposed>
    <span>${escapeHtml(state)}</span>
    <p class="artifact-proposed-error" role="alert" data-accept-error hidden></p>
    ${accept}
  </prism-banner>`;
}
function proposedChipHtml(data) {
  return data.artifact?.proposed ? '<prism-chip tone="accent" tip="This file is not written yet: it shows what a format migration proposes">Proposed</prism-chip>' : "";
}
export {
  GONE_NOTICE,
  artifactBaseline,
  artifactChangesView,
  artifactReviewHtml,
  changesShownAtOpen,
  changesToggleLabel,
  mountArtifactReview,
  proposedBannerHtml,
  proposedChipHtml
};
