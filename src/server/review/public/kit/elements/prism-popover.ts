// prism-popover: a non-modal dialog on frosted glass that the kit button named by `for` opens, anchored to that button and kept inside the window,
// spanning the window's width at 720px and below; anchorTo opens it beside words of a document instead, in the margin past the text column or below or above them.
// It renders in light DOM: its heading first, then every child in its body, and children with slot="foot" pinned under the body.
import { Base, deepActiveElement, distribute, emit, focusables, make, setAttribute, uniqueId } from "./base.js";

const open = new Set();
const NARROW = "(max-width: 720px)";

function pixels(element: any, name: string) {
  return parseFloat(getComputedStyle(element).getPropertyValue(name)) || 0;
}

// The box that bounds a document's popovers: the nearest ancestor of the text column that clips or scrolls, inside the window, else the window.
function paneOf(column: any) {
  const window = { left: 0, top: 0, right: globalThis.innerWidth, bottom: globalThis.innerHeight };
  for (let node = column?.parentElement; node && node !== node.ownerDocument.documentElement && node !== node.ownerDocument.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (!/auto|scroll|hidden|clip/.test(style.overflowX + style.overflowY)) continue;
    const box = node.getBoundingClientRect();
    return { left: Math.max(window.left, box.left), top: Math.max(window.top, box.top), right: Math.min(window.right, box.right), bottom: Math.min(window.bottom, box.bottom) };
  }
  return window;
}

export class PrismPopover extends Base {
  declare anchor: any;
  declare body: any;
  declare changing: any;
  declare closeButton: any;
  declare column: any;
  declare foot: any;
  declare headingElement: any;
  declare onOutside: any;
  declare onTriggerClick: any;
  declare onViewport: any;
  declare trigger: any;
  static tag = "prism-popover";
  static observedAttributes = ["for", "heading", "open"];
  static catalog = {
    purpose: "A non-modal panel on frosted glass that a kit button opens, such as the agents menu; it stays inside the window and spans its width on narrow windows.",
    options: [
      { name: "for", values: ["id"], default: "", description: "The id of the kit button that opens it; the popover sets aria-haspopup=\"dialog\" and aria-expanded on it." },
      { name: "heading", values: ["text"], default: "", description: "The heading, which names the popover." },
      { name: "open", values: ["boolean"], default: "false", description: "Whether the popover shows." },
      { name: "slot=\"foot\"", values: ["children"], default: "", description: "Content pinned under the body, such as a reply box, while a long body scrolls above it." },
      { name: "anchorTo(anchor, column)", values: ["Range", "element"], default: "", description: "Opens the popover without a button beside anchor, a Range of words or an element: in the margin past the end of column, the element that bounds the text, when that margin is at least the list width, else below the words, or above them when there is more room there; capped at the dialog height and the window, with a Close button, and kept beside its words while the document scrolls." }
    ],
    states: ["closed", "open", "long-content", "anchored", "anchored-below", "pinned-foot"],
    keyboard: [
      "Enter, Space, or a click on its button toggles the popover, and focus moves into it when it opens.",
      "Escape closes it and returns focus to its button; a click outside or focus leaving it closes it."
    ]
  };

