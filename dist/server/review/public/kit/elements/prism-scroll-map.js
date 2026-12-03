// Generated from src/server/review/public/kit/elements/prism-scroll-map.ts by scripts/native-build/compile.mjs.
import { Base, make, setAttribute } from "./base.js";
class PrismScrollMap extends Base {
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
    this.addEventListener("click", (event) => {
      const mark = event.target.closest?.("[data-kind]");
      if (!mark || mark.parentElement !== this || mark === this.view) return;
      this.reveal(Number(mark.dataset.row) || 0);
    });
    this.addEventListener("pointerdown", (event) => {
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
      const move = (moved) => {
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
    for (const mark of this.children) {
      if (mark === this.view || !mark.dataset?.kind) continue;
      const row = Math.max(0, Number(mark.dataset.row) || 0);
      const rows = Math.max(1, Number(mark.dataset.rows) || 1);
      mark.style.setProperty("top", `${row / total * 100}%`);
      mark.style.setProperty("height", `max(var(--prism-scroll-map-mark), ${rows / total * 100}%)`);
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
    this.view.style.setProperty("top", `${scroller.scrollTop / height * 100}%`);
    this.view.style.setProperty("height", `${Math.min(1, scroller.clientHeight / height) * 100}%`);
    this.view.hidden = scroller.scrollHeight <= scroller.clientHeight + 1;
  }
  /** Scrolls the scroller so that its row of that index starts at the strip's top, below what stays stuck above the strip. */
  reveal(index) {
    const scroller = this.scroller ?? scrollerOf(this);
    const target = scroller?.querySelectorAll(this.getAttribute("targets") || ".prism-code-row")[index];
    if (!target) return;
    const offset = Number.parseFloat(getComputedStyle(this).top) || 0;
    const edge = scroller.getBoundingClientRect().top + scroller.clientTop + offset;
    scroller.scrollTop += target.getBoundingClientRect().top - edge;
  }
}
function scrollerOf(element) {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return element.ownerDocument.scrollingElement;
}
export {
  PrismScrollMap
};
