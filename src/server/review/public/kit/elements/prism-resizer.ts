// prism-resizer: the handle on a panel's edge that sets the panel's width, in light DOM: drag it, move it with the arrow keys, or double-click it to return to the default.
// It sits in its panel, or beside it, in the gap to the next panel, when it names the panel with for.
// It only reports widths, in whole pixels; the page applies them, so a page can cap a width by the window's size and keep it as the person's preference.
import { Base, emit, setAttribute } from "./base.js";

const STEP = 16;

export class PrismResizer extends Base {
  static tag = "prism-resizer";
  static observedAttributes = ["label", "edge", "for", "min", "max", "value"];
  static catalog = {
    purpose: "The handle on a panel's edge that sets the panel's width: dragging it, the arrow keys, and a double click to return to the default report the new width, and the page applies it, such as the sidebar's and the side panel's.",
    options: [
      { name: "label", values: ["text"], default: "Resize", description: "The handle's accessible name, such as Resize the sidebar." },
      { name: "edge", values: ["end", "start"], default: "end", description: "The panel's edge the handle sits on: end for a panel at the window's start, such as the sidebar, and start for one at its end, such as the side panel." },
      { name: "for", values: ["id"], default: "", description: "The id of the panel it resizes, when the handle stands beside the panel, in the gap to the next one, rather than inside it." },
      { name: "min", values: ["number"], default: "", description: "The smallest width in pixels, which the handle reports as its minimum." },
      { name: "max", values: ["number"], default: "", description: "The largest width in pixels, which the handle reports as its maximum." },
      { name: "value", values: ["number"], default: "", description: "The panel's width now, in pixels, set by the page." }
    ],
    states: ["default", "start", "hover"],
    keyboard: ["The handle is in the Tab order.", "ArrowLeft and ArrowRight make the panel 16 pixels narrower or wider.", "Home and End set the minimum and the maximum width.", "Enter returns to the default width, as a double click does."]
  };

  constructor() {
    super();
    this.addEventListener("pointerdown", (event) => this.onPointerDown(event));
    this.addEventListener("dblclick", () => emit(this, "prism-resize-reset"));
    this.addEventListener("keydown", (event) => this.onKey(event));
  }

  connectedCallback() {
    setAttribute(this, "role", "separator");
    setAttribute(this, "aria-orientation", "vertical");
    if (!this.hasAttribute("tabindex")) this.setAttribute("tabindex", "0");
    this.sync();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.sync();
  }

  sync() {
    setAttribute(this, "aria-label", this.getAttribute("label") || "Resize");
    setAttribute(this, "aria-controls", this.getAttribute("for"));
    setAttribute(this, "aria-valuemin", this.getAttribute("min"));
    setAttribute(this, "aria-valuemax", this.getAttribute("max"));
    setAttribute(this, "aria-valuenow", this.getAttribute("value"));
    if (!this.hasAttribute("tip")) this.setAttribute("tip", "Drag to resize · double-click to reset");
  }

  // The panel it resizes: the one named by for, or the handle's parent.
  panel() {
    return (this.hasAttribute("for") && this.ownerDocument.getElementById((this.getAttribute("for") as any))) || this.parentElement;
  }

  // The width the page set, or the panel's own width with the gap on its resized edge when it set none.
  current() {
    const value = Number(this.getAttribute("value"));
    if (value) return value;
    const panel = this.panel();
    const gap = parseFloat(getComputedStyle((panel as any))[this.getAttribute("edge") === "start" ? "marginInlineStart" : "marginInlineEnd"]) || 0;
    return Math.round(panel!.getBoundingClientRect().width + gap);
  }

  clamp(width: any) {
    const min = Number(this.getAttribute("min"));
    const max = Number(this.getAttribute("max"));
    let value = width;
    if (this.hasAttribute("min") && Number.isFinite(min)) value = Math.max(value, min);
    if (this.hasAttribute("max") && Number.isFinite(max)) value = Math.min(value, max);
    return value;
  }

  // A pointer's position has fractions of a pixel, and a width is a whole number of pixels, which the page stores as the person's preference.
  report(width: any, done: any) {
    emit(this, "prism-resize", { width: Math.round(this.clamp(width)), done });
  }

  onPointerDown(event: any) {
    if (event.button !== 0) return;
    event.preventDefault();
    this.setPointerCapture?.(event.pointerId);
    this.toggleAttribute("dragging", true);
    // A drag moves the width by as far as the pointer moves, so a press without a move changes nothing, wherever on the handle it lands.
    const [startX, start] = [event.clientX, this.current()];
    const widthAt = (clientX: any) => start + (this.getAttribute("edge") === "start" ? startX - clientX : clientX - startX);
    // A pointer can move many times a frame, and each width the page applies lays the page out again, so a drag reports at most one width a frame.
    let frame = 0;
    let latest = startX;
    let moved = false;
    const move = (next: any) => {
      moved = true;
      latest = next.clientX;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        this.report(widthAt(latest), false);
      });
    };
    const stop = (last: any) => {
      cancelAnimationFrame(frame);
      frame = 0;
      this.removeEventListener("pointermove", move);
      this.removeEventListener("pointerup", stop);
      this.removeEventListener("pointercancel", stop);
      this.toggleAttribute("dragging", false);
      // A press that never moved reports no width, so each click of a double click stores nothing that could land after the reset.
      if (moved) this.report(widthAt(last.clientX), true);
    };
    this.addEventListener("pointermove", move);
    this.addEventListener("pointerup", stop);
    this.addEventListener("pointercancel", stop);
  }

  onKey(event: any) {
    const current = this.current();
    const wider = this.getAttribute("edge") === "start" ? "ArrowLeft" : "ArrowRight";
    const narrower = wider === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
    let width = null;
    if (event.key === wider) width = current + STEP;
    else if (event.key === narrower) width = current - STEP;
    else if (event.key === "Home") width = Number(this.getAttribute("min")) || current;
    else if (event.key === "End") width = Number(this.getAttribute("max")) || current;
    else if (event.key === "Enter") {
      event.preventDefault();
      emit(this, "prism-resize-reset");
      return;
    }
    if (width === null) return;
    event.preventDefault();
    this.report(width, true);
  }
}
