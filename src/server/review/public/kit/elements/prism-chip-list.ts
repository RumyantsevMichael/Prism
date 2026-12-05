// prism-chip-list: a list of values edited in place, in light DOM. Its label names one text field that sits after the values,
// each value shows as a prism-chip with a button that removes it, Enter adds the field's text, and Backspace in the empty field removes the last value.
import { Base, emit, make, setAttribute, uniqueId } from "./base.js";

export class PrismChipList extends Base {
  declare box: any;
  declare errorElement: any;
  declare hintElement: any;
  declare input: any;
  declare labelElement: any;
  declare list: string[];
  static tag = "prism-chip-list";
  static observedAttributes = ["label", "placeholder", "hint", "disabled", "invalid", "error"];
  static catalog = {
    purpose: "A list of short values edited in place, such as issue labels or commit scopes: each value is a chip with a button that removes it, and a field after them adds the next one.",
    options: [
      { name: "label", values: ["text"], default: "", description: "The visible label, which names the field that adds a value." },
      { name: "placeholder", values: ["text"], default: "", description: "Text shown in the field while it is empty." },
      { name: "hint", values: ["text"], default: "", description: "Help text below the list, linked as the field's description." },
      { name: "values", values: ["property"], default: "[]", description: "The list, in order; setting it shows the new list and sends no change." },
      { name: "disabled", values: ["boolean"], default: "false", description: "The field and every remove button take no input." },
      { name: "invalid", values: ["boolean"], default: "false", description: "Marks the list as wrong, exposed as aria-invalid on its field, as prism-field marks a field." },
      { name: "error", values: ["text"], default: "", description: "The message an invalid list shows below it, linked as the field's description." }
    ],
    states: ["default", "empty", "disabled", "invalid"],
    keyboard: [
      "Enter in the field adds its trimmed text as a value unless it is empty or already listed, and sends change with detail.values.",
      "Backspace in the empty field removes the last value; a value's remove button, named Remove and the value, removes that value; each sends change with detail.values."
    ]
  };

  constructor() {
    super();
    this.list = [];
  }

  connectedCallback() {
    if (!this.input) this.build();
    this.sync();
    this.render();
  }

  attributeChangedCallback() {
    if (!this.input) return;
    this.sync();
    if (this.isConnected) this.render();
  }

  get values() {
    return [...this.list];
  }

  set values(values: any) {
    this.list = Array.isArray(values) ? values.map((value) => String(value)) : [];
    if (this.input) this.render();
  }

  get disabled() {
    return this.hasAttribute("disabled");
  }

  set disabled(value: any) {
    this.toggleAttribute("disabled", Boolean(value));
  }

  get invalid() {
    return this.hasAttribute("invalid");
  }

  set invalid(value: any) {
    this.toggleAttribute("invalid", Boolean(value));
  }

  get error() {
    return this.getAttribute("error") ?? "";
  }

  set error(value: any) {
    setAttribute(this, "error", value || null);
  }

  /** The field that adds a value, which a form focuses and a test types into. */
  get control() {
    return this.input;
  }

  build() {
    const id = uniqueId("prism-chip-list");
    this.labelElement = make(this, "label", "prism-chip-list-label", { for: `${id}-field` });
    this.box = make(this, "div", "prism-chip-list-box");
    this.input = make(this, "input", "prism-chip-list-field", { id: `${id}-field`, type: "text", autocomplete: "off", spellcheck: "false" });
    this.hintElement = make(this, "p", "prism-chip-list-hint", { id: `${id}-hint` });
    this.errorElement = make(this, "p", "prism-chip-list-error", { id: `${id}-error` });
    this.box.append(this.input);
    this.append(this.labelElement, this.box, this.hintElement, this.errorElement);
    // The field's own input and change are not the list's change, which carries the list.
    this.input.addEventListener("input", (event: any) => event.stopPropagation());
    this.input.addEventListener("change", (event: any) => event.stopPropagation());
    this.input.addEventListener("keydown", (event: any) => this.onKey(event));
    // A click on the box, outside a chip, puts the caret in the field.
    this.box.addEventListener("click", (event: any) => {
      if (event.target === this.box) this.input.focus();
    });
  }

  onKey(event: any) {
    if (this.disabled || event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      const text = this.input.value.trim();
      this.input.value = "";
      if (!text || this.list.includes(text)) return;
      this.change([...this.list, text]);
    } else if (event.key === "Backspace" && this.input.value === "" && this.list.length) {
      event.preventDefault();
      this.change(this.list.slice(0, -1));
    }
  }

  change(values: string[]) {
    this.list = values;
    this.render();
    emit(this, "change", { values: this.values });
  }

  removeValue(value: string) {
    if (this.disabled) return;
    this.change(this.list.filter((item) => item !== value));
    this.input.focus();
  }

  // One chip per value, before the field, each with its remove button; chips whose value stays keep their element.
  render() {
    const kept = new Map<string, any>();
    for (const chip of this.box.querySelectorAll(":scope > prism-chip")) kept.set(chip.dataset.value, chip);
    const chips = this.list.map((value) => {
      const chip = kept.get(value) ?? this.chip(value);
      kept.delete(value);
      chip.querySelector("prism-button")?.toggleAttribute("disabled", this.disabled);
      return chip;
    });
    for (const chip of kept.values()) chip.remove();
    this.box.prepend(...chips);
  }

  chip(value: string) {
    const chip = make(this, "prism-chip", "prism-chip-list-chip");
    chip.dataset.value = value;
    chip.append(value);
    const remove = make(this, "prism-button", "prism-chip-list-remove", { slot: "meta", variant: "ghost", size: "sm", shape: "square", label: `Remove ${value}` });
    remove.append(make(this, "prism-icon", null, { name: "close", size: "xs" }));
    remove.addEventListener("click", () => this.removeValue(value));
    chip.append(remove);
    return chip;
  }

  sync() {
    const label = this.getAttribute("label") ?? "";
    this.labelElement.textContent = label;
    this.labelElement.hidden = !label;
    const hint = this.getAttribute("hint") ?? "";
    this.hintElement.textContent = hint;
    this.hintElement.hidden = !hint;
    const invalid = this.invalid;
    const error = this.error;
    this.errorElement.textContent = error;
    this.errorElement.hidden = !(invalid && error);
    setAttribute(this.input, "placeholder", this.getAttribute("placeholder"));
    this.input.disabled = this.disabled;
    setAttribute(this.input, "aria-invalid", invalid ? "true" : null);
    const described = [hint ? this.hintElement.id : null, invalid && error ? this.errorElement.id : null].filter(Boolean);
    setAttribute(this.input, "aria-describedby", described.length ? described.join(" ") : null);
    for (const button of this.box.querySelectorAll(":scope > prism-chip > prism-button")) button.toggleAttribute("disabled", this.disabled);
  }
}
