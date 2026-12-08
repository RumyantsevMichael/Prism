// Generated from src/server/review/public/kit/elements/prism-slice-bar.ts by scripts/native-build/compile.mjs.
import { Base, setAttribute, shadow } from "./base.js";
import { STATUSES, statusOf } from "../statuses.js";
const ORDER = ["done", "active", "waiting", "problem", "ready", "idle", "retired"];
class PrismSliceBar extends Base {
  static tag = "prism-slice-bar";
  static styles = ["prism-slice-bar.css"];
  static observedAttributes = ["statuses", "titles", "label"];
  static catalog = {
    purpose: "The slices of an initiative as one segment each in the color of the slice's status, the same palette as prism-status, ordered from done to not started so the bar reads as progress, with a label such as 1 of 5 done.",
    options: [
      { name: "statuses", values: ["comma-separated statuses"], default: "", description: `One status per slice, such as ${Object.keys(STATUSES).slice(0, 4).join(", ")}; each segment takes its class's color, and an idle one draws the strong line.` },
      { name: "titles", values: ["one title per line"], default: "", description: "The slices' titles, one per line in the order of statuses; with them each segment shows its slice's title and status as its tooltip, so the bar should carry no tip of its own." },
      { name: "label", values: ["text"], default: "", description: "The text after the bar, which is also the bar's accessible name." }
    ],
    states: ["default", "not-started", "done", "titled"],
    keyboard: []
  };
  constructor() {
    super();
    this.root = shadow(this, PrismSliceBar.styles, `<span class="bar" part="bar"></span><span class="label" part="label"></span>`);
  }
  connectedCallback() {
    setAttribute(this, "role", "img");
    this.render();
  }
  attributeChangedCallback() {
    if (this.isConnected) this.render();
  }
  render() {
    const raw = this.getAttribute("statuses") ?? "";
    const rank = (status) => ORDER.indexOf(statusOf(status).cls);
    const titles = (this.getAttribute("titles") ?? "").split("\n");
    const statuses = (raw === "" ? [] : raw.split(",").map((status) => status.trim())).map((status, index) => ({ status, index, title: titles[index]?.trim() ?? "" })).sort((left, right) => rank(left.status) - rank(right.status) || left.index - right.index);
    this.root.querySelector(".bar").replaceChildren(...statuses.map(({ status, title }) => {
      const segment = this.ownerDocument.createElement("prism-status");
      segment.setAttribute("value", status);
      segment.setAttribute("variant", "segment");
      segment.setAttribute("glyph-only", "");
      segment.setAttribute("aria-hidden", "true");
      if (title) segment.setAttribute("tip", `${title} \xB7 ${statusOf(status).label}`);
      return segment;
    }));
    const label = this.getAttribute("label") ?? "";
    this.root.querySelector(".label").textContent = label;
    setAttribute(this, "aria-label", label || null);
  }
}
export {
  PrismSliceBar
};
