import { escapeHtml } from "./util.js";

// Settings advice: at most one piece per Settings section, which that section sets with setAdvice(section, advice) and clears with
// clearAdvice(section). The pieces count in the order of the Settings menu, and the status bar's Settings button shows them: its
// caption, its accent tone, a count on its gear for two or more, and a tip that lists each piece's lines. Each advised section's menu
// item ends with the advised marker, and the section shows a line at its top with the piece's text and Not now, which runs the piece's
// dismissal and, when that succeeds, clears the piece. The button opens Settings at the first advised section.

export type Advice = {
  caption: string;
  short: string;
  lines: string[];
  text: string;
  dismiss: { tip: string; run: () => unknown };
};

type Host = {
  /** The Settings dialog, which holds the menu and the sections. */
  dialog: HTMLElement;
  /** The status bar's Settings button. */
  button: HTMLElement;
  /** Shows a failure's message in the page's toast. */
  toast: (message: string, options: { tone: string }) => void;
};

const PLAIN_TIP = "Settings (Ctrl ,)";
const MARKER_NAME = "Suggested change";
const pieces = new Map<string, Advice>();
const held = new Set<string>();
let host: Host | null = null;

const marker = (slot: string | null) => `<span${slot ? ` slot="${slot}"` : ""} class="prism-advised" role="img" aria-label="${MARKER_NAME}" tip="${MARKER_NAME}" data-settings-advised></span>`;

/** The Settings menu's sections in order, as the values of their items. */
function menuOrder() {
  if (!host) return [];
  return [...host.dialog.querySelectorAll("#settings-sections prism-tree-item")].map((item) => item.getAttribute("value") ?? "");
}

/** The advised sections in the order of the menu, each with its piece. */
export function advised(): Array<[string, Advice]> {
  const order = menuOrder();
  const rank = (section: string) => {
    const index = order.indexOf(section);
    return index === -1 ? order.length : index;
  };
  return [...pieces.entries()].sort(([left], [right]) => rank(left) - rank(right));
}

/** The first advised section in the order of the menu, or null without advice. */
export function firstAdvised() {
  return advised()[0]?.[0] ?? null;
}

/** Sets the advice of `section`, replacing any it had. */
export function setAdvice(section: string, advice: Advice) {
  pieces.set(section, advice);
  draw();
}

/** Clears the advice of `section`. */
export function clearAdvice(section: string) {
  if (!pieces.delete(section)) return;
  draw();
}

/** Disables the Not now of a section's advice while the section waits on a change of its own. */
export function holdAdvice(section: string, hold: boolean) {
  if (hold) held.add(section);
  else held.delete(section);
  draw();
}

/** Connects the advice to the page's Settings dialog and button, and draws whatever advice was set before. */
export function startSettingsAdvice(settings: Host) {
  host = settings;
  host.dialog.addEventListener("click", (event) => {
    const button = (event.target as Element)?.closest?.("[data-settings-advice] prism-button");
    if (!button || button.hasAttribute("disabled")) return;
    const section = button.closest<HTMLElement>("[data-settings-advice]")?.dataset.settingsAdvice;
    if (section) void dismiss(section, button);
  });
  draw();
}

async function dismiss(section: string, button: Element) {
  const advice = pieces.get(section);
  if (!advice) return;
  button.setAttribute("disabled", "");
  try {
    await advice.dismiss.run();
  } catch (error: any) {
    button.removeAttribute("disabled");
    host?.toast(error?.message || "Prism could not hide this advice.", { tone: "danger" });
    return;
  }
  // A piece set again while the dismissal ran is the section's newer advice, which stays.
  if (pieces.get(section) === advice) clearAdvice(section);
}

function draw() {
  if (!host) return;
  const shown = advised();
  drawButton(shown);
  drawMenu(shown);
  drawSections(shown);
}

function drawButton(shown: Array<[string, Advice]>) {
  const button = host!.button;
  const count = shown.length;
  const caption = count === 0 ? null : count === 1 ? shown[0][1].caption : `${count} suggested changes`;
  const short = count === 0 ? null : count === 1 ? shown[0][1].short : `${count} suggestions`;
  const tip = count === 0 ? PLAIN_TIP
    : count === 1 ? shown[0][1].lines.join(" ")
      : shown.map(([, advice]) => `${advice.caption}: ${advice.lines.join(" ")}`).join(" ");
  setOrRemove(button, "caption", caption);
  setOrRemove(button, "caption-short", short);
  setOrRemove(button, "tone", count ? "accent" : null);
  button.setAttribute("tip", tip);
  button.parentElement?.toggleAttribute("data-advised", count > 0);
  let badge = button.querySelector(":scope > prism-badge[slot='badge']");
  if (count > 1) {
    if (!badge) {
      badge = document.createElement("prism-badge");
      badge.setAttribute("slot", "badge");
      badge.setAttribute("solid", "");
      badge.setAttribute("size", "sm");
      badge.setAttribute("aria-hidden", "true");
      button.append(badge);
    }
    if (badge.textContent !== String(count)) badge.textContent = String(count);
  } else badge?.remove();
}

function drawMenu(shown: Array<[string, Advice]>) {
  const sections = new Set(shown.map(([section]) => section));
  for (const item of host!.dialog.querySelectorAll("#settings-sections prism-tree-item")) {
    const advisedItem = sections.has(item.getAttribute("value") ?? "");
    // The item moves its slotted children into its own parts, so its marker is found anywhere below it.
    const existing = item.querySelector("[data-settings-advised]");
    if (advisedItem && !existing) item.insertAdjacentHTML("beforeend", marker("end"));
    if (!advisedItem) existing?.remove();
  }
}

function drawSections(shown: Array<[string, Advice]>) {
  const pieceOf = new Map(shown);
  for (const section of host!.dialog.querySelectorAll<HTMLElement>(".settings-section[data-section]")) {
    const name = section.dataset.section!;
    const advice = pieceOf.get(name);
    let line = section.querySelector<HTMLElement>(":scope > [data-settings-advice]");
    if (!advice) {
      line?.remove();
      continue;
    }
    const html = `${marker(null)}<span class="settings-advice-text">${escapeHtml(advice.text)}</span><prism-button size="sm" variant="ghost" text="Not now" tip="${escapeHtml(advice.dismiss.tip)}"${held.has(name) ? " disabled" : ""}></prism-button>`;
    if (!line) {
      line = document.createElement("div");
      line.className = "settings-advice";
      line.dataset.settingsAdvice = name;
      // The line sits at the section's top, under its heading and the lead that says what the section is for.
      let anchor: Element | null = section.querySelector(":scope > h3");
      if (anchor?.nextElementSibling?.classList.contains("settings-hint")) anchor = anchor.nextElementSibling;
      if (anchor) anchor.after(line);
      else section.prepend(line);
    }
    if (line.dataset.drawn !== html) {
      line.innerHTML = html;
      line.dataset.drawn = html;
    }
  }
}

function setOrRemove(element: Element, name: string, value: string | null) {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
