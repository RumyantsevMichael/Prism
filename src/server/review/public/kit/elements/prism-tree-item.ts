// prism-tree-item: one item of a prism-tree in light DOM: a row with a twisty, children with slot="start", its label, children with slot="end", and its meta text, then its child items in a group.
// With an href the row is a link, so a middle-click, a Ctrl or Cmd click, or the context menu opens or copies the item's address.
import { Base, emit, make, setAttribute, toggleAttribute, uniqueId } from "./base.js";
import { remeasure, unwatchShortening, watchShortening } from "../shorten.js";

export class PrismTreeItem extends Base {
  declare end: any;
  declare group: any;
  declare groupWatch: any;
  declare labelElement: any;
  declare metaElement: any;
  declare row: any;
  declare start: any;
  declare twisty: any;
  static tag = "prism-tree-item";
  static tooltipBoundary = true;
  static observedAttributes = ["label", "expanded", "selected", "href", "meta"];
  static catalog = {
    purpose: "One item of a prism-tree: a row with its label and trailing content, and its child items, which expand and collapse.",
    options: [
      { name: "label", values: ["text"], default: "", description: "The item's text; it ends with an ellipsis when it does not fit, and the tooltip shows it whole." },
      { name: "value", values: ["text"], default: "", description: "The value the tree sends in prism-select when the item is chosen." },
      { name: "expanded", values: ["boolean"], default: "false", description: "Whether its child items show; exposed as aria-expanded when it has child items." },
      { name: "selected", values: ["boolean"], default: "false", description: "Whether it is the current item; exposed as aria-selected." },
      { name: "href", values: ["URL"], default: "", description: "The item's address: the row becomes a link that a middle-click or a Ctrl or Cmd click opens in a new browser tab and the context menu can copy." },
      { name: "tip", values: ["text"], default: "", description: "The tooltip's text on hover and keyboard focus, such as the full label with the item's status." },
      { name: "slot=\"start\"", values: ["children"], default: "", description: "A glyph before the label, such as an icon, a state, or a phase; a leaf with one gives up the twisty's room." },
      { name: "slot=\"end\"", values: ["children"], default: "", description: "Content after the label, such as a count or a claim." },
      { name: "meta", values: ["text"], default: "", description: "Short text at the row's end, after the end content, such as a count of changed files or No changes yet; the item names it as its description, not in its name, so the item is found by its label alone." },
      { name: "span.prism-tree-flag", values: ["kit class"], default: "", description: "A word in slot=\"end\" that flags the row, such as Blocked in the danger tone; with is-muted it names a settled fact, such as Superseded, and with is-warning a difference to look at, such as a file another branch changes." },
      { name: "span.prism-advised", values: ["kit class"], default: "", description: "A round accent dot in slot=\"end\" that marks a suggested change in the item, with the role=\"img\", aria-label, and tip its author gives it, such as an advised Settings section." }
    ],
    states: ["leaf", "collapsed", "expanded", "selected", "glyphs", "link", "flag", "meta", "advised"],
    keyboard: ["The tree moves focus between items; Enter or a click selects an item.", "A click on the twisty expands or collapses the item.", "A Ctrl, Cmd, or Shift click or a middle-click on an item with an href opens its address in the browser instead of selecting it."]
  };

  constructor() {
    super();
    this.addEventListener("click", (event) => {
      if (this.itemOf(event) !== this) return;
      const tree = this.tree;
      // A Shift click on a link is the browser's: it opens the address in a new window; a middle-click never reaches here.
      if (this.hasAttribute("href") && event.shiftKey) return;
      event.preventDefault();
      if (event.composedPath().includes(this.twisty)) {
        if (this.hasChildItems) this.expanded = !this.expanded;
        (tree as any)?.rove(this);
        return;
      }
      (tree as any)?.choose(this);
    });
  }

  connectedCallback() {
    if (!this.row) this.build();
    this.sync();
    watchShortening((this as any), this.labelElement, { focusable: () => true });
    (this.tree as any)?.schedule();
  }

  disconnectedCallback() {
    unwatchShortening(this);
  }

  attributeChangedCallback(name: string, previous: any, next: any) {
    if (!this.row) return;
    this.sync();
    if (name === "expanded" && (previous === null) !== (next === null)) {
      emit(this, "prism-toggle", { value: this.value, expanded: this.expanded });
      (this.tree as any)?.schedule();
    }
  }

