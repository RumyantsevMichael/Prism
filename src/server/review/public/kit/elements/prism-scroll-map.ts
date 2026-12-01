// prism-scroll-map: a strip that stands against a scroller's scrollbar and marks where its rows of one kind are, such as the added, removed, and conflicting lines of a difference,
// with a box that shows the part of the scroller in view and follows each scroll; a click on a mark scrolls the scroller to the first row the mark stands for.
// Its marks are light-DOM children with data-kind, data-row, the index of their first row, and data-rows, how many rows they stand for, of the `total` rows.
// The strip is the scroller's one scrollbar: the scroller hides its own, the view box is a thumb that drags, and a press on the strip away from a mark pages there.
// The strip is a picture of where the rows are, so it is hidden from assistive technology, and its marks and thumb take pointer input only.
import { Base, make, setAttribute } from "./base.js";

export class PrismScrollMap extends Base {
  declare view: any;
  declare scroller: any;
  declare resize: any;
  declare marks$: any;
  declare frame: any;
  declare onScroll: any;
  static tag = "prism-scroll-map";
  static observedAttributes = ["total", "targets"];
  static catalog = {
    purpose: "A strip that stands in for a scroller's scrollbar: it marks where the added, removed, or conflicting rows are, its thumb shows the part in view and drags, and a click on a mark scrolls to its rows.",
    options: [
      { name: "total", values: ["number"], default: "1", description: "How many rows the scroller holds, which the marks' places count against." },
      { name: "targets", values: ["selector"], default: ".prism-code-row", description: "The scroller's rows that a mark's data-row counts, in document order." },
      { name: "data-kind", values: ["add", "del", "conflict"], default: "", description: "A mark child's kind, drawn in the added, removed, or warning colour; data-row names its first row and data-rows how many it stands for." }
    ],
    states: ["default", "view-only", "many-marks"],
    keyboard: ["The strip is hidden from assistive technology and takes no focus; the rows themselves and scrolling give the same content."]
  };

  constructor() {
    super();
    this.onScroll = () => this.schedule();
    this.addEventListener("click", (event: any) => {
      const mark = event.target.closest?.("[data-kind]");
      if (!mark || mark.parentElement !== this || mark === this.view) return;
      this.reveal(Number(mark.dataset.row) || 0);
    });
    // Dragging the thumb scrolls by the strip's scale; a press on the bare strip centres the thumb there.
    this.addEventListener("pointerdown", (event: any) => {
      if (event.button !== 0 || !this.scroller) return;
      const scroller = this.scroller;
      const strip = this.getBoundingClientRect();
      const scale = (scroller.scrollHeight || 1) / (strip.height || 1);
      if (event.target === this) {
        const box = this.view.getBoundingClientRect();
        scroller.scrollTop = (event.clientY - strip.top - box.height / 2) * scale;
      } else if (event.target !== this.view) return;
      event.preventDefault();
      const startY = event.clientY;
      const startTop = scroller.scrollTop;
      this.setPointerCapture?.(event.pointerId);
      this.setAttribute("dragging", "");
      const move = (moved: any) => {
        scroller.scrollTop = startTop + (moved.clientY - startY) * scale;
      };
      const end = () => {
        this.removeAttribute("dragging");
        this.removeEventListener("pointermove", move);
        this.removeEventListener("pointerup", end);
        this.removeEventListener("pointercancel", end);
      };
      this.addEventListener("pointermove", move);
      this.addEventListener("pointerup", end);
      this.addEventListener("pointercancel", end);
    });
  }

  connectedCallback() {
    setAttribute(this, "aria-hidden", "true");
    this.view ??= make(this, "span", "prism-scroll-map-view", { "data-kind": "view" });
    if (this.view.parentElement !== this) this.append(this.view);
    this.marks$ ??= new MutationObserver(() => this.place());
    this.marks$.observe(this, { childList: true });
    this.place();
    // The scroller is found and measured in the next frame, so a strip drawn with many rows forces no extra style or layout pass while the page inserts them.
    this.schedule();
  }

  disconnectedCallback() {
    this.scroller?.removeEventListener("scroll", this.onScroll);
    this.scroller?.removeAttribute?.("data-prism-scroll-map");
    this.scroller = null;
    this.resize?.disconnect();
    this.marks$?.disconnect();
    cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  attributeChangedCallback() {
    if (this.view) this.place();
  }

  get total() {
    const total = Number.parseInt(this.getAttribute("total") ?? "", 10);
    return Number.isFinite(total) && total > 0 ? total : 1;
  }

  /** Puts each mark at its first row's share of the strip's height, at least the least mark height tall, and keeps the view box last. */
  place() {
    const total = this.total;
    for (const mark of this.children as any) {
      if (mark === this.view || !mark.dataset?.kind) continue;
      const row = Math.max(0, Number(mark.dataset.row) || 0);
      const rows = Math.max(1, Number(mark.dataset.rows) || 1);
      mark.style.setProperty("top", `${(row / total) * 100}%`);
      mark.style.setProperty("height", `max(var(--prism-scroll-map-mark), ${(rows / total) * 100}%)`);
      // Where marks of neighbouring rows overlap, the earlier one stands above, so a click on it reaches its own first row.
      mark.style.setProperty("--prism-scroll-map-order", String(total - row));
    }
    this.view?.style.setProperty("--prism-scroll-map-order", String(total + 1));
    if (this.view && this.lastElementChild !== this.view) {
      this.marks$?.disconnect();
      this.append(this.view);
      this.marks$?.observe(this, { childList: true });
    }
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.update();
    });
  }

  /** The strip runs from its sticky top to the scroller's bottom edge, and the view box covers the share of the scroller in view. */
  update() {
    if (!this.isConnected) return;
    if (!this.scroller) {
      this.scroller = scrollerOf(this);
      this.scroller?.addEventListener("scroll", this.onScroll, { passive: true });
      // The scroller hides its own scrollbar while the strip stands for it.
      if (this.scroller && this.scroller !== this.ownerDocument.scrollingElement) this.scroller.setAttribute("data-prism-scroll-map", "");
      this.resize ??= new ResizeObserver(() => this.schedule());
      if (this.scroller) this.resize.observe(this.scroller);
      if (this.parentElement) this.resize.observe(this.parentElement);
    }
    const scroller = this.scroller;
    if (!scroller) return;
    const offset = Number.parseFloat(getComputedStyle(this).top) || 0;
    this.style.setProperty("height", `${Math.max(0, scroller.clientHeight - offset)}px`);
    const height = scroller.scrollHeight || 1;
    this.view.style.setProperty("top", `${(scroller.scrollTop / height) * 100}%`);
    this.view.style.setProperty("height", `${Math.min(1, scroller.clientHeight / height) * 100}%`);
    // As a native scrollbar does, the thumb shows only while there is more to scroll to.
    this.view.hidden = scroller.scrollHeight <= scroller.clientHeight + 1;
  }

  /** Scrolls the scroller so that its row of that index starts at the strip's top, below what stays stuck above the strip. */
  reveal(index: number) {
    const scroller = this.scroller ?? scrollerOf(this);
    const target = scroller?.querySelectorAll(this.getAttribute("targets") || ".prism-code-row")[index];
    if (!target) return;
    const offset = Number.parseFloat(getComputedStyle(this).top) || 0;
    const edge = scroller.getBoundingClientRect().top + scroller.clientTop + offset;
    scroller.scrollTop += target.getBoundingClientRect().top - edge;
  }
}

/** The nearest ancestor that scrolls up and down, or the document's scroller. */
function scrollerOf(element: any) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return element.ownerDocument.scrollingElement;
}
