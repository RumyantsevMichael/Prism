// Generated from src/server/review/public/views/harnesses.ts by scripts/native-build/compile.mjs.
import { escapeHtml } from "./util.js";
import { READ_ONLY_NOTICE, readOnlyNotice } from "./actions.js";
import { clearAdvice, holdAdvice, setAdvice } from "./settings-advice.js";
const SECTION = "harnesses";
const WAITING = "Waiting for your confirmation outside the browser\u2026";
const CHANGE_DEADLINE_MS = 45 * 60 * 1e3;
const NOT_NOW_TIP = "Hides this advice until Prism runs another release.";
const MARKS = {
  aligned: (harness) => [`Release ${harness.plugin?.release ?? ""}`, "success"],
  "other-release": (harness) => [`Release ${harness.plugin?.release ?? ""}`, "warning"],
  "not-installed": () => ["Not installed", "neutral"],
  unavailable: () => ["Not found", "neutral"],
  unreadable: () => ["Cannot read", "warning"]
};
const harnessesOf = (listing) => Array.isArray(listing?.harnesses) ? listing.harnesses : [];
const offers = (harness) => Boolean(harness?.change && typeof harness.change.to === "string");
function namesText(names) {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}
function harnessAdvice(listing) {
  if (listing?.offer !== true) return null;
  const advised = harnessesOf(listing).filter((harness) => harness.state === "other-release" && offers(harness));
  if (advised.length === 0) return null;
  const updated = listing.updatedFrom !== null && listing.updatedFrom !== void 0;
  const names = namesText(advised.map((harness) => harness.name));
  const plugins = advised.length > 1 ? "plugins" : "plugin";
  return {
    caption: updated ? "Update Prism plugins" : "Align Prism plugins",
    short: updated ? "Update plugins" : "Align plugins",
    lines: advised.map((harness) => `${harness.name} has release ${harness.plugin?.release ?? ""}.`),
    text: `Prism advises ${updated ? "updating" : "aligning"} the ${plugins} of ${names}.`
  };
}
function buttonText(harness) {
  return harness.state === "not-installed" ? `Install release ${harness.change.to}` : `Align to release ${harness.change.to}`;
}
function rowHtml(harness, listing, { busy, results }) {
  const [mark, markTone] = (MARKS[harness.state] ?? (() => [String(harness.state ?? ""), "neutral"]))(harness);
  const result = results.get(harness.id);
  const notes = [
    harness.state === "other-release" ? `This harness has the Prism plugin of release ${harness.plugin?.release ?? ""}, and this app runs release ${listing.release}.` : "",
    harness.plugin && harness.plugin.enabled === false ? `It is turned off in ${harness.name}.` : "",
    harness.installedByPrism ? "Installed by Prism." : "",
    typeof harness.reason === "string" ? harness.reason : ""
  ].filter(Boolean).map((note) => `<span class="harness-note">${escapeHtml(note)}</span>`);
  if (busy.has(harness.id)) notes.push(`<span class="harness-note" aria-live="polite">${escapeHtml(WAITING)}</span>`);
  if (result?.outcome === "aligned") notes.push(`<span class="harness-result" role="status"><span class="harness-result-glyph"><prism-icon name="check-circle" size="sm" tone="ok" aria-hidden="true"></prism-icon></span><span>${escapeHtml(result.message)}</span></span>`);
  else if (result) notes.push(`<span class="harness-error" role="alert">${escapeHtml(result.message)}</span>`);
  const button = offers(harness) ? `<prism-button slot="action" size="sm" text="${escapeHtml(buttonText(harness))}" data-harness-change${busy.size ? " disabled" : ""}></prism-button>` : "";
  return `<prism-row icon="agent" tone="${offers(harness) ? "accent" : "neutral"}" wrap stack data-harness="${escapeHtml(harness.id ?? "")}">${escapeHtml(harness.name ?? harness.id ?? "")}
    <span slot="description"><code>${escapeHtml(harness.folder ?? "")}</code></span>
    ${notes.length ? `<span slot="detail">${notes.join("")}</span>` : ""}
    <prism-badge slot="kind" variant="status" tone="${markTone}">${escapeHtml(mark)}</prism-badge>${button}
  </prism-row>`;
}
function createHarnesses({ root, request, writeHeaders, canWrite, shown = null, onListing = null }) {
  let listing = null;
  let failure = null;
  let refusal = null;
  let drawn = "";
  let reads = 0;
  const busy = /* @__PURE__ */ new Set();
  const results = /* @__PURE__ */ new Map();
  function html() {
    if (!canWrite()) return `${readOnlyNotice()}<p class="notice action-notice" role="note">${escapeHtml(READ_ONLY_NOTICE).replace("prism review", "<code>prism review</code>")}</p>`;
    if (!listing) return `<p class="action-error" role="alert">${escapeHtml(failure ?? "")}</p>`;
    const list = harnessesOf(listing);
    const changes = list.filter(offers);
    const top = refusal ?? failure;
    return `${top ? `<p class="action-error" role="alert">${escapeHtml(top)}</p>` : ""}<div class="prism-rows harnesses-list" role="list">${list.map((harness) => rowHtml(harness, listing, { busy, results })).join("")}</div>${changes.length >= 2 ? `<div class="harnesses-all"><prism-button variant="primary" size="sm" text="Set up every harness" data-harness-all${busy.size ? " disabled" : ""}></prism-button></div>` : ""}`;
  }
  function render() {
    const next = html();
    if (next !== drawn) {
      drawn = next;
      root.innerHTML = next;
    }
    shown?.();
  }
  function advise() {
    const advice = canWrite() ? harnessAdvice(listing) : null;
    if (!advice) {
      clearAdvice(SECTION);
      return;
    }
    const release = listing.release;
    setAdvice(SECTION, { ...advice, dismiss: { tip: NOT_NOW_TIP, run: () => dismiss(release) } });
  }
  async function dismiss(release) {
    const response = await request("api/harnesses/dismiss", { method: "POST", headers: { "Content-Type": "application/json", ...writeHeaders() }, body: JSON.stringify({ release }) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.message ?? "Prism could not hide this advice.");
    if (listing?.release === release) listing = { ...listing, offer: false };
  }
  function take(answer) {
    listing = answer;
    failure = null;
    advise();
    onListing?.(listing, { first: reads === 1 });
  }
  let reading = null;
  function refresh() {
    if (!canWrite()) {
      advise();
      render();
      return Promise.resolve();
    }
    reading ??= (async () => {
      reads += 1;
      if (!busy.size) {
        results.clear();
        refusal = null;
      }
      try {
        const response = await request("api/harnesses", { cache: "no-store", headers: writeHeaders() });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message ?? "Prism could not read the harnesses.");
        take(body);
      } catch (error) {
        failure = error?.message || "Prism could not read the harnesses.";
      } finally {
        reading = null;
      }
      render();
    })();
    return reading;
  }
  async function change(ids) {
    if (busy.size || ids.length === 0) return;
    refusal = null;
    for (const id of ids) {
      busy.add(id);
      results.delete(id);
    }
    holdAdvice(SECTION, true);
    render();
    let answer = null;
    let status = 0;
    try {
      const response = await request("api/harnesses/align", { method: "POST", headers: { "Content-Type": "application/json", ...writeHeaders() }, body: JSON.stringify({ harnesses: ids, release: listing.release }), deadlineMs: CHANGE_DEADLINE_MS });
      status = response.status;
      answer = await response.json().catch(() => ({}));
    } catch {
      answer = { message: "The review app did not answer, so Prism cannot tell whether a harness changed. Open this section again to read the harnesses." };
    }
    busy.clear();
    holdAdvice(SECTION, false);
    if (status === 200 && Array.isArray(answer?.results)) {
      for (const result of answer.results) if (result?.id) results.set(result.id, result);
      if (answer.listing) take(answer.listing);
      render();
      return;
    }
    refusal = answer?.message || `The review app answered ${status}, so no harness changed.`;
    render();
  }
  root.addEventListener("click", (event) => {
    const button = event.target.closest?.("prism-button[data-harness-change], prism-button[data-harness-all]");
    if (!button || button.hasAttribute("disabled") || !root.contains(button) || !listing) return;
    if (button.hasAttribute("data-harness-all")) void change(harnessesOf(listing).filter(offers).map((harness) => harness.id));
    else void change([button.closest("[data-harness]")?.dataset.harness].filter(Boolean));
  });
  return {
    refresh,
    /** Whether the section has something to show: a listing, a failure, or the read-only notice. */
    ready: () => !canWrite() || listing !== null || failure !== null
  };
}
export {
  createHarnesses,
  harnessAdvice,
  namesText
};
