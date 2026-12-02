// prism-inbox-item: one row of a prism-inbox in light DOM: a kind tile or a leading avatar, a title and a description on one line each, and a time at the end.
import { Base, make, setAttribute, toggleAttribute, uniqueId } from "./base.js";
import { ICON_NAMES } from "./prism-icon.js";
import { TONES } from "./prism-chip.js";
import { unwatchShortening, watchShortening } from "../shorten.js";

const SLOTS = ["start", "description", "end"];

export class PrismInboxItem extends Base {
  declare regions: any;
  declare tileIcon: any;
  declare titleElement: any;
  static tag = "prism-inbox-item";
  static tooltipBoundary = true;
  static observedAttributes = ["selected", "unread", "icon", "tone", "tile-tip"];
  static catalog = {
    purpose: "One item of a prism-inbox: a kind tile or a leading avatar, its title and description on one line each, and a time; unread items mark their time with a dot.",
    options: [
      { name: "value", values: ["text"], default: "", description: "The value the inbox sends in prism-select." },
      { name: "selected", values: ["boolean"], default: "false", description: "Whether it is the picked item; exposed as aria-selected." },
      { name: "unread", values: ["boolean"], default: "false", description: "Marks an item the person has not answered yet with a dot before its time." },
      { name: "fresh", values: ["boolean"], default: "false", description: "Marks an item that just changed state, such as a question answered a moment ago: it glows in the success tone once and settles, and stands still under reduced motion." },
      { name: "icon", values: ICON_NAMES, default: "", description: "Draws a kind tile with this glyph at the start." },
      { name: "tone", values: TONES, default: "neutral", description: "The kind tile's color." },
      { name: "tile-tip", values: ["text"], default: "", description: "The tooltip of the kind tile under the pointer, such as the kind of question it stands for." },
      { name: "slot=\"start\"", values: ["children"], default: "", description: "Leading content in place of the kind tile, such as a claim's avatar." },
      { name: "slot=\"description\"", values: ["children"], default: "", description: "The second line, such as the kind and where the item belongs." },
      { name: "slot=\"end\"", values: ["children"], default: "", description: "Quiet text at the end of the first line, such as how long ago the item arrived." }
    ],
    states: ["default", "selected", "unread", "avatar", "tile-tip", "fresh"],
    keyboard: ["The inbox moves the selection; Enter or a click picks the item."]
  };

  connectedCallback() {
    if (!this.titleElement) this.build();
    if (!this.id) this.id = uniqueId("prism-inbox-item");
    setAttribute(this, "role", "option");
    this.attributeChangedCallback();
    watchShortening((this as any), this.titleElement, { focusable: () => true });
  }

  disconnectedCallback() {
    unwatchShortening(this);
  }

  attributeChangedCallback() {
    if (!this.titleElement) return;
    setAttribute(this, "aria-selected", String(this.hasAttribute("selected")));
    const icon = this.getAttribute("icon");
    (this as any).tile.hidden = !icon || this.regions.start.childNodes.length > 0;
    if (icon) this.tileIcon.setAttribute("name", icon);
    setAttribute((this as any).tile, "data-tone", this.getAttribute("tone") || null);
    // A tile with a tip is an image that the page's tooltip names on hover; the row's description already says the same to a screen reader.
    const tip = this.getAttribute("tile-tip") || null;
    setAttribute((this as any).tile, "role", tip ? "img" : null);
    setAttribute((this as any).tile, "tip", tip);
  }

  build() {
    (this as any).tile = make(this, "span", "prism-inbox-tile", { "aria-hidden": "true" });
    this.tileIcon = make(this, "prism-icon", "", { size: "sm" });
    (this as any).tile.append(this.tileIcon);
    const start = make(this, "span", "prism-inbox-start");
    const text = make(this, "span", "prism-inbox-text");
    this.titleElement = make(this, "span", "prism-inbox-title");
    const description = make(this, "span", "prism-inbox-description");
    const end = make(this, "span", "prism-inbox-end");
    this.regions = { start, description, end };
    const place = () => {
      for (const node of [...this.childNodes]) {
        if ([(this as any).tile, start, text, end].includes(node)) continue;
        const slot = node.nodeType === 1 ? (node as any).getAttribute("slot") : null;
        (SLOTS.includes(slot) ? this.regions[slot] : this.titleElement).append(node);
      }
      start.hidden = start.childNodes.length === 0;
      description.hidden = description.childNodes.length === 0;
      end.hidden = end.childNodes.length === 0;
      this.attributeChangedCallback();
    };
    text.append(this.titleElement, description);
    this.append((this as any).tile, start, text, end);
    place();
    (this as any).children$ = new MutationObserver(place);
    (this as any).children$.observe(this, { childList: true });
  }

  get value() {
    return this.getAttribute("value") ?? this.titleElement?.textContent.trim() ?? "";
  }

  get selected() {
    return this.hasAttribute("selected");
  }

  set selected(on) {
    toggleAttribute(this, "selected", Boolean(on));
  }

  get tooltipText() {
    return this.titleElement?.textContent.replace(/\s+/g, " ").trim() ?? "";
  }
}
