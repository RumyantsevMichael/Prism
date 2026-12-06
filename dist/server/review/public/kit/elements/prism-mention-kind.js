// Generated from src/server/review/public/kit/elements/prism-mention-kind.ts by scripts/native-build/compile.mjs.
import { Base, make, uniqueId } from "./base.js";
class PrismMentionKind extends Base {
  static tag = "prism-mention-kind";
  static observedAttributes = ["label", "hint"];
  static catalog = {
    purpose: "One kind of mention target in a prism-mention-picker, such as Work item or Agent session: an option with its count and what a mention of it does, holding its targets as prism-list-item children.",
    options: [
      { name: "value", values: ["text"], default: "", description: "The kind the picker sends in change, item or session." },
      { name: "label", values: ["text"], default: "", description: "The kind's name, such as Agent session." },
      { name: "hint", values: ["text"], default: "", description: "What a mention of this kind does, such as Continues that session's work." },
      { name: "children", values: ["prism-list-item"], default: "", description: "The targets of this kind, each with its id as value and its name as text." }
    ],
    states: ["kind", "names"],
    keyboard: ["The picker's text box takes the keys: Up and Down move, Enter chooses."]
  };
  connectedCallback() {
    if (!this.head) this.build();
    this.sync();
  }
  attributeChangedCallback() {
    if (this.head) this.sync();
  }
  build() {
    this.head = make(this, "div", "prism-mention-kind-head", { id: uniqueId("prism-mention-kind") });
    this.labelElement = make(this, "span", "prism-mention-kind-label");
    this.countElement = make(this, "span", "prism-mention-kind-count");
    this.hintElement = make(this, "span", "prism-mention-kind-hint");
    this.head.append(this.labelElement, this.countElement, this.hintElement);
    this.titleElement = make(this, "p", "prism-mention-kind-title", { hidden: "" });
    this.prepend(this.head, this.titleElement);
    this.children$ = new MutationObserver(() => this.sync());
    this.children$.observe(this, { childList: true });
  }
  get value() {
    return this.getAttribute("value") ?? "";
  }
  get label() {
    return this.getAttribute("label") ?? "";
  }
  /** The prism-list-item targets of this kind. */
  get targets() {
    return [...this.children].filter((child) => child.tagName === "PRISM-LIST-ITEM");
  }
  sync() {
    this.labelElement.textContent = this.label;
    const count = this.targets.length;
    this.countElement.textContent = String(count);
    this.hintElement.textContent = this.getAttribute("hint") ?? "";
    this.hintElement.hidden = !this.hintElement.textContent;
  }
}
export {
  PrismMentionKind
};
