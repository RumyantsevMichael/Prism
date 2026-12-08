// Generated from src/server/review/public/kit/elements/prism-button.ts by scripts/native-build/compile.mjs.
import { Base, setAttribute, shadow } from "./base.js";
import { watchShortening, unwatchShortening } from "../shorten.js";
const FORWARDED = ["aria-haspopup", "aria-expanded", "aria-controls", "aria-describedby", "aria-keyshortcuts"];
class PrismButton extends Base {
  static tag = "prism-button";
  static styles = ["prism-button.css"];
  static observedAttributes = ["disabled", "pressed", "label", "text", "icon", "caption", "caption-short", ...FORWARDED];
  static catalog = {
    purpose: "A button that runs one action: one native button around its text and icons, in a variant and a size.",
    options: [
      { name: "variant", values: ["default", "primary", "ghost", "danger", "chrome", "status", "search"], default: "default", description: "Primary for the one main action of a place, ghost for quiet tool buttons, danger for an action that removes or rejects, chrome for a quiet button on the canvas that lifts onto the surface while its menu or popover is open, status for a status bar item in small text whose fill stays inside the bar, and search for a button that reads as a search field, its text at the left and a key hint at its end." },
      { name: "shape", values: ["default", "round", "square"], default: "default", description: "round draws a pill, and a pressed pill takes the accent, as a filter does; square draws an icon-only button as wide as it is tall, such as the status bar's Settings gear." },
      { name: "size", values: ["md", "sm"], default: "md", description: "md takes --prism-control-height and sm takes --prism-control-height-sm." },
      { name: "disabled", values: ["boolean"], default: "false", description: "The button sends no click and leaves the Tab order." },
      { name: "pressed", values: ["boolean", "false"], default: "", description: "Makes it a toggle and exposes the state as aria-pressed." },
      { name: "label", values: ["text"], default: "", description: "The accessible name of a button that shows only an icon." },
      { name: "text", values: ["text"], default: "", description: "The words of a button without content of its own, drawn inside its native button, so the button's own text is its words, as a script that reads a row's actions by their text expects." },
      { name: "icon", values: ["icon name"], default: "", description: "A prism-icon drawn before the words inside the native button, so a button with the text attribute shows an icon and its own text stays its words, such as Allow with a lock." },
      { name: "tip", values: ["text"], default: "", description: "A short description the kit tooltip shows on hover and keyboard focus." },
      { name: "shrink", values: ["boolean"], default: "false", description: "Lays the content out in a row where icons, avatars, and badges keep their size and only the span or strong of text shortens to an ellipsis, so a trailing icon stays inside a narrow button." },
      { name: "tone", values: ["neutral", "accent", "warning"], default: "neutral", description: "For the status variant: draws its words and icons in the tone's text color on the tone's soft fill, at rest and on hover, such as the Settings gear while it advises a change." },
      { name: "caption", values: ["text"], default: "", description: "For the status variant: words drawn after the button's own content only while set; the button is then named <label>: <caption>, or the caption alone without a label, and a square or labelled button grows to its content." },
      { name: "caption-short", values: ["text"], default: "", description: "For the status variant: the caption's short form, drawn in its place in a window 720 pixels wide or narrower, while the name keeps the whole caption." },
      { name: 'slot="badge"', values: ["children"], default: "", description: "A prism-badge on the button's top end corner, such as a count on an icon button, or, while a caption is set, on the top end corner of the leading icon." }
    ],
    states: ["default", "primary", "ghost", "danger", "chrome", "status", "status-tone", "status-caption", "status-caption-badge", "search", "round", "square", "small", "disabled", "pressed", "icon-only", "badge", "menu", "shrink", "shrink-name", "text", "text-icon"],
    keyboard: ["Enter and Space activate the button.", "A disabled button is skipped by Tab."]
  };
  constructor() {
    super();
    this.root = shadow(this, this.constructor.styles ?? PrismButton.styles, `<button type="button" part="control"><span class="content" part="content"><slot></slot><span class="caption" hidden></span><span class="caption-short" hidden></span></span></button><span class="badge" part="badge" hidden><slot name="badge"></slot></span>`, { delegatesFocus: true });
    this.control = this.root.querySelector("button");
    this.words = this.root.querySelector(".content > slot");
    this.words.addEventListener("slotchange", () => {
      const content = this.root.querySelector(".content");
      content.classList.toggle("has-icon", this.words.assignedElements().some((element) => element.tagName === "PRISM-ICON"));
    });
    const badge = this.root.querySelector(".badge");
    const badgeSlot = badge.querySelector("slot");
    badgeSlot.addEventListener("slotchange", () => {
      badge.hidden = badgeSlot.assignedElements().length === 0;
    });
    this.addEventListener("click", (event) => {
      if (this.hasAttribute("disabled")) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, { capture: true });
  }
  connectedCallback() {
    this.sync();
    watchShortening(this, this.root.querySelector(".content"), { focusable: () => true });
  }
  disconnectedCallback() {
    unwatchShortening(this);
  }
  attributeChangedCallback() {
    this.sync();
  }
  get disabled() {
    return this.hasAttribute("disabled");
  }
  set disabled(value) {
    this.toggleAttribute("disabled", Boolean(value));
  }
  get pressed() {
    return this.hasAttribute("pressed") && this.getAttribute("pressed") !== "false";
  }
  set pressed(value) {
    this.setAttribute("pressed", value ? "" : "false");
  }
  focus(options) {
    this.control.focus(options);
  }
  click() {
    this.control.click();
  }
  sync() {
    const control = this.control;
    control.disabled = this.hasAttribute("disabled");
    setAttribute(control, "aria-pressed", this.hasAttribute("pressed") ? String(this.pressed) : null);
    const label = this.getAttribute("label") || "";
    const caption = this.getAttribute("caption") || "";
    setAttribute(control, "aria-label", caption ? label ? `${label}: ${caption}` : caption : label || null);
    const long = this.root.querySelector(".caption");
    const short = this.root.querySelector(".caption-short");
    if (long && short) {
      const shortWords = caption ? this.getAttribute("caption-short") || "" : "";
      if (long.textContent !== caption) long.textContent = caption;
      if (short.textContent !== shortWords) short.textContent = shortWords;
      long.hidden = !caption;
      short.hidden = !shortWords;
      long.toggleAttribute("data-has-short", Boolean(shortWords));
    }
    const words = this.getAttribute("text") ?? "";
    if (this.words.textContent !== words) this.words.textContent = words;
    const icon = this.getAttribute("icon") || "";
    let lead = this.root.querySelector(".lead");
    if (icon && !lead) {
      lead = document.createElement("prism-icon");
      lead.className = "lead";
      lead.setAttribute("size", "sm");
      lead.setAttribute("aria-hidden", "true");
      this.words.before(lead);
    }
    if (lead) {
      lead.hidden = !icon;
      if (icon && lead.getAttribute("name") !== icon) lead.setAttribute("name", icon);
    }
    for (const name of FORWARDED) setAttribute(control, name, this.getAttribute(name));
  }
}
export {
  PrismButton
};
