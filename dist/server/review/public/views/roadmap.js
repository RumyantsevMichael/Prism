// Generated from src/server/review/public/views/roadmap.ts by scripts/native-build/compile.mjs.
import { applyWidths, stateBadge } from "./entities.js";
import { isExpired } from "./claim-index.js";
import { claimAttributes } from "./claims.js";
import { enablePanZoom, graphCard, renderGraph } from "./graph.js";
import { bindLinks, card, emptyNote, escapeHtml, plural, status } from "./util.js";
import { preference, setPreference } from "../kit/preferences.js";
const ROADMAP_VIEWS = Object.freeze([["board", "Board"], ["list", "List"], ["graph", "Graph"]]);
const ROADMAP_GROUPINGS = Object.freeze([["band", "Band"], ["status", "Status"]]);
const LANES = Object.freeze([["now", "Now"], ["next", "Next"], ["later", "Later"], ["parked", "Parked"]]);
function laneHeading(root, lane) {
  return LANES.some(([name]) => name === lane) ? root.querySelector(`#roadmap-band-${lane}`) : null;
}
function initiativeLink(id, title) {
  return `<a class="title-link" href="./review?artifact=${encodeURIComponent(`initiative:${id}`)}" data-artifact="initiative:${escapeHtml(id)}">${escapeHtml(title)}</a>`;
}
const names = (ids, titles) => ids.map((id) => titles.get(id) ?? id).join(", ");
function dependencyIcons(item, titles) {
  const icon = (kind, ids, word) => ids.length ? `<prism-chip interactive class="roadmap-dep" data-related="${escapeHtml(ids.join(" "))}" data-related-word="${word}" label="${word} ${escapeHtml(names(ids, titles))}"><prism-icon slot="start" name="${kind}" size="xs"></prism-icon>${ids.length}</prism-chip>` : "";
  const icons = icon("needs", item.requires, "Needs") + icon("unblocks", item.requiredBy, "Unblocks");
  return icons ? `<span class="roadmap-deps">${icons}</span>` : "";
}
function dependencyLinks(item, titles) {
  const line = (kind, ids, word) => ids.length ? `<span class="roadmap-rel"><prism-icon name="${kind}" size="xs"></prism-icon><span class="roadmap-rel-word">${word}</span> ${ids.map((id) => `<a href="./review?artifact=${encodeURIComponent(`initiative:${id}`)}" data-artifact="initiative:${escapeHtml(id)}">${escapeHtml(titles.get(id) ?? id)}</a>`).join(", ")}</span>` : "";
  const lines = line("needs", item.requires, "needs") + line("unblocks", item.requiredBy, "unblocks");
  return lines ? `<span class="roadmap-rels">${lines}</span>` : "";
}
function signalChip(tone, icon, text, tip) {
  return `<prism-chip tone="${tone}" tip="${escapeHtml(tip)}"><prism-icon slot="start" name="${icon}" size="xs"></prism-icon>${escapeHtml(text)}</prism-chip>`;
}
function unmetChip(item) {
  const unmet = item.state === "emerging" ? item.workItem?.unmet ?? [] : [];
  if (!unmet.length) return "";
  return signalChip("warning", "gate", unmet.length === 1 ? "Readiness check open" : `${unmet.length} readiness checks open`, `Not ready for design yet: ${unmet.map(unmetText).join(" ")}`);
}
function unmetText(condition) {
  if (condition.code === "no_approved_requirement") return "It cites no Approved requirement file.";
  if (condition.code === "requirement_not_approved") return `${condition.path} is ${condition.status ?? "missing"}, not Approved.`;
  if (condition.code === "draft_adr_nonconforming") return `${condition.path} is a Draft ADR that breaks the ADR format.`;
  if (condition.code === "question_unanswered") return `A question it cannot be ready without has no answer: ${condition.text}`;
  if (condition.code === "not_confirmed") return "Nobody has confirmed that it is ready.";
  return String(condition.code ?? "");
}
function signals(item) {
  const parts = [unmetChip(item)];
  if (item.readyToShip && item.state !== "shipped") parts.push(signalChip("success", "check-circle", "Ready to ship", "Every slice is done; only the ship decision remains"));
  if (item.findings?.blocking) parts.push(signalChip("danger", "eye", plural(item.findings.blocking, "blocking finding"), "Review findings that stop this initiative from shipping"));
  else if (item.findings?.unresolved) parts.push(signalChip("warning", "eye", plural(item.findings.unresolved, "open finding"), "Review findings still open"));
  if (item.active?.length) parts.push(signalChip("info", "agent", plural(item.active.length, "active slice"), "Slices being designed or built now"));
  if (item.diagnostics?.length) parts.push(signalChip("danger", "warning", "Record problem", item.diagnostics.map((entry) => entry.message).join(" ")));
  const chips = parts.join("");
  return chips ? `<span class="roadmap-item-signals">${chips}</span>` : "";
}
function claimStack(claims = []) {
  if (!claims.length) return "";
  const now = Date.now();
  const live = claims.filter((claim) => !isExpired(claim, now));
  const expired = claims.length - live.length;
  const counts = [live.length ? `${live.length} working` : "", expired ? `${expired} ${expired === 1 ? "claim" : "claims"} expired` : ""].filter(Boolean);
  return `<div class="claim-stack"><span class="avatar-stack">${[...live, ...claims.filter((claim) => isExpired(claim, now))].map((claim) => `<prism-claim variant="avatar"${claimAttributes(claim)}></prism-claim>`).join("")}</span><span class="claim-counts">${counts.map((text, index) => `<span class="${index && expired ? "is-expired" : ""}">${text}</span>`).join('<span aria-hidden="true"> \xB7 </span>')}</span></div>`;
}
const ARCHIVED = /* @__PURE__ */ new Set(["shipped", "superseded"]);
const CLOSED = /* @__PURE__ */ new Set(["killed", "merged", "split"]);
function visibleItems(data, archive) {
  const open = data.items.filter((item) => !CLOSED.has(item.state));
  return archive ? open : open.filter((item) => !ARCHIVED.has(item.state));
}
const BAND_HINTS = { Now: "being built", Next: "designed next", Later: "envisioned", Parked: "not planned", Shipped: "done" };
const STATE_NAMES = Object.freeze({ "in-progress": "In progress", planned: "Planned", envisioned: "Envisioned", emerging: "Emerging", shipped: "Shipped", superseded: "Superseded" });
const STATUS_GROUPS = [["in-progress", "In progress"], ["planned", "Planned"], ["envisioned", "Envisioned"], ["shipped", "Shipped"], ["superseded", "Superseded"]];
const GROUPED_STATES = Object.freeze({ envisioned: ["envisioned", "emerging"] });
function sliceBar(item) {
  const slices = item.slices ?? [];
  if (!slices.length || item.state === "envisioned" || item.state === "emerging") return "";
  const done = slices.filter((slice) => slice.status === "done").length;
  const started = slices.filter((slice) => slice.status !== "not-started").length;
  const label = done || started ? `${done} of ${slices.length} done` : `0 of ${slices.length} started`;
  const counts = /* @__PURE__ */ new Map();
  for (const slice of slices) counts.set(slice.status, (counts.get(slice.status) ?? 0) + 1);
  const tip = [...counts].map(([value, count]) => `${count} ${value.replace(/-/g, " ")}`).join(" \xB7 ");
  const titles = slices.map((slice) => String(slice.title ?? slice.slug ?? "").replace(/\s+/g, " ")).join("&#10;");
  return `<prism-slice-bar statuses="${escapeHtml(slices.map((slice) => slice.status).join(","))}" titles="${titles.split("&#10;").map(escapeHtml).join("&#10;")}" label="${label}" tip="${escapeHtml(tip)}"></prism-slice-bar>`;
}
function cardFoot(item, titles) {
  const holders = item.claims?.length ? claimStack(item.claims) : item.slices?.length && (item.state === "planned" || item.state === "in-progress") ? "<span>Nobody holds a slice yet</span>" : "";
  const end = dependencyIcons(item, titles);
  return holders || end ? `<footer class="roadmap-item-foot"><span class="roadmap-item-foot-start">${holders}</span>${end}</footer>` : "";
}
function boardCard(item, titles, rank, grouping) {
  const lead = grouping === "status" ? `<prism-chip>${escapeHtml(item.band)}</prism-chip>` : `<span class="item-rank"><span aria-hidden="true">#${rank}</span><span class="sr-only">Priority ${rank} in ${escapeHtml(item.band)}</span></span>`;
  return `<article class="initiative-item roadmap-item state-${escapeHtml(item.state)}" data-initiative="${escapeHtml(item.id)}" aria-labelledby="roadmap-item-${escapeHtml(item.id)}">
    <header class="roadmap-item-top">${lead}${item.pillar ? `<span class="roadmap-item-area">${escapeHtml(item.pillar)}</span>` : ""}${stateBadge(item.state)}</header>
    <h3 class="item-title" id="roadmap-item-${escapeHtml(item.id)}">${initiativeLink(item.id, item.title)}</h3>
    <p class="item-intent">${escapeHtml(item.intent)}</p>
    ${sliceBar(item)}
    ${signals(item)}
    ${cardFoot(item, titles)}
  </article>`;
}
function groups(data, archive, grouping) {
  const items = visibleItems(data, archive);
  if (grouping === "status") {
    return STATUS_GROUPS.filter(([value]) => archive || !ARCHIVED.has(value)).map(([value, name]) => ({
      key: value,
      name,
      hint: "by band, then priority",
      glyph: status(value, { glyphOnly: true, attributes: ' aria-hidden="true"' }),
      members: items.filter((item) => (GROUPED_STATES[value] ?? [value]).includes(item.state))
    }));
  }
  const bands = archive ? data.bands : data.bands.filter((band) => band !== "Shipped");
  return bands.map((band) => ({ key: band.toLowerCase(), name: band, hint: BAND_HINTS[band] ?? "", glyph: "", members: items.filter((item) => item.band === band && item.state !== "superseded"), parked: band === "Parked" }));
}
function board(data, titles, archive, collapsed, grouping) {
  const superseded = archive && grouping === "band" ? data.items.filter((item) => item.state === "superseded") : [];
  const lanes = groups(data, archive, grouping).map((group) => {
    const open = !collapsed.has(group.name);
    const id = `roadmap-band-${group.key}`;
    const hint = group.hint ? `<span class="roadmap-band-hint">${escapeHtml(group.hint)}</span>` : "";
    const toggle = `<prism-button class="roadmap-band-toggle" variant="ghost" size="sm" data-lane="${escapeHtml(group.name)}" label="${open ? "Collapse" : "Expand"} ${escapeHtml(group.name)}" aria-expanded="${open}"><prism-icon name="${open ? "chevron-down" : "chevron-right"}" size="xs"></prism-icon></prism-button>`;
    const classes = `roadmap-band band-${group.key}${group.parked ? " is-parked" : ""}${group.members.length ? "" : " has-none"}`;
    const head = `${group.glyph}<h2 class="roadmap-band-name" id="${id}">${escapeHtml(group.name)}</h2><prism-badge tone="neutral">${group.members.length}</prism-badge>${hint}`;
    if (!group.members.length) {
      return `<section class="${classes}" aria-labelledby="${id}">
      <header class="roadmap-band-head">${head}<span class="roadmap-band-none muted">No initiatives</span></header>
    </section>`;
    }
    return `<section class="${classes}" aria-labelledby="${id}">
      <header class="roadmap-band-head">${head}${toggle}</header>
      <div class="roadmap-band-items"${open ? "" : " hidden"}>${group.members.map((item, index) => boardCard(item, titles, index + 1, grouping)).join("")}</div>
    </section>`;
  }).join("");
  return `<div class="roadmap-board">${lanes}</div>
  ${superseded.length ? card("Superseded", `<prism-disclosure summary="${escapeHtml(plural(superseded.length, "initiative"))}"><ul class="row-list">${superseded.map((item) => `<li>${initiativeLink(item.id, item.title)} \u2192 ${initiativeLink(item.decision.by, titles.get(item.decision.by) ?? item.decision.by)}: ${escapeHtml(item.decision.reason ?? "")}</li>`).join("")}</ul></prism-disclosure>`) : ""}`;
}
function list(data, titles, archive, grouping) {
  const head = `<div class="prism-lib-row is-head" aria-hidden="true"><span>Initiative</span><span>${grouping === "status" ? "Band" : "Status"}</span><span>Progress</span><span>Signals</span></div>`;
  const rows = groups(data, archive, grouping).filter((group) => group.members.length).map((group) => `<div class="prism-lib-group"><h3 class="prism-lib-group-name">${escapeHtml(group.name)} <prism-badge tone="neutral">${group.members.length}</prism-badge></h3>${group.hint ? `<span class="prism-lib-group-source">${escapeHtml(group.hint)}</span>` : ""}</div>${group.members.map((item, index) => `<div class="prism-lib-row" data-initiative="${escapeHtml(item.id)}">
    <span class="prism-lib-title roadmap-list-title">${grouping === "band" ? `<span class="item-rank muted">#${index + 1}</span>` : ""}<span class="roadmap-list-text">${initiativeLink(item.id, item.title)}<span class="prism-lib-cell is-detail">${escapeHtml(item.intent)}</span>${dependencyLinks(item, titles)}</span></span>
    <span class="prism-lib-cell">${grouping === "status" ? escapeHtml(item.band) : stateBadge(item.state)}</span>
    <span class="prism-lib-cell">${sliceBar(item) || '<span class="muted">no slices</span>'}</span>
    <span class="prism-lib-cell roadmap-list-signals">${signals(item)}${claimStack(item.claims)}</span>
  </div>`).join("")}`).join("");
  return `<prism-lib-table class="roadmap-list">${head}${rows || '<p class="prism-lib-nothing">The roadmap has no open initiatives.</p>'}</prism-lib-table>`;
}
async function graph(container, data, ctx, titles, archive) {
  const items = visibleItems(data, archive);
  const shown = new Set(items.map((item) => item.id));
  const section = graphCard({ title: plural(items.length, "initiative"), eyebrow: "Prerequisite \u2192 dependent", legend: '<span class="legend-hint">Click an initiative to open it \xB7 Drag to pan</span>' });
  container.appendChild(section);
  const viewport = section.querySelector(".graph-viewport");
  if (!items.length) {
    viewport.innerHTML = emptyNote("The roadmap has no open initiatives.");
    return;
  }
  const nodes = items.map((item) => ({
    id: item.id,
    title: item.title,
    subtitle: `${item.band} \xB7 ${STATE_NAMES[item.state] ?? item.state}${item.progress ? ` \xB7 ${item.progress.done}/${item.progress.leaves}` : ""}`,
    tooltip: item.intent,
    cluster: item.state === "superseded" ? "Superseded" : item.band,
    className: `initiative-node state-${item.state}`
  }));
  const edges = items.flatMap((item) => item.requires.filter((target) => shown.has(target)).map((target) => ({ from: target, to: item.id, className: "requires-edge" })));
  await renderGraph(viewport, { label: "Initiative dependencies", nodes, edges }, { onSelect: (id, options) => ctx.openArtifact(`initiative:${id}`, options), clusterLabels: new Map([...data.bands, "Superseded"].map((band) => [band, band])) });
  enablePanZoom(section, ctx.state.graph ??= {});
}
function bindDependencies(root, items, ctx) {
  const boardRoot = root.querySelector(".roadmap-board");
  if (!boardRoot) return;
  let pinned = null;
  const byId = new Map(items.map((item) => [item.id, item]));
  if (typeof document !== "undefined") for (const old of document.querySelectorAll("prism-hover-card.roadmap-related")) old.remove();
  const hover = typeof document === "undefined" ? null : document.createElement("prism-hover-card");
  let shownFor = null;
  let leaving = null;
  if (hover) {
    hover.hidden = true;
    hover.classList.add("roadmap-related");
    document.body.append(hover);
    hover.addEventListener("pointerenter", () => clearTimeout(leaving));
    hover.addEventListener("pointerleave", () => hideSoon());
    hover.addEventListener("click", (event) => {
      if (event.target.closest?.("a[data-artifact]")) hideNow();
    });
  }
  const showCard = (chip) => {
    if (!hover) return;
    clearTimeout(leaving);
    if (shownFor === chip && !hover.hidden) return;
    shownFor = chip;
    const ids = (chip.dataset.related ?? "").split(" ").filter(Boolean);
    const body = document.createElement("div");
    body.className = "roadmap-related-body";
    const word = chip.dataset.relatedWord ?? "";
    body.innerHTML = `<p class="roadmap-related-head">${escapeHtml(word)} ${plural(ids.length, "initiative")}</p><div class="roadmap-related-list">${ids.map((id) => {
      const item = byId.get(id);
      return `<a class="roadmap-related-entry" href="./review?artifact=${encodeURIComponent(`initiative:${id}`)}" data-artifact="initiative:${escapeHtml(id)}"><span class="roadmap-related-title">${escapeHtml(item?.title ?? id)}</span>${item?.state ? stateBadge(item.state) : ""}</a>`;
    }).join("")}</div><p class="roadmap-related-hint">Press ${escapeHtml(word)} to keep them marked on the board.</p>`;
    hover.replaceContent(body);
    bindLinks(hover, ctx);
    hover.showAt(chip);
  };
  const hideNow = () => {
    clearTimeout(leaving);
    if (hover) hover.hidden = true;
    shownFor = null;
    mark(pinned);
  };
  const hideSoon = () => {
    clearTimeout(leaving);
    leaving = setTimeout(() => {
      if (hover?.matches(":hover") || shownFor?.matches(":hover")) return;
      hideNow();
    }, 150);
  };
  const mark = (chip) => {
    const related = new Set((chip?.dataset.related ?? "").split(" ").filter(Boolean));
    const from = chip?.closest("[data-initiative]")?.dataset.initiative ?? null;
    boardRoot.classList.toggle("is-tracing", Boolean(chip));
    for (const item of boardRoot.querySelectorAll("[data-initiative]")) {
      const id = item.dataset.initiative;
      item.classList.toggle("is-related", Boolean(chip) && related.has(id));
      item.classList.toggle("is-source", Boolean(chip) && id === from);
    }
  };
  for (const chip of boardRoot.querySelectorAll(".roadmap-dep")) {
    const show = () => mark(chip);
    const hide = () => mark(pinned);
    chip.addEventListener("pointerenter", () => {
      show();
      showCard(chip);
    });
    chip.addEventListener("focusin", show);
    chip.addEventListener("pointerleave", () => {
      if (!hover) return hide();
      hideSoon();
    });
    chip.addEventListener("focusout", hide);
    chip.setAttribute("pressed", "false");
    chip.addEventListener("click", () => {
      if (pinned && pinned !== chip) pinned.setAttribute("pressed", "false");
      pinned = pinned === chip ? null : chip;
      chip.setAttribute("pressed", String(pinned === chip));
      mark(pinned ?? chip);
    });
  }
}
function toolbar(view, archived) {
  const segmented = (label, value, options) => `<prism-segmented label="${label}" value="${value}" data-roadmap-${label === "View" ? "view" : "group"}>${options.map(([name, text]) => `<span value="${name}">${text}</span>`).join("")}</prism-segmented>`;
  const grouping = view.mode === "graph" ? "" : `<span class="roadmap-toolbar-group"><span class="roadmap-toolbar-label" aria-hidden="true">Group by</span>${segmented("Group by", view.grouping, ROADMAP_GROUPINGS)}</span>`;
  return `<div class="roadmap-toolbar" role="toolbar" aria-label="Roadmap view">
    ${segmented("View", view.mode, ROADMAP_VIEWS)}
    ${grouping}
    <span class="roadmap-toolbar-group"><span class="roadmap-toolbar-label" aria-hidden="true">Show</span><prism-segmented label="Show" value="${view.archive ? "all" : "open"}" data-roadmap-show><span value="open">Open</span><span value="all">All, with ${archived} shipped or superseded</span></prism-segmented></span>
  </div>`;
}
function questionsChip(count) {
  if (!count) return '<prism-chip class="roadmap-questions-count" tip="The roadmap has no open questions"><prism-icon slot="start" name="question" size="xs"></prism-icon>No open questions</prism-chip>';
  return `<prism-chip interactive tone="accent" class="roadmap-questions-count" data-artifact="attention:roadmap-questions" tip="Open the roadmap questions in Attention"><prism-icon slot="start" name="question" size="xs"></prism-icon>${plural(count, "open question")} in Attention</prism-chip>`;
}
async function render(container, entity, ctx) {
  const data = entity.data;
  const lane = LANES.find(([name]) => name === ctx.lane)?.[1] ?? null;
  const view = {
    mode: lane ? "board" : preference("roadmap.view"),
    grouping: lane ? "band" : preference("roadmap.groupBy"),
    archive: preference("roadmap.showArchived"),
    collapsedLanes: preference("roadmap.collapsedLanes")
  };
  if (lane) view.collapsedLanes = view.collapsedLanes.filter((band) => band !== lane);
  const archived = data.items.filter((item) => ARCHIVED.has(item.state)).length;
  const open = data.items.filter((item) => !CLOSED.has(item.state));
  const titles = new Map(data.items.map((item) => [item.id, item.title]));
  const missing = data.error ? `<p class="error">${escapeHtml(data.error)}</p>` : !data.exists ? `<p>No roadmap record exists yet.</p><p class="muted">Run <code>setup</code> to create or migrate it.</p>` : !data.valid ? `<p class="error">The roadmap record is invalid: ${escapeHtml(data.errors.join(" "))}</p>` : "";
  const counts = Object.fromEntries(["in-progress", "planned", "envisioned", "emerging", "shipped"].map((state) => [state, open.filter((item) => item.state === state).length]));
  const metric = (count, label, state = "") => `<span class="roadmap-metric">${state ? status(state, { glyphOnly: true, attributes: ' aria-hidden="true"' }) : ""}<strong>${count}</strong> <span>${label}</span></span>`;
  container.innerHTML = `
    ${missing ? `<prism-panel class="view-section summary-block">${missing}</prism-panel>` : ""}
    <div class="roadmap-meta">
      <div class="roadmap-metrics" aria-label="Initiatives by state">
        ${metric(open.length, open.length === 1 ? "initiative" : "initiatives")}
        ${metric(counts["in-progress"], "in progress", "in-progress")}
        ${metric(counts.planned, "planned", "planned")}
        ${metric(counts.envisioned, "envisioned", "envisioned")}
        ${counts.emerging ? metric(counts.emerging, "emerging", "emerging") : ""}
        ${metric(counts.shipped, "shipped", "shipped")}
      </div>
      ${questionsChip(data.openQuestions?.length ?? 0)}
    </div>
    ${toolbar(view, archived)}
    <div data-roadmap-body></div>
    ${data.unlisted?.length ? card("Initiatives not on the roadmap", `<p class="muted">These plans folders have an initiative record but no roadmap entry.</p><ul class="row-list">${data.unlisted.map((id) => `<li>${initiativeLink(id, id)}</li>`).join("")}</ul>`, { eyebrow: "Needs prioritization" }) : ""}`;
  const body = container.querySelector("[data-roadmap-body]");
  if (view.mode === "graph") {
    await graph(body, data, ctx, titles, view.archive);
  } else {
    body.innerHTML = view.mode === "list" ? list(data, titles, view.archive, view.grouping) : board(data, titles, view.archive, new Set(view.collapsedLanes), view.grouping);
  }
  for (const toggle of container.querySelectorAll("[data-lane]")) {
    toggle.addEventListener("click", () => {
      const lanes = new Set(view.collapsedLanes);
      const band = toggle.dataset.lane;
      const open2 = lanes.has(band);
      if (open2) lanes.delete(band);
      else lanes.add(band);
      view.collapsedLanes = [...lanes];
      void setPreference("roadmap.collapsedLanes", view.collapsedLanes).catch(() => {
      });
      toggle.closest(".roadmap-band").querySelector(".roadmap-band-items").hidden = !open2;
      toggle.setAttribute("aria-expanded", String(open2));
      toggle.setAttribute("label", `${open2 ? "Collapse" : "Expand"} ${band}`);
      toggle.querySelector("prism-icon").setAttribute("name", open2 ? "chevron-down" : "chevron-right");
    });
  }
  const choose = (key, value) => {
    void setPreference(key, value).catch(() => ctx.showToast?.("The view changed here, but the review app could not store the choice."));
    ctx.rerender();
  };
  container.querySelector("[data-roadmap-view]").addEventListener("change", (event) => {
    if (ROADMAP_VIEWS.some(([name]) => name === event.detail?.value)) choose("roadmap.view", event.detail.value);
  });
  container.querySelector("[data-roadmap-group]")?.addEventListener("change", (event) => {
    if (ROADMAP_GROUPINGS.some(([name]) => name === event.detail?.value)) choose("roadmap.groupBy", event.detail.value);
  });
  container.querySelector("[data-roadmap-show]").addEventListener("change", (event) => {
    const value = event.detail?.value;
    if ((value === "all" || value === "open") && value === "all" !== view.archive) choose("roadmap.showArchived", value === "all");
  });
  bindDependencies(container, data.items, ctx);
  applyWidths(container);
  bindLinks(container, ctx);
}
export {
  LANES,
  ROADMAP_GROUPINGS,
  ROADMAP_VIEWS,
  claimStack,
  initiativeLink,
  laneHeading,
  render,
  sliceBar,
  stateBadge,
  unmetText
};
