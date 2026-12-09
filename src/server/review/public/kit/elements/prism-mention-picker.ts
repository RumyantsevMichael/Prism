// prism-mention-picker: the picker that typing @ in a text box opens in place, in light DOM under that text box and never as another floating layer:
// first the kinds of target, then the chosen kind's targets whose names match what follows the @.
import { Base, emit, setAttribute, toggleAttribute } from "./base.js";

// An @ at the start of the text or after whitespace, and what follows it up to the caret.
const TOKEN = /(?:^|\s)@([^\s@]*)$/;

export class PrismMentionPicker extends Base {
  declare at: any;
  declare dismissed: any;
  declare active: number;
  declare chosen: any;
  declare query: string;
  declare target: any;
  declare onInput: any;
  declare onKey: any;
  static tag = "prism-mention-picker";
  static observedAttributes = ["for"];
  static catalog = {
    purpose: "The mention picker that typing @ in a note's text box opens inside its composer, under the text box: first the kinds with their counts and what a mention does, then the chosen kind's targets that match what follows the @.",
    options: [
      { name: "for", values: ["id"], default: "", description: "The id of the text box it serves, a prism-field or a native text control." },
      { name: "children", values: ["prism-mention-kind"], default: "", description: "One prism-mention-kind per kind of target, each holding its targets." }
    ],
    states: ["closed", "kinds", "names", "no-match"],
    keyboard: [
      "Typing @ in its text box opens it at the kinds; typing on narrows the chosen kind's names.",
      "Up and Down move, Enter chooses a kind and then a name, and Escape closes it; the focus stays in the text box."
    ]
  };

  constructor() {
    super();
    this.active = 0;
    this.query = "";
    this.onInput = () => this.update();
    this.onKey = (event: any) => this.key(event);
    this.addEventListener("pointerdown", (event) => {
      // Choosing with the pointer keeps the focus in the text box.
      if ((event.target as any).closest?.(".prism-mention-kind-head, prism-list-item")) event.preventDefault();
    });
    this.addEventListener("click", (event) => {
      const head = (event.target as any).closest?.(".prism-mention-kind-head");
      const item = (event.target as any).closest?.("prism-list-item");
      if (head) this.choose(this.kinds.findIndex((kind: any) => kind.head === head));
      else if (item && !item.hidden) this.choose(this.visibleTargets().indexOf(item));
    });
  }

  connectedCallback() {
    setAttribute(this, "role", "listbox");
    setAttribute(this, "aria-label", "Mention");
    this.bind();
    if (!this.target && this.hasAttribute("for")) requestAnimationFrame(() => this.bind());
    this.render();
  }

  disconnectedCallback() {
    this.unbind();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.bind();
  }

  bind() {
    const id = this.getAttribute("for");
    const target = id ? (this.getRootNode() as any).getElementById?.(id) ?? this.ownerDocument.getElementById(id) : null;
    if (target === this.target) return;
    this.unbind();
    if (!target) return;
    this.target = target;
    target.addEventListener("input", this.onInput);
    target.addEventListener("keydown", this.onKey);
    target.addEventListener("click", this.onInput);
  }

  unbind() {
    if (!this.target) return;
    this.target.removeEventListener("input", this.onInput);
    this.target.removeEventListener("keydown", this.onKey);
    this.target.removeEventListener("click", this.onInput);
    this.target = null;
  }

  get control() {
    return this.target?.control ?? this.target;
  }

  get kinds(): any[] {
    return [...this.children].filter((child) => child.tagName === "PRISM-MENTION-KIND");
  }

  get isOpen() {
    return this.hasAttribute("open");
  }

  visibleTargets() {
    return this.chosen ? this.chosen.targets.filter((item: any) => !item.hidden) : [];
  }

  options() {
    return this.chosen ? this.visibleTargets() : this.kinds.map((kind) => kind.head).filter(Boolean);
  }

  // Reads the text before the caret: an @ token opens or narrows the picker, anything else closes it.
  update() {
    const control = this.control;
    if (!control || typeof control.value !== "string") return;
    const caret = control.selectionStart ?? control.value.length;
    const match = TOKEN.exec(control.value.slice(0, caret));
    if (!match) {
      this.dismissed = null;
      return this.close();
    }
    const at = caret - match[1].length - 1;
    if (this.dismissed === at) return;
    if (!this.isOpen || at !== this.at) {
      this.at = at;
      this.chosen = null;
      this.active = 0;
    }
    if (this.chosen && this.query !== match[1]) this.active = 0;
    this.query = match[1];
    toggleAttribute(this, "open", true);
    this.render();
  }

  key(event: any) {
    if (!this.isOpen) return;
    const count = this.options().length;
    if (event.key === "ArrowDown") this.active = Math.min(this.active + 1, Math.max(count - 1, 0));
    else if (event.key === "ArrowUp") this.active = Math.max(this.active - 1, 0);
    else if (event.key === "Enter") this.choose(this.active);
    else if (event.key === "Escape") this.dismiss();
    else return;
    event.preventDefault();
    event.stopPropagation();
    this.render();
  }

  choose(index: number) {
    if (index < 0) return;
    if (!this.chosen) {
      const kind = this.kinds[index];
      if (!kind) return;
      this.chosen = kind;
      this.active = 0;
      this.render();
      return;
    }
    const item = this.visibleTargets()[index];
    if (!item) return;
    const detail = { kind: this.chosen.value, id: item.value, query: this.query };
    this.dismiss();
    emit(this, "change", detail);
  }

  // Closes it until another @ starts, keeping the focus in the text box.
  dismiss() {
    this.dismissed = this.at;
    this.close();
  }

  close() {
    toggleAttribute(this, "open", false);
    this.chosen = null;
    this.active = 0;
    this.render();
  }

  render() {
    const open = this.isOpen;
    const query = this.query.toLowerCase();
    for (const kind of this.kinds) {
      if (!kind.head) continue;
      const chosen = kind === this.chosen;
      kind.hidden = Boolean(this.chosen) && !chosen;
      setAttribute(kind, "role", chosen ? "group" : "none");
      setAttribute(kind, "aria-label", chosen ? kind.label : null);
      kind.head.hidden = Boolean(this.chosen);
      setAttribute(kind.head, "role", this.chosen ? null : "option");
      kind.titleElement.hidden = !chosen;
      kind.titleElement.textContent = this.query ? `${kind.label} matching “${this.query}”` : kind.label;
      for (const item of kind.targets) item.hidden = !chosen || !(item.textContent ?? "").toLowerCase().includes(query);
    }
    const options = open ? this.options() : [];
    this.active = Math.min(this.active, Math.max(options.length - 1, 0));
    for (const kind of this.kinds) {
      if (kind.head) setAttribute(kind.head, "aria-selected", String(!this.chosen && options[this.active] === kind.head));
      for (const item of kind.targets) toggleAttribute(item, "active", options[this.active] === item);
    }
    let empty = this.querySelector(":scope > .prism-mention-picker-empty");
    if (open && this.chosen && options.length === 0) {
      if (!empty) {
        empty = this.ownerDocument.createElement("p");
        empty.className = "prism-mention-picker-empty";
        this.append(empty);
      }
      empty.textContent = `No ${this.chosen.label.toLowerCase()} matches “${this.query}”.`;
    } else empty?.remove();
    const control = this.control;
    if (control?.tagName) {
      setAttribute(control, "aria-controls", this.id || null);
      setAttribute(control, "aria-activedescendant", open && options[this.active]?.id ? options[this.active].id : null);
    }
  }
}
