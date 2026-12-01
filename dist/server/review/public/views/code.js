// Generated from src/server/review/public/views/code.ts by scripts/native-build/compile.mjs.
import { highlightLines, languageOf } from "./highlight.js";
import { emptyState, escapeHtml } from "./util.js";
const RETRY_MS = 1e3;
const memory = {
  files: /* @__PURE__ */ new Map(),
  expanded: /* @__PURE__ */ new Set(),
  closed: /* @__PURE__ */ new Set(),
  versions: /* @__PURE__ */ new Map(),
  screen: "tree"
};
let page = null;
let pressed = false;
let held = null;
let releaseBound = false;
function scopeOf(ref) {
  let match = /^code:work\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9_-]+))?$/.exec(ref ?? "");
  if (match) return `work:${match[1]}${match[2] ? `/${match[2]}` : ""}`;
  match = /^code:branch\/([^/:\s]+)\/(\S+)$/.exec(ref ?? "");
  if (match) return `branch:${match[1]}/${match[2]}`;
  return "all";
}
function fileOf(ref) {
  const match = /^code:([^:/]+):(.+)$/.exec(ref ?? "");
  return match ? { repository: match[1], path: match[2] } : null;
}
const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const repositoryOf = (path) => path.split("/")[0];
const inRepository = (path) => path.split("/").slice(1).join("/");
const ancestorsOf = (path) => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"));
const lineName = (line) => `${line.repository} \xB7 ${line.branch}`;
async function read(url) {
  try {
    const response = await fetch(url, { cache: "no-store" });
    const json = await response.json().catch(() => null);
    return { status: response.status, json };
  } catch {
    return { status: 0, json: null };
  }
}
function narrowingTitle(ref, ctx) {
  const answer = ctx.codeAnswer?.();
  const scope = scopeOf(ref);
  const [kind, rest] = [scope.slice(0, scope.indexOf(":")), scope.slice(scope.indexOf(":") + 1)];
  if (answer && kind === "work") {
    const [initiative, slice] = rest.split("/");
    const work = answer.work?.find((item) => item.initiative === initiative);
    const title = slice ? work?.slices?.find((item) => item.slice === slice)?.title : work?.title;
    if (title) return title;
  }
  if (kind === "branch") {
    const at = rest.indexOf("/");
    return `${rest.slice(0, at)} \xB7 ${rest.slice(at + 1)}`;
  }
  return ctx.narrowingLabel?.(ref) ?? ref;
}
const icon = (name, slot = "start", size = "sm") => `<prism-icon slot="${slot}" name="${name}" size="${size}" aria-hidden="true"></prism-icon>`;
const flag = (text, tone = "is-warning") => `<span slot="end" class="prism-tree-flag ${tone}">${escapeHtml(text)}</span>`;
const avatar = (person, slot = "") => `<prism-avatar${slot ? ` slot="${slot}"` : ""} kind="${person.kind === "agent" ? "agent" : "person"}" name="${escapeHtml(person.name)}" size="sm"></prism-avatar>`;
const marks = (people) => people?.length ? `<span slot="end" class="code-place-people">${people.map((person) => avatar(person)).join("")}</span>` : "";
const quietNote = (text, retry, tone = "info") => `<prism-inline-note tone="${tone}" slot="end" class="code-place-note">${icon("info", "start", "xs")}<span>${escapeHtml(text)}</span><prism-button size="sm" variant="ghost" data-code-retry="${escapeHtml(retry)}">Try again</prism-button></prism-inline-note>`;
function badges(components) {
  return (components ?? []).map((component) => {
    const some = component.declaredOn?.length ? component.declaredOn : null;
    const count = some ? `<span slot="meta">${some.length === 1 ? "1 branch" : `${some.length} branches`}</span>` : "";
    const tip = some ? ` tip="${escapeHtml(`Declared only on ${some.join(", ")}`)}"` : "";
    return `<prism-chip slot="end" tone="neutral"${tip}>${icon("layers", "start", "xs")}${escapeHtml(component.name)}${count ? ` ${count}` : ""}</prism-chip>`;
  }).join("");
}
const badgeTips = (components) => (components ?? []).filter((component) => component.declaredOn?.length).map((component) => `${component.name} is declared only on ${component.declaredOn.join(", ")}`);
async function render(container, entity, ctx) {
  const repositories = entity.data?.repositories ?? [];
  if (!repositories.length) {
    page = null;
    container.innerHTML = emptyState("No repositories", "The workspace's store registers no code repository yet.");
    return;
  }
  const ref = ctx.path;
  const file = entity.data?.file ?? fileOf(ref);
  const narrowing = file ? ctx.codeNarrowing?.() ?? "code" : ref;
  if (file) {
    for (const folder of ancestorsOf(`${file.repository}/${file.path}`)) {
      memory.expanded.add(folder);
      memory.closed.delete(folder);
    }
  }
  memory.screen = file ? "file" : "tree";
  if (page) clearTimeout(page.retry);
  const previous = page?.cache ?? /* @__PURE__ */ new Map();
  page = { container, ctx, ref, narrowing, file, repositories: JSON.stringify(repositories), wanted: scopeOf(narrowing), scope: scopeOf(narrowing), unknown: false, cache: new Map(previous), generation: 0, syncing: null, retry: null };
  bind(page);
  await sync(page);
}
const showing = (current) => Boolean(current?.container.isConnected && !current.container.closest(".artifact-stage") && current.container.querySelector(":scope > .code-place"));
function openCodeFile(ref) {
  const file = fileOf(ref);
  if (!file || !showing(page) || (page.ctx.codeNarrowing?.() ?? "code") !== page.narrowing) return false;
  page.ref = ref;
  page.file = file;
  memory.screen = "file";
  for (const folder of ancestorsOf(`${file.repository}/${file.path}`)) {
    memory.expanded.add(folder);
    memory.closed.delete(folder);
  }
  draw(page);
  void sync(page);
  return true;
}
function showsCodeFile(ref, entity) {
  return showing(page) && page.ref === ref && page.repositories === JSON.stringify(entity?.data?.repositories ?? []);
}
function refreshCodePage() {
  if (!page || !page.container.isConnected) return;
  if (page.syncing) {
    page.again = true;
    return;
  }
  void sync(page, { fresh: true });
}
const query = (current, params) => `${new URLSearchParams({ ...params })}&${current.ctx.codeQuery?.() ?? ""}`;
const filesUrl = (current, folder) => `./api/code/files?${query(current, folder ? { scope: current.scope, folder } : { scope: current.scope })}`;
const chosenVersion = (current) => memory.versions.get(`${current.file.repository}:${current.file.path}`) ?? "first";
const versionsUrl = (current) => `./api/code/versions?${query(current, { scope: current.scope, repository: current.file.repository, path: current.file.path, diff: chosenVersion(current) })}`;
const checkoutUrl = (current) => `./api/artifact?ref=${encodeURIComponent(`code:${current.file.repository}:${current.file.path}`)}`;
const filesChoice = (current) => current.unknown ? "all" : memory.files.get(current.scope) ?? (current.scope === "all" ? "all" : "touched");
const answered = (entry) => entry?.status === 200 ? entry.json : null;
const failed = (entry) => entry?.status === 503;
const preparing = (entry) => entry?.status === 202 || entry?.status === 0;
const browsable = (entry) => entry.state !== "off" && !entry.error;
function neededListings(current, cache) {
  const top = answered(cache.get(filesUrl(current, null)));
  if (!top) return [];
  const touched = filesChoice(current) === "touched";
  const urls = [];
  const visit = (folder) => {
    const url = filesUrl(current, folder);
    urls.push(url);
    for (const entry of answered(cache.get(url))?.entries ?? []) {
      if (entry.type !== "folder") continue;
      if (touched && !entry.touched) continue;
      if (touched && !memory.closed.has(entry.path)) memory.expanded.add(entry.path);
      if (memory.expanded.has(entry.path)) visit(entry.path);
    }
  };
  for (const entry of top.entries) {
    if (!browsable(entry)) continue;
    if (touched && !memory.closed.has(entry.path)) memory.expanded.add(entry.path);
    if (touched || memory.expanded.has(entry.path)) visit(entry.path);
  }
  return urls;
}
function openVersion(versions) {
  const id = versions.diff?.version;
  const bases = versions.bases.map((base) => ({ ...base, id: `base:${base.branch}`, base: true }));
  return [...bases, ...versions.versions].find((item) => item.id === id) ?? null;
}
function neededUrls(current, cache) {
  const urls = [filesUrl(current, null), ...neededListings(current, cache)];
  if (current.file) {
    const url = versionsUrl(current);
    urls.push(url);
    if (cache.get(url)?.json?.code === "code_off") urls.push(checkoutUrl(current));
  }
  return urls;
}
async function sync(current, { fresh = false } = {}) {
  const generation = ++current.generation;
  clearTimeout(current.retry);
  const cache = fresh ? /* @__PURE__ */ new Map() : current.cache;
  const shown = fresh ? new Map(current.cache) : cache;
  if (fresh) {
    current.scope = current.wanted;
    current.unknown = false;
  }
  let finish;
  current.syncing = new Promise((resolve) => {
    finish = resolve;
  });
  try {
    for (let round = 0; round < 32; round += 1) {
      const missing = neededUrls(current, cache).filter((url) => !cache.has(url));
      if (!missing.length) break;
      const results = await Promise.all(missing.map(read));
      if (generation !== current.generation) return;
      missing.forEach((url, index) => {
        cache.set(url, results[index]);
        if (shown !== cache && !(preparing(results[index]) && answered(shown.get(url)))) shown.set(url, results[index]);
      });
      const top = cache.get(filesUrl(current, null));
      if (top?.status === 404 && top.json?.code === "scope_unknown" && current.scope !== "all") {
        current.unknown = true;
        current.scope = "all";
      }
      current.cache = shown;
      draw(current);
    }
    if (generation !== current.generation) return;
    current.cache = cache;
    draw(current);
    if ([...cache.values()].some(preparing)) {
      current.retry = setTimeout(() => {
        for (const [url, entry] of current.cache) if (preparing(entry)) current.cache.delete(url);
        void sync(current);
      }, RETRY_MS);
    }
  } finally {
    if (generation === current.generation) current.syncing = null;
    finish();
    if (current.again && generation === current.generation) {
      current.again = false;
      void sync(current, { fresh: true });
    }
  }
}
function treeHtml(current) {
  const cache = current.cache;
  const top = cache.get(filesUrl(current, null));
  if (!top) return `<prism-spinner label="Reading the files of every repository"></prism-spinner>`;
  if (preparing(top)) return `<p class="code-place-none"><prism-spinner label="Prism is reading the branches"></prism-spinner> Prism is reading the branches of every repository.</p>`;
  if (!answered(top)) return emptyState("No files to show", top.json?.message ?? "The review app could not read the repositories' files.");
  const touched = filesChoice(current) === "touched";
  const items = (folder, depth) => {
    const listing = cache.get(filesUrl(current, folder));
    if (!listing || preparing(listing)) return `<prism-tree-item label="Loading\u2026" value="" data-code-placeholder></prism-tree-item>`;
    const entries = answered(listing)?.entries ?? [];
    return entries.map((entry) => {
      if (touched && !(entry.type === "folder" ? entry.touched : entry.change)) return "";
      return entry.type === "folder" ? folderHtml(entry, depth) : fileHtml2(entry);
    }).join("");
  };
  const folderHtml = (entry, depth) => {
    const listing = cache.get(filesUrl(current, entry.path));
    const open = memory.expanded.has(entry.path);
    const note = failed(listing) ? quietNote("Prism could not read this folder just now.", entry.path) : "";
    const tips = badgeTips(entry.components);
    const tip = tips.length ? ` tip="${escapeHtml([nameOf(entry.path), ...tips].join(" \xB7 "))}"` : "";
    const children = failed(listing) ? "" : open ? items(entry.path, depth + 1) : `<prism-tree-item label="Loading\u2026" value="" data-code-placeholder></prism-tree-item>`;
    return `<prism-tree-item label="${escapeHtml(nameOf(entry.path))}" value="${escapeHtml(entry.path)}" data-code-folder="${escapeHtml(entry.path)}"${open ? " expanded" : ""}${tip}>${icon("tree")}${badges(entry.components)}${open ? "" : marks(entry.people)}${note}${children}</prism-tree-item>`;
  };
  const fileHtml2 = (entry) => {
    const change = entry.change;
    const word = !change ? "" : change.kind === "new" ? flag("New", "is-muted") : change.kind === "removed" ? flag("Removed", "is-muted") : flag(`${change.versions} versions`);
    const ref = `code:${repositoryOf(entry.path)}:${inRepository(entry.path)}`;
    const href = current.ctx.pageHref?.(ref);
    return `<prism-tree-item label="${escapeHtml(nameOf(entry.path))}" value="${escapeHtml(entry.path)}" data-code-file="${escapeHtml(ref)}"${href ? ` href="${escapeHtml(href)}"` : ""}>${icon("file")}${word}${marks(entry.people)}</prism-tree-item>`;
  };
  const writable = current.ctx.canWrite?.() ?? false;
  const rows = answered(top).entries.map((entry) => {
    const name = entry.path;
    const root = browsable(entry) ? cache.get(filesUrl(current, name)) : null;
    const rootEntries = answered(root)?.entries ?? null;
    if (touched && !entry.error && !rootEntries?.some((child) => child.type === "folder" ? child.touched : child.change)) return "";
    const open = memory.expanded.has(name);
    let end = "";
    let children = "";
    let tip = "";
    if (entry.error) end = quietNote(`Prism could not read ${name} just now.`, `repository:${name}`);
    else if (entry.state === "off") end = `${flag("Off", "is-muted")}${writable ? `<prism-button slot="end" size="sm" variant="ghost" data-code-on="${escapeHtml(name)}">Turn code content on</prism-button>` : ""}`;
    else {
      end = badges(entry.components);
      if (entry.state === "unreachable") {
        end += flag("Unreachable");
        tip = [name, "Unreachable", entry.message].filter(Boolean).join(" \xB7 ");
      }
      if (failed(root)) end += quietNote(`Prism could not read ${name} just now.`, name);
      else if (preparing(root) && open) end += `<prism-spinner slot="end" label="Prism is reading the branches of ${escapeHtml(name)}"></prism-spinner>`;
      children = failed(root) || root?.status === 404 ? "" : open ? items(name, 1) : `<prism-tree-item label="Loading\u2026" value="" data-code-placeholder></prism-tree-item>`;
    }
    const tips = badgeTips(entry.components);
    if (!tip && tips.length) tip = [name, ...tips].join(" \xB7 ");
    return `<prism-tree-item label="${escapeHtml(name)}" value="${escapeHtml(name)}" data-code-repository="${escapeHtml(name)}"${children && open ? " expanded" : ""}${tip ? ` tip="${escapeHtml(tip)}"` : ""}>${icon("code")}${end}${children}</prism-tree-item>`;
  }).join("");
  const tree = `<prism-tree label="Files of every repository" data-code-tree folders>${rows}</prism-tree>`;
  return rows ? tree : `${tree}<p class="code-place-none">No file that this work changes is on a pushed branch yet. All files shows every file.</p>`;
}
const versionLabel = (version) => version.base ? version.branch : version.owners?.[0]?.title ?? lineName(version.branches[0]);
const ranges = (list) => list.map(([from, to]) => `${from}\u2013${to}`).join(", ");
function chipsHtml(versions, open) {
  const chips = [
    ...versions.bases.map((base) => {
      const id = `base:${base.branch}`;
      return `<prism-chip interactive pressed="${open.id === id}" data-code-version="${escapeHtml(id)}" tip="${escapeHtml(`The file on ${base.branch}`)}">${icon("check", "start", "xs")}${escapeHtml(base.branch)} <span slot="meta">base</span></prism-chip>`;
    }),
    ...versions.versions.map((version) => {
      const who = version.owners?.length ? { kind: "agent", name: version.owners[0].agent } : version.people?.[0] ?? null;
      const delta = version.added === null || version.added === void 0 ? "" : `<prism-line-delta added="${version.added}" removed="${version.removed}"></prism-line-delta>`;
      const meta = [delta, version.verified ? "verified" : ""].filter(Boolean).join(" \xB7 ");
      const tip = [...version.branches.map((line) => `${lineName(line)}, ${line.base ? `from ${line.base}` : "sharing no history with another branch"}`), who?.name, version.blob === null ? "Removes the file" : null].filter(Boolean).join(" \xB7 ");
      return `<prism-chip interactive pressed="${open.id === version.id}" data-code-version="${escapeHtml(version.id)}" tip="${escapeHtml(tip)}">${who ? avatar(who, "start") : ""}${escapeHtml(versionLabel(version))}${meta ? ` <span slot="meta">${meta}</span>` : ""}</prism-chip>`;
    })
  ];
  return `<div class="code-place-versions" role="group" aria-label="Versions of this file">${chips.join("")}</div>`;
}
const notShown = (entry, otherwise) => emptyState(entry.json?.code === "file_not_shown" ? "This file is not shown" : "Not shown", entry.json?.message ?? otherwise);
const NARROW = "(max-width: 720px)";
const narrow = () => globalThis.matchMedia?.(NARROW).matches ?? false;
const MARKS = { add: "+", del: "\u2212", same: "" };
const message = (html) => `<div class="code-place-message">${html}</div>`;
function conflictRows(rows, own) {
  const marked = /* @__PURE__ */ new Set();
  if (!own.length) return marked;
  let at = 0;
  while (at < rows.length) {
    if (rows[at].op === "same") {
      at += 1;
      continue;
    }
    const first = at;
    while (at < rows.length && rows[at].op !== "same") at += 1;
    const removed = rows.slice(first, at).filter((row) => row.op === "del").map((row) => row.before);
    const after = first > 0 ? rows[first - 1].before ?? 0 : 0;
    const [from, to] = removed.length ? [Math.min(...removed), Math.max(...removed)] : [Math.max(after, 1), Math.max(after, 1)];
    if (own.some(([low, high]) => low <= to && from <= high)) for (let index = first; index < at; index += 1) marked.add(index);
  }
  return marked;
}
const drawnRows = /* @__PURE__ */ new WeakMap();
function codeRowsHtml(source, rows, path, { difference = false, own = [] } = {}) {
  const key = JSON.stringify([difference, own]);
  const kept = drawnRows.get(source)?.get(key);
  if (kept !== void 0) return kept;
  const lines = highlightLines(rows.map((row) => row.text).join("\n"), languageOf(path));
  const conflict = difference ? conflictRows(rows, own) : /* @__PURE__ */ new Set();
  const html = rows.map((row, index) => difference ? `<div class="prism-code-row" data-op="${row.op}"${conflict.has(index) ? " data-conflict" : ""}><span class="prism-code-number">${row.before ?? ""}</span><span class="prism-code-number">${row.after ?? ""}</span><span class="prism-code-mark" aria-hidden="true">${MARKS[row.op] ?? ""}</span><span class="prism-code-text">${lines[index] ?? ""}</span></div>` : `<div class="prism-code-row" data-op="same"><span class="prism-code-number">${index + 1}</span><span class="prism-code-text">${lines[index] ?? ""}</span></div>`).join("");
  const language = languageOf(path);
  const code = `<prism-code rows${language ? ` language="${language}"` : ""}>${html}</prism-code>`;
  const runs = [];
  if (difference) rows.forEach((row, index) => {
    const kind = row.op === "same" ? null : conflict.has(index) ? "conflict" : row.op;
    const last = runs.at(-1);
    if (kind && last && last.kind === kind && last.to === index - 1) last.to = index;
    else if (kind) runs.push({ kind, from: index, to: index });
  });
  const strip = `<prism-scroll-map aria-hidden="true" total="${rows.length}">${runs.map((run) => `<span data-kind="${run.kind}" data-row="${run.from}" data-rows="${run.to - run.from + 1}"></span>`).join("")}</prism-scroll-map>`;
  const drawn = `<div class="code-place-body"><div class="code-place-code">${code}</div>${strip}</div>`;
  if (!drawnRows.has(source)) drawnRows.set(source, /* @__PURE__ */ new Map());
  drawnRows.get(source).set(key, drawn);
  return drawn;
}
function notesOf(versions, open) {
  const entry = open.base ? null : versions.conflicts?.find((item) => item.version === open.id);
  if (!entry) return { html: "", own: [] };
  const byId = new Map(versions.versions.map((version) => [version.id, version]));
  const notes = entry.with.map((other) => `${versionLabel(byId.get(other.version))} also changes lines ${ranges(other.lines.other)}, so whichever merges second will conflict.`);
  if (entry.more > 0) notes.push(entry.more === 1 ? "1 more version also changes lines that this version changes." : `${entry.more} more versions also change lines that this version changes.`);
  if (entry.complete === false) notes.push("Too many versions change this file to check them all, so other versions may conflict too.");
  const html = notes.map((text) => `<prism-inline-note tone="warning">${icon("warning", "start", "xs")}<span>${escapeHtml(text)}</span></prism-inline-note>`).join("");
  const own = entry.with.flatMap((other) => other.lines.own ?? []);
  return { html: html ? `<div class="code-place-notes">${html}</div>` : "", own };
}
function checkoutHtml(current) {
  const entry = current.cache.get(checkoutUrl(current));
  if (!entry || preparing(entry)) return message(`<prism-spinner label="Reading the file"></prism-spinner>`);
  const read2 = answered(entry);
  const off = `The code content of ${current.file.repository} is off, so Prism shows no versions of this file.`;
  if (typeof read2?.content !== "string") return message(emptyState("No versions to show", `${off} Turn code content on from the repository's row to see them.`));
  const content = read2.content.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const rows = content.split("\n").map((text) => ({ text }));
  return `${message(`<prism-inline-note tone="info">${icon("info", "start", "xs")}<span>${escapeHtml(`${off} This is the file as a checkout on this machine holds it.`)}</span></prism-inline-note>`)}${codeRowsHtml(read2, rows, current.file.path)}`;
}
function shownVersions(current) {
  const entry = current.cache.get(versionsUrl(current));
  const key = `${current.file.repository}:${current.file.path}`;
  if (entry && !preparing(entry)) {
    current.lastVersions = { key, entry };
    return entry;
  }
  return current.lastVersions?.key === key ? current.lastVersions.entry : entry;
}
function fileHtml(current) {
  const back = `<div class="code-place-back"><prism-button size="sm" variant="ghost" data-code-back><prism-icon name="back" size="xs" aria-hidden="true"></prism-icon><span>Files</span></prism-button></div>`;
  if (!current.file) return `${back}${emptyState("Choose a file", "Pick a file in the tree to see its base and the versions that work in progress holds.")}`;
  const { path } = current.file;
  const entry = shownVersions(current);
  const versions = answered(entry);
  const title = `<div class="code-place-title"><span class="code-place-name">${escapeHtml(nameOf(path))}</span>${versions ? badges(versions.components).replaceAll(' slot="end"', "") : ""}</div>`;
  const head = (inside = "") => `<div class="code-place-head">${title}${inside}</div>`;
  let body;
  if (!entry || preparing(entry)) body = `${head()}${message(`<prism-spinner label="Reading the file's versions"></prism-spinner>`)}`;
  else if (failed(entry)) body = `${head()}${message(quietNote("Prism could not read this file just now.", "file").replace(' slot="end"', ""))}`;
  else if (entry.json?.code === "code_off") body = `${head()}${checkoutHtml(current)}`;
  else if (!versions) body = `${head()}${message(notShown(entry, "The review app could not read this file."))}`;
  else {
    const open = openVersion(versions) ?? { id: versions.diff?.version ?? null, base: true };
    const notes = notesOf(versions, open);
    const diff = versions.diff;
    const content = !diff ? message(notShown(entry, "The review app could not read this version of the file.")) : diff.error ? message(emptyState(diff.error.code === "file_not_shown" ? "This file is not shown" : "Not shown", diff.error.message ?? "The review app could not read this version of the file.")) : codeRowsHtml(diff, diff.rows, path, { difference: !open.base, own: notes.own });
    body = narrow() ? `${head(chipsHtml(versions, open))}${notes.html}${content}` : `${head(`${chipsHtml(versions, open)}${notes.html}`)}${content}`;
  }
  return `${back}${body}`;
}
function draw(current) {
  const { container, ctx } = current;
  if (!container.isConnected && current !== page) return;
  if (pressed) {
    held = current;
    return;
  }
  const choice = filesChoice(current);
  const unknown = current.unknown ? `<prism-inline-note tone="info">${icon("info", "start", "xs")}<span>${escapeHtml(`${narrowingTitle(current.narrowing, ctx)} changes no code that the Code place shows.`)}</span></prism-inline-note>` : "";
  const scope = current.scope !== "all" ? `<p class="code-place-scope">Showing what <b>${escapeHtml(narrowingTitle(current.narrowing, ctx))}</b> changes</p>` : "";
  const files = `<div class="code-place-tools">${unknown}${scope}<prism-segmented label="Files" value="${choice}" data-code-files><prism-option value="all">All files</prism-option><prism-option value="touched">Touched</prism-option></prism-segmented></div>${treeHtml(current)}`;
  let place = container.querySelector(":scope > .code-place");
  if (!place) {
    container.innerHTML = `<div class="code-place"><div class="code-place-files"></div><section class="code-place-file" aria-label="Open file" aria-live="polite"></section></div>`;
    place = container.querySelector(":scope > .code-place");
    current.drawnFiles = null;
    current.drawnFile = null;
  }
  place.dataset.screen = memory.screen;
  const scroller = place.querySelector(":scope > .code-place-files");
  if (files !== current.drawnFiles || !scroller.firstElementChild) {
    current.drawnFiles = files;
    const top2 = scroller.scrollTop;
    scroller.innerHTML = files;
    scroller.scrollTop = top2;
  }
  const opened = current.file ? `${current.file.repository}/${current.file.path}` : null;
  for (const item of scroller.querySelectorAll("prism-tree-item")) {
    const chosen = opened !== null && item.hasAttribute("data-code-file") && item.getAttribute("value") === opened;
    if (item.hasAttribute("selected") !== chosen) item.toggleAttribute("selected", chosen);
  }
  const pane = place.querySelector(":scope > .code-place-file");
  const html = fileHtml(current);
  if (html === current.drawnFile && pane.firstElementChild) return;
  const shown = `${current.ref}
${current.file ? answered(shownVersions(current))?.diff?.version ?? "" : ""}`;
  const top = shown === current.drawnSubject ? pane.scrollTop : 0;
  current.drawnFile = html;
  current.drawnSubject = shown;
  pane.innerHTML = html;
  pane.scrollTop = top;
  followHead(pane);
}
const heads = /* @__PURE__ */ new WeakMap();
function followHead(pane) {
  const head = pane.querySelector(":scope > .code-place-head");
  heads.get(pane)?.disconnect();
  if (!head) return;
  const observer = new ResizeObserver(([entry]) => {
    const strip = pane.querySelector(":scope > .code-place-body > prism-scroll-map");
    strip?.style.setProperty("--prism-scroll-map-top", `${entry.borderBoxSize?.[0]?.blockSize ?? head.getBoundingClientRect().height}px`);
  });
  observer.observe(head);
  heads.set(pane, observer);
}
function bind(current) {
  const container = current.container;
  if (container.dataset.codeBound) return;
  container.dataset.codeBound = "true";
  let keep = false;
  container.addEventListener("pointerdown", (event) => {
    if (event.button === 0) pressed = true;
  }, { capture: true });
  if (!releaseBound) {
    releaseBound = true;
    const release = () => {
      if (!pressed) return;
      setTimeout(() => {
        pressed = false;
        const current2 = held;
        held = null;
        if (current2) draw(current2);
      }, 0);
    };
    for (const name of ["pointerup", "pointercancel", "blur"]) window.addEventListener(name, release, { capture: true });
  }
  container.addEventListener("click", (event) => {
    keep = Boolean(event.ctrlKey || event.metaKey);
    const target = event.target.closest?.("[data-code-retry], [data-code-on], [data-code-back], [data-code-version]");
    if (!target || !page) return;
    if (target.dataset.codeRetry !== void 0) {
      event.preventDefault();
      event.stopPropagation();
      const which = target.dataset.codeRetry;
      if (which === "file" || which.startsWith("repository:")) void sync(page, { fresh: true });
      else {
        page.cache.delete(filesUrl(page, which));
        void sync(page);
      }
    } else if (target.dataset.codeOn !== void 0) {
      event.preventDefault();
      event.stopPropagation();
      if (target.hasAttribute("disabled")) return;
      target.setAttribute("disabled", "");
      void Promise.resolve(page.ctx.setCode?.(target.dataset.codeOn, true)).catch((error) => ({ message: error.message })).then((answer) => {
        if (answer?.message) page.ctx.showToast?.(answer.message);
        page.ctx.refresh?.();
        refreshCodePage();
      });
    } else if (target.dataset.codeBack !== void 0) {
      memory.screen = "tree";
      draw(page);
    } else if (target.dataset.codeVersion !== void 0) {
      memory.versions.set(`${page.file.repository}:${page.file.path}`, target.dataset.codeVersion);
      void sync(page);
    }
  }, { capture: true });
  globalThis.matchMedia?.(NARROW).addEventListener?.("change", () => {
    if (page && page.container === container) draw(page);
  });
  container.addEventListener("change", (event) => {
    if (!event.target.matches?.("[data-code-files]") || !page) return;
    memory.files.set(page.scope, event.detail?.value ?? event.target.value);
    draw(page);
    void sync(page);
  });
  container.addEventListener("prism-toggle", (event) => {
    const item = event.target;
    const path = item.dataset?.codeFolder ?? item.dataset?.codeRepository;
    if (!path || !page) return;
    if (event.detail.expanded) {
      memory.expanded.add(path);
      memory.closed.delete(path);
    } else {
      memory.expanded.delete(path);
      memory.closed.add(path);
    }
    void sync(page);
  });
  container.addEventListener("prism-select", (event) => {
    if (!page) return;
    const item = [...container.querySelectorAll("prism-tree-item")].find((node) => node.selected && node.getAttribute("value") === event.detail?.value);
    const opened = page.file ? `${page.file.repository}/${page.file.path}` : null;
    const reselect = () => {
      for (const node of container.querySelectorAll("prism-tree-item")) node.selected = node.getAttribute("value") === opened && node.hasAttribute("data-code-file");
    };
    if (!item || item.hasAttribute("data-code-placeholder")) {
      reselect();
      return;
    }
    if (item.dataset.codeFile === void 0) {
      reselect();
      const path = item.dataset.codeFolder ?? item.dataset.codeRepository;
      if (!path || !item.querySelector(":scope > .prism-tree-group > prism-tree-item")) return;
      if (item.expanded) {
        memory.expanded.delete(path);
        memory.closed.add(path);
      } else {
        memory.expanded.add(path);
        memory.closed.delete(path);
      }
      void sync(page);
      return;
    }
    const ref = item.dataset.codeFile;
    memory.screen = "file";
    if (ref === page.ref && !keep) {
      draw(page);
      return;
    }
    if (!keep) reselect();
    page.ctx.openRef?.(ref, { keep });
    keep = false;
  });
}
export {
  openCodeFile,
  refreshCodePage,
  render,
  showsCodeFile
};
