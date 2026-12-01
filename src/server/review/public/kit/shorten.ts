// The shared shortening observer: a kit element that shows one line of text ends text that does not fit with an ellipsis in CSS,
// and this observer marks it `shortened` while it does, so the tooltip can show the full text and a static element joins the Tab order to reach it.

const watched = new Map();
// The host each observed element belongs to, its text element or itself, so a resize finds its host at once rather than by a walk over every watched host.
const hostOf = new WeakMap<any, any>();
let resizes: any = null;
let mutations: any = null;

// Whether a watched host's text does not fit now, which reads layout and changes nothing.
function reading(host: any) {
  const entry = watched.get(host);
  if (!entry) return null;
  const { text } = entry;
  // Text that a content-visibility ancestor skips, such as a tree row out of view, is not read, since reading it would lay that row out;
  // its own resize reports it again once it comes into view.
  if (text.checkVisibility?.({ contentVisibilityAuto: true }) === false && text.isConnected) return null;
  return text.isConnected && text.clientWidth > 0 && text.scrollWidth > text.clientWidth;
}

function measure(host: any) {
  apply(host, reading(host));
}

// Marks a host by a reading taken before, so many hosts are read in one pass and then written in one, and a resize forces one layout, not one per host.
function apply(host: any, shortened: any) {
  const entry = watched.get(host);
  if (!entry || shortened === null) return;
  const { focusable } = entry;
  if (shortened !== host.hasAttribute("shortened")) {
    if (shortened) host.setAttribute("shortened", "");
    else host.removeAttribute("shortened");
  }
  // An element that is not focusable already joins the Tab order while shortened, so a keyboard user can reach its full text.
  const joins = shortened && !focusable();
  if (joins && !host.hasAttribute("tabindex")) {
    host.setAttribute("tabindex", "0");
    entry.added = true;
  } else if (!joins && entry.added) {
    host.removeAttribute("tabindex");
    entry.added = false;
  }
}

/**
 * Watches `text`, the element of `host`'s shadow root that holds its one line of text, and keeps `shortened` on `host` in step with it.
 * `focusable` tells whether the host already takes focus some other way.
 */
export function watchShortening(host: any, text: any, { focusable = () => false }: any = {}) {
  if (!globalThis.ResizeObserver || !globalThis.MutationObserver) return;
  resizes ??= new ResizeObserver((entries) => {
    const hosts = new Set<any>();
    for (const entry of entries) {
      const owner = hostOf.get(entry.target);
      if (owner && watched.has(owner)) hosts.add(owner);
    }
    const readings = [...hosts].map((owner) => [owner, reading(owner)]);
    for (const [owner, shortened] of readings) apply(owner, shortened);
  });
  if (!mutations) globalThis.document?.fonts?.addEventListener?.("loadingdone", () => {
    for (const host of watched.keys()) measure(host);
  });
  mutations ??= new MutationObserver((records) => {
    const hosts = new Set();
    for (const record of records) {
      for (let node = record.target; node; node = node.parentNode ?? (node as any).host) {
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

/** Measures a watched host again, such as after its content or its mode changed. */
export function remeasure(host: string) {
  measure(host);
}

/** Stops watching a host that left the document. */
export function unwatchShortening(host: any) {
  const entry = watched.get(host);
  if (!entry) return;
  resizes?.unobserve(entry.text);
  resizes?.unobserve(host);
  if (entry.added) host.removeAttribute("tabindex");
  watched.delete(host);
}
