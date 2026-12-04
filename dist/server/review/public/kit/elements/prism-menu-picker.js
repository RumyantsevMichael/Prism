// Generated from src/server/review/public/kit/elements/prism-menu-picker.ts by scripts/native-build/compile.mjs.
import { Base, distribute, emit, make, setAttribute, toggleAttribute, uniqueId } from "./base.js";
class PrismMenuPicker extends Base {
  static tag = "prism-menu-picker";
  static observedAttributes = ["label", "value", "heading", "placeholder", "disabled"];
  static catalog = {
    purpose: "An inline value control: a label beside one quiet button that shows what is chosen, which opens a menu of named groups of radio items, each with a detail line.",
    options: [
      { name: "label", values: ["text"], default: "", description: "The visible label beside the button, which names it." },
      { name: "value", values: ["text"], default: "", description: "The chosen item's value; choosing an enabled item sets it and checks only that item." },
      { name: "heading", values: ["text"], default: "", description: "The menu's title row, which also names it." },
      { name: "placeholder", values: ["text"], default: "", description: "What the button shows while no item is chosen." },
      { name: "disabled", values: ["boolean"], default: "false", description: "The button takes no input and the menu stays closed." },
      { name: 'slot="icon"', values: ["children"], default: "", description: "An icon or avatar the button shows before the display." },
      { name: 'prism-menu-group, prism-menu-item type="radio"', values: ["children"], default: "", description: "The menu's groups and their radio items; an item's data-display is what the button shows when it is chosen, or its text without one, and a disabled item cannot be chosen." }
    ],
    states: ["default", "open", "unavailable", "disabled"],
    keyboard: [
      "A click, Enter, Space, or ArrowDown on the button opens the menu on its first enabled item.",
      "ArrowUp and ArrowDown move between the enabled items of every group; Enter, Space, or a click chooses one, closes the menu, and sends change with detail.value.",
      "Escape or a click outside closes the menu and returns focus to the button.",
      "focus() on the picker, as a view gives after it redraws, moves focus to the button."
    ]
  };
  connectedCallback() {
    if (!this.button) this.build();
    this.sync();
    this.syncSelection();
  }
  attributeChangedCallback(name) {
    if (!this.button) return;
    if (name === "value") this.syncSelection();
    else this.sync();
  }
  build() {
    const id = uniqueId("prism-menu-picker");
    this.labelElement = make(this, "span", "prism-menu-picker-label", { id: `${id}-label` });
    this.button = make(this, "prism-button", "prism-menu-picker-button", { id: `${id}-button`, variant: "chrome", size: "sm", shrink: "" });
    this.iconElement = make(this, "div", "prism-menu-picker-icon", { "aria-hidden": "true" });
    this.displayElement = make(this, "span", "prism-menu-picker-display");
    this.button.append(this.iconElement, this.displayElement, make(this, "prism-icon", "prism-menu-picker-chevron", { name: "chevron-down", size: "xs", "aria-hidden": "true" }));
    this.menu = make(this, "prism-menu", "prism-menu-picker-menu", { for: this.button.id });
    const own = [this.labelElement, this.button, this.menu];
    this.append(...own);
    this.children$ = distribute(this, { icon: this.iconElement, default: this.menu }, own);
    this.menu.addEventListener("prism-select", (event) => {
      event.stopPropagation();
      this.choose(event.detail?.value ?? "");
    });
    this.watch = new MutationObserver(() => this.syncSelection());
    this.watch.observe(this.menu, { childList: true, subtree: true });
  }
  /** The radio items of the menu, in order. */
  get items() {
    return this.menu ? [...this.menu.querySelectorAll('prism-menu-item[type="radio"]')] : [];
  }
  get value() {
    return this.getAttribute("value") ?? "";
  }
  set value(value) {
    setAttribute(this, "value", value ?? "");
  }
  get disabled() {
    return this.hasAttribute("disabled");
  }
  /** The picker's focusable control, its button, so a view that redraws the picker can give focus back to it. */
  get control() {
    return this.button?.control ?? this.button ?? null;
  }
  focus(options) {
    this.control?.focus(options);
  }
  choose(value) {
    const item = this.items.find((candidate) => candidate.getAttribute("value") === value);
    if (!item || item.hasAttribute("disabled") || this.disabled) return;
    this.value = value;
    this.syncSelection();
    emit(this, "change", { value });
  }
  // Checks only the item whose value is the picker's value, and shows that item's display in the button.
  syncSelection() {
    if (!this.menu) return;
    const value = this.value;
    let chosen = null;
    for (const item of this.items) {
      const on = this.hasAttribute("value") && item.getAttribute("value") === value;
      if (item.hasAttribute("checked") !== on) toggleAttribute(item, "checked", on);
      if (on) chosen = item;
    }
    const text = chosen ? chosen.dataset.display || [...chosen.childNodes].filter((node) => node.nodeType === 3 || !node.getAttribute?.("slot")).map((node) => node.textContent).join("").replace(/\s+/g, " ").trim() : "";
    const shown = text || (this.getAttribute("placeholder") ?? "");
    if (this.displayElement.textContent !== shown) this.displayElement.textContent = shown;
  }
  sync() {
    const label = this.getAttribute("label") ?? "";
    this.labelElement.textContent = label;
    this.labelElement.hidden = !label;
    setAttribute(this, "role", "group");
    setAttribute(this, "aria-label", label || null);
    setAttribute(this.menu, "heading", this.getAttribute("heading") || null);
    toggleAttribute(this.button, "disabled", this.disabled);
    if (this.disabled) this.menu.close?.();
    this.iconElement.hidden = !this.iconElement.childElementCount;
    this.syncSelection();
  }
}
export {
  PrismMenuPicker
};
