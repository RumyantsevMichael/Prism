// Generated from src/server/review/public/views/side-panel.ts by scripts/native-build/compile.mjs.
import { highlight, highlightLines, languageOf } from "./highlight.js";
import { anchorTarget, decorateFolds, HEADING_PREFIX, LINE_RANGE, revealInDocument } from "./markdown.js";
import { escapeHtml } from "./util.js";
import { bindViewLinks, viewKind, viewNoteHtml } from "./design-views.js";
import { artifactBaseline, changesToggleLabel, GONE_NOTICE } from "./artifact-review.js";
import { onPreferencesChange, preference, setPreference } from "../kit/preferences.js";
const LEGACY_WIDTH_KEY = "prism.sidePanelWidth";
const MIN_WIDTH = 320;
const MAX_SHARE = 0.42;
function storedWidth() {
  const value = preference("sidePanel.width");
  return Number.isFinite(value) && value >= MIN_WIDTH ? value : null;
}
function storeWidth(value) {
  void setPreference("sidePanel.width", Math.round(value)).catch(() => {
  });
}
function legacyWidth() {
  try {
    const value = Number(localStorage.getItem(LEGACY_WIDTH_KEY));
    localStorage.removeItem(LEGACY_WIDTH_KEY);
    return Number.isFinite(value) && value >= MIN_WIDTH ? value : null;
  } catch {
    return null;
  }
}
function takesNotes(data, { fromUrl }) {
  return Boolean(data.artifact) && !fromUrl && data.kind !== "source";
}
const NOTES_TOOLBAR = '<prism-doc-toolbar><span slot="start" class="artifact-notes" data-artifact-notes></span></prism-doc-toolbar>';
const GATE_BANNER = `<prism-banner class="side-panel-gate" tone="info" heading="Waits for your approval" data-panel-gate><p>You answer it on the document's page, which shows the whole document with all its notes.</p><prism-button slot="actions" size="sm" data-panel-open-page>Open page to answer</prism-button></prism-banner>`;
const TOO_LARGE = "Open the document's page to see its changes as source lines.";
function panelChanges(data, state, render) {
  if (!data.artifact || !data.path.toLowerCase().endsWith(".md")) return { end: "", marked: null, gate: "" };
  const view = artifactBaseline(data, render);
  const gate = data.artifact.approvals?.length ? GATE_BANNER : "";
  const tooLarge = view.state === "changed" && !view.diff;
  const tip = view.state === "gone" ? GONE_NOTICE : [view.detail, view.request, tooLarge ? TOO_LARGE : ""].filter(Boolean).join(" \xB7 ");
  const words = `<prism-inline-note slot="end" class="side-panel-baseline" tone="muted"${tip ? ` tip="${escapeHtml(tip)}" tabindex="0"` : ""} data-panel-baseline><prism-icon slot="start" name="${view.icon}" size="xs" aria-hidden="true"></prism-icon><span>${escapeHtml(view.text)}</span></prism-inline-note>`;
  if (view.state !== "changed" || !view.diff) return { end: words, marked: null, gate };
  const shown = state.changesShown ?? view.shownAtOpen;
  const toggle = `<prism-button slot="end" size="sm" pressed="${shown}" aria-pressed="${shown}" data-panel-changes-toggle data-focus-key="panel-changes-toggle"><prism-icon name="eye" size="xs" aria-hidden="true"></prism-icon><span>${escapeHtml(changesToggleLabel(shown, view.diff))}</span></prism-button>`;
  return { end: words + toggle, marked: shown ? view.diff.html : null, gate };
}
const reviewSignature = (data) => {
  const review = data.artifact;
  if (!review) return "";
  const baseline = review.baseline ?? {};
  return JSON.stringify([review.version, (review.approvals ?? []).map((gate) => gate.id), baseline.kind, baseline.version, baseline.held, baseline.at, baseline.choice, baseline.note]);
};
const wholeBlock = (content) => `<prism-doc class="diagram-notes" notes><div class="md-block" data-block="0">${content}</div></prism-doc><div data-notes-after></div>`;
function fileBody(data, { renderMarkdown, notes = false, marked = null }) {
  if (data.kind === "source") {
    const note2 = data.note ? `<p class="side-panel-note">${escapeHtml(data.note)}</p>` : "";
    const lines = highlightLines(data.content.replace(/\r\n/g, "\n").replace(/\n$/, ""), languageOf(data.path));
    return `${note2}<ol class="source-lines">${lines.map((line, index) => `<li id="${HEADING_PREFIX}L${index + 1}"><code>${line || " "}</code></li>`).join("")}</ol>`;
  }
  if (data.path.toLowerCase().endsWith(".md")) {
    if (notes) return `<prism-doc class="document-content" notes${marked !== null ? " data-diff-view" : ""}>${marked ?? (renderMarkdown(data.path, data.content, data.links, { blocks: true }) || '<p class="muted">The document is empty.</p>')}</prism-doc><div data-notes-after></div>`;
    return `<prism-doc class="document-content">${renderMarkdown(data.path, data.content, data.links) || '<p class="muted">The document is empty.</p>'}</prism-doc>`;
  }
  if (data.path.toLowerCase().endsWith(".puml")) return notes ? wholeBlock("") : "";
  const note = data.kind ? '<p class="side-panel-note">Open it as a page to see it as a structured view.</p>' : "";
  const code = `<prism-code language="${escapeHtml(languageOf(data.path) ?? "")}"><pre><code>${highlight(data.content, languageOf(data.path))}</code></pre></prism-code>`;
  return notes ? `${note}${wholeBlock(code)}` : `${note}${code}`;
}
const notesOf = (data) => JSON.stringify(data.artifact ? [data.artifact.version ?? null, data.artifact.notes ?? []] : null);
const NARROW = "(max-width: 720px)";
const controlsOf = (root) => [...root.querySelectorAll("button, a[href], input, textarea, select, summary, [tabindex], prism-button")];
const SCOPES = "prism-note[data-note], [data-block]";
const scopeOf = (control) => {
  const scope = control.closest(SCOPES);
  if (!scope) return null;
  return scope.matches("prism-note[data-note]") ? `prism-note[data-note="${CSS.escape(scope.dataset.note)}"]` : `[data-block="${CSS.escape(scope.dataset.block)}"]`;
};
const nameOf = (control) => `${control.tagName}|${(control.getAttribute("aria-label") || control.textContent || "").trim()}`;
function namesakes(body, scope, name) {
  const root = scope ? body.querySelector(scope) : body;
  if (!root) return [];
  return controlsOf(root).filter((control) => nameOf(control) === name && scopeOf(control) === scope);
}
function captureFocus(body) {
  const active = document.activeElement;
  if (!active || !body.contains(active)) return null;
  const key = active.closest("[data-focus-key]")?.dataset.focusKey ?? null;
  const scope = scopeOf(active);
  const name = nameOf(active);
  return { key, scope, name, nth: namesakes(body, scope, name).indexOf(active) };
}
function restoreFocus(body, focus) {
  if (!focus || body.contains(document.activeElement)) return;
  const keyed = focus.key ? [...body.querySelectorAll("[data-focus-key]")].find((control) => control.dataset.focusKey === focus.key) : null;
  const target = keyed ?? (focus.nth >= 0 ? namesakes(body, focus.scope, focus.name)[focus.nth] : null);
  target?.focus({ preventScroll: true });
}
function createSidePanel({ shell, sheet = null, fetchJson, fetchArtifact = (path) => fetchJson(`./api/artifact?path=${encodeURIComponent(path)}`), renderMarkdown, mountDiagram = null, mountNotes = null, closeNotes = null, viewState = null, onOpenTab, onOpenClause = null, onChange, describe = (path) => ({ label: path.split("/").pop() || path, kind: "File", code: true }) }) {
  const root = document.getElementById("side-panel");
  const home = { parent: root.parentElement, next: root.nextSibling };
  const source = document.getElementById("side-panel-source");
  const body = document.getElementById("side-panel-body");
  const openButton = document.getElementById("side-panel-open");
  const closeButton = document.getElementById("side-panel-close");
  const resizer = document.getElementById("side-panel-resizer");
  let current = null;
  let request = 0;
  const ownStates = /* @__PURE__ */ new Map();
  const stateOf = (ref) => {
    if (viewState) return viewState(ref);
    if (!ownStates.has(ref)) ownStates.set(ref, {});
    return ownStates.get(ref);
  };
  let notesView = null;
  const applyWidth = (value) => {
    const limit = Math.max(MIN_WIDTH, window.innerWidth * MAX_SHARE);
    const width = Math.min(Math.max(value, MIN_WIDTH), limit);
    shell.style.setProperty("--side-panel-width", `${width}px`);
    return width;
  };
  const legacy = legacyWidth();
  if (legacy && storedWidth() === null) storeWidth(legacy);
  const saved = storedWidth();
  if (saved) applyWidth(saved);
  onPreferencesChange((keys) => {
    const width = keys.includes("sidePanel.width") ? storedWidth() : null;
    if (width) applyWidth(width);
  });
  const inSheet = () => Boolean(sheet) && root.parentElement !== home.parent;
  function goHome() {
    if (inSheet()) home.parent.insertBefore(root, home.next?.parentNode === home.parent ? home.next : null);
  }
  function setOpen(open) {
    const narrow = open && sheet && (globalThis.matchMedia?.(NARROW).matches ?? false);
    root.hidden = !open;
    if (narrow) {
      if (!inSheet()) sheet.append(root);
      if (!sheet.isOpen) sheet.show();
    } else {
      if (inSheet() && sheet.isOpen) sheet.close();
      goHome();
    }
    shell.classList.toggle("side-panel-open", open && !narrow);
    onChange?.(open);
  }
  function header({ eyebrow, name, detail, ref, code = false }) {
    root.setAttribute("eyebrow", eyebrow);
    root.setAttribute("heading", name);
    sheet?.setAttribute("heading", name);
    source.textContent = detail ?? "";
    source.hidden = !detail;
    source.toggleAttribute("data-code-subject", code);
    openButton.hidden = !ref;
  }
  function scrollTo(anchor) {
    body.querySelectorAll(".source-lines li.in-range").forEach((line) => line.classList.remove("in-range"));
    if (!anchor) {
      body.scrollTop = 0;
      return;
    }
    const target = anchorTarget(body, anchor);
    if (!target) return;
    revealInDocument(target);
    const range = anchor.match(LINE_RANGE);
    if (range) {
      const end = Number(range[2] ?? range[1]);
      for (let line = target; line && Number(line.id.slice(HEADING_PREFIX.length + 1)) <= end; line = line.nextElementSibling) line.classList.add("in-range");
    }
    body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top - clearance();
  }
  function clearance() {
    body.querySelector(":scope > prism-doc-toolbar")?.measure?.();
    return Number.parseFloat(getComputedStyle(body).scrollPaddingTop) || 0;
  }
  function land(id) {
    const element = notesView?.land?.(id) ?? null;
    if (!element) {
      body.scrollTop = 0;
      return;
    }
    let block = element.previousElementSibling;
    while (block && block.tagName === "PRISM-NOTE") block = block.previousElementSibling;
    const target = block?.hasAttribute("data-block") ? block : element;
    body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top - clearance();
  }
  async function drawDiagrams(data, ticket) {
    if (!mountDiagram || data.kind) return;
    const diagrams = data.diagrams?.length ? data.diagrams : data.path.toLowerCase().endsWith(".puml") ? [{ path: data.path, source: data.content }] : [];
    for (const diagram of diagrams) {
      if (ticket !== request) return;
      const slot = document.createElement("div");
      slot.className = "side-panel-diagram";
      (body.querySelector(".diagram-notes > [data-block='0']") ?? body).appendChild(slot);
      await mountDiagram(slot, diagram).catch((error) => {
        slot.innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
      });
    }
  }
  function viewHeader(data) {
    if (!data.view) return;
    header({ eyebrow: viewKind(data.view), name: data.view.question, detail: null, ref: current.ref });
  }
  function render(data, anchor, { keepScroll = false, note = null } = {}) {
    const top = body.scrollTop;
    const focus = captureFocus(body);
    viewHeader(data);
    const notes = Boolean(mountNotes) && takesNotes(data, current);
    closeNotes?.();
    const state = stateOf(current.ref);
    const changes = notes ? panelChanges(data, state, (content) => renderMarkdown(data.path, content, data.links, { blocks: true })) : { end: "", marked: null, gate: "" };
    const toolbar = notes ? NOTES_TOOLBAR.replace("</prism-doc-toolbar>", `${changes.end}</prism-doc-toolbar>`) : "";
    body.innerHTML = toolbar + changes.gate + (data.view ? viewNoteHtml(data.view, "view-note side-panel-view-note") : "") + fileBody(data, { renderMarkdown, notes, marked: changes.marked });
    body.querySelector("[data-panel-changes-toggle]")?.addEventListener("click", (event) => {
      state.changesShown = event.currentTarget.getAttribute("aria-pressed") !== "true";
      render(data, null, { keepScroll: true });
    });
    body.querySelector("[data-panel-open-page]")?.addEventListener("click", () => {
      if (current?.ref) onOpenTab(current.ref, null);
    });
    for (const content of body.querySelectorAll(".document-content")) decorateFolds(content, current.folds);
    notesView = notes ? mountNotes({ root: body, data, ref: current.ref, refresh: () => refresh({ force: true }) }) : null;
    restoreFocus(body, focus);
    void drawDiagrams(data, request).then(() => {
      if (keepScroll) body.scrollTop = top;
    });
    if (keepScroll) body.scrollTop = top;
    else if (note) land(note);
    else scrollTo(anchor);
  }
  async function showFile(path, anchor = null, { url = null, eyebrow = null, tab = true, note = null } = {}) {
    const ticket = ++request;
    const source2 = url ?? `./api/artifact?path=${encodeURIComponent(path)}`;
    const same = current?.ref === path && current?.url === source2;
    current = { ref: path, url: source2, fromUrl: Boolean(url), tab, anchor, content: same ? current.content : null, diagrams: same ? current.diagrams : null, review: same ? current.review : null, notes: same ? current.notes : null, folds: same ? current.folds : /* @__PURE__ */ new Set() };
    const named = describe(path);
    const range = anchor ? anchor.match(LINE_RANGE) : null;
    const where = anchor ? range ? range[2] ? `lines ${anchor.slice(1).replace("-", "\u2013")}` : `line ${range[1]}` : `#${anchor}` : "";
    header({ eyebrow: eyebrow ?? named.kind, name: named.label, detail: named.code ? [path, where].filter(Boolean).join(" \xB7 ") : where, ref: tab ? path : null, code: named.code });
    setOpen(true);
    if (same && current.content !== null) {
      if (note) land(note);
      else scrollTo(anchor);
      return;
    }
    closeNotes?.();
    notesView = null;
    body.innerHTML = '<p class="muted side-panel-loading">Loading\u2026</p>';
    try {
      const data = await (url ? fetchJson(url) : fetchArtifact(path));
      if (ticket !== request) return;
      current.content = data.content;
      current.diagrams = JSON.stringify(data.diagrams ?? []);
      current.review = reviewSignature(data);
      current.notes = notesOf(data);
      render(data, anchor, { note });
    } catch (error) {
      if (ticket !== request) return;
      body.innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
    }
  }
  function showContent({ eyebrow, name, detail = null, html, ref = null, at = "start" }) {
    ++request;
    current = { ref, anchor: null, content: null, folds: /* @__PURE__ */ new Set(), custom: true };
    header({ eyebrow, name, detail, ref });
    closeNotes?.();
    notesView = null;
    body.innerHTML = html;
    for (const content of body.querySelectorAll(".document-content")) decorateFolds(content, current.folds);
    setOpen(true);
    body.scrollTop = at === "end" ? body.scrollHeight : 0;
    if (at === "end" && inSheet()) requestAnimationFrame(() => body.lastElementChild?.scrollIntoView({ block: "end" }));
  }
  function close() {
    closeNotes?.();
    notesView = null;
    ++request;
    current = null;
    body.replaceChildren();
    setOpen(false);
  }
  sheet?.addEventListener("prism-close", () => {
    if (inSheet() && !root.hidden) close();
  });
  async function refresh({ force = false } = {}) {
    if (!current?.ref || current.custom || current.content === null) return;
    const ticket = request;
    try {
      const data = await (current.fromUrl ? fetchJson(current.url) : fetchArtifact(current.ref));
      if (!force && data.artifact?.nextNoteOffset != null) return;
      const diagrams = JSON.stringify(data.diagrams ?? []);
      const review = reviewSignature(data);
      const notes = notesOf(data);
      if (ticket !== request || !current || !force && data.content === current.content && diagrams === current.diagrams && review === current.review && notes === current.notes) return;
      current.content = data.content;
      current.diagrams = diagrams;
      current.review = review;
      current.notes = notes;
      render(data, current.anchor, { keepScroll: true });
    } catch {
    }
  }
  if (onOpenClause) bindViewLinks(body, onOpenClause);
  body.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && event.target?.closest?.("[data-composer]")) event.preventDefault();
  });
  openButton.addEventListener("click", () => {
    if (current?.ref) onOpenTab(current.ref, current.anchor);
  });
  closeButton.addEventListener("click", close);
  resizer.addEventListener("prism-resize", (event) => {
    const width = applyWidth(event.detail.width);
    resizer.setAttribute("value", String(width));
    if (event.detail.done) storeWidth(width);
  });
  resizer.addEventListener("prism-resize-reset", () => {
    shell.style.removeProperty("--side-panel-width");
    resizer.removeAttribute("value");
    void setPreference("sidePanel.width", null).catch(() => {
    });
  });
  return { showFile, showContent, close, refresh, isOpen: () => !root.hidden, body, current: () => current };
}
export {
  createSidePanel
};