  build() {
    const id = uniqueId("prism-tree-item");
    // The row is an anchor so an item with an href is a real link; the item, not the anchor, is the focus stop.
    this.row = make(this, "a", "prism-tree-row", { role: "none", tabindex: "-1", draggable: "false" });
    this.twisty = make(this, "span", "prism-tree-twisty", { "aria-hidden": "true" });
    this.twisty.append(make(this, "prism-icon", "", { name: "chevron-right", size: "xs" }));
    this.start = make(this, "span", "prism-tree-start", { id: `${id}-start` });
    this.labelElement = make(this, "span", "prism-tree-label", { id: `${id}-label` });
    this.end = make(this, "span", "prism-tree-end", { id: `${id}-end` });
    this.metaElement = make(this, "span", "prism-tree-meta", { id: `${id}-meta` });
    this.row.append(this.twisty, this.start, this.labelElement, this.end, this.metaElement);
    // The item, not its row, is the focus stop: focus that a script gives the row moves to the item as keyboard focus, so its tooltip names it,
    // while a pointer press on the row keeps the focus the press gave it.
    let pressing = false;
    this.row.addEventListener("pointerdown", () => { pressing = true; });
    for (const type of ["pointerup", "pointercancel"]) this.row.addEventListener(type, () => setTimeout(() => { pressing = false; }));
    this.row.addEventListener("focus", () => {
      if (!pressing && this.hasAttribute("tabindex")) this.focus({ focusVisible: true } as any);
    });
    this.group = make(this, "div", "prism-tree-group", { role: "group" });
    this.prepend(this.row);
    this.append(this.group);
    // Child items go to the group, slot="end" children to the end of the row; text and anything else stays out of the row.
    // The end's parts are read as separate words in the item's name, such as "Superseded 9 Nov", so a space stands between them; the row's flex layout draws none.
    const toEnd = (node: any) => {
      if (this.end.lastElementChild) this.end.append(this.ownerDocument.createTextNode(" "));
      this.end.append(node);
    };
    const place = () => {
      for (const node of [...this.childNodes]) {
        if (node === this.row || node === this.group) continue;
        if (node.nodeType === 1 && (node as any).tagName === "PRISM-TREE-ITEM") this.group.append(node);
        else if (node.nodeType === 1 && (node as any).getAttribute("slot") === "start") this.start.append(node);
        else if (node.nodeType === 1 && (node as any).getAttribute("slot") === "end") toEnd(node);
        else if (node.nodeType === 3 && !node!.textContent!.trim()) node.remove();
        else toEnd(node);
      }
      this.sync();
      (this.tree as any)?.schedule();
    };
    place();
    (this as any).children$ = new MutationObserver(place);
    (this as any).children$.observe(this, { childList: true });
    this.groupWatch = new MutationObserver(() => {
      this.sync();
      (this.tree as any)?.schedule();
    });
    this.groupWatch.observe(this.group, { childList: true });
  }

  get tree() {
    return this.closest("prism-tree");
  }

  get value() {
    return this.getAttribute("value") ?? this.getAttribute("label") ?? "";
  }

  get expanded() {
    return this.hasAttribute("expanded");
  }

  set expanded(on) {
    toggleAttribute(this, "expanded", Boolean(on));
  }

  get selected() {
    return this.hasAttribute("selected");
  }

  set selected(on) {
    toggleAttribute(this, "selected", Boolean(on));
  }

  get childItems() {
    return this.group ? [...this.group.children].filter((node) => node.tagName === "PRISM-TREE-ITEM") : [];
  }

  get hasChildItems() {
    return this.childItems.length > 0;
  }

  /** Whether this leaf keeps the twisty's room: its tree is a folders tree, another item at its level, under the same parent, has child items, or its branching tree says top items may. */
  besideParent() {
    // In a folders tree every leaf keeps the room, so a file steps in one level under the folder that holds it, as a folder does, and lines up with the folders beside it.
    if (this.tree?.hasAttribute("folders")) return true;
    // A branching tree's top items may hold children, so a top leaf keeps the room even when this tree, one group of a longer list, has no parent.
    if (!this.parentItem && this.tree?.hasAttribute("branching")) return true;
    const siblings = this.parentElement ? [...this.parentElement.children] : [];
    return siblings.some((node) => node !== this && node.tagName === "PRISM-TREE-ITEM" && (node as any).hasChildItems);
  }

  get parentItem() {
    return this.parentElement?.closest("prism-tree-item") ?? null;
  }

  /** The item's own row, which the tooltip stands beside rather than the item and its child items. */
  get tooltipAnchor() {
    return this.row ?? this;
  }

  /** The full label, which the tooltip shows when the label is shortened, or the tip that names more. */
  get tooltipText() {
    return this.getAttribute("tip") || (this.getAttribute("label") ?? "");
  }

  itemOf(event: any) {
    return event.composedPath().find((node: any) => node.tagName === "PRISM-TREE-ITEM") ?? null;
  }

  sync() {
    let level = 1;
    for (let node = this.parentItem; node; node = (node as any).parentItem) level += 1;
    setAttribute(this, "role", "treeitem");
    setAttribute(this, "aria-level", String(level));
    this.style.setProperty("--prism-tree-level", String(level - 1));
    const label = this.getAttribute("label") ?? "";
    if (this.labelElement.textContent !== label) {
      this.labelElement.textContent = label;
      remeasure((this as any));
    }
    const parent = this.hasChildItems;
    setAttribute(this, "aria-expanded", parent ? String(this.expanded) : null);
    this.twisty.classList.toggle("is-leaf", !parent);
    setAttribute(this.twisty.firstElementChild, "name", this.expanded ? "chevron-down" : "chevron-right");
    this.group.hidden = !parent || !this.expanded;
    setAttribute(this, "aria-selected", String(this.selected));
    const href = this.getAttribute("href");
    setAttribute(this.row, "href", href || null);
    const hasStart = this.start.childNodes.length > 0;
    this.start.hidden = !hasStart;
    // A leaf with a glyph starts with its glyph only when no item beside it has children; beside a parent it keeps the twisty's room,
    // so the labels of one level line up and a leaf never reads as the parent of the item after it.
    this.twisty.classList.toggle("is-gone", !parent && hasStart && !this.besideParent());
    const hasEnd = this.end.childNodes.length > 0;
    this.end.hidden = !hasEnd;
    // The label comes first in the name, so the item is found by its title; a glyph's name, such as a state, follows the end content.
    setAttribute(this, "aria-labelledby", [this.labelElement.id, hasEnd ? this.end.id : null, hasStart ? this.start.id : null].filter(Boolean).join(" "));
    // The meta text describes the item rather than naming it, beside any description that another element, such as a shown tooltip, gives it.
    const meta = this.getAttribute("meta") ?? "";
    if (this.metaElement.textContent !== meta) this.metaElement.textContent = meta;
    this.metaElement.hidden = !meta;
    const described = (this.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((name) => name && name !== this.metaElement.id);
    if (meta) described.unshift(this.metaElement.id);
    setAttribute(this, "aria-describedby", described.length ? described.join(" ") : null);
  }
}
