// prism-menu-item: one item of a prism-menu, an action, a radio choice, or a checkbox, which may end with trailing action buttons of its own.
import { Base, setAttribute, shadow } from "./base.js";
import { unwatchShortening, watchShortening } from "../shorten.js";

const ROLES = { action: "menuitem", radio: "menuitemradio", checkbox: "menuitemcheckbox" };

export class PrismMenuItem extends Base {
  declare root: any;
  static tag = "prism-menu-item";
  static styles = ["prism-menu-item.css"];
  static observedAttributes = ["type", "checked", "disabled", "variant", "preview"];
  static catalog = {
    purpose: "One item of a prism-menu: an action, a radio choice among the items of its group, or a checkbox.",
    options: [
      { name: "value", values: ["text"], default: "", description: "The value the menu sends in prism-select when this item is chosen." },
      { name: "type", values: ["action", "radio", "checkbox"], default: "action", description: "The item's role: menuitem, menuitemradio, or menuitemcheckbox." },
      { name: "checked", values: ["boolean"], default: "false", description: "Whether a radio or checkbox item is checked, exposed as aria-checked." },
      { name: "disabled", values: ["boolean"], default: "false", description: "The item cannot be chosen and arrow keys skip it." },
      { name: "slot=\"hint\"", values: ["children"], default: "", description: "Quieter text at the end of the item, such as a shortcut." },
      { name: "span.prism-advised", values: ["kit class"], default: "", description: "A round accent dot in slot=\"hint\" that marks a suggested change in the item, with the role=\"img\", aria-label, and tip its author gives it." },
      { name: "slot=\"action\"", values: ["prism-button"], default: "", description: "A trailing action of the item, a prism-button with a value and a label, such as a settings gear, or several side by side in their order: each shows at the item's end at all times, the item's text shortens before them, and choosing one sends prism-action with { value, action }, the item's value and that button's, instead of prism-select." },
      { name: "slot=\"detail\"", values: ["children"], default: "", description: "A second, quieter line under the item's text, such as a folder path; it ends with an ellipsis when it does not fit." },
      { name: "variant", values: ["row", "tile", "segment"], default: "row", description: "row is a line of the menu; tile draws a choice as a preview over its name, and segment as one option of a segmented switch, both inside a prism-menu-group of that layout." },
      { name: "preview", values: ["system", "light", "dark"], default: "", description: "A tile's preview: a small window drawn in that theme's own tokens, or light and dark side by side for system." }
    ],
    states: ["action", "actions", "radio", "checked", "checkbox", "disabled", "hint", "advised", "detail", "tile", "segment"],
    keyboard: ["Inside an open menu, arrow keys move between items and Enter or Space chooses one.", "In a group of tiles or segments, ArrowLeft and ArrowRight also move between its items.", "ArrowRight on an item with trailing actions moves focus to the first action and then to each next one, ArrowLeft moves back to the action before or to the item, and Enter or Space on an action chooses that action."]
  };

  constructor() {
    super();
    this.root = shadow(this, PrismMenuItem.styles, `<span class="item" part="item"><slot name="preview"></slot><span class="check" aria-hidden="true"><prism-icon name="check" size="sm"></prism-icon></span><span class="body"><span class="text"><slot></slot></span><span class="detail"><slot name="detail"></slot></span></span><span class="hint"><slot name="hint"></slot></span><span class="action"><slot name="action"></slot></span></span>`);
  }

  connectedCallback() {
    this.root.querySelector('slot[name="detail"]').addEventListener("slotchange", () => this.sync());
    this.root.querySelector('slot[name="action"]').addEventListener("slotchange", () => this.sync());
    this.sync();
    if (!this.hasAttribute("tabindex")) this.setAttribute("tabindex", "-1");
    watchShortening((this as any), this.root.querySelector(".text"), { focusable: () => true });
  }

  disconnectedCallback() {
    unwatchShortening(this);
  }

  attributeChangedCallback() {
    if (this.isConnected) this.sync();
  }

  get type() {
    const type = this.getAttribute("type");
    return (ROLES as any)[(type as any)] ? type : "action";
  }

  get value() {
    return this.getAttribute("value") ?? "";
  }

  get checked() {
    return this.hasAttribute("checked");
  }

  set checked(value) {
    this.toggleAttribute("checked", Boolean(value));
  }

  get disabled() {
    return this.hasAttribute("disabled");
  }

  /** The item's first trailing action button, in slot="action", or null. */
  get action(): any {
    return this.querySelector(":scope > [slot=action]");
  }

  /** The item's trailing action buttons, in slot="action", in their order. */
  get actions(): any[] {
    return [...this.querySelectorAll(":scope > [slot=action]")];
  }

  // A tile's preview is light-DOM content, so the theme it names applies to it through the page's tokens.
  syncPreview() {
    const theme = this.getAttribute("variant") === "tile" ? this.getAttribute("preview") : null;
    const current = this.querySelector(":scope > [slot=preview]");
    if ((current as any)?.dataset.preview === (theme ?? "")) return;
    current?.remove();
    if (!["system", "light", "dark"].includes((theme as any))) return;
    const document = this.ownerDocument;
    const span = (className: any) => {
      const node = document.createElement("span");
      node.className = className;
      return node;
    };
    const window = (name: string) => {
      const preview = span("prism-theme-preview");
      preview.dataset.theme = name;
      const side = span("prism-theme-preview-side");
      side.append(span("prism-theme-preview-line is-on"), span("prism-theme-preview-line"), span("prism-theme-preview-line"));
      preview.append(side, span("prism-theme-preview-page"));
      return preview;
    };
    const holder = theme === "system" ? span("prism-theme-preview-split") : window((theme as any));
    if (theme === "system") holder.append(window("light"), window("dark"));
    holder.slot = "preview";
    (holder.dataset.preview as any) = theme;
    holder.setAttribute("aria-hidden", "true");
    this.prepend(holder);
  }

  sync() {
    this.syncPreview();
    this.toggleAttribute("detailed", Boolean(this.querySelector(":scope > [slot=detail]")));
    this.toggleAttribute("actioned", Boolean(this.action));
    const type = this.type;
    setAttribute(this, "role", (ROLES as any)[(type as any)]);
    setAttribute(this, "aria-checked", type === "action" ? null : String(this.checked));
    setAttribute(this, "aria-disabled", this.disabled ? "true" : null);
  }
}
