// Generated from src/server/review/public/kit/elements/prism-note-marker.ts by scripts/native-build/compile.mjs.
import { Base, setAttribute, shadow, toggleAttribute } from "./base.js";
const STATES = ["open", "addressed", "changed"];
class PrismNoteMarker extends Base {
  static tag = "prism-note-marker";
  static styles = ["prism-note-marker.css"];
  static observedAttributes = ["count", "state", "current", "label"];
  static catalog = {
    purpose: "The count of a block's notes past the end of the text column, a speech bubble that opens them: a circle for one digit and a pill from two, round at every corner but the lower start one.",
    options: [
      { name: "count", values: ["number"], default: "0", description: "How many notes the block holds." },
      { name: "state", values: STATES, default: "open", description: "open in the accent, addressed muted when the block has no open note, and changed in the warning tone when a note is on text changed since." },
      { name: "current", values: ["boolean"], default: "false", description: "Fills the marker whose notes are open now." },
      { name: "label", values: ["text"], default: "", description: "The button's accessible name, such as 2 open notes." }
    ],
    states: ["open", "addressed", "changed", "current", "two-digits"],
    keyboard: ["Enter and Space press the marker, which opens its block's notes."]
  };
  constructor() {
    super();
    this.root = shadow(this, PrismNoteMarker.styles, `<button type="button" part="control"></button>`, { delegatesFocus: true });
    this.control = this.root.querySelector("button");
  }
  connectedCallback() {
    this.sync();
  }
  attributeChangedCallback() {
    this.sync();
  }
  sync() {
    const count = this.getAttribute("count") ?? "0";
    this.control.textContent = count;
    toggleAttribute(this, "wide", count.length > 1);
    setAttribute(this.control, "aria-label", this.getAttribute("label") || null);
    setAttribute(this.control, "aria-expanded", String(this.hasAttribute("current")));
  }
}
export {
  PrismNoteMarker
};
