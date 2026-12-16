// Generated from src/server/review/public/views/document-notes.ts by scripts/native-build/compile.mjs.
import { plural } from "./util.js";
import { agoText } from "../kit/claim-time.js";
import { applyListedAction } from "./actions.js";
const NARROW = "(max-width: 720px)";
function deliveryReason(mention, delivery, now = Date.now()) {
  const when = delivery?.at ? `, ${agoText(delivery.at, now)}` : "";
  if (delivery?.state === "reached") return `Read by a session working on it${when}`;
  if (delivery?.state === "delivered") return `Delivered ${delivery.reason ?? "to the session"}${when}`;
  if (delivery?.state === "pending") return delivery.reason ?? "Delivered when the session next calls Prism";
  if (delivery?.state === "not-reached") return `${delivery.reason ?? "Prism could not reach the session."} The note stays open.`;
  if (delivery?.state === "kept" || mention.kind === "item") return "No session works on it now; the agents that start on it read the note";
  return "Delivered when the session next calls Prism";
}
const PHONE_REPLIES = 3;
const BREAKING = /* @__PURE__ */ new Set(["P", "LI", "UL", "OL", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "DIV", "PRE", "BR", "PRISM-CODE"]);
const CONTROLS = "prism-note-marker, .md-note, .md-fold, prism-note, .note-inline, .md-anchor, del.prism-doc-del";
const MENTION_TOKEN = /@(item|session):([^\s@]+)/g;
const HOVER_DELAY_MS = 300;
function shownMap(block) {
  const chars = [];
  const spots = [];
  let pending = false;
  let pendingSpot = null;
  const space = (spot) => {
    if (chars.length && !pending) {
      pending = true;
      pendingSpot = spot;
    }
  };
  const push = (character, spot) => {
    if (pending) {
      chars.push(" ");
      spots.push(pendingSpot);
      pending = false;
    }
    chars.push(character);
    spots.push(spot);
  };
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.data;
      for (let index = 0; index < text.length; index += 1) {
        const spot = { node, offset: index };
        if (/\s/.test(text[index])) space(spot);
        else push(text[index], spot);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node;
    if (element !== block && element.matches(CONTROLS)) return;
    const breaks = BREAKING.has(element.tagName);
    if (breaks) space(null);
    for (const child of element.childNodes) walk(child);
    if (breaks) space(null);
  };
  walk(block);
  return { text: chars.join(""), spots };
}
function rangeOffsets(map, range) {
  let first = -1;
  let last = -1;
  for (let index = 0; index < map.spots.length; index += 1) {
    const spot = map.spots[index];
    if (!spot) continue;
    try {
      if (range.comparePoint(spot.node, spot.offset) < 0) continue;
      if (range.comparePoint(spot.node, spot.offset + 1) > 0) break;
    } catch {
      continue;
    }
    if (first < 0) first = index;
    last = index;
  }
  return first < 0 ? null : { start: first, end: last + 1 };
}
function segments(map, start, end) {
  const out = [];
  for (let index = start; index < end; index += 1) {
    const spot = map.spots[index];
    if (!spot) continue;
    const last = out.at(-1);
    if (last && last.node === spot.node && spot.offset >= last.to) last.to = spot.offset + 1;
    else out.push({ node: spot.node, from: spot.offset, to: spot.offset + 1 });
  }
  return out;
}
const idsOf = (value) => (value ?? "").split(/\s+/).filter(Boolean);
const narrow = () => globalThis.matchMedia?.(NARROW).matches ?? false;
const fileName = (path) => path.split("/").pop() || path;
const hueOf = (name) => String(1 + [...String(name ?? "")].reduce((sum, character) => sum + character.charCodeAt(0), 0) % 4);
function make(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === void 0 || value === false) continue;
    if (name === "class") element.className = String(value);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children);
  return element;
}
function button(text, attributes = {}) {
  return make("prism-button", { size: "sm", variant: "ghost", ...attributes }, text);
}
function iconButton(label, icon, attributes = {}) {
  return make("prism-button", { size: "sm", variant: "ghost", label, tip: label, ...attributes }, make("prism-icon", { name: icon, size: "xs", "aria-hidden": "true" }));
}
let hoverCard = null;
let hoverTimer = 0;
let hideTimer = 0;
let layer = null;
const actives = /* @__PURE__ */ new Map();
let me = null;
const triedMe = /* @__PURE__ */ new Set();
function popoverLayer() {
  if (!layer || !layer.isConnected) {
    layer = make("div", { class: "note-overlay-layer" });
    document.body.append(layer);
  }
  return layer;
}
function closeDocumentNotes(place = "page") {
  actives.get(place)?.teardown();
  actives.delete(place);
}
const LISTING_FRESH_MS = 3e3;
const LISTING_WAIT_MS = 4e3;
const gateListings = /* @__PURE__ */ new Map();
const loadingListings = /* @__PURE__ */ new Map();
const TARGETS_FRESH_MS = 3e3;
const targetReads = /* @__PURE__ */ new Map();
const loadingTargets = /* @__PURE__ */ new Map();
const targetsKey = (target, sessions) => `${target}|${sessions.join(",")}`;
const namedHarnesses = /* @__PURE__ */ new Map();
const continueListings = /* @__PURE__ */ new Map();
const SESSIONS_FRESH_MS = 15e3;
let mentionSessions = null;
let sessionsReadAt = 0;
let knownSessions = [];
function mountDocumentNotes(options) {
  const place = options.place ?? "page";
  closeDocumentNotes(place);
  const controller = new Controller(options);
  actives.set(place, controller);
  controller.mount();
  return controller;
}
function clampedHint(hint) {
  requestAnimationFrame(() => {
    const cut = hint.isConnected && hint.scrollHeight > hint.clientHeight + 1;
    hint.toggleAttribute("shortened", cut);
    if (cut) hint.setAttribute("tabindex", "0");
    else hint.removeAttribute("tabindex");
  });
}
class Controller {
  options;
  notes;
  blocks;
  doc;
  view;
  popovers = /* @__PURE__ */ new Map();
  maps = /* @__PURE__ */ new Map();
  roadmap = /* @__PURE__ */ new Map();
  listeners = [];
  narrow;
  composers = /* @__PURE__ */ new Map();
  selectionTimer = 0;
  pointerInPopover = false;
  crossLive = null;
  constructor(options) {
    this.options = options;
    this.blocks = options.data.artifact?.blocks ?? [];
    const supplied = (options.supplied ?? []).map((note) => ({
      id: note.id,
      type: note.type,
      state: note.state,
      author: note.author,
      at: note.at ?? "",
      text: note.text,
      supplied: note,
      placement: Number.isInteger(note.block) && this.blocks[note.block] ? { index: note.block, status: "kept" } : null
    }));
    this.notes = [...options.data.artifact?.notes ?? [], ...supplied];
    this.doc = options.root.querySelector("prism-doc[notes]");
    this.view = options.state.notes ??= { open: null, current: null, expanded: [], earlier: [], folded: {}, drafts: {}, tapped: null, phoneComposer: null };
    this.narrow = options.layout === "narrow" || narrow();
  }
  get place() {
    return this.options.place ?? "page";
  }
  get active() {
    return actives.get(this.place) === this;
  }
  get artifact() {
    return this.options.data.artifact;
  }
  // ---------- Reading ----------
  isFile() {
    return this.blocks.length === 1 && this.blocks[0].kind === "file";
  }
  open() {
    return this.notes.filter((note) => note.state === "open");
  }
  placed(note) {
    return note.placement?.status !== "gone" && Number.isInteger(note.placement?.index);
  }
  // Open notes in document order: by block, then by where their words start, then by time; gone ones last.
  ordered() {
    const key = (note) => this.placed(note) ? [0, note.placement.index, note.placement.words?.start ?? -1] : [1, 0, 0];
    return this.open().slice().sort((a, b) => {
      const [x, y] = [key(a), key(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || String(a.at).localeCompare(String(b.at));
    });
  }
  section(index) {
    if (index !== null && index !== void 0) {
      for (let at = Math.min(index, this.blocks.length - 1); at >= 0; at -= 1) if (this.blocks[at]?.kind === "heading") return this.blocks[at].shown ?? fileName(this.options.path);
    }
    return fileName(this.options.path);
  }
  noteSection(note) {
    return this.section(this.placed(note) ? note.placement.index : note.block?.index ?? null);
  }
  blockElement(index) {
    return this.doc?.querySelector(`[data-block="${index}"]`) ?? null;
  }
  mapOf(index) {
    let map = this.maps.get(index);
    if (!map) {
      const element = this.blockElement(index);
      if (!element) return null;
      map = shownMap(element);
      this.maps.set(index, map);
    }
    return map;
  }
  // Where a note's kept words start in the block's text as the page reads it: the placement's start where both read the block alike, else the nearest appearance.
  wordsAt(note) {
    const words = note.words;
    const map = this.mapOf(note.placement.index);
    if (!words || !map || note.placement.words?.status !== "kept") return null;
    const start = note.placement.words.start;
    if (map.text.startsWith(words.text, start)) return { start, end: start + words.text.length };
    let best = -1;
    for (let at = map.text.indexOf(words.text); at !== -1; at = map.text.indexOf(words.text, at + 1)) if (best < 0 || Math.abs(at - start) < Math.abs(best - start)) best = at;
    return best < 0 ? null : { start: best, end: best + words.text.length };
  }
  target(note) {
    const base = this.artifact.target ?? `artifact:${this.artifact.scope?.label ?? "workspace"}:${this.options.path}`;
    return note ? `${base.replace(/^artifact:/, "note:")}#${note}` : base;
  }
  // ---------- Mounting ----------
  mount() {
    this.loadRoadmap();
    for (const note of this.notes) if (note.gate?.status === "pending") void this.loadListing(note.gate.id);
    for (const note of this.notes) if (this.authorSession(note) && (note.replies ?? []).some((reply) => (reply.deliveries ?? []).some((delivery) => delivery.session && delivery.state !== "pending")) && !targetReads.has(targetsKey(this.target(note.id), []))) void this.loadTargets(this.target(note.id), []);
    void this.learnMe();
    this.drawHeader();
    if (this.doc) {
      this.highlight();
      this.decorateBlocks();
      if (this.narrow) this.drawInline();
    }
    this.drawAfter();
    if (this.narrow) this.mountCrossLive();
    this.drawSupplied();
    this.bindDocument();
    if (!this.narrow) this.reopen();
    else this.restorePhoneComposer();
  }
  teardown() {
    this.captureDrafts();
    this.closePopovers({ keepState: true });
    for (const [target, type, listener, capture] of this.listeners) target.removeEventListener(type, listener, capture);
    this.listeners = [];
    hideHoverCard(true);
    this.crossLive?.remove();
    this.crossLive = null;
  }
  on(target, type, listener, capture) {
    target.addEventListener(type, listener, capture);
    this.listeners.push([target, type, listener, capture]);
  }
  async loadRoadmap() {
    const ids = /* @__PURE__ */ new Set();
    for (const note of this.notes) {
      if (note.author?.type === "agent" && note.author.workItem) ids.add(note.author.workItem);
      for (const mention of note.mentions ?? []) if (mention.kind === "item") ids.add(mention.id);
    }
    try {
      const entity = await this.options.fetchJson("./api/entity?ref=roadmap");
      for (const item of entity?.data?.items ?? []) this.roadmap.set(item.id, item.title ?? item.id);
    } catch {
    }
    if (!ids.size || !this.active) return;
    for (const element of this.options.root.querySelectorAll("[data-item-title]")) {
      const id = element.dataset.itemTitle;
      if (this.roadmap.has(id)) element.textContent = this.roadmap.get(id);
    }
  }
  itemTitle(id) {
    return this.roadmap.get(id) ?? id;
  }
  // A listed session by its name and harness, as a chip names it.
  sessionName(session) {
    const harness = session.harness && session.harness !== session.name ? session.harness : "";
    return [session.name, harness].filter(Boolean).join(" \xB7 ");
  }
  // A listed session's second line: its work and work item, who runs it where, and whether it runs.
  sessionDetail(session) {
    const item = session.workItem?.title ?? session.workItem?.id ?? "";
    const work = item && session.activity === "design" ? `Design of ${item}` : item && session.activity === "implementation" ? `Implementation of ${item}` : item;
    const where = [session.label, session.label?.endsWith(` on ${session.machine}`) ? "" : session.machine].filter(Boolean).join(" \xB7 ");
    const state = session.state === "waiting" ? "waits on a question" : session.running ? "working" : "not running";
    return [work, where, state].filter(Boolean).join(" \xB7 ");
  }
  // The sessions a mention may name; a tab that cannot read them lists none, since it cannot write a note either.
  loadSessions() {
    if (!this.options.mentionSessions) return Promise.resolve(knownSessions);
    if (Date.now() - sessionsReadAt > SESSIONS_FRESH_MS) {
      mentionSessions = null;
      sessionsReadAt = Date.now();
    }
    mentionSessions ??= this.options.mentionSessions().then((sessions) => knownSessions = Array.isArray(sessions) ? sessions : []).catch(() => {
      mentionSessions = null;
      return knownSessions;
    });
    return mentionSessions;
  }
  // ---------- Header ----------
  drawHeader() {
    const slot = this.options.root.querySelector("[data-artifact-notes]");
    if (!slot) return;
    const open = this.ordered();
    const nav = make("prism-note-nav", { total: String(open.length) });
    const index = open.findIndex((note) => note.id === this.view.current);
    if (index >= 0) nav.setAttribute("index", String(index + 1));
    nav.addEventListener("change", (event) => this.step(event.detail.step));
    slot.replaceChildren(nav);
    const addressed = this.notes.filter((note) => note.state === "addressed").length;
    if (addressed) slot.append(make("span", { class: "artifact-notes-addressed" }, make("prism-icon", { name: "check", size: "xs", "aria-hidden": "true" }), `${addressed} addressed`));
  }
  step(step) {
    const open = this.ordered();
    if (!open.length || !this.doc) return;
    const index = open.findIndex((note2) => note2.id === this.view.current);
    const next = index < 0 ? step > 0 ? 0 : open.length - 1 : (index + step + open.length) % open.length;
    const note = open[next];
    this.view.current = note.id;
    const nav = this.options.root.querySelector("prism-note-nav");
    nav?.setAttribute("index", String(next + 1));
    if (!this.placed(note) || this.narrow || this.isFile()) {
      const element = this.options.root.querySelector(`prism-note[data-note="${CSS.escape(note.id)}"]`);
      if (element) this.reveal(element);
      if (element) {
        element.tabIndex = -1;
        element.focus({ preventScroll: true });
      }
      return;
    }
    const anchor = this.anchorOf(note);
    (anchor instanceof Range ? anchor.startContainer.parentElement : anchor)?.scrollIntoView?.({ block: "center" });
    this.openNotes([note.id]);
  }
  /** Lands on a note: expands it, makes it the navigator's current note, and focuses it without scrolling, returning its element, or null when the notes hold no such note. */
  land(id) {
    const note = this.notes.find((each) => each.id === id);
    const element = note ? this.options.root.querySelector(`prism-note[data-note="${CSS.escape(id)}"]`) : null;
    if (!element) return null;
    if (!this.view.expanded.includes(id)) this.view.expanded.push(id);
    element.removeAttribute("collapsed");
    this.view.current = id;
    this.drawHeaderIndex();
    element.tabIndex = -1;
    element.focus({ preventScroll: true });
    return element;
  }
  // Centers an element in the notes' own scroller, which leaves the page where it is, or in the page when the notes have none.
  reveal(element) {
    const scroller = this.options.scroller;
    if (!scroller) {
      element.scrollIntoView({ block: "center" });
      return;
    }
    const outer = scroller.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    scroller.scrollTop += box.top - outer.top - Math.max(0, (outer.height - box.height) / 2);
  }
  // ---------- Highlights, markers, and block buttons ----------
  highlight() {
    const byBlock = /* @__PURE__ */ new Map();
    for (const note of this.open()) {
      if (!this.placed(note)) continue;
      const list = byBlock.get(note.placement.index) ?? [];
      list.push(note);
      byBlock.set(note.placement.index, list);
    }
    for (const [index, notes] of byBlock) {
      const element = this.blockElement(index);
      if (!element) continue;
      const whole = [];
      let changed = false;
      const intervals = [];
      for (const note of notes) {
        const words = note.words && !this.isFile() ? this.wordsAt(note) : null;
        if (words) intervals.push({ ...words, id: note.id });
        else {
          whole.push(note.id);
          if (note.words) changed = true;
        }
      }
      if (whole.length) {
        element.setAttribute("data-notes", whole.join(" "));
        if (changed) element.setAttribute("data-tone", "changed");
      }
      if (intervals.length) this.wrap(index, intervals);
    }
  }
  // Wraps each run of words that notes are on in a mark carrying their ids; words that two or more notes share sit in a nested mark.
  wrap(index, intervals) {
    const map = this.mapOf(index);
    if (!map) return;
    const bounds = [...new Set(intervals.flatMap((interval) => [interval.start, interval.end]))].sort((a, b) => a - b);
    const pieces = [];
    for (let at = 0; at < bounds.length - 1; at += 1) {
      const [start, end] = [bounds[at], bounds[at + 1]];
      const ids = intervals.filter((interval) => interval.start <= start && interval.end >= end).map((interval) => interval.id);
      if (ids.length) pieces.push({ start, end, ids });
    }
    const work = pieces.flatMap((piece) => segments(map, piece.start, piece.end).map((segment) => ({ ...segment, ids: piece.ids })));
    for (const segment of work.reverse()) {
      let node = segment.node;
      if (segment.to < node.data.length) node.splitText(segment.to);
      if (segment.from > 0) node = node.splitText(segment.from);
      const inner = make("mark", { "data-notes": segment.ids.join(" ") });
      node.replaceWith(inner);
      inner.append(node);
      if (segment.ids.length > 1) {
        const outer = make("mark", { "data-notes": segment.ids[0] });
        inner.replaceWith(outer);
        outer.append(inner);
      }
    }
    this.maps.delete(index);
  }
  decorateBlocks() {
    const placed = /* @__PURE__ */ new Map();
    for (const note of this.notes) {
      if (!this.placed(note)) continue;
      const list = placed.get(note.placement.index) ?? [];
      list.push(note);
      placed.set(note.placement.index, list);
    }
    for (const element of this.doc.querySelectorAll("[data-block]")) {
      const index = Number(element.getAttribute("data-block"));
      const block = this.blocks[index];
      if (!block) continue;
      const add = iconButton("Note on this block", "plus", { class: "md-note" });
      add.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.startNote(index, null);
      });
      if (/^H[1-6]$/.test(element.tagName)) add.classList.add("is-inline");
      element.append(add);
      const notes = placed.get(index);
      if (!notes || this.narrow || this.isFile()) continue;
      const open = notes.filter((note) => note.state === "open");
      const changed = open.some((note) => note.placement.status === "changed");
      const count = open.length || notes.length;
      const label = open.length ? changed ? `${count} ${count === 1 ? "note" : "notes"} on text changed since` : `${count} open ${count === 1 ? "note" : "notes"}` : `${count} addressed ${count === 1 ? "note" : "notes"}`;
      const marker = make("prism-note-marker", { count: String(count), state: open.length ? changed ? "changed" : "open" : "addressed", label });
      marker.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (open.length) this.openNotes(open.map((note) => note.id));
        else this.openAddressed(index);
      });
      element.append(marker);
    }
  }
  // ---------- Page events ----------
  bindDocument() {
    const doc = this.doc;
    if (doc) {
      this.on(doc, "click", (event) => this.onDocClick(event));
      this.on(doc, "mouseup", () => this.onSelectionEnd());
      this.on(doc, "keyup", (event) => {
        if (event.shiftKey) this.onSelectionEnd();
      });
      this.on(doc, "keydown", (event) => {
        const mark = event.target.closest?.("mark[data-notes], [data-block][data-notes]");
        if (mark && (event.key === "Enter" || event.key === " ") && event.target === mark) {
          event.preventDefault();
          this.openFromElement(mark);
        }
      });
    }
    this.on(document, "selectionchange", () => this.onSelectionChange());
    this.on(document, "keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target?.closest?.("[data-composer]") && !this.options.root.contains(event.target) && ![...this.popovers.values()].some((popover) => popover.contains(event.target))) return;
      if (this.popovers.size && ![...this.popovers.values()].some((popover) => popover.contains(document.activeElement))) {
        this.closePopovers();
        globalThis.getSelection?.()?.removeAllRanges();
      }
    });
    this.on(globalThis, "resize", () => {
      if (this.options.layout !== "narrow" && narrow() !== this.narrow) this.options.refresh();
    });
  }
  onDocClick(event) {
    const selection = globalThis.getSelection?.();
    if (selection && !selection.isCollapsed) return;
    if (event.target.closest("a, prism-button, button, prism-note, .note-inline, prism-note-marker")) return;
    const block = event.target.closest("[data-block]");
    this.clearCross();
    if (this.narrow) {
      for (const tapped of this.doc.querySelectorAll("[data-noting]")) if (tapped !== block) tapped.removeAttribute("data-noting");
      block?.setAttribute("data-noting", "");
    }
    if (this.narrow || this.isFile()) return;
    const element = event.target.closest("mark[data-notes]") ?? event.target.closest("[data-block][data-notes]");
    if (element) this.openFromElement(element);
  }
  openFromElement(element) {
    const ids = idsOf(element.getAttribute("data-notes")).filter((id) => this.notes.some((note) => note.id === id && note.state === "open"));
    if (ids.length) this.openNotes(ids);
  }
  selectionInDoc() {
    const selection = globalThis.getSelection?.();
    if (!selection || selection.isCollapsed || !selection.rangeCount || !this.doc) return null;
    const range = selection.getRangeAt(0);
    if (!this.doc.contains(range.commonAncestorContainer)) return null;
    return range;
  }
  onSelectionEnd() {
    requestAnimationFrame(() => {
      const range = this.selectionInDoc();
      if (!range) return;
      this.clearCross();
      const element = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest("[data-block]") ?? null;
      const from = element(range.startContainer);
      const to = element(range.endContainer);
      if (!from || !to) return;
      if (from !== to) return this.openCross(range);
      const index = Number(from.getAttribute("data-block"));
      if (this.blocks[index]?.kind === "file") return;
      const map = this.mapOf(index);
      const offsets = map ? rangeOffsets(map, range) : null;
      if (!map || !offsets) return;
      let { start, end } = offsets;
      while (start < end && /\s/.test(map.text[start])) start += 1;
      while (end > start && /\s/.test(map.text[end - 1])) end -= 1;
      if (start >= end) return;
      this.startNote(index, { text: map.text.slice(start, end), start }, range.cloneRange());
    });
  }
  onSelectionChange() {
    clearTimeout(this.selectionTimer);
    const range = this.selectionInDoc();
    if (range && this.narrow) {
      this.selectionTimer = setTimeout(() => this.onSelectionEnd(), 500);
      return;
    }
    if (range) return;
    const open = this.view.open;
    if (!open || open.kind !== "new" && open.kind !== "cross" || open.kind === "new" && !open.words) return;
    const popover = this.popovers.get("new") ?? this.popovers.get("cross");
    if (!popover || this.pointerInPopover || popover.contains(document.activeElement)) return;
    const field = popover.querySelector("prism-field");
    if (field && String(field.value ?? "").trim()) return;
    this.closePopovers();
  }
  // ---------- Popovers ----------
  popover(key, heading) {
    const popover = make("prism-popover", { heading, class: "note-overlay", "data-note-popover": key });
    popover.addEventListener("pointerdown", () => {
      this.pointerInPopover = true;
      setTimeout(() => {
        this.pointerInPopover = false;
      }, 0);
    });
    popover.addEventListener("prism-close", () => {
      if (this.popovers.get(key) !== popover) return;
      this.captureDraftsOf(popover);
      this.popovers.delete(key);
      popover.remove();
      if (!this.popovers.size && !this.closingAll) this.view.open = null;
      this.markCurrent();
    });
    popoverLayer().append(popover);
    this.popovers.set(key, popover);
    return popover;
  }
  closingAll = false;
  closePopovers({ keepState = false } = {}) {
    this.closingAll = true;
    for (const popover of [...this.popovers.values()]) {
      this.captureDraftsOf(popover);
      popover.close?.();
      popover.remove();
    }
    this.popovers.clear();
    this.closingAll = false;
    if (!keepState) this.view.open = null;
    this.markCurrent();
  }
  anchorOf(note) {
    const block = this.blockElement(note.placement.index);
    if (!block) return null;
    const marks = [...block.querySelectorAll("mark[data-notes]")].filter((mark) => idsOf(mark.getAttribute("data-notes")).includes(note.id));
    if (!marks.length) return block;
    const range = document.createRange();
    range.setStartBefore(marks[0]);
    range.setEndAfter(marks.at(-1));
    return range;
  }
  column() {
    return this.doc;
  }
  markCurrent() {
    if (!this.doc) return;
    const ids = this.view.open?.kind === "notes" ? new Set(this.view.open.ids) : /* @__PURE__ */ new Set();
    for (const element of this.doc.querySelectorAll("[data-notes]")) element.toggleAttribute("data-current", idsOf(element.getAttribute("data-notes")).some((id) => ids.has(id)));
    for (const marker of this.doc.querySelectorAll("prism-note-marker")) {
      const block = marker.closest("[data-block]");
      const index = Number(block?.getAttribute("data-block"));
      const current = this.view.open?.kind === "notes" && this.notes.some((note) => ids.has(note.id) && this.placed(note) && note.placement.index === index) || this.view.open?.kind === "addressed" && this.view.open.block === index;
      marker.toggleAttribute("current", Boolean(current));
    }
  }
  // A waiting question's popover opens once its answer listing is read, so it shows its Goes to line from the start.
  openNotes(ids) {
    if (this.narrow) return;
    const unread = this.notes.filter((note) => ids.includes(note.id) && note.gate?.status === "pending" && !gateListings.has(this.gateTarget(note.gate.id)));
    if (!unread.length || !this.options.actionApi) return this.showNotes(ids);
    this.view.open = { kind: "notes", ids };
    const read = Promise.all(unread.map((note) => this.loadListing(note.gate.id)));
    void Promise.race([read, new Promise((resolve) => setTimeout(resolve, LISTING_WAIT_MS))]).then(() => {
      if (this.active && this.view.open?.kind === "notes" && this.view.open.ids.join() === ids.join()) this.showNotes(ids);
    });
  }
  showNotes(ids) {
    this.closePopovers();
    const notes = ids.map((id) => this.notes.find((note) => note.id === id)).filter((note) => note && this.placed(note));
    if (!notes.length) return;
    notes.sort((a, b) => a.placement.index - b.placement.index || (a.placement.words?.start ?? -1) - (b.placement.words?.start ?? -1));
    this.view.open = { kind: "notes", ids: notes.map((note) => note.id) };
    if (notes.length === 1) this.view.current = notes[0].id;
    this.drawHeaderIndex();
    for (const note of notes) {
      const popover = this.popover(`note:${note.id}`, `${note.type === "question" ? "Question" : "Note"} on ${this.noteSection(note)}`);
      popover.append(this.noteElement(note, { popover: true }));
      if (!note.supplied && note.gate?.status !== "pending") this.footComposer(note, popover);
      const anchor = this.anchorOf(note);
      if (!anchor) {
        this.popovers.delete(`note:${note.id}`);
        popover.remove();
        continue;
      }
      popover.anchorTo(anchor, this.column());
      if (note.replies?.length) requestAnimationFrame(() => {
        const body = popover.querySelector(".prism-popover-body");
        if (body) body.scrollTop = body.scrollHeight;
      });
    }
    this.markCurrent();
  }
  // The reply box at a popover's foot; an agent's note's shows once its reply targets are read, so its Goes to line shows from the start.
  footComposer(note, popover) {
    const target = this.target(note.id);
    const append = () => {
      if (popover.isConnected && !popover.querySelector(`[data-composer="reply:${CSS.escape(note.id)}"]`)) popover.append(this.replyComposer(note, { slot: "foot" }));
    };
    if (!this.authorSession(note) || targetReads.has(targetsKey(target, [])) || !this.options.actionApi) return append();
    void Promise.race([this.loadTargets(target, []), new Promise((resolve) => setTimeout(resolve, LISTING_WAIT_MS))]).then(append);
  }
  drawHeaderIndex() {
    const nav = this.options.root.querySelector("prism-note-nav");
    if (!nav) return;
    const index = this.ordered().findIndex((note) => note.id === this.view.current);
    if (index >= 0) nav.setAttribute("index", String(index + 1));
    else nav.removeAttribute("index");
  }
  openAddressed(index) {
    if (this.narrow) return;
    this.closePopovers();
    const notes = this.notes.filter((note) => note.state === "addressed" && this.placed(note) && note.placement.index === index);
    if (!notes.length) return;
    this.view.open = { kind: "addressed", block: index };
    const popover = this.popover("addressed", `${notes.length} addressed ${notes.length === 1 ? "note" : "notes"} on ${this.section(index)}`);
    for (const note of notes) popover.append(this.noteElement(note, { popover: true, collapsible: true }));
    popover.append(make("p", { class: "note-overlay-hint" }, "Addressed notes have no highlight. Open one to read its whole thread or reopen it."));
    popover.anchorTo(this.blockElement(index), this.column());
    this.markCurrent();
  }
  openCross(range) {
    if (this.narrow) return this.showCrossInline(range);
    this.closePopovers();
    this.view.open = { kind: "cross" };
    const popover = this.popover("cross", "New note");
    popover.append(make("p", { class: "note-cross-message" }, "A note covers words within one block."), make("p", { class: "note-overlay-hint" }, "Select words inside one block, or use Note on this block beside a block to note it whole."));
    popover.anchorTo(range.cloneRange(), this.column());
  }
  // The live region that announces the message about a selection across blocks: it is in the page, empty, before any message, so assistive technology announces the text it gets.
  // It sits right after the notes' root rather than in it, so a drawing of the document again does not replace it and it never joins a selection there.
  // It stays in the same container as the document, so it is exposed wherever the document is, also in the phone's modal bottom sheet, which makes the rest of the page inert.
  mountCrossLive() {
    this.crossLive?.remove();
    this.crossLive = make("div", { class: "sr-only", role: "status", "data-note-cross-live": this.place });
    if (this.options.root.parentElement) this.options.root.after(this.crossLive);
    else document.body.append(this.crossLive);
  }
  // In the narrow layout a selection across blocks says so in the flow, right after the block where it starts, and opens no composer.
  // The message stays out of the selection, which it sits inside: it is drawn unselectable, so it is neither painted as selected nor copied with it.
  showCrossInline(range) {
    const start = range.startContainer;
    const block = (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement)?.closest("[data-block]");
    if (!block || !this.doc?.contains(block)) return;
    this.clearCross();
    const text = "A note covers words within one block.";
    const hint = "Select words inside one block, or use Note on this block to note it whole.";
    const message = make(
      "div",
      { class: "note-cross", "data-note-cross": "" },
      make("p", { class: "note-cross-message" }, text),
      make("p", { class: "note-overlay-hint" }, hint)
    );
    block.after(message);
    const live = this.crossLive;
    if (live) requestAnimationFrame(() => {
      if (message.isConnected && live.isConnected) live.textContent = `${text} ${hint}`;
    });
  }
  clearCross() {
    for (const message of this.options.root.querySelectorAll("[data-note-cross]")) message.remove();
    if (this.crossLive) this.crossLive.textContent = "";
  }
  // A new note on a block, or on words within it: a popover on a wide window, inline under the block on a phone.
  startNote(index, words, range = null) {
    this.clearCross();
    if ((this.narrow || this.isFile()) && this.sameComposer(index, words)) {
      this.view.open = { kind: "new", block: index, words };
      return;
    }
    this.view.open = { kind: "new", block: index, words };
    if (this.narrow || this.isFile()) {
      this.view.phoneComposer = { block: index, words };
      this.drawPhoneComposer(index, words, { focus: !words });
      return;
    }
    this.closePopovers({ keepState: true });
    this.view.open = { kind: "new", block: index, words };
    const popover = this.popover("new", `New note on ${this.section(index)}`);
    popover.append(this.newComposer(index, words, { slot: null }));
    popover.anchorTo(range ?? this.rangeOfWords(index, words) ?? this.blockElement(index), this.column());
    if (!words) requestAnimationFrame(() => popover.querySelector("textarea")?.focus());
  }
  rangeOfWords(index, words) {
    if (!words) return null;
    const map = this.mapOf(index);
    if (!map || map.text.slice(words.start, words.start + words.text.length) !== words.text) return null;
    const pieces = segments(map, words.start, words.start + words.text.length);
    if (!pieces.length) return null;
    const range = document.createRange();
    range.setStart(pieces[0].node, pieces[0].from);
    range.setEnd(pieces.at(-1).node, pieces.at(-1).to);
    return range;
  }
  // Opens again what was open before the page drew the file again, with its unsent text.
  reopen() {
    const open = this.view.open;
    if (!open) return;
    if (open.kind === "notes") {
      const ids = open.ids.filter((id) => this.notes.some((note) => note.id === id && this.placed(note)));
      if (ids.length) this.openNotes(ids);
      else this.view.open = null;
    } else if (open.kind === "addressed") {
      if (this.notes.some((note) => note.state === "addressed" && this.placed(note) && note.placement.index === open.block)) this.openAddressed(open.block);
      else this.view.open = null;
    } else if (open.kind === "new") {
      const draft = this.view.drafts[this.newKey(open.block, open.words)];
      if (this.blocks[open.block] && (draft?.text?.trim() || !open.words)) this.startNote(open.block, open.words);
      else this.view.open = null;
    } else this.view.open = null;
  }
  // ---------- Notes ----------
  authorHtml(author, at) {
    const agent = author?.type === "agent";
    const name = author?.name ?? "An unknown author";
    const span = make("span", { slot: "author" });
    const avatar = make("prism-avatar", author?.type === "prism" ? { kind: "prism", name } : agent ? { name } : { kind: "person", name, hue: hueOf(name) });
    const strong = make("strong", {}, name);
    span.append(avatar, strong);
    if (agent) {
      for (const element of [avatar, strong]) {
        element.setAttribute("data-agent-facts", "");
        element.addEventListener("pointerenter", () => showHoverCard(element, author, this));
        element.addEventListener("pointerleave", () => hideHoverCard());
      }
      if (author.workItem) span.append(make("span", { "data-item-title": author.workItem }, this.itemTitle(author.workItem)));
    }
    if (at) span.append(make("prism-time", { datetime: at }));
    return span;
  }
  // A note's or reply's text with each mention token whose target it mentions drawn as its chip, and mentions that no token places after it.
  textElement(text, mentions, deliveries = []) {
    const paragraph = make("p", { class: "note-text" });
    const named = (kind, id) => mentions.some((mention) => mention.kind === kind && mention.id === id);
    const placed = /* @__PURE__ */ new Set();
    let last = 0;
    for (const match of String(text ?? "").matchAll(MENTION_TOKEN)) {
      if (!named(match[1], match[2])) continue;
      paragraph.append(String(text).slice(last, match.index));
      paragraph.append(this.mentionChip({ kind: match[1], id: match[2] }, deliveries, false));
      placed.add(`${match[1]}:${match[2]}`);
      last = match.index + match[0].length;
    }
    paragraph.append(String(text ?? "").slice(last));
    for (const mention of mentions) {
      if (placed.has(`${mention.kind}:${mention.id}`)) continue;
      paragraph.append(" ", this.mentionChip(mention, deliveries, false));
    }
    return paragraph;
  }
  mentionName(mention) {
    if (mention.kind === "item") return this.itemTitle(mention.id);
    const listed = knownSessions.find((session) => session.id === mention.id);
    if (listed) return this.sessionName(listed);
    const author = this.notes.flatMap((note) => [note.author, ...(note.replies ?? []).map((reply) => reply.author)]).find((candidate) => candidate?.type === "agent" && candidate.session === mention.id);
    return author ? [author.name, author.workItem ? this.itemTitle(author.workItem) : ""].filter(Boolean).join(" \xB7 ") : mention.id;
  }
  deliveryOf(mention, deliveries) {
    const found = [...deliveries].reverse().find((delivery) => mention.kind === "item" ? delivery.item === mention.id : delivery.session === mention.id);
    return found ?? null;
  }
  mentionChip(mention, deliveries, withReason) {
    const delivery = this.deliveryOf(mention, deliveries);
    const attributes = { kind: mention.kind };
    if (delivery?.state) attributes.state = delivery.state;
    if (withReason && delivery?.reason) attributes.reason = delivery.reason;
    const chip = make("prism-mention", attributes);
    const name = make("span", mention.kind === "item" ? { "data-item-title": mention.id } : {}, this.mentionName(mention));
    chip.append(name);
    return chip;
  }
  sentTo(note) {
    const mentions = note.mentions ?? [];
    if (!mentions.length || note.state !== "open") return null;
    const list = make("div", { class: "note-sent-to" }, make("p", { class: "note-sent-to-heading" }, "Sent to"));
    const items = make("ul");
    for (const mention of mentions) {
      const delivery = this.deliveryOf(mention, note.deliveries ?? []);
      const chip = this.mentionChip(mention, note.deliveries ?? [], false);
      chip.setAttribute("reason", deliveryReason(mention, delivery));
      items.append(make("li", {}, chip));
    }
    list.append(items);
    return list;
  }
  earlierTexts(item, key) {
    if (!item.edited || !item.earlierTexts?.length) return [];
    const shown = this.view.earlier.includes(key);
    const toggle = make("prism-button", { size: "sm", variant: "ghost", class: "note-edited", "aria-expanded": String(shown) }, make("prism-icon", { name: shown ? "chevron-down" : "chevron-right", size: "xs", "aria-hidden": "true" }), "Edited");
    const list = make("div", { class: "note-earlier-texts" });
    list.hidden = !shown;
    for (const earlier of item.earlierTexts) list.append(make("div", { class: "note-earlier-text" }, make("p", { class: "note-earlier-label" }, "Earlier text"), make("p", {}, earlier.text)));
    toggle.addEventListener("click", () => {
      const open = list.hidden;
      list.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.querySelector("prism-icon")?.setAttribute("name", open ? "chevron-down" : "chevron-right");
      this.view.earlier = open ? [...this.view.earlier, key] : this.view.earlier.filter((entry) => entry !== key);
    });
    return [toggle, list];
  }
  // The words of a quote with the words a note is on struck through where they are gone.
  struck(text, words) {
    const quote = make("p");
    const at = words ? text.indexOf(words) : -1;
    if (at < 0) quote.append(text);
    else quote.append(text.slice(0, at), make("s", {}, words), text.slice(at + words.length));
    return quote;
  }
  noteElement(note, { popover = false, collapsible = false, inline = false } = {}) {
    if (note.supplied) return this.suppliedElement(note.supplied);
    const status = note.placement?.status;
    const wordsGone = Boolean(note.words) && status !== "gone" && note.placement?.words?.status === "gone";
    const element = make("prism-note", { type: note.type === "question" ? "question" : "comment", state: note.state, "data-note": note.id });
    if (status === "changed") element.setAttribute("changed", "");
    if (status === "gone") element.setAttribute("gone", "");
    if (note.gate?.status === "answered") element.setAttribute("answered", this.answerLabel(note.gate) ?? "Answered");
    if (collapsible && note.state === "addressed" && !this.view.expanded.includes(note.id)) element.setAttribute("collapsed", "");
    element.addEventListener("toggle", (event) => {
      if (event.detail?.open && !this.view.expanded.includes(note.id)) this.view.expanded.push(note.id);
    });
    element.append(this.authorHtml(note.author, note.at));
    if (note.words && (status === "changed" || status === "gone" || wordsGone || this.narrow || inline)) {
      const struckWords = wordsGone || status === "gone";
      const quote = struckWords ? make("s", {}, note.words.text) : make("span", {}, note.words.text);
      element.append(make("p", { slot: "on" }, "Written on \u201C", quote, "\u201D"));
    }
    if (status === "changed" || status === "gone") {
      const written = note.block?.shown ?? note.block?.text ?? null;
      const earlier = make("blockquote", { slot: "earlier" });
      if (written !== null) earlier.append(this.struck(written, wordsGone || status === "gone" ? note.words?.text ?? null : null));
      else if (note.carriedOver) earlier.append(make("p", {}, `Line ${note.carriedOver.line} of a version that the record store no longer holds`));
      if (earlier.childNodes.length) element.append(earlier);
    }
    element.append(this.textElement(note.text, note.mentions ?? [], note.deliveries ?? []), ...this.statusLines(note));
    if (note.gate && note.gate.status !== "answered") element.append(this.gateElement(note));
    element.append(...this.earlierTexts(note, note.id));
    const sent = this.sentTo(note);
    if (sent) element.append(sent);
    element.append(this.thread(note));
    const actions = make("div", { slot: "actions" });
    const mine = this.isMine(note.author);
    const waiting = note.gate?.status === "pending";
    if (!waiting && (!popover || note.state === "addressed")) {
      if (note.state === "open") {
        if (!popover) {
          const reply = button("Reply");
          reply.addEventListener("click", () => this.showInlineReply(note, element));
          actions.append(reply);
        }
        actions.append(this.stateButton(note, "note.address", "Mark addressed"));
      } else actions.append(this.stateButton(note, "note.reopen", "Reopen"));
    }
    if (mine) {
      const edit = button("Edit");
      edit.addEventListener("click", () => this.showEdit(note, null, element));
      actions.append(edit);
    }
    if (actions.childNodes.length) element.append(actions);
    if (waiting) element.append(this.answerComposer(note));
    else if (!popover && this.view.phoneReply === note.id) element.append(this.replyComposer(note, { slot: "composer", inline: true }));
    return element;
  }
  // The target of a question's gate, beside its note's: note-gate:<scope label>:<location below the scope's folder>#<gate id>.
  gateTarget(gate) {
    return `${this.target().replace(/^artifact:/, "note-gate:")}#${gate}`;
  }
  // A question's gate inside its note: the agent's recommendation and, while it waits, its options as one single choice of chips with what the
  // chosen one changes; a withdrawn question says so. The gate's context stays with its card on Attention.
  gateElement(note) {
    const gate = note.gate;
    const box = make("div", { class: "note-gate is-conversation", "data-note-gate": gate.id });
    const option = (id) => gate.options?.find((item) => item.id === id) ?? null;
    if (gate.status === "withdrawn" && gate.context) box.append(make("p", { class: "note-gate-context" }, gate.context));
    if (gate.recommended?.reason) {
      const pick = option(gate.recommended.option ?? null)?.label ?? null;
      box.append(make("p", { class: "note-gate-recommended" }, make("prism-icon", { name: "info", size: "xs", "aria-hidden": "true" }), make("span", {}, make("strong", {}, "Recommended: "), pick ? `${pick}, because ${gate.recommended.reason}` : gate.recommended.reason)));
    }
    if (gate.status === "withdrawn") {
      box.append(make("p", { class: "note-gate-answer" }, `Withdrawn without an answer by ${gate.withdrawn?.by?.name ?? "a person"}`));
      return box;
    }
    if (!gate.options?.length) return box;
    const picks = this.view.answerChoice ??= {};
    const chips = make("prism-chip-choice", { label: "Answer options", ...picks[gate.id] ? { value: picks[gate.id] } : {} });
    for (const item of gate.options) {
      chips.append(make("prism-chip", { value: item.id, tip: item.consequence ?? "" }, item.label));
    }
    const consequence = make("p", { class: "note-gate-consequence" });
    const show = () => {
      consequence.textContent = option(picks[gate.id] ?? null)?.consequence ?? "";
      consequence.hidden = !consequence.textContent;
    };
    chips.addEventListener("change", (event) => {
      picks[gate.id] = event.detail?.value ?? null;
      show();
    });
    show();
    box.append(chips, consequence);
    return box;
  }
  // The label of an answered question's chosen option, or null for an answer in words alone.
  answerLabel(gate) {
    const choice = gate.answer?.choice ?? null;
    return choice ? gate.options?.find((item) => item.id === choice)?.label ?? choice : null;
  }
  // Reads a waiting question's answer listing once it is older than LISTING_FRESH_MS, and gives each drawn Answer composer of it the Goes to line it lists.
  loadListing(gate) {
    const target = this.gateTarget(gate);
    const known = gateListings.get(target);
    if (!this.options.actionApi) return Promise.resolve(null);
    if (known && Date.now() - known.at < LISTING_FRESH_MS) return Promise.resolve(known);
    let loading = loadingListings.get(target);
    if (!loading) {
      loading = Promise.resolve(this.options.actionApi.list(target)).then((listing) => {
        const action = (listing?.actions ?? []).find((item) => item.id === "gate.answer");
        if (!action) return null;
        const entry = { goesTo: action.fields?.find((field) => field.name === "goesTo" && Array.isArray(field.options)) ?? null, at: Date.now() };
        gateListings.set(target, entry);
        for (const composer of document.querySelectorAll(`[data-answer-target="${CSS.escape(target)}"]`)) composer.fillGoesTo?.();
        return entry;
      }, () => null).finally(() => loadingListings.delete(target));
      loadingListings.set(target, loading);
    }
    return loading;
  }
  // The holder id of the agent session that wrote a note, which a reply on it reaches, or null for a person's note.
  authorSession(note) {
    return note?.author?.type === "agent" && typeof note.author.session === "string" ? note.author.session : null;
  }
  // Reads where a reply on a note, or a note on the artifact, would go for each agent session it reaches, once the last read is older than TARGETS_FRESH_MS.
  loadTargets(target, sessions) {
    const key = targetsKey(target, sessions);
    const known = targetReads.get(key);
    if (known && Date.now() - known.at < TARGETS_FRESH_MS) return Promise.resolve(known);
    let loading = loadingTargets.get(key);
    if (!loading) {
      const url = `./api/note-targets?target=${encodeURIComponent(target)}${sessions.length ? `&sessions=${encodeURIComponent(sessions.join(","))}` : ""}`;
      loading = Promise.resolve(this.options.fetchJson(url)).then((json) => {
        const entry = { sessions: Array.isArray(json?.sessions) ? json.sessions : [], at: Date.now() };
        targetReads.set(key, entry);
        for (const read of entry.sessions) if (typeof read?.session === "string") this.harnessOf(read.session);
        this.renameStatuses();
        return entry;
      }, () => null).finally(() => loadingTargets.delete(key));
      loadingTargets.set(key, loading);
    }
    return loading;
  }
  // Words each drawn status line again once a targets read names the harness of its session, which the line drew as the session before.
  renameStatuses() {
    for (const host of [this.options.root, ...this.popovers.values()]) {
      for (const status of host.querySelectorAll("prism-note-status")) {
        const delivery = status.delivery;
        const words = delivery ? this.statusWords(delivery) : null;
        const text = status.firstChild;
        if (words && text?.nodeType === Node.TEXT_NODE && text.textContent !== words) text.textContent = words;
      }
    }
  }
  // Forgets the reply targets read for a target, after a reply or note sent on it changed where the next one goes.
  forgetTargets(target) {
    for (const key of [...targetReads.keys()]) if (key.startsWith(`${target}|`)) targetReads.delete(key);
  }
  // The Goes to lines of a reply or note composer: one prism-goes-to for each agent session it reaches, as /api/note-targets lists them for target, the note's author
  // when author names one and each session its text mentions; the chosen target's consequence of each is the send hint, which says how to mention while no session is reached.
  // read(mentioned) follows the sessions the text mentions, and goesTo() gives each session's chosen target, as Reply and Add note send it.
  goesToPlace(target, key, author) {
    const places = this.view.goesTo ??= {};
    const slot = make("div", { class: "note-goes-to-slot" });
    const hint = make("span", { class: "note-composer-hint" });
    const lines = /* @__PURE__ */ new Map();
    let entries = [];
    let current = null;
    const placeKey = (session) => `${key}:${session}`;
    const showHint = () => {
      if (!entries.length) {
        hint.removeAttribute("data-send-hint");
        clampedHint(hint);
        hint.replaceChildren("Type ", make("prism-kbd", {}, "@"), " to mention");
        return;
      }
      hint.setAttribute("data-send-hint", "");
      hint.textContent = entries.map((entry) => lines.get(entry.session)?.consequence || entry.reason || "").filter(Boolean).join(" ");
      clampedHint(hint);
    };
    const draw = (read2) => {
      entries = read2?.sessions ?? [];
      for (const [session, line] of lines) {
        if (entries.some((entry) => entry.session === session)) continue;
        line.remove();
        lines.delete(session);
      }
      for (const entry of entries) {
        let line = lines.get(entry.session);
        if (!line) {
          line = make("prism-goes-to", { "data-session": entry.session });
          line.addEventListener("change", () => {
            places[placeKey(entry.session)] = line.value;
            showHint();
          });
          lines.set(entry.session, line);
        }
        slot.append(line);
        const options = Array.isArray(entry.options) ? entry.options : [];
        line.targets = options;
        const kept = options.find((option) => option.value === places[placeKey(entry.session)] && !option.reason);
        line.value = kept ? kept.value : entry.preset ?? "";
      }
      slot.hidden = ![...lines.values()].some((line) => line.targets.length);
      showHint();
    };
    const read = (mentioned) => {
      const sessions = [...new Set(mentioned.filter((session) => session !== author))];
      const wanted = targetsKey(target, sessions);
      if (wanted === current) return;
      current = wanted;
      if (!author && !sessions.length) return draw(null);
      draw(targetReads.get(wanted) ?? null);
      void this.loadTargets(target, sessions).then((fresh) => {
        if (fresh && current === wanted) draw(fresh);
      });
    };
    const goesTo = () => {
      const chosen = {};
      for (const entry of entries) {
        const value = lines.get(entry.session)?.value;
        if (value && (entry.options ?? []).some((option) => option.value === value && !option.reason)) chosen[entry.session] = value;
      }
      return Object.keys(chosen).length ? chosen : null;
    };
    slot.hidden = true;
    showHint();
    return { slot, hint, read, goesTo };
  }
  // The harness of an agent session by its holder id, as the targets read for it name it on this computer, which take it from the session's asker record, or as the listed sessions do.
  harnessOf(session) {
    for (const read of targetReads.values()) {
      const entry = read.sessions.find((item) => item.session === session);
      const option = entry?.options?.find((item) => item.group === "asker" || item.group === "author" || item.group === "running");
      const named = option?.kind === "now" ? String(option.label ?? "").replace(/ (waits on a gate|is open)$/, "") : String(option?.display ?? "").split(" \xB7 ")[0];
      if (named) {
        namedHarnesses.set(session, named);
        return named;
      }
    }
    return namedHarnesses.get(session) ?? knownSessions.find((listed) => listed.id === session)?.harness ?? "the session";
  }
  // What became of a reply or note sent to a session, as its status line says it: held for an answer, what continued it, who read it, why nothing continued it, or what it waits for.
  statusWords(delivery) {
    const harness = this.harnessOf(delivery.session);
    const goesTo = delivery.goesTo ?? null;
    const question = goesTo?.question ? `\u201C${goesTo.question}\u201D` : "its question";
    const on = goesTo?.machine ? ` on ${goesTo.machine}` : "";
    if (delivery.state === "pending" && goesTo?.kind === "with-answer") return `Goes with your answer to ${question}`;
    if (delivery.state === "not-reached") return `Nothing continued it: ${delivery.reason ?? "Prism could not reach the session."}`;
    if (delivery.state === "reached") return `Read by ${harness}`;
    if (delivery.state === "delivered") {
      if (goesTo?.kind === "with-answer") return `Went with your answer to ${question}`;
      if (goesTo?.kind === "resume") return `Resumed ${harness}${on}`;
      if (goesTo?.kind === "wake") return `Woke ${harness} in its cloud session`;
      if (goesTo?.kind === "new-session") return `Started a new orchestration session${on}`;
      return `Reached ${harness} ${delivery.reason ?? "with its next Prism call"}`;
    }
    return delivery.reason ?? `Sending it to ${harness}`;
  }
  // The status line of each session delivery of a note, or of one of its replies, together in one place, or nothing for one sent to no session.
  statusLines(note, reply = null) {
    const lines = ((reply ?? note).deliveries ?? []).filter((delivery) => typeof delivery.session === "string").map((delivery) => this.statusLine(note, reply, delivery));
    return lines.length ? [make("div", { class: "note-statuses" }, ...lines)] : [];
  }
  // One delivery's status line: its state, or held for one that goes with an answer, its words, when it was continued, and for one that still waits, the delivery's
  // note.continue as one button, Send now or Continue as the server labels it, which shows once its listing is read so the line never gains its button later.
  statusLine(note, reply, delivery) {
    const held = delivery.state === "pending" && delivery.goesTo?.kind === "with-answer";
    const timed = (delivery.state === "delivered" || delivery.state === "reached") && delivery.at;
    const status = make("prism-note-status", { state: held ? "held" : delivery.state, datetime: timed ? delivery.at : null, "data-session": delivery.session }, this.statusWords(delivery));
    status.delivery = delivery;
    if (delivery.state !== "pending" || delivery.reason === null || !this.options.actionApi) return status;
    const target = `${this.target(note.id).replace(/^note:/, "note-delivery:")}${reply ? `/${reply.id}` : ""}@${delivery.session}`;
    const key = `${target}|${delivery.state}|${delivery.at ?? ""}`;
    const show = (action) => {
      status.hidden = false;
      if (!action || action.available === false) return;
      const control = make("prism-button", { size: "sm", variant: "ghost", slot: "action", text: typeof action.label === "string" ? action.label : "Continue" });
      control.addEventListener("click", async () => {
        if (control.hasAttribute("disabled")) return;
        control.setAttribute("disabled", "");
        const result = await applyListedAction(this.options.actionApi, { target, action: "note.continue", refusal: refusalText, missing: "This reply can no longer be continued from here." });
        control.removeAttribute("disabled");
        continueListings.delete(key);
        if (!result.ok) this.options.actionApi.toast?.(result.message);
        else this.options.refresh();
      });
      status.append(control);
    };
    if (continueListings.has(key)) show(continueListings.get(key));
    else {
      status.hidden = true;
      void Promise.resolve(this.options.actionApi.list(target)).then((listing) => (listing?.actions ?? []).find((item) => item.id === "note.continue") ?? null, () => null).then((action) => {
        continueListings.set(key, action);
        show(action);
      });
    }
    return status;
  }
  isMine(author) {
    return author?.type === "person" && me !== null && author.name === me.name && author.host === me.host;
  }
  // A person edits only what they wrote, the same Git user name and host name, which the page learns from a note whose Edit the review app offers:
  // where only one person wrote that note or a reply in it, that person is the one applying.
  async learnMe() {
    if (me !== null || triedMe.has(this.options.path)) return;
    triedMe.add(this.options.path);
    const people = (note) => [note.author, ...(note.replies ?? []).map((reply) => reply.author)].filter((author) => author?.type === "person");
    const candidates = this.notes.filter((note) => people(note).length).slice(0, 3);
    for (const note of candidates) {
      let listing;
      try {
        listing = await this.options.actionApi.list(this.target(note.id));
      } catch {
        return;
      }
      if (!this.active) return;
      if (!listing.actions?.some((action) => action.id === "note.edit" && action.available)) continue;
      const distinct = new Map(people(note).map((author2) => [`${author2.name}\0${author2.host}`, author2]));
      if (distinct.size !== 1) continue;
      const [author] = distinct.values();
      me = { name: author.name, host: author.host };
      this.options.refresh();
      return;
    }
  }
  thread(note) {
    const replies = note.replies ?? [];
    const list = make("ol", { slot: "thread" });
    const answer = this.answerItem(note);
    if (!replies.length) {
      if (answer) list.append(answer);
      return list;
    }
    const folded = this.narrow && replies.length > PHONE_REPLIES && !this.view.folded[note.id];
    const hidden = folded ? replies.length - PHONE_REPLIES : 0;
    replies.forEach((reply, index) => {
      const item = make("li", { class: "note-reply", "data-reply": reply.id });
      item.hidden = index < hidden;
      const head = make("div", { class: "note-reply-head" }, this.authorHtml(reply.author, reply.at));
      head.firstElementChild?.removeAttribute("slot");
      item.append(head, this.textElement(reply.text, reply.mentions ?? [], reply.deliveries ?? []), ...this.earlierTexts(reply, `${note.id}/${reply.id}`), ...this.statusLines(note, reply));
      if (this.isMine(reply.author)) {
        const edit = button("Edit");
        edit.addEventListener("click", () => this.showEdit(note, reply, item));
        item.append(make("div", { class: "note-reply-actions" }, edit));
      }
      list.append(item);
    });
    if (hidden) {
      const more = button(`${hidden} earlier ${hidden === 1 ? "reply" : "replies"}`, { class: "note-earlier-replies" });
      more.addEventListener("click", () => {
        this.view.folded[note.id] = true;
        for (const item of list.querySelectorAll("li")) item.hidden = false;
        more.remove();
      });
      const holder = make("li", { class: "note-earlier-replies-row" }, more);
      list.prepend(holder);
    }
    if (answer) list.prepend(answer);
    return list;
  }
  // An answered question's answer as the first item of its thread: who answered and when, the chosen option, and the words, drawn from the gate's answer.
  answerItem(note) {
    const answer = note.gate?.status === "answered" ? note.gate.answer : null;
    if (!answer) return null;
    const item = make("li", { class: "note-reply note-answer", "data-answer": "" });
    const head = make("div", { class: "note-reply-head" }, this.authorHtml({ type: "person", name: answer.by?.name ?? "A person", host: answer.by?.host ?? null }, answer.answeredAt ?? ""));
    head.firstElementChild?.removeAttribute("slot");
    item.append(head);
    const label = this.answerLabel(note.gate);
    if (label) item.append(make("p", { class: "note-answer-choice" }, make("prism-chip", { tone: "accent" }, make("prism-icon", { slot: "start", name: "check", size: "xs", "aria-hidden": "true" }), label)));
    if (answer.note) item.append(make("p", { class: "note-answer-words" }, answer.note));
    return item;
  }
  stateButton(note, action, label) {
    const control = button(label, action === "note.address" ? { icon: "check" } : {});
    control.addEventListener("click", async () => {
      control.setAttribute("disabled", "");
      const result = await this.applyNote(note.id, action, {});
      control.removeAttribute("disabled");
      if (!result.ok) this.options.actionApi.toast?.(result.message);
      else this.options.refresh();
    });
    return control;
  }
  // ---------- Composers ----------
  newKey(block, words) {
    return `new:${block}:${words ? `${words.start}:${words.text.length}` : "block"}`;
  }
  // A text box with its mention picker and its buttons; submit gets the text and the mentions still placed in it.
  // A composer may take what it sends without text, as an answer takes a chosen option, with ready and the words empty asks for; and a line above its
  // buttons, such as Goes to, with the hint that replaces the mention hint; onText follows the text and the mentions placed in it as they change.
  composer({ key, label, placeholder, submitLabel, slot, cancel = null, extra = [], submit, emptyDisabled = false, ready = null, empty = "Write some text first.", line = null, hint = null, onText = null }) {
    const draft = this.view.drafts[key] ?? { text: "", mentions: [], focused: false, selection: null };
    const id = `note-field-${Math.random().toString(36).slice(2, 10)}`;
    const wrap = make("div", { class: "note-composer", "data-composer": key, ...slot ? { slot } : {} });
    const field = make("prism-field", { type: "textarea", label, placeholder, id, value: draft.text });
    const picker = this.picker(id);
    const error = make("p", { class: "note-composer-error", role: "alert" });
    error.hidden = true;
    const send = make("prism-button", { size: "sm", variant: "primary", class: "note-submit" }, submitLabel);
    const row = make("div", { class: "note-composer-row" }, hint ?? make("span", { class: "note-composer-hint" }, "Type ", make("prism-kbd", {}, "@"), " to mention"), ...extra);
    if (cancel) {
      const stop = button("Cancel");
      stop.addEventListener("click", () => {
        delete this.view.drafts[key];
        cancel();
      });
      row.append(stop);
    }
    row.append(send);
    wrap.append(field, picker, error, ...line ? [line] : [], row);
    wrap.draftKey = key;
    wrap.mentions = [...draft.mentions];
    const textOf = () => String(field.value ?? "");
    const placedOf = (text) => wrap.mentions.filter((mention) => text.includes(`@${mention.kind}:${mention.id}`));
    const sync = () => {
      if (emptyDisabled) send.toggleAttribute("disabled", !textOf().trim());
      this.view.drafts[key] = { text: textOf(), mentions: wrap.mentions, focused: false, selection: null };
      onText?.(textOf(), placedOf(textOf()));
    };
    field.addEventListener("input", sync);
    picker.addEventListener("change", (event) => {
      const control = field.control ?? field.querySelector("textarea");
      if (!control) return;
      const caret = control.selectionStart ?? control.value.length;
      const before = control.value.slice(0, caret);
      const at = before.lastIndexOf(`@${event.detail.query}`);
      if (at < 0) return;
      const token = `@${event.detail.kind}:${event.detail.id} `;
      control.value = `${before.slice(0, at)}${token}${control.value.slice(caret)}`;
      const place = at + token.length;
      control.setSelectionRange(place, place);
      control.focus();
      const mentions = wrap.mentions;
      if (!mentions.some((mention) => mention.kind === event.detail.kind && mention.id === event.detail.id)) mentions.push({ kind: event.detail.kind, id: event.detail.id });
      sync();
    });
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        send.click();
      }
    });
    send.addEventListener("click", async () => {
      if (send.hasAttribute("disabled")) return;
      const text = textOf();
      if (!text.trim() && !ready?.()) {
        error.textContent = empty;
        error.hidden = false;
        field.querySelector("textarea")?.focus();
        return;
      }
      const placed = placedOf(text);
      send.setAttribute("disabled", "");
      error.hidden = true;
      const refusal = await submit(text, placed);
      send.removeAttribute("disabled");
      if (refusal) {
        error.textContent = refusal;
        error.hidden = false;
        return;
      }
      field.value = "";
      wrap.mentions = [];
      delete this.view.drafts[key];
    });
    sync();
    if (draft.focused) {
      requestAnimationFrame(() => {
        const control = field.querySelector("textarea");
        if (!control) return;
        control.focus({ preventScroll: true });
        if (draft.selection) control.setSelectionRange(...draft.selection);
      });
    }
    return wrap;
  }
  picker(id) {
    const picker = make("prism-mention-picker", { for: id });
    const items = [...this.roadmap.entries()];
    const itemKind = make("prism-mention-kind", { value: "item", label: "Work item", hint: "Reaches the sessions working on it now, or the agents that start on it later" });
    for (const [itemId, title] of items) itemKind.append(make("prism-list-item", { value: itemId }, title));
    const sessionKind = make("prism-mention-kind", { value: "session", label: "Agent session", hint: "Continues that session's work" });
    const listSessions = (sessions) => {
      for (const session of sessions) {
        if (typeof session?.id !== "string" || sessionKind.querySelector(`prism-list-item[value="${CSS.escape(session.id)}"]`)) continue;
        sessionKind.append(make(
          "prism-list-item",
          { value: session.id },
          make("prism-icon", { slot: "icon", name: "agent", size: "sm", "aria-hidden": "true" }),
          this.sessionName(session),
          make("span", { slot: "detail", class: "note-session-detail" }, this.sessionDetail(session))
        ));
      }
    };
    listSessions(knownSessions);
    picker.append(itemKind, sessionKind);
    void this.loadSessions().then(listSessions);
    if (!items.length) {
      void this.options.fetchJson("./api/entity?ref=roadmap").then((entity) => {
        for (const item of entity?.data?.items ?? []) {
          this.roadmap.set(item.id, item.title ?? item.id);
          if (!itemKind.querySelector(`prism-list-item[value="${CSS.escape(item.id)}"]`)) itemKind.append(make("prism-list-item", { value: item.id }, item.title ?? item.id));
        }
      }).catch(() => {
      });
    }
    return picker;
  }
  newComposer(index, words, { slot }) {
    const key = this.newKey(index, words);
    const goes = this.goesToPlace(this.target(), key, null);
    return this.composer({
      key,
      label: "Note",
      placeholder: words ? "Write a note on these words" : "Write a note on this block",
      submitLabel: "Add note",
      slot,
      emptyDisabled: true,
      line: goes.slot,
      hint: goes.hint,
      onText: (_text, mentions) => goes.read(sessionsOf(mentions)),
      cancel: this.narrow || this.isFile() ? () => {
        this.view.phoneComposer = null;
        this.view.open = null;
        this.options.root.querySelector(".note-inline-new")?.remove();
        this.unmarkPending();
      } : null,
      submit: async (text, mentions) => {
        const result = await this.options.actionApi.apply({
          action: "note.write",
          target: this.target(),
          input: { block: String(index), words: words ? JSON.stringify(words) : "", text, mentions: JSON.stringify(mentions), ...goesToInput(goes.goesTo()) },
          revision: this.artifact.version
        });
        if (result.status !== 200) return refusalText(result);
        this.forgetTargets(this.target());
        this.view.phoneComposer = null;
        this.closePopovers();
        const id = result.json?.note;
        if (typeof id === "string" && !this.narrow && !this.isFile()) this.view.open = { kind: "notes", ids: [id] };
        this.options.refresh();
        return null;
      }
    });
  }
  replyComposer(note, { slot, inline = false }) {
    const extra = [];
    if (!inline && note.state === "open") extra.push(this.stateButton(note, "note.address", "Mark addressed"));
    if (!inline && note.state === "addressed") extra.push(this.stateButton(note, "note.reopen", "Reopen"));
    const target = this.target(note.id);
    const goes = this.goesToPlace(target, `reply:${note.id}`, this.authorSession(note));
    return this.composer({
      key: `reply:${note.id}`,
      label: "Reply",
      placeholder: "Reply to this note",
      submitLabel: "Reply",
      slot,
      extra,
      line: goes.slot,
      hint: goes.hint,
      onText: (_text, mentions) => goes.read(sessionsOf(mentions)),
      cancel: inline ? () => {
        this.view.phoneReply = null;
        this.options.refresh();
      } : null,
      submit: async (text, mentions) => {
        const result = await this.applyNote(note.id, "note.reply", { text, mentions: JSON.stringify(mentions), ...goesToInput(goes.goesTo()) });
        if (!result.ok) return result.message;
        this.forgetTargets(target);
        this.view.phoneReply = null;
        this.options.refresh();
        return null;
      }
    });
  }
  // A waiting question's one composer: its answer in words, the Goes to line its answer lists, whose chosen target's consequence is the send hint,
  // and Answer, which records the chosen option and the words as the gate's answer.
  answerComposer(note) {
    const gate = note.gate;
    const target = this.gateTarget(gate.id);
    const chosen = () => (this.view.answerChoice ??= {})[gate.id] ?? null;
    const places = this.view.goesTo ??= {};
    const slot = make("div", { class: "note-goes-to-slot" });
    const hint = make("span", { class: "note-composer-hint", "data-send-hint": "" });
    let line = null;
    const showHint = () => {
      hint.textContent = line ? line.consequence : "Your answer marks this question addressed.";
      clampedHint(hint);
    };
    const fill = () => {
      const field = gateListings.get(target)?.goesTo ?? null;
      if (!field) {
        line?.remove();
        line = null;
      } else {
        if (!line) {
          line = make("prism-goes-to", {});
          line.addEventListener("change", () => {
            places[gate.id] = line.value;
            showHint();
          });
          slot.append(line);
        }
        line.targets = field.options;
        const kept = field.options.find((option) => option.value === places[gate.id] && !option.reason);
        line.value = kept ? kept.value : field.preset ?? "";
      }
      slot.hidden = !line;
      showHint();
    };
    const wrap = this.composer({
      key: `answer:${note.id}`,
      label: "Answer",
      placeholder: "Answer in words, or pick an option above",
      submitLabel: "Answer",
      slot: "composer",
      ready: () => Boolean(chosen()),
      empty: "Pick an option or write an answer first.",
      line: slot,
      hint,
      submit: async (text) => {
        let listing;
        try {
          listing = await this.options.actionApi.list(target);
        } catch (error) {
          return error?.message ?? "The review app did not answer. Try again in a moment.";
        }
        const action = (listing?.actions ?? []).find((item) => item.id === "gate.answer");
        if (!action) return "This question takes no answer here.";
        const input = {};
        if (chosen()) input.choice = chosen();
        if (text.trim()) input.note = text.trim();
        if (line && action.fields?.some((field) => field.name === "goesTo") && line.value) input.goesTo = line.value;
        const result = await this.options.actionApi.apply({ action: "gate.answer", target, input, revision: action.revision ?? null });
        if (result.status !== 200) return refusalText(result);
        delete this.view.answerChoice[gate.id];
        delete places[gate.id];
        gateListings.delete(target);
        this.options.refresh();
        return null;
      }
    });
    wrap.setAttribute("data-answer-target", target);
    wrap.fillGoesTo = fill;
    fill();
    return wrap;
  }
  // The inline reply shows once its note's reply targets are read, so it shows its Goes to line from the start.
  // A redraw while they are read draws the note anew, so the reply then goes into the note as drawn now, or into the next draw of it.
  async showInlineReply(note, element) {
    const target = this.target(note.id);
    if (this.authorSession(note) && !targetReads.has(targetsKey(target, []))) {
      await Promise.race([this.loadTargets(target, []), new Promise((resolve) => setTimeout(resolve, LISTING_WAIT_MS))]);
      if (!this.active) {
        const current = actives.get(this.place);
        const host2 = current?.options.path === this.options.path ? current.options.root.querySelector(`prism-note[data-note="${CSS.escape(note.id)}"]`) : null;
        if (current && host2) await current.showInlineReply(note, host2);
        return;
      }
    }
    this.view.phoneReply = note.id;
    const host = element.isConnected ? element : this.options.root.querySelector(`prism-note[data-note="${CSS.escape(note.id)}"]`);
    if (!host) return;
    const drawn = host.querySelector(`[data-composer="reply:${CSS.escape(note.id)}"]`);
    if (drawn) {
      requestAnimationFrame(() => drawn.querySelector("textarea")?.focus());
      return;
    }
    host.querySelector(":scope > .prism-note-composer")?.replaceChildren();
    const composer = this.replyComposer(note, { slot: "composer", inline: true });
    host.append(composer);
    requestAnimationFrame(() => composer.querySelector("textarea")?.focus());
  }
  showEdit(note, reply, host) {
    const key = `edit:${note.id}${reply ? `/${reply.id}` : ""}`;
    const item = reply ?? note;
    if (!this.view.drafts[key]) this.view.drafts[key] = { text: item.text, mentions: [...item.mentions ?? []], focused: true, selection: null };
    const composer = this.composer({
      key,
      label: reply ? "Edit your reply" : "Edit your note",
      placeholder: "",
      submitLabel: "Save",
      slot: reply ? null : "composer",
      cancel: () => composer.remove(),
      submit: async (text, mentions) => {
        const result = await this.applyNote(note.id, "note.edit", { reply: reply ? reply.id : "", text, mentions: JSON.stringify(mentions) });
        if (!result.ok) return result.message;
        this.options.refresh();
        return null;
      }
    });
    host.querySelector(`[data-composer="${CSS.escape(key)}"]`)?.remove();
    host.append(composer);
  }
  // Whether the inline composer showing is the one for this block and these words.
  sameComposer(index, words) {
    const kept = this.view.phoneComposer;
    if (!kept || kept.block !== index || !this.options.root.querySelector(".note-inline-new")) return false;
    return (kept.words?.text ?? null) === (words?.text ?? null) && (kept.words?.start ?? null) === (words?.start ?? null);
  }
  // The words a new note is on stay marked in their block while its composer is open, after the selection that chose them is gone.
  markPending(index, words) {
    const map = this.mapOf(index);
    if (!map || map.text.slice(words.start, words.start + words.text.length) !== words.text) return;
    for (const segment of segments(map, words.start, words.start + words.text.length).reverse()) {
      let node = segment.node;
      if (segment.to < node.data.length) node.splitText(segment.to);
      if (segment.from > 0) node = node.splitText(segment.from);
      const mark = make("mark", { "data-note-pending": "" });
      node.replaceWith(mark);
      mark.append(node);
    }
    this.maps.delete(index);
  }
  unmarkPending() {
    for (const mark of this.options.root.querySelectorAll("mark[data-note-pending]")) {
      const parent = mark.parentNode;
      mark.replaceWith(...mark.childNodes);
      parent?.normalize();
    }
    this.maps.clear();
  }
  // The inline new-note composer on a phone, in the side panel, or under a diagram view, after its block.
  drawPhoneComposer(index, words, { focus = false } = {}) {
    this.options.root.querySelector(".note-inline-new")?.remove();
    this.unmarkPending();
    const holder = make("div", { class: "note-inline note-inline-new" });
    holder.append(make("p", { class: "note-inline-heading" }, `New note on ${this.section(index)}`));
    if (words) holder.append(make("p", { class: "note-inline-on" }, `On \u201C${words.text}\u201D`));
    holder.append(this.newComposer(index, words, { slot: null }));
    const block = this.blockElement(index);
    if (words && block && !this.isFile()) {
      this.markPending(index, words);
      if (this.selectionInDoc()) globalThis.getSelection?.()?.removeAllRanges();
    }
    if (this.isFile()) this.options.root.querySelector("[data-file-notes]")?.prepend(holder);
    else if (block) this.insertAfterBlock(block, holder);
    if (focus) requestAnimationFrame(() => holder.querySelector("textarea")?.focus());
  }
  restorePhoneComposer() {
    const kept = this.view.phoneComposer;
    if (kept && this.blocks[kept.block]) this.drawPhoneComposer(kept.block, kept.words);
  }
  insertAfterBlock(block, node) {
    let after = block;
    while (after.nextElementSibling?.matches("prism-note, .note-inline")) after = after.nextElementSibling;
    after.after(node);
  }
  // ---------- Phone and gone notes ----------
  drawInline() {
    const byBlock = /* @__PURE__ */ new Map();
    for (const note of this.notes) {
      if (!this.placed(note)) continue;
      const list = byBlock.get(note.placement.index) ?? [];
      list.push(note);
      byBlock.set(note.placement.index, list);
    }
    for (const [index, notes] of byBlock) {
      const block = this.blockElement(index);
      if (!block || this.isFile()) continue;
      notes.sort((a, b) => (a.placement.words?.start ?? -1) - (b.placement.words?.start ?? -1));
      for (const note of notes) this.insertAfterBlock(block, this.noteElement(note, { collapsible: true, inline: true }));
    }
  }
  drawAfter() {
    const slot = this.options.root.querySelector("[data-notes-after]");
    if (!slot) return;
    slot.replaceChildren();
    if (this.isFile()) {
      const section2 = make("section", { class: "notes-after", "data-file-notes": "" });
      const heading = make("h2", { class: "notes-after-heading" }, this.notes.length ? plural(this.notes.length, "note") + " on this view" : "No notes on this view yet");
      section2.append(heading);
      for (const note of this.notes) section2.append(this.noteElement(note, { collapsible: true, inline: true }));
      slot.append(section2);
      return;
    }
    const gone = this.notes.filter((note) => !this.placed(note) && !note.supplied);
    if (!gone.length) return;
    const section = make("section", { class: "notes-after notes-gone", "aria-labelledby": "notes-gone-heading" });
    section.append(
      make("h2", { class: "notes-after-heading", id: "notes-gone-heading" }, make("prism-icon", { name: "warning", size: "xs", "aria-hidden": "true" }), "Notes whose text is gone", make("prism-badge", { tone: "warning" }, String(gone.length))),
      make("p", { class: "notes-after-lead" }, "No block of this version matches the text these notes were written on, so they stay here, each with that text, until someone marks them addressed.")
    );
    for (const note of gone) section.append(this.noteElement(note, { collapsible: true, inline: true }));
    slot.append(section);
  }
  // ---------- Supplied notes ----------
  // A supplied note at no block the page holds follows the document; the others are placed with the stored notes, and a diagram's view lists every note already.
  drawSupplied() {
    if (this.isFile()) return;
    const unplaced = this.notes.filter((note) => note.supplied && !this.placed(note));
    if (!unplaced.length) return;
    const after = make("section", { class: "notes-after", "data-supplied-notes": "" });
    for (const note of unplaced) after.append(this.suppliedElement(note.supplied));
    this.options.root.querySelector("[data-notes-after]")?.append(after);
  }
  suppliedElement(note) {
    const element = make("prism-note", { type: note.type, state: note.state, "data-note": note.id, "data-supplied": "" });
    if (note.state === "addressed" && !this.view.expanded.includes(note.id)) element.setAttribute("collapsed", "");
    element.addEventListener("toggle", (event) => {
      if (event.detail?.open && !this.view.expanded.includes(note.id)) this.view.expanded.push(note.id);
    });
    element.append(this.authorHtml(note.author, note.at ?? ""), make("p", { class: "note-text" }, note.text), ...note.body?.() ?? []);
    return element;
  }
  // ---------- Applying ----------
  applyNote(id, action, input) {
    return applyListedAction(this.options.actionApi, { target: this.target(id), action, input, refusal: refusalText, missing: "This note takes no such change here." });
  }
  // ---------- Drafts ----------
  captureDraftsOf(root) {
    for (const composer of root.querySelectorAll("[data-composer]")) {
      const key = composer.draftKey;
      const control = composer.querySelector("textarea");
      if (!key || !control) continue;
      const focused = document.activeElement === control;
      this.view.drafts[key] = { text: control.value, mentions: composer.mentions ?? [], focused, selection: focused ? [control.selectionStart, control.selectionEnd] : null };
      if (!control.value.trim() && !focused) delete this.view.drafts[key];
    }
  }
  captureDrafts() {
    for (const popover of this.popovers.values()) this.captureDraftsOf(popover);
    this.captureDraftsOf(this.options.root);
  }
}
const sessionsOf = (mentions) => mentions.filter((mention) => mention.kind === "session").map((mention) => mention.id);
const goesToInput = (chosen) => chosen ? { goesTo: JSON.stringify(chosen) } : {};
function refusalText(result) {
  const json = result?.json ?? {};
  if (result?.status === 0) return json.message ?? "The review app did not answer. Try again in a moment.";
  if (json.code === "words_not_found") return "These words are no longer in the block as the page shows it. Select them again.";
  if (json.code === "stale_revision" || json.code === "stale" || result?.status === 409) return json.message ?? "The file changed since the page read it. The page reads it again; try once more.";
  return json.reason ?? json.message ?? "The change was not applied.";
}
function showHoverCard(anchor, author, controller) {
  clearTimeout(hideTimer);
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    if (!anchor.isConnected) return;
    if (!hoverCard || !hoverCard.isConnected) {
      hoverCard = make("prism-hover-card", { class: "note-agent" });
      hoverCard.hidden = true;
      hoverCard.addEventListener("pointerenter", () => clearTimeout(hideTimer));
      hoverCard.addEventListener("pointerleave", () => hideHoverCard());
      document.body.append(hoverCard);
    }
    const facts = make("dl", { class: "note-agent-facts" });
    const fact = (label, ...value) => facts.append(make("dt", {}, label), make("dd", {}, ...value));
    fact("Harness", author.harness ?? "Not checked", ...author.harness ? [" ", make("prism-badge", { tone: "success" }, "checked")] : []);
    fact("Model", author.model ?? "Not checked");
    fact("Work item", author.workItem ? controller.itemTitle(author.workItem) : "None");
    fact("Started by", author.startedBy ?? "Unknown");
    fact("Host", author.machine ?? "Unknown");
    const link = make("a", { href: "./review?artifact=agents", class: "note-agent-link" }, "Open its session on the Agents page");
    link.addEventListener("click", (event) => {
      event.preventDefault();
      hideHoverCard(true);
      controller.options.openRef("agents");
    });
    hoverCard.replaceContent(make("p", { class: "note-agent-name" }, author.name ?? "Agent"), facts, make("p", {}, link));
    hoverCard.showAt(anchor);
  }, HOVER_DELAY_MS);
}
function hideHoverCard(now = false) {
  clearTimeout(hoverTimer);
  clearTimeout(hideTimer);
  if (!hoverCard) return;
  if (now) {
    hoverCard.hidden = true;
    return;
  }
  hideTimer = setTimeout(() => {
    if (hoverCard) hoverCard.hidden = true;
  }, 200);
}
export {
  closeDocumentNotes,
  deliveryReason,
  mountDocumentNotes,
  shownMap
};
