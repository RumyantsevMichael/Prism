// prism-toast: the page's one polite live region; show(message, { tone, action }) replaces any shown message on frosted glass and hides it after a fixed time.
import { Base, make, setAttribute } from "./base.js";

/** How long a message shows, the same under reduced motion. */
export const TOAST_DURATION = 5000;
const TONES = ["neutral", "info", "success", "warning", "danger"];
const ICONS: Record<string, any> = { info: "info", success: "check", warning: "warning", danger: "warning" };

export class PrismToast extends Base {
  declare timer: any;
  static tag = "prism-toast";
  static catalog = {
    purpose: "The page's one polite live region: it shows a short message on frosted glass at the bottom of the window for five seconds, replacing any shown message, above every open dialog.",
    options: [
      { name: "show(message, { tone, action })", values: ["method"], default: "", description: "Shows a message in a tone (neutral, info, success, warning, or danger), replacing any shown one and its action. An optional action { text, run } draws one small button after the message; while it shows, the toast takes the pointer, and activating the button runs run and hides the toast. A message without an action lets the pointer pass through." },
      { name: "hide()", values: ["method"], default: "", description: "Hides the shown message at once." }
    ],
    states: ["hidden", "shown", "action"],
    keyboard: []
  };

  connectedCallback() {
    setAttribute(this, "role", "status");
    setAttribute(this, "aria-live", "polite");
  }

  /** Shows `message`, replacing any shown message, and hides it after TOAST_DURATION. */
  show(message: any, { tone = "neutral", action = null }: any = {}) {
    clearTimeout(this.timer);
    const shownTone = TONES.includes(tone) ? tone : "neutral";
    const parts = [];
    if (ICONS[shownTone]) parts.push(make(this, "prism-icon", "prism-toast-icon", { name: ICONS[shownTone], size: "sm" }));
    const text = make(this, "span", "prism-toast-message");
    text.textContent = String(message ?? "");
    parts.push(text);
    const acting = action && typeof action.text === "string" && action.text && typeof action.run === "function";
    if (acting) {
      const button = make(this, "prism-button", "prism-toast-action", { size: "sm", text: action.text });
      button.addEventListener("click", () => {
        this.hide();
        action.run();
      });
      parts.push(button);
    }
    this.replaceChildren(...parts);
    this.toggleAttribute("actionable", Boolean(acting));
    setAttribute(this, "tone", shownTone);
    this.toggleAttribute("shown", true);
    this.raise();
    this.timer = setTimeout(() => this.hide(), TOAST_DURATION);
  }

  hide() {
    clearTimeout(this.timer);
    this.replaceChildren();
    this.toggleAttribute("shown", false);
    this.toggleAttribute("actionable", false);
    if (this.matches?.(":popover-open")) this.hidePopover();
    this.removeAttribute("popover");
  }

  // A shown message enters the top layer above every open dialog, so a message about a change made in a modal dialog is not left under its backdrop.
  raise() {
    if (typeof this.showPopover !== "function") return;
    setAttribute(this, "popover", "manual");
    if (this.matches(":popover-open")) this.hidePopover();
    this.showPopover();
  }
}
