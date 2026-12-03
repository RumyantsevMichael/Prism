// Generated from src/server/review/public/views/settings-advice.ts by scripts/native-build/compile.mjs.
import { escapeHtml } from "./util.js";
const PLAIN_TIP = "Settings (Ctrl ,)";
const MARKER_NAME = "Suggested change";
const pieces = /* @__PURE__ */ new Map();
const held = /* @__PURE__ */ new Set();
let host = null;
const marker = (slot) => `<span${slot ? ` slot="${slot}"` : ""} class="prism-advised" role="img" aria-label="${MARKER_NAME}" tip="${MARKER_NAME}" data-settings-advised></span>`;
function menuOrder() {
  if (!host) return [];
  return [...host.dialog.querySelectorAll("#settings-sections prism-tree-item")].map((item) => item.getAttribute("value") ?? "");
}
function advised() {
  const order = menuOrder();
  const rank = (section) => {
    const index = order.indexOf(section);
    return index === -1 ? order.length : index;
  };
  return [...pieces.entries()].sort(([left], [right]) => rank(left) - rank(right));
}
function firstAdvised() {
  return advised()[0]?.[0] ?? null;
}
function setAdvice(section, advice) {
  pieces.set(section, advice);
  draw();
}
function clearAdvice(section) {
  if (!pieces.delete(section)) return;
  draw();
}
function holdAdvice(section, hold) {
  if (hold) held.add(section);
  else held.delete(section);
  draw();
}
function startSettingsAdvice(settings) {
  host = settings;
  host.dialog.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-settings-advice] prism-button");
    if (!button || button.hasAttribute("disabled")) return;
    const section = button.closest("[data-settings-advice]")?.dataset.settingsAdvice;
    if (section) void dismiss(section, button);
  });
  draw();
}
async function dismiss(section, button) {
  const advice = pieces.get(section);
  if (!advice) return;
  button.setAttribute("disabled", "");
  try {
    await advice.dismiss.run();
  } catch (error) {
    button.removeAttribute("disabled");
    host?.toast(error?.message || "Prism could not hide this advice.", { tone: "danger" });
    return;
  }
  if (pieces.get(section) === advice) clearAdvice(section);
}
function draw() {
  if (!host) return;
  const shown = advised();
  drawButton(shown);
  drawMenu(shown);
  drawSections(shown);
}
function drawButton(shown) {
  const button = host.button;
  const count = shown.length;
  const caption = count === 0 ? null : count === 1 ? shown[0][1].caption : `${count} suggested changes`;
  const short = count === 0 ? null : count === 1 ? shown[0][1].short : `${count} suggestions`;
  const tip = count === 0 ? PLAIN_TIP : count === 1 ? shown[0][1].lines.join(" ") : shown.map(([, advice]) => `${advice.caption}: ${advice.lines.join(" ")}`).join(" ");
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
function drawMenu(shown) {
  const sections = new Set(shown.map(([section]) => section));
  for (const item of host.dialog.querySelectorAll("#settings-sections prism-tree-item")) {
    const advisedItem = sections.has(item.getAttribute("value") ?? "");
    const existing = item.querySelector("[data-settings-advised]");
    if (advisedItem && !existing) item.insertAdjacentHTML("beforeend", marker("end"));
    if (!advisedItem) existing?.remove();
  }
}
function drawSections(shown) {
  const pieceOf = new Map(shown);
  for (const section of host.dialog.querySelectorAll(".settings-section[data-section]")) {
    const name = section.dataset.section;
    const advice = pieceOf.get(name);
    let line = section.querySelector(":scope > [data-settings-advice]");
    if (!advice) {
      line?.remove();
      continue;
    }
    const html = `${marker(null)}<span class="settings-advice-text">${escapeHtml(advice.text)}</span><prism-button size="sm" variant="ghost" text="Not now" tip="${escapeHtml(advice.dismiss.tip)}"${held.has(name) ? " disabled" : ""}></prism-button>`;
    if (!line) {
      line = document.createElement("div");
      line.className = "settings-advice";
      line.dataset.settingsAdvice = name;
      let anchor = section.querySelector(":scope > h3");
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
function setOrRemove(element, name, value) {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
export {
  advised,
  clearAdvice,
  firstAdvised,
  holdAdvice,
  setAdvice,
  startSettingsAdvice
};
