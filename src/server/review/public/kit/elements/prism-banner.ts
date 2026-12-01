// prism-banner: a message across the top of a place in a tone, with the role alert for danger and status otherwise, an optional row of actions below its text, and an optional Dismiss button.
import { Base, distribute, make, setAttribute } from "./base.js";

const TONES = ["info", "warning", "danger", "success"];
const ICONS = { info: "info", warning: "warning", danger: "warning", success: "check" };

export class PrismBanner extends Base {
  declare actions: any;
  declare body: any;
  declare dismissButton: any;
  declare headingElement: any;
  declare icon: any;
  declare text: any;
  static tag = "prism-banner";
  static observedAttributes = ["tone", "heading", "dismissible"];
  static catalog = {
    purpose: "A message across the top of a place, in a tone; a danger banner is an alert and the others are a status.",
    options: [
      { name: "tone", values: TONES, default: "info", description: "The message's tone; danger has the role alert and the others status." },
      { name: "heading", values: ["text"], default: "", description: "The message's heading." },
      { name: "dismissible", values: ["boolean"], default: "false", description: "Adds a button named Dismiss that sends prism-dismiss and hides the banner unless a listener prevents it." },
      { name: "slot=\"actions\"", values: ["children"], default: "", description: "Buttons in a row below the banner's text, such as one that fixes what the banner reports; the row takes no space while it holds none." }
    ],
    states: ["info", "warning", "danger", "success", "dismissible", "actions"],
    keyboard: ["The Dismiss button takes Enter and Space."]
  };

  connectedCallback() {
    if (!this.headingElement) this.build();
    this.sync();
  }

  attributeChangedCallback() {
    if (this.headingElement) this.sync();
  }

  build() {
    this.icon = make(this, "prism-icon", "prism-banner-icon");
    this.text = make(this, "div", "prism-banner-text");
    this.headingElement = make(this, "p", "prism-banner-heading");
    this.body = make(this, "div", "prism-banner-body");
    this.actions = make(this, "div", "prism-banner-actions");
    this.text.append(this.headingElement, this.body, this.actions);
    this.prepend(this.icon, this.text);
    (this as any).children$ = distribute(this, { default: this.body, actions: this.actions }, ([this.icon, this.text, this.dismissButton].filter(Boolean) as any));
  }

  get tone() {
    return TONES.includes((this.getAttribute("tone") as any)) ? this.getAttribute("tone") : "info";
  }

  sync() {
    setAttribute(this, "role", this.tone === "danger" ? "alert" : "status");
    setAttribute(this.icon, "name", (ICONS as any)[(this.tone as any)]);
    const heading = this.getAttribute("heading") ?? "";
    this.headingElement.textContent = heading;
    this.headingElement.hidden = !heading;
    const dismissible = this.hasAttribute("dismissible");
    if (dismissible && !this.dismissButton) {
      this.dismissButton = make(this, "prism-button", "prism-banner-dismiss", { variant: "ghost", size: "sm", label: "Dismiss" });
      this.dismissButton.append(make(this, "prism-icon", "", { name: "close" }));
      this.dismissButton.addEventListener("click", () => {
        const event = new CustomEvent("prism-dismiss", { bubbles: true, composed: true, cancelable: true, detail: {} });
        if (this.dispatchEvent(event)) this.hidden = true;
      });
      // The button is the banner's own, so the children observer leaves it in place.
      (this as any).children$.disconnect();
      this.append(this.dismissButton);
      (this as any).children$ = distribute(this, { default: this.body, actions: this.actions }, [this.icon, this.text, this.dismissButton]);
    } else if (!dismissible && this.dismissButton) {
      this.dismissButton.remove();
      this.dismissButton = null;
    }
  }
}
