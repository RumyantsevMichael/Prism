// Generated from src/server/review/public/kit/shorten.ts by scripts/native-build/compile.mjs.
const watched = /* @__PURE__ */ new Map();
const hostOf = /* @__PURE__ */ new WeakMap();
let resizes = null;
let mutations = null;
function reading(host) {
  const entry = watched.get(host);
  if (!entry) return null;
  const { text } = entry;
  if (text.checkVisibility?.({ contentVisibilityAuto: true }) === false && text.isConnected) return null;
  return text.isConnected && text.clientWidth > 0 && text.scrollWidth > text.clientWidth;
}
function measure(host) {
  apply(host, reading(host));
}
function apply(host, shortened) {
  const entry = watched.get(host);
  if (!entry || shortened === null) return;
  const { focusable } = entry;
  if (shortened !== host.hasAttribute("shortened")) {
    if (shortened) host.setAttribute("shortened", "");
    else host.removeAttribute("shortened");
  }
  const joins = shortened && !focusable();
  if (joins && !host.hasAttribute("tabindex")) {
    host.setAttribute("tabindex", "0");
    entry.added = true;
  } else if (!joins && entry.added) {
    host.removeAttribute("tabindex");
    entry.added = false;
  }
}
function watchShortening(host, text, { focusable = () => false } = {}) {
  if (!globalThis.ResizeObserver || !globalThis.MutationObserver) return;
  resizes ??= new ResizeObserver((entries) => {
    const hosts = /* @__PURE__ */ new Set();
    for (const entry of entries) {
      const owner = hostOf.get(entry.target);
      if (owner && watched.has(owner)) hosts.add(owner);
    }
    const readings = [...hosts].map((owner) => [owner, reading(owner)]);
    for (const [owner, shortened] of readings) apply(owner, shortened);
  });
  if (!mutations) globalThis.document?.fonts?.addEventListener?.("loadingdone", () => {
    for (const host2 of watched.keys()) measure(host2);
  });
  mutations ??= new MutationObserver((records) => {
    const hosts = /* @__PURE__ */ new Set();
    for (const record of records) {
      for (let node = record.target; node; node = node.parentNode ?? node.host) {
        if (watched.has(node)) hosts.add(node);
      }
    }
    const readings = [...hosts].map((owner) => [owner, reading(owner)]);
    for (const [owner, shortened] of readings) apply(owner, shortened);
  });
  const previous = watched.get(host);
  if (previous) resizes.unobserve(previous.text);
  watched.set(host, { text, focusable, added: previous?.added ?? false });
  hostOf.set(text, host);
  hostOf.set(host, host);
  resizes.observe(text);
  resizes.observe(host);
  mutations.observe(host, { childList: true, characterData: true, subtree: true });
  requestAnimationFrame(() => measure(host));
}
function remeasure(host) {
  measure(host);
}
function unwatchShortening(host) {
  const entry = watched.get(host);
  if (!entry) return;
  resizes?.unobserve(entry.text);
  resizes?.unobserve(host);
  if (entry.added) host.removeAttribute("tabindex");
  watched.delete(host);
}
export {
  remeasure,
  unwatchShortening,
  watchShortening
};
