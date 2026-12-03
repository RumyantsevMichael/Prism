// prism-code: holds a code block (<pre><code>) in light DOM, with line numbers from `start` in a gutter when `numbers` is set,
// and tok-<name> spans colored by --prism-color-syntax-<name>, or by the ink color for a name the theme does not define.
// With `rows` it holds one .prism-code-row per line instead, each with its numbers, its mark, and its text on one row, as a file and its difference show alike.
import { Base, make, setAttribute } from "./base.js";

// Rows mode groups its rows in blocks of this many, and a block out of view skips style and layout as one, so a long file draws at once.
const BLOCK_ROWS = 64;

export class PrismCode extends Base {
  declare gutter: any;
  declare observer: any;
  static tag = "prism-code";
  static observedAttributes = ["numbers", "start", "language", "rows"];
  static catalog = {
    purpose: "Holds a code block with optional line numbers and syntax colors from tok-<name> spans, or a file or a difference as one row per line.",
    options: [
      { name: "language", values: ["text"], default: "", description: "The code's language, exposed as data-language on the block." },
      { name: "numbers", values: ["boolean"], default: "false", description: "Shows line numbers in a gutter." },
      { name: "start", values: ["number"], default: "1", description: "The first line number." },
      { name: "rows", values: ["boolean"], default: "false", description: "Holds .prism-code-row children in place of a block, one per line, so each line's numbers and mark stand on the row of its text at any length; blocks of rows out of view skip style and layout." },
      { name: "div.prism-code-row", values: ["kit class"], default: "", description: "One line in rows mode, with data-op same, add, or del, and data-conflict on a line that meets another version's lines; add and del rows are set apart in the difference colours." },
      { name: "span.prism-code-number", values: ["kit class"], default: "", description: "A line's number in a row: two of them, at the fork and at the tip, in a difference, empty where the line is not there, and one, counting from 1, in a file." },
      { name: "span.prism-code-mark", values: ["kit class"], default: "", description: "A difference row's mark, + for an added line, − for a removed one, and nothing for an unchanged one; a file's rows have none." },
      { name: "span.prism-code-text", values: ["kit class"], default: "", description: "A row's text, with tok-<name> spans for its syntax colours." },
      { name: "div.prism-code-block", values: ["kit class"], default: "", description: "A block of rows that the element groups its .prism-code-row children into, which skips style and layout while it is out of view." }
    ],
    states: ["default", "numbers", "syntax", "rows-difference", "rows-file"],
    keyboard: ["A block wider than its container scrolls sideways inside itself.", "In rows mode the rows scroll sideways together inside the element."]
  };

  connectedCallback() {
    if (!this.observer) {
      this.observer = new MutationObserver(() => this.render());
    }
    this.render();
  }

  disconnectedCallback() {
    this.observer?.disconnect();
  }

  attributeChangedCallback() {
    if (this.observer) this.render();
  }

  render() {
    this.observer.disconnect();
    if (this.hasAttribute("rows")) {
      this.gutter?.remove();
      this.removeAttribute("data-numbered");
      this.measureRows();
      this.groupRows();
      this.observer.observe(this, { childList: true });
      return;
    }
    const pre = this.querySelector(":scope > pre");
    setAttribute(pre, "data-language", this.getAttribute("language") || null);
    const numbers = this.hasAttribute("numbers") && pre;
    if (numbers) {
      this.gutter ??= make(this, "span", "prism-code-gutter", { "aria-hidden": "true" });
      const start = Number.parseInt(this.getAttribute("start") ?? "1", 10);
      const first = Number.isFinite(start) ? start : 1;
      const lines = pre.textContent.replace(/\n$/, "").split("\n").length;
      this.gutter.textContent = Array.from({ length: lines }, (_, index) => String(first + index)).join("\n");
      if (this.gutter.nextSibling !== pre) this.insertBefore(this.gutter, pre);
    } else this.gutter?.remove();
    this.toggleAttribute("data-numbered", Boolean(numbers));
    this.observer.observe(this, { childList: true, subtree: true, characterData: true });
  }

  /**
   * Gives the rows the width of their widest number and of their longest text, read from the text alone, so the rows line up and scroll sideways together
   * while rows out of view skip layout.
   */
  measureRows() {
    let digits = 1;
    let columns = 0;
    for (const row of this.querySelectorAll(":scope > .prism-code-row, :scope > .prism-code-block > .prism-code-row")) {
      for (const part of row.children) {
        const length = part.textContent!.length;
        if (part.classList.contains("prism-code-number")) digits = Math.max(digits, length);
        else if (part.classList.contains("prism-code-text")) columns = Math.max(columns, length);
      }
    }
    this.style.setProperty("--prism-code-digits", String(digits));
    this.style.setProperty("--prism-code-columns", String(columns));
  }

  /** Puts the rows that stand directly in the element into blocks of BLOCK_ROWS, each knowing its number of rows, so a block out of view keeps its height while it skips layout. */
  groupRows() {
    const loose = [...this.children].filter((node) => node.classList.contains("prism-code-row"));
    if (!loose.length) return;
    for (let at = 0; at < loose.length; at += BLOCK_ROWS) {
      const rows = loose.slice(at, at + BLOCK_ROWS);
      const block = make(this, "div", "prism-code-block");
      block.style.setProperty("--prism-code-block-rows", String(rows.length));
      rows[0].before(block);
      block.append(...rows);
    }
  }
}