  constructor() {
    super();
    this.onTriggerClick = () => (this.isOpen ? this.close({ focus: true }) : this.show());
    this.onOutside = (event: any) => {
      const path = event.composedPath();
      if (path.includes(this) || (this.trigger && path.includes(this.trigger))) return;
      // A press in another note's popover keeps this one, since a block's notes open together down the margin.
      if (this.anchor && path.some((node: any) => node !== this && (node as any).anchor && open.has(node))) return;
      this.close();
    };
    this.onViewport = () => this.place();
    this.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.isOpen) {
        event.preventDefault();
        event.stopPropagation();
        this.close({ focus: true });
      }
    });
    this.addEventListener("focusout", (event) => {
      const next = event.relatedTarget;
      if (!this.isOpen || !next) return;
      if (this.contains((next as any)) || (this.trigger && (next === this.trigger || this.trigger.contains(next)))) return;
      this.close();
    });
  }

  connectedCallback() {
    if (!this.body) this.build();
    setAttribute(this, "role", "dialog");
    setAttribute(this, "popover", "manual");
    setAttribute(this, "tabindex", "-1");
    this.sync();
    this.bind();
    if (!this.trigger && this.hasAttribute("for")) requestAnimationFrame(() => this.bind());
  }

  disconnectedCallback() {
    this.unbind();
    this.stopListening();
    open.delete(this);
  }

  attributeChangedCallback(name: string) {
    if (!this.body) return;
    if (name === "for") this.bind();
    else if (name === "open" && !this.changing) {
      if (this.hasAttribute("open")) this.show({ focus: false });
      else this.close();
    } else this.sync();
  }

  build() {
    const id = uniqueId("prism-popover");
    this.headingElement = make(this, "h2", "prism-popover-heading", { id: `${id}-heading` });
    this.closeButton = make(this, "prism-button", "prism-popover-close", { variant: "ghost", size: "sm", label: "Close", hidden: "" });
    this.closeButton.append(make(this, "prism-icon", "", { name: "close", size: "xs" }));
    this.closeButton.addEventListener("click", () => this.close());
    this.body = make(this, "div", "prism-popover-body");
    this.foot = make(this, "div", "prism-popover-foot", { hidden: "" });
    this.prepend(this.headingElement, this.closeButton);
    this.append(this.body, this.foot);
    setAttribute(this, "aria-labelledby", this.headingElement.id);
    (this as any).children$ = distribute(this, { default: this.body, foot: this.foot }, [this.headingElement, this.closeButton, this.body, this.foot]);
    this.foot.hidden = this.foot.childNodes.length === 0;
    (this as any).foot$ = new MutationObserver(() => (this.foot.hidden = this.foot.childNodes.length === 0));
    (this as any).foot$.observe(this.foot, { childList: true });
  }

  sync() {
    const heading = this.getAttribute("heading") ?? "";
    this.headingElement.textContent = heading;
    this.headingElement.hidden = !heading;
  }

  get isOpen() {
    return this.matches(":popover-open");
  }

  bind() {
    const id = this.getAttribute("for");
    const trigger = id ? (this.getRootNode() as any).getElementById?.(id) ?? this.ownerDocument.getElementById(id) : null;
    if (trigger === this.trigger) return;
    this.unbind();
    if (!trigger) return;
    this.trigger = trigger;
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-expanded", String(this.isOpen));
    trigger.addEventListener("click", this.onTriggerClick);
    if (this.hasAttribute("open")) this.show({ focus: false });
  }

  unbind() {
    if (!this.trigger) return;
    this.trigger.removeEventListener("click", this.onTriggerClick);
    this.trigger = null;
  }

  setOpenAttribute(on: any) {
    this.changing = true;
    this.toggleAttribute("open", on);
    this.changing = false;
  }

  /**
   * Opens the popover beside `anchor`, a Range of words or an element, without a button: in the margin past the end of `column` when that room is at least the list width,
   * else below the words, or above them when there is more room there; it stays beside them while the document scrolls and never moves the page.
   */
  anchorTo(anchor: any, column: any = null) {
    if (!this.body) this.build();
    this.anchor = anchor;
    this.column = column;
    this.toggleAttribute("anchored", true);
    this.closeButton.hidden = false;
    this.show({ focus: false });
    // A thread starts at its newest reply, just above the pinned reply box.
    if (!this.foot.hidden) this.body.scrollTop = this.body.scrollHeight;
  }

  /** Opens the popover, closing any other open popover, and moves focus into it unless `focus` is false; anchored popovers stay open together. */
  show({ focus = true }: any = {}) {
    for (const other of [...open]) if (other !== this && !(this.anchor && (other as any).anchor)) (other as any).close();
    if (!this.isOpen) {
      try {
        this.showPopover();
      } catch {
        return;
      }
    }
    open.add(this);
    this.setOpenAttribute(true);
    this.trigger?.setAttribute("aria-expanded", "true");
    this.place();
    this.listen();
    if (focus) (focusables(this.body)[0] ?? this).focus();
    emit(this, "prism-open", {});
  }

  /** Closes the popover, returning focus to its button when `focus` is set. */
  close({ focus = false }: any = {}) {
    const wasOpen = this.isOpen;
    if (wasOpen) {
      try {
        this.hidePopover();
      } catch {
        // A popover that left the document is already hidden.
      }
    }
    open.delete(this);
    this.setOpenAttribute(false);
    this.trigger?.setAttribute("aria-expanded", "false");
    this.stopListening();
    const inside = this.contains(deepActiveElement(this.ownerDocument));
    if (focus || inside) this.trigger?.focus();
    if (this.anchor) {
      this.anchor = null;
      this.column = null;
      (this as any).margin = null;
      this.removeAttribute("anchored");
      this.closeButton.hidden = true;
      for (const name of ["width", "max-height", "top", "left"]) this.style.removeProperty(name);
    }
    if (wasOpen) emit(this, "prism-close", {});
    // The anchored popovers left open close up the stack in the margin.
    PrismPopover.stack();
  }

  listen() {
    if ((this as any).listening) return;
    (this as any).listening = true;
    this.ownerDocument.addEventListener("pointerdown", this.onOutside, true);
    globalThis.addEventListener("resize", this.onViewport);
    globalThis.addEventListener("scroll", this.onViewport, true);
  }

  stopListening() {
    if (!(this as any).listening) return;
    (this as any).listening = false;
    this.ownerDocument.removeEventListener("pointerdown", this.onOutside, true);
    globalThis.removeEventListener("resize", this.onViewport);
    globalThis.removeEventListener("scroll", this.onViewport, true);
  }

  // Below its button, or above it when there is more room there, aligned to the button's end and inside the window; full width when the window is narrow.
  place() {
    if (!this.isOpen) return;
    if (this.anchor) return this.placeBeside();
    const narrow = globalThis.matchMedia?.(NARROW).matches ?? false;
    this.toggleAttribute("data-narrow", narrow);
    const anchor = this.trigger?.getBoundingClientRect() ?? { top: 0, bottom: 0, left: 0, right: globalThis.innerWidth };
    const gap = pixels(this, "--prism-space-2");
    const margin = narrow ? 0 : pixels(this, "--prism-space-3");
    this.style.removeProperty("max-height");
    const below = globalThis.innerHeight - anchor.bottom - gap - margin;
    const above = anchor.top - gap - margin;
    let box = this.getBoundingClientRect();
    const downward = box.height <= below || below >= above;
    const room = Math.max(0, downward ? below : above);
    if (box.height > room) this.style.setProperty("max-height", `${room}px`);
    box = this.getBoundingClientRect();
    const top = downward ? anchor.bottom + gap : anchor.top - gap - box.height;
    const left = narrow ? 0 : Math.min(Math.max(margin, anchor.right - box.width), Math.max(margin, globalThis.innerWidth - margin - box.width));
    this.style.setProperty("top", `${Math.max(margin, top)}px`);
    this.style.setProperty("left", `${left}px`);
  }

  /**
   * Lays out every anchored popover open in the margin as one stack down it, in the order of their words: each starts at its words or below the one above it,
   * the stack is moved up as a whole where it would pass the window's foot, and when the popovers together are taller than the window, the tallest give up height first,
   * so they never overlap and none reaches outside the window.
   */
  static stack() {
    const members = [...open].filter((popover: any) => popover.anchor && popover.margin && popover.isOpen) as any[];
    if (!members.length) return;
    const sample = members[0];
    const margin = pixels(sample, "--prism-space-3");
    const gap = pixels(sample, "--prism-space-3");
    const cap = Math.max(0, Math.min(pixels(sample, "--prism-dialog-height"), globalThis.innerHeight - 2 * margin));
    members.sort((a, b) => a.margin.top - b.margin.top);
    const heights = members.map((popover) => {
      popover.style.setProperty("max-height", `${cap}px`);
      return popover.getBoundingClientRect().height;
    });
    const room = globalThis.innerHeight - 2 * margin - gap * (members.length - 1);
    if (heights.reduce((sum, height) => sum + height, 0) > room) {
      let left = Math.max(0, room);
      const order = heights.map((height, index) => [height, index]).sort((a, b) => a[0] - b[0]);
      order.forEach(([height, index], position) => {
        const share = Math.min(height, left / (order.length - position));
        heights[index] = share;
        left -= share;
      });
      members.forEach((popover, index) => popover.style.setProperty("max-height", `${heights[index]}px`));
    }
    const tops: number[] = [];
    members.forEach((popover, index) => {
      tops[index] = Math.max(margin, popover.margin.top, index ? tops[index - 1] + heights[index - 1] + gap : margin);
    });
    let limit = globalThis.innerHeight - margin;
    for (let index = members.length - 1; index >= 0; index -= 1) {
      tops[index] = Math.max(margin, Math.min(tops[index], limit - heights[index]));
      limit = tops[index] - gap;
    }
    members.forEach((popover, index) => {
      popover.style.setProperty("top", `${tops[index]}px`);
      popover.style.setProperty("left", `${popover.margin.left}px`);
    });
  }

  // Beside its words: in the margin past the text column when it has the list width, else below or above them; always inside the window and the document pane,
  // at most the dialog height tall, and stacked with the other anchored popovers in the margin, so a block's notes stack without overlapping.
  placeBeside() {
    const narrow = globalThis.matchMedia?.(NARROW).matches ?? false;
    this.toggleAttribute("data-narrow", narrow);
    const words = this.anchor.getBoundingClientRect();
    const column = this.column?.getBoundingClientRect() ?? words;
    const pane = paneOf(this.column ?? (this.anchor.commonAncestorContainer ?? this.anchor));
    const gap = pixels(this, "--prism-space-4");
    const margin = narrow ? 0 : pixels(this, "--prism-space-3");
    const cap = pixels(this, "--prism-dialog-height");
    const room = pane.right - column.right - gap;
    this.style.removeProperty("width");
    this.style.removeProperty("max-height");
    if (!narrow && room >= pixels(this, "--prism-list-width")) {
      const width = Math.min(pixels(this, "--prism-popover-width"), pane.right - margin - (column.right + gap));
      this.style.setProperty("width", `${width}px`);
      (this as any).margin = { top: words.top, left: column.right + gap };
      PrismPopover.stack();
      return;
    }
    (this as any).margin = null;
    const below = globalThis.innerHeight - words.bottom - gap - margin;
    const above = words.top - gap - margin;
    let box = this.getBoundingClientRect();
    const downward = Math.min(box.height, cap) <= below || below >= above;
    const space = Math.max(0, Math.min(cap, downward ? below : above));
    this.style.setProperty("max-height", `${space}px`);
    box = this.getBoundingClientRect();
    const top = downward ? words.bottom + gap : words.top - gap - box.height;
    const start = Math.max(pane.left, margin);
    const end = Math.min(pane.right, globalThis.innerWidth - margin);
    const left = narrow ? 0 : Math.min(Math.max(start, words.left), Math.max(start, end - box.width));
    this.style.setProperty("top", `${top}px`);
    this.style.setProperty("left", `${left}px`);
  }
}
