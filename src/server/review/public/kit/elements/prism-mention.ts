// prism-mention: a mention of a work item or an agent session as one chip in light DOM: the kind's glyph, its name, and, where known, the glyph of its delivery and its reason.
import { Base, make } from "./base.js";

const KINDS = ["item", "session"];
// What each delivery state says, for a session and for a work item, and the glyph that draws it.
const STATES: Record<string, { words: string; icon: string }> = {
  delivered: { words: "reached", icon: "delivered" },
  pending: { words: "waits for the session", icon: "pending" },
  "not-reached": { words: "did not reach", icon: "undelivered" },
  reached: { words: "reached its running session", icon: "delivered" },
  kept: { words: "kept for agents that start on it", icon: "kept" }
};

export class PrismMention extends Base {
  declare kindIcon: any;
  declare nameElement: any;
  declare reasonElement: any;
  declare stateIcon: any;
  declare stateText: any;
  static tag = "prism-mention";
  static observedAttributes = ["kind", "state", "reason"];
  static catalog = {
    purpose: "A mention of a work item or an agent session in a note's text or its Sent to list: one chip of the kind's glyph, the target's name, and the glyph of its delivery, whose accessible name says how far it got.",
    options: [
      { name: "kind", values: KINDS, default: "item", description: "A work item takes the item glyph and the accent text; a session takes the agent glyph." },
      { name: "state", values: Object.keys(STATES), default: "", description: "Where the mention got: delivered, pending, or not-reached for a session, and reached or kept for a work item; without it the chip draws no delivery glyph." },
      { name: "reason", values: ["text"], default: "", description: "Why a delivery waits or did not reach, shown on a second line inside the chip, as the Sent to list shows it." },
      { name: "children", values: ["text"], default: "", description: "The target's name: a work item's title, or an agent session's name and work item." }
    ],
    states: ["item", "session", "delivered", "pending", "not-reached", "reached", "kept", "reason"],
    keyboard: ["A mention takes no keys of its own."]
  };

  connectedCallback() {
    if (!this.nameElement) this.build();
    this.sync();
  }

  attributeChangedCallback() {
    if (this.nameElement) this.sync();
  }

  build() {
    this.kindIcon = make(this, "prism-icon", "prism-mention-kind-glyph", { size: "xs" });
    this.nameElement = make(this, "span", "prism-mention-name");
    this.nameElement.append(...this.childNodes);
    this.stateIcon = make(this, "prism-icon", "prism-mention-state", { size: "xs" });
    this.stateText = make(this, "span", "sr-only");
    this.reasonElement = make(this, "span", "prism-mention-reason");
    this.append(this.kindIcon, this.nameElement, this.stateIcon, this.stateText, this.reasonElement);
  }

  sync() {
    const kind = this.getAttribute("kind") === "session" ? "session" : "item";
    this.kindIcon.setAttribute("name", kind === "session" ? "agent" : "roadmap");
    const state = STATES[this.getAttribute("state") ?? ""];
    const reason = (this.getAttribute("reason") ?? "").trim();
    this.stateIcon.hidden = !state;
    if (state) this.stateIcon.setAttribute("name", state.icon);
    this.stateText.textContent = state ? `, ${state.words}${reason ? `: ${reason}` : ""}` : "";
    this.reasonElement.textContent = reason;
    this.reasonElement.hidden = !reason;
    this.reasonElement.setAttribute("aria-hidden", "true");
  }
}
