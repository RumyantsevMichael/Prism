// prism-meter: a thin progress bar from 0 to 100 with the role progressbar, or a bar of shares that split one whole.
import { Base, setAttribute, shadow } from "./base.js";

const TONES = new Set(["accent", "danger", "warning", "success", "info"]);

export class PrismMeter extends Base {
  declare root: any;
  static tag = "prism-meter";
  static styles = ["prism-meter.css"];
  static observedAttributes = ["value", "label", "tone", "parts"];
  static catalog = {
    purpose: "A thin progress bar from 0 to 100, with no value while the progress is unknown, or a bar of the shares that split one whole.",
    options: [
      { name: "value", values: ["0 to 100"], default: "", description: "The progress in percent; without it the meter has no aria-valuenow." },
      { name: "label", values: ["text"], default: "", description: "The meter's accessible name." },
      { name: "tone", values: ["accent", "danger", "warning", "success", "info"], default: "accent", description: "The fill color." },
      { name: "parts", values: ["tone:amount list"], default: "", description: "Shares of one whole, such as \"accent:97 info:2\", drawn as segments in their tones in place of the fill; the meter is then an image named by its label." }
    ],
    states: ["empty", "partial", "full", "unknown", "parts"],
    keyboard: []
  };

  constructor() {
    super();
    this.root = shadow(this, PrismMeter.styles, `<span class="track" part="track"><span class="fill" part="fill"></span></span>`);
  }

  connectedCallback() {
    this.sync();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.sync();
  }

  sync() {
    const parts = (this.getAttribute("parts") ?? "").split(/\s+/).map((entry) => entry.split(":")).map(([tone, amount]) => ({ tone, amount: Number(amount) })).filter(({ tone, amount }) => TONES.has(tone) && Number.isFinite(amount) && amount > 0);
    const track = this.root.querySelector(".track");
    track.querySelectorAll(".part").forEach((part: any) => part.remove());
    if (parts.length) {
      // A share bar is a picture of a whole, so it is an image named by its label rather than a progress bar.
      setAttribute(this, "role", "img");
      for (const name of ["aria-valuemin", "aria-valuemax", "aria-valuenow"]) setAttribute(this, name, null);
      setAttribute(this, "aria-label", this.getAttribute("label") || null);
      for (const { tone, amount } of parts) {
        const part = this.ownerDocument.createElement("span");
        part.className = "part";
        part.dataset.tone = tone;
        part.style.setProperty("--meter-share", String(amount));
        track.append(part);
      }
      return;
    }
    setAttribute(this, "role", "progressbar");
    const raw = this.getAttribute("value");
    const number = raw === null || raw === "" ? NaN : Number(raw);
    const known = Number.isFinite(number);
    const value = known ? Math.min(100, Math.max(0, number)) : 0;
    setAttribute(this, "aria-valuemin", "0");
    setAttribute(this, "aria-valuemax", "100");
    setAttribute(this, "aria-valuenow", known ? String(Math.round(value)) : null);
    setAttribute(this, "aria-label", this.getAttribute("label") || null);
    this.root.querySelector(".fill").style.setProperty("--meter-value", `${value}%`);
  }
}
