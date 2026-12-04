// prism-note-nav: the count of a document's open notes with previous and next, in light DOM, so the count reads as the page's own text.
import { Base, emit, make, setAttribute } from "./base.js";

function count(total: number) {
  return `${total} open ${total === 1 ? "note" : "notes"}`;
}

export class PrismNoteNav extends Base {
  declare countElement: any;
  declare next: any;
  declare previous: any;
  static tag = "prism-note-nav";
  static observedAttributes = ["index", "total"];
  static catalog = {
    purpose: "The count of a document's open notes with Previous open note and Next open note, which step through them in document order; its buttons sit an equal inset from every edge and the count has one weight.",
    options: [
      { name: "total", values: ["number"], default: "0", description: "How many notes are open; with 0 it shows No open notes and both buttons are disabled." },
      { name: "index", values: ["number"], default: "", description: "The 1-based place of the open note chosen now, shown as <index> of <total> open notes; without it the count alone shows." }
    ],
    states: ["none-chosen", "chosen", "no-open-notes"],
    keyboard: ["Tab reaches each button, and Enter or Space steps; the control sends change with detail.step -1 or 1."]
  };

  connectedCallback() {
    if (!this.countElement) this.build();
    setAttribute(this, "role", "group");
    setAttribute(this, "aria-label", "Open notes");
    this.sync();
  }

  attributeChangedCallback() {
    if (this.countElement) this.sync();
  }

  build() {
    const button = (label: string, icon: string, step: number) => {
      const element = make(this, "prism-button", "prism-note-nav-step", { variant: "ghost", size: "sm", label });
      element.append(make(this, "prism-icon", "", { name: icon, size: "xs" }));
      element.addEventListener("click", () => {
        if (!element.hasAttribute("disabled")) emit(this, "change", { step });
      });
      return element;
    };
    this.previous = button("Previous open note", "chevron-up", -1);
    this.countElement = make(this, "span", "prism-note-nav-count", { "aria-live": "polite" });
    this.next = button("Next open note", "chevron-down", 1);
    this.replaceChildren(this.previous, this.countElement, this.next);
  }

  sync() {
    const total = Math.max(0, Number.parseInt(this.getAttribute("total") ?? "0", 10) || 0);
    const index = Number.parseInt(this.getAttribute("index") ?? "", 10);
    this.countElement.textContent = total === 0 ? "No open notes" : index >= 1 && index <= total ? `${index} of ${count(total)}` : count(total);
    for (const button of [this.previous, this.next]) button.toggleAttribute("disabled", total === 0);
  }
}
