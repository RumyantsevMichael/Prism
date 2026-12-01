import { highlightLines, languageOf } from "./highlight.js";
import { emptyState, escapeHtml } from "./util.js";
import { COMPONENT_ICON, componentTip } from "./components.js";
import { onPreferencesChange, preference, setPreference } from "../kit/preferences.js";

// The Code page: one files tree of every repository beside the open file, with the file's base and the versions that lines of work hold.
// The page shows the narrowing that the Code sidebar chose, a work item, a slice, or a line of work, or All work and branches,
// and a code file's address, code:<repository>:<path>, opens that file in the same page with the narrowing the place shows.
// It reads the Code routes itself and reads them again on each redraw that a push or a store sync asks for, keeping the open folders, the open file, and the chosen version.
// Opening a file swaps only the file pane: the tree, its scroller, its open folders, and its scroll position stay, and the tree draws again only when its answers change.

const RETRY_MS = 1000;

// What the person chose, kept while the page stays loaded: the Files choice of each narrowing, the open folders,
// the folders that the person closed in Touched, the version chosen for each file, and, on a narrow window, which screen shows.
const memory = {
  files: new Map<string, string>(),
  expanded: new Set<string>(),
  closed: new Set<string>(),
  versions: new Map<string, string>(),
  grouping: "prefix",
  screen: "tree"
};

// The page drawn last, which a redraw of clause 39 reads again.
let page: any = null;

// A press of the primary button inside the page holds its redraws until the press ends, and the page held back last then draws,
// since a redraw that replaces the pressed row between the press and the release would lose the person's click.
let pressed = false;
let held: any = null;
let releaseBound = false;

/** The scope of the Code routes that a narrowing address names: all, work:<initiative>, work:<initiative>/<slice>, or branch:<repository>/<branch>. */
function scopeOf(ref: string) {
  let match = /^code:work\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9_-]+))?$/.exec(ref ?? "");
  if (match) return `work:${match[1]}${match[2] ? `/${match[2]}` : ""}`;
  match = /^code:branch\/([^/:\s]+)\/(\S+)$/.exec(ref ?? "");
  if (match) return `branch:${match[1]}/${match[2]}`;
  return "all";
}

/** The repository and path that a code file's address names, or null. */
function fileOf(ref: string) {
  const match = /^code:([^:/]+):(.+)$/.exec(ref ?? "");
  return match ? { repository: match[1], path: match[2] } : null;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const repositoryOf = (path: string) => path.split("/")[0];
const inRepository = (path: string) => path.split("/").slice(1).join("/");
const ancestorsOf = (path: string) => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"));
const lineName = (line: any) => `${line.repository} · ${line.branch}`;

async function read(url: string) {
  try {
    const response = await fetch(url, { cache: "no-store" });
    const json = await response.json().catch(() => null);
    return { status: response.status, json };
  } catch {
    return { status: 0, json: null };
  }
}

// The title that a narrowing names: a work item's or slice's title, or <repository> · <branch>, from the place's answer, or else the page's trail.
function narrowingTitle(ref: string, ctx: any) {
  const answer = ctx.codeAnswer?.();
  const scope = scopeOf(ref);
  const [kind, rest] = [scope.slice(0, scope.indexOf(":")), scope.slice(scope.indexOf(":") + 1)];
  if (answer && kind === "work") {
    const [initiative, slice] = rest.split("/");
    const work = answer.work?.find((item: any) => item.initiative === initiative);
    const title = slice ? work?.slices?.find((item: any) => item.slice === slice)?.title : work?.title;
    if (title) return title;
  }
  if (kind === "branch") {
    const at = rest.indexOf("/");
    return `${rest.slice(0, at)} · ${rest.slice(at + 1)}`;
  }
  return ctx.narrowingLabel?.(ref) ?? ref;
}

const icon = (name: string, slot = "start", size = "sm") => `<prism-icon slot="${slot}" name="${name}" size="${size}" aria-hidden="true"></prism-icon>`;
const flag = (text: string, tone = "is-warning") => `<span slot="end" class="prism-tree-flag ${tone}">${escapeHtml(text)}</span>`;
// Who changed a file or folder: a person's initials or an agent's glyph at the avatar's full size, so two initials fit their circle, named on hover.
// Inside a chip the chip's own tooltip names the version, so the avatar there takes none.
const avatar = (person: any, slot = "", named = !slot) => `<prism-avatar${slot ? ` slot="${slot}"` : ""} kind="${person.kind === "agent" ? "agent" : "person"}" name="${escapeHtml(person.name)}"${named ? ` tip="${escapeHtml(person.kind === "agent" ? `${person.name} (agent) has work in progress here` : `${person.name} has work in progress here`)}"` : ""}></prism-avatar>`;
const marks = (people: any[]) => people?.length ? `<span slot="end" class="code-place-people">${people.map((person) => avatar(person)).join("")}</span>` : "";
const quietNote = (text: string, retry: string, tone = "info") => `<prism-inline-note tone="${tone}" slot="end" class="code-place-note">${icon("info", "start", "xs")}<span>${escapeHtml(text)}</span><prism-button size="sm" variant="ghost" data-code-retry="${escapeHtml(retry)}">Try again</prism-button></prism-inline-note>`;

// A component badge: the component icon and its name, named on hover and on keyboard focus as every component badge of the app is,
// and for a component that not every shown branch declares, how many do.
function badges(components: any[], repository: string | null = null) {
  return (components ?? []).map((component) => {
    const some = component.declaredOn?.length ? component.declaredOn : null;
    const count = some ? `<span slot="meta">${some.length === 1 ? "1 branch" : `${some.length} branches`}</span>` : "";
    const tip = [componentTip(component.name, repository), some ? `declared only on ${some.join(", ")}` : ""].filter(Boolean).join(", ");
    return `<prism-chip slot="end" tone="neutral" tip="${escapeHtml(tip)}">${COMPONENT_ICON}${escapeHtml(component.name)}${count ? ` ${count}` : ""}</prism-chip>`;
  }).join("");
}

const badgeTips = (components: any[]) => (components ?? []).filter((component) => component.declaredOn?.length).map((component) => `${component.name} is declared only on ${component.declaredOn.join(", ")}`);

export async function render(container: any, entity: any, ctx: any) {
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
    // A file opens with the folders that hold it open, so the tree shows it in its place.
    for (const folder of ancestorsOf(`${file.repository}/${file.path}`)) {
      memory.expanded.add(folder);
      memory.closed.delete(folder);
    }
  }
  memory.screen = file ? "file" : "tree";
  // The answers the page read last stay until a redraw reads them again, so opening a file or another narrowing draws the tree at once.
  if (page) clearTimeout(page.retry);
  const previous = page?.cache ?? new Map();
  page = { container, ctx, ref, narrowing, file, repositories: JSON.stringify(repositories), wanted: scopeOf(narrowing), scope: scopeOf(narrowing), unknown: false, cache: new Map(previous), generation: 0, syncing: null, retry: null };
  bind(page);
  await sync(page);
}

/** Whether the Code page that shows is drawn and in view, rather than gone or still built out of sight. */
const showing = (current: any) => Boolean(current?.container.isConnected && !current.container.closest(".artifact-stage") && current.container.querySelector(":scope > .code-place"));

/**
 * Opens a code file's address, code:<repository>:<path>, in the Code page that shows, swapping only its file pane and reading the file's versions and first difference at once;
 * false when no Code page shows or it shows another narrowing than the place's, which a rebuild of the page then draws.
 */
export function openCodeFile(ref: string) {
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

/** Whether the Code page that shows has the file of that address open with the same repositories as an entity answer names, so the page need not draw again. */
export function showsCodeFile(ref: string, entity: any) {
  return showing(page) && page.ref === ref && page.repositories === JSON.stringify(entity?.data?.repositories ?? []);
}

/** Reads the open Code page again, as after a push or a store sync, and draws it once the answers changed. */
export function refreshCodePage() {
  if (!page || !page.container.isConnected) return;
  if (page.syncing) {
    page.again = true;
    return;
  }
  void sync(page, { fresh: true });
}

const query = (current: any, params: Record<string, string>) => `${new URLSearchParams({ ...params })}&${current.ctx.codeQuery?.() ?? ""}`;
const filesUrl = (current: any, folder: string | null) => `./api/code/files?${query(current, folder ? { scope: current.scope, folder } : { scope: current.scope })}`;
// A file's versions are read with the difference of the version it opens, the one the person chose or else the first, so the file opens with one request.
const chosenVersion = (current: any) => memory.versions.get(`${current.file.repository}:${current.file.path}`) ?? "first";
const versionsUrl = (current: any) => `./api/code/versions?${query(current, { scope: current.scope, repository: current.file.repository, path: current.file.path, diff: chosenVersion(current) })}`;
// A file of a repository whose code content is off is read as a record's link reads it, from a checkout on this machine.
const checkoutUrl = (current: any) => `./api/artifact?ref=${encodeURIComponent(`code:${current.file.repository}:${current.file.path}`)}`;

const filesChoice = (current: any) => current.unknown ? "all" : memory.files.get(current.scope) ?? (current.scope === "all" ? "all" : "touched");
const answered = (entry: any) => entry?.status === 200 ? entry.json : null;
const failed = (entry: any) => entry?.status === 503;
const preparing = (entry: any) => entry?.status === 202 || entry?.status === 0;

// The repositories whose files the tree can list: those whose top-level entry has no error and whose code content is not off.
const browsable = (entry: any) => entry.state !== "off" && !entry.error;

// The listings that the tree needs: each repository's root in Touched, to know whether it holds a touched file, and each open folder that a shown listing holds.
function neededListings(current: any, cache: Map<string, any>) {
  const top = answered(cache.get(filesUrl(current, null)));
  if (!top) return [];
  const touched = filesChoice(current) === "touched";
  const urls: string[] = [];
  const visit = (folder: string) => {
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

// The version that the open file shows, the one that the answer's difference names: a version, or a base as { id: base:<branch>, branch, base: true }.
function openVersion(versions: any) {
  const id = versions.diff?.version;
  const bases = versions.bases.map((base: any) => ({ ...base, id: `base:${base.branch}`, base: true }));
  return [...bases, ...versions.versions].find((item) => item.id === id) ?? null;
}

function neededUrls(current: any, cache: Map<string, any>) {
  const urls = [filesUrl(current, null), ...neededListings(current, cache)];
  if (current.file) {
    const url = versionsUrl(current);
    urls.push(url);
    if (cache.get(url)?.json?.code === "code_off") urls.push(checkoutUrl(current));
  }
  return urls;
}

/**
 * Reads what the page needs and draws it: a first draw shows each answer as it comes, and a redraw reads every answer again and draws each
 * round's answers over the ones it read last, so the open file redraws once its own reads came rather than after every open folder's listing.
 * A read that Prism still prepares is asked again shortly, and a narrowing that the place does not list shows All.
 */
async function sync(current: any, { fresh = false } = {}) {
  const generation = ++current.generation;
  clearTimeout(current.retry);
  const cache = fresh ? new Map() : current.cache;
  // A redraw shows the answers it read last until each is read again, and keeps an answer that Prism now prepares again until the final draw.
  const shown = fresh ? new Map(current.cache) : cache;
  if (fresh) {
    current.scope = current.wanted;
    current.unknown = false;
  }
  let finish: any;
  current.syncing = new Promise((resolve) => { finish = resolve; });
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

function treeHtml(current: any) {
  const cache = current.cache;
  const top = cache.get(filesUrl(current, null));
  if (!top) return `<prism-spinner label="Reading the files of every repository"></prism-spinner>`;
  if (preparing(top)) return `<p class="code-place-none"><prism-spinner label="Prism is reading the branches"></prism-spinner> Prism is reading the branches of every repository.</p>`;
  if (!answered(top)) return emptyState("No files to show", top.json?.message ?? "The review app could not read the repositories' files.");
  const touched = filesChoice(current) === "touched";
  const items = (folder: string, depth: number): string => {
    const listing = cache.get(filesUrl(current, folder));
    if (!listing || preparing(listing)) return `<prism-tree-item label="Loading…" value="" data-code-placeholder></prism-tree-item>`;
    const entries = answered(listing)?.entries ?? [];
    return entries.map((entry: any) => {
      if (touched && !(entry.type === "folder" ? entry.touched : entry.change)) return "";
      return entry.type === "folder" ? folderHtml(entry, depth) : fileHtml(entry);
    }).join("");
  };
  const folderHtml = (entry: any, depth: number) => {
    const listing = cache.get(filesUrl(current, entry.path));
    const open = memory.expanded.has(entry.path);
    const note = failed(listing) ? quietNote("Prism could not read this folder just now.", entry.path) : "";
    const tips = badgeTips(entry.components);
    const tip = tips.length ? ` tip="${escapeHtml([nameOf(entry.path), ...tips].join(" · "))}"` : "";
    const children = failed(listing) ? "" : open ? items(entry.path, depth + 1) : `<prism-tree-item label="Loading…" value="" data-code-placeholder></prism-tree-item>`;
    return `<prism-tree-item label="${escapeHtml(nameOf(entry.path))}" value="${escapeHtml(entry.path)}" data-code-folder="${escapeHtml(entry.path)}"${open ? " expanded" : ""}${tip}>${icon("folder")}${badges(entry.components, repositoryOf(entry.path))}${open ? "" : marks(entry.people)}${note}${children}</prism-tree-item>`;
  };
  const fileHtml = (entry: any) => {
    const change = entry.change;
    const word = !change ? "" : change.kind === "new" ? flag("New", "is-muted") : change.kind === "removed" ? flag("Removed", "is-muted") : flag(`${change.versions} versions`);
    const ref = `code:${repositoryOf(entry.path)}:${inRepository(entry.path)}`;
    const href = current.ctx.pageHref?.(ref);
    return `<prism-tree-item label="${escapeHtml(nameOf(entry.path))}" value="${escapeHtml(entry.path)}" data-code-file="${escapeHtml(ref)}"${href ? ` href="${escapeHtml(href)}"` : ""}>${icon("file")}${word}${marks(entry.people)}</prism-tree-item>`;
  };
  const writable = current.ctx.canWrite?.() ?? false;
  const rows = answered(top).entries.map((entry: any) => {
    const name = entry.path;
    const root = browsable(entry) ? cache.get(filesUrl(current, name)) : null;
    const rootEntries = answered(root)?.entries ?? null;
    if (touched && !entry.error && !rootEntries?.some((child: any) => child.type === "folder" ? child.touched : child.change)) return "";
    const open = memory.expanded.has(name);
    let end = "";
    let children = "";
    let tip = "";
    if (entry.error) end = quietNote(`Prism could not read ${name} just now.`, `repository:${name}`);
    else if (entry.state === "off") end = `${flag("Off", "is-muted")}${writable ? `<prism-button slot="end" size="sm" variant="ghost" data-code-on="${escapeHtml(name)}">Turn code content on</prism-button>` : ""}`;
    else {
      end = badges(entry.components, name);
      if (entry.state === "unreachable") {
        end += flag("Unreachable");
        tip = [name, "Unreachable", entry.message].filter(Boolean).join(" · ");
      }
      if (failed(root)) end += quietNote(`Prism could not read ${name} just now.`, name);
      else if (preparing(root) && open) end += `<prism-spinner slot="end" label="Prism is reading the branches of ${escapeHtml(name)}"></prism-spinner>`;
      children = failed(root) || (root?.status === 404) ? "" : open ? items(name, 1) : `<prism-tree-item label="Loading…" value="" data-code-placeholder></prism-tree-item>`;
    }
    const tips = badgeTips(entry.components);
    if (!tip && tips.length) tip = [name, ...tips].join(" · ");
    return `<prism-tree-item label="${escapeHtml(name)}" value="${escapeHtml(name)}" data-code-repository="${escapeHtml(name)}"${children && open ? " expanded" : ""}${tip ? ` tip="${escapeHtml(tip)}"` : ""}>${icon("code")}${end}${children}</prism-tree-item>`;
  }).join("");
  const tree = `<prism-tree label="Files of every repository" data-code-tree folders sticky>${rows}</prism-tree>`;
  return rows ? tree : `${tree}<p class="code-place-none">No file that this work changes is on a pushed branch yet. All files shows every file.</p>`;
}

// A version's chip label: its first owner's title, or else <repository> · <branch> of its first line of work.
const versionLabel = (version: any) => version.base ? version.branch : version.owners?.[0]?.title ?? lineName(version.branches[0]);
const ranges = (list: any[]) => list.map(([from, to]: any) => `${from}–${to}`).join(", ");

// How the version picker groups the versions of a file: by the part of the branch's name before its first slash, or by the work item that owns it.
const GROUPINGS = [["prefix", "Prefix"], ["work", "Work item"]];
const groupOf = (version: any, grouping: string) => {
  if (grouping === "work") return version.owners?.[0]?.initiativeTitle ?? "No work item";
  const branch = version.branches?.[0]?.branch ?? "";
  return branch.includes("/") ? `${branch.slice(0, branch.indexOf("/"))}/` : "Other branches";
};

// One version as an option: who has it and its name, its line delta and whether it is verified, and on a second line its branches.
function versionOption(version: any) {
  const who = version.owners?.length ? { kind: "agent", name: version.owners[0].agent } : version.people?.[0] ?? null;
  const delta = version.added === null || version.added === undefined ? "" : `<prism-line-delta added="${version.added}" removed="${version.removed}"></prism-line-delta>`;
  const meta = [delta, version.verified ? "verified" : ""].filter(Boolean).join(" · ");
  const detail = [...version.branches.map((line: any) => `${lineName(line)}, ${line.base ? `from ${line.base}` : "sharing no history with another branch"}`), who?.name, version.blob === null ? "Removes the file" : null].filter(Boolean).join(" · ");
  return `<prism-list-item value="${escapeHtml(version.id)}">${who ? avatar(who, "icon", false) : icon("branch", "icon")}${escapeHtml(versionLabel(version))}${meta ? `<span slot="meta">${meta}</span>` : ""}<span slot="detail">${escapeHtml(detail)}</span></prism-list-item>`;
}

// The picker's options: the bases first, then each group of versions under its heading, in the order the versions come.
function versionOptionsHtml(versions: any, grouping: string) {
  const bases = versions.bases.map((base: any) => `<prism-list-item value="${escapeHtml(`base:${base.branch}`)}">${icon("branch", "icon")}${escapeHtml(base.branch)}<span slot="meta">base</span><span slot="detail">${escapeHtml(`The file on ${base.branch}`)}</span></prism-list-item>`).join("");
  const groups = new Map<string, any[]>();
  for (const version of versions.versions) {
    const name = groupOf(version, grouping);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(version);
  }
  const grouped = [...groups].map(([name, list]) => `<prism-menu-group label="${escapeHtml(`${name} · ${list.length}`)}">${list.map(versionOption).join("")}</prism-menu-group>`).join("");
  return `${bases ? `<prism-menu-group label="Base">${bases}</prism-menu-group>` : ""}${grouped}`;
}

// The file's versions as one picker in the head: its button names the open version, and its list holds every base and version, grouped.
function versionsHtml(versions: any, open: any, path: string) {
  const grouping = memory.grouping;
  const chosen = open.base ? versions.bases.find((base: any) => `base:${base.branch}` === open.id) ?? versions.bases[0] : versions.versions.find((version: any) => version.id === open.id);
  const display = !chosen ? "Choose a version" : open.base ? chosen.branch : versionLabel(chosen);
  const count = versions.bases.length + versions.versions.length;
  const delta = !open.base && chosen && chosen.added !== null && chosen.added !== undefined ? `+${chosen.added} −${chosen.removed} · ` : open.base ? "base · " : "";
  const tools = `<span slot="tools" class="code-place-grouping"><span class="code-place-grouping-label" aria-hidden="true">Group by</span><prism-segmented label="Group by" value="${grouping}" data-code-version-group>${GROUPINGS.map(([value, label]) => `<span value="${value}">${label}</span>`).join("")}</prism-segmented></span>`;
  return `<div class="code-place-versions" role="group" aria-label="Versions of this file"><prism-picker class="code-place-version-picker" heading="${escapeHtml(`Versions of ${nameOf(path)}`)}" filter-label="Filter versions" value="${escapeHtml(open.id ?? "")}" display="${escapeHtml(display)}" detail="${escapeHtml(`${delta}${count} ${count === 1 ? "version" : "versions"}`)}">${tools}${versionOptionsHtml(versions, grouping)}</prism-picker></div>`;
}

// A file that the review app does not show, such as a binary file or one over 512 KiB, says so and why; any other refusal says what it was.
const notShown = (entry: any, otherwise: string) => emptyState(entry.json?.code === "file_not_shown" ? "This file is not shown" : "Not shown", entry.json?.message ?? otherwise);

// At this window width and below, the conflict notes stand between the file's head and its code rather than in the head.
const NARROW = "(max-width: 720px)";
const narrow = () => globalThis.matchMedia?.(NARROW).matches ?? false;

const MARKS: Record<string, string> = { add: "+", del: "−", same: "" };
// A note, a spinner, or an empty state that stands in the pane in place of code.
const message = (html: string) => `<div class="code-place-message">${html}</div>`;

// The rows that a version's conflicts mark: each run of del and add rows between same rows whose range of fork lines, as the conflict check forms it,
// meets a range of the version's own lines in its conflicts entry; a pure insertion's range is the fork line it follows, or line 1.
function conflictRows(rows: any[], own: number[][]) {
  const marked = new Set<number>();
  if (!own.length) return marked;
  let at = 0;
  while (at < rows.length) {
    if (rows[at].op === "same") {
      at += 1;
      continue;
    }
    const first = at;
    while (at < rows.length && rows[at].op !== "same") at += 1;
    const removed = rows.slice(first, at).filter((row: any) => row.op === "del").map((row: any) => row.before);
    const after = first > 0 ? rows[first - 1].before ?? 0 : 0;
    const [from, to] = removed.length ? [Math.min(...removed), Math.max(...removed)] : [Math.max(after, 1), Math.max(after, 1)];
    if (own.some(([low, high]) => low <= to && from <= high)) for (let index = first; index < at; index += 1) marked.add(index);
  }
  return marked;
}

// The highlighted rows of a version's difference, or of a file's lines, in one prism-code element with rows, kept for each answer so a redraw highlights nothing again.
const drawnRows = new WeakMap<object, Map<string, string>>();
function codeRowsHtml(source: object, rows: any[], path: string, { difference = false, own = [] as number[][] } = {}) {
  const key = JSON.stringify([difference, own]);
  const kept = drawnRows.get(source)?.get(key);
  if (kept !== undefined) return kept;
  const lines = highlightLines(rows.map((row) => row.text).join("\n"), languageOf(path));
  const conflict = difference ? conflictRows(rows, own) : new Set<number>();
  const html = rows.map((row, index) => difference
    ? `<div class="prism-code-row" data-op="${row.op}"${conflict.has(index) ? " data-conflict" : ""}><span class="prism-code-number">${row.before ?? ""}</span><span class="prism-code-number">${row.after ?? ""}</span><span class="prism-code-mark" aria-hidden="true">${MARKS[row.op] ?? ""}</span><span class="prism-code-text">${lines[index] ?? ""}</span></div>`
    : `<div class="prism-code-row" data-op="same"><span class="prism-code-number">${index + 1}</span><span class="prism-code-text">${lines[index] ?? ""}</span></div>`).join("");
  const language = languageOf(path);
  const code = `<prism-code rows${language ? ` language="${language}"` : ""}>${html}</prism-code>`;
  // A difference's strip marks each run of rows of one kind, a conflicting row standing for conflict in place of its add or del; a file's strip shows only the part in view.
  const runs: { kind: string; from: number; to: number }[] = [];
  if (difference) rows.forEach((row, index) => {
    const kind = row.op === "same" ? null : conflict.has(index) ? "conflict" : row.op;
    const last = runs.at(-1);
    if (kind && last && last.kind === kind && last.to === index - 1) last.to = index;
    else if (kind) runs.push({ kind, from: index, to: index });
  });
  const strip = `<prism-scroll-map aria-hidden="true" total="${rows.length}">${runs.map((run) => `<span data-kind="${run.kind}" data-row="${run.from}" data-rows="${run.to - run.from + 1}"></span>`).join("")}</prism-scroll-map>`;
  const drawn = `<div class="code-place-body"><div class="code-place-code">${code}</div>${strip}</div>`;
  if (!drawnRows.has(source)) drawnRows.set(source, new Map());
  drawnRows.get(source)!.set(key, drawn);
  return drawn;
}

function notesOf(versions: any, open: any) {
  const entry = open.base ? null : versions.conflicts?.find((item: any) => item.version === open.id);
  if (!entry) return { html: "", own: [] as number[][] };
  const byId = new Map(versions.versions.map((version: any) => [version.id, version]));
  const notes = entry.with.map((other: any) => `${versionLabel(byId.get(other.version))} also changes lines ${ranges(other.lines.other)}, so whichever merges second will conflict.`);
  if (entry.more > 0) notes.push(entry.more === 1 ? "1 more version also changes lines that this version changes." : `${entry.more} more versions also change lines that this version changes.`);
  if (entry.complete === false) notes.push("Too many versions change this file to check them all, so other versions may conflict too.");
  const html = notes.map((text: string) => `<prism-inline-note tone="warning">${icon("warning", "start", "xs")}<span>${escapeHtml(text)}</span></prism-inline-note>`).join("");
  const own = entry.with.flatMap((other: any) => other.lines.own ?? []);
  return { html: html ? `<div class="code-place-notes">${html}</div>` : "", own };
}

// With code content off, Prism keeps no versions of the file, so the view shows the file as a checkout on this machine holds it, or says why it cannot.
function checkoutHtml(current: any) {
  const entry = current.cache.get(checkoutUrl(current));
  if (!entry || preparing(entry)) return message(`<prism-spinner label="Reading the file"></prism-spinner>`);
  const read = answered(entry);
  const off = `The code content of ${current.file.repository} is off, so Prism shows no versions of this file.`;
  if (typeof read?.content !== "string") return message(emptyState("No versions to show", `${off} Turn code content on from the repository's row to see them.`));
  const content = read.content.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const rows = content.split("\n").map((text: string) => ({ text }));
  return `${message(`<prism-inline-note tone="info">${icon("info", "start", "xs")}<span>${escapeHtml(`${off} This is the file as a checkout on this machine holds it.`)}</span></prism-inline-note>`)}${codeRowsHtml(read, rows, current.file.path)}`;
}

// The versions answer that the file pane shows: the one read for the version that the person chose, or, while that read goes on, the one shown last for the same file.
function shownVersions(current: any) {
  const entry = current.cache.get(versionsUrl(current));
  const key = `${current.file.repository}:${current.file.path}`;
  if (entry && !preparing(entry)) {
    current.lastVersions = { key, entry };
    return entry;
  }
  return current.lastVersions?.key === key ? current.lastVersions.entry : entry;
}

function fileHtml(current: any) {
  const back = `<div class="code-place-back"><prism-button size="sm" variant="ghost" data-code-back><prism-icon name="back" size="xs" aria-hidden="true"></prism-icon><span>Files</span></prism-button></div>`;
  if (!current.file) return `${back}<div class="code-place-message">${emptyState("Choose a file", "Pick a file in the tree to see its base and the versions that work in progress holds.")}</div>`;
  const { path } = current.file;
  const entry = shownVersions(current);
  const versions = answered(entry);
  // The head names the file by its name alone, since the trail names its repository and folders.
  const title = `<div class="code-place-title"><span class="code-place-name">${escapeHtml(nameOf(path))}</span>${versions ? badges(versions.components, current.file.repository).replaceAll(' slot="end"', "") : ""}</div>`;
  // The version picker stands at the end of the title's row, and the conflict notes under it.
  const head = (picker = "", inside = "") => `<div class="code-place-head"><div class="code-place-head-row">${title}${picker}</div>${inside}</div>`;
  let body;
  if (!entry || preparing(entry)) body = `${head()}${message(`<prism-spinner label="Reading the file's versions"></prism-spinner>`)}`;
  else if (failed(entry)) body = `${head()}${message(quietNote("Prism could not read this file just now.", "file").replace(' slot="end"', ""))}`;
  else if (entry.json?.code === "code_off") body = `${head()}${checkoutHtml(current)}`;
  else if (!versions) body = `${head()}${message(notShown(entry, "The review app could not read this file."))}`;
  else {
    const open = openVersion(versions) ?? { id: versions.diff?.version ?? null, base: true };
    const notes = notesOf(versions, open);
    const diff = versions.diff;
    const content = !diff
      ? message(notShown(entry, "The review app could not read this version of the file."))
      : diff.error
        ? message(emptyState(diff.error.code === "file_not_shown" ? "This file is not shown" : "Not shown", diff.error.message ?? "The review app could not read this version of the file."))
        : codeRowsHtml(diff, diff.rows, path, { difference: !open.base, own: notes.own });
    // On a wide window the conflict notes stand in the head; on a narrow one, between the head and the code.
    body = narrow() ? `${head(versionsHtml(versions, open, path))}${notes.html}${content}` : `${head(versionsHtml(versions, open, path), notes.html)}${content}`;
  }
  return `${back}${body}`;
}

function draw(current: any) {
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
    container.innerHTML = `<div class="code-place"><div class="code-place-files" id="code-place-files"></div><prism-resizer class="code-place-resizer" for="code-place-files" label="Resize the file tree" min="${FILES_MIN}"></prism-resizer><section class="code-place-file" aria-label="Open file" aria-live="polite"></section></div>`;
    place = container.querySelector(":scope > .code-place");
    bindTreeWidth(place);
    current.drawnFiles = null;
    current.drawnFile = null;
  }
  place.dataset.screen = memory.screen;
  // The tree draws again only when its answers changed, so its elements, open folders, and scroll position stay while a file opens.
  const scroller = place.querySelector(":scope > .code-place-files");
  if (files !== current.drawnFiles || !scroller.firstElementChild) {
    current.drawnFiles = files;
    const top = scroller.scrollTop;
    scroller.innerHTML = files;
    scroller.scrollTop = top;
  }
  // The open file is the tree's only selected item.
  const opened = current.file ? `${current.file.repository}/${current.file.path}` : null;
  for (const item of scroller.querySelectorAll("prism-tree-item")) {
    const chosen = opened !== null && item.hasAttribute("data-code-file") && item.getAttribute("value") === opened;
    if (item.hasAttribute("selected") !== chosen) item.toggleAttribute("selected", chosen);
  }
  const pane = place.querySelector(":scope > .code-place-file");
  const html = fileHtml(current);
  if (html === current.drawnFile && pane.firstElementChild) return;
  // The pane keeps its scroll position while it draws the same file and version again, and starts at the top for another one.
  const shown = `${current.ref}\n${current.file ? answered(shownVersions(current))?.diff?.version ?? "" : ""}`;
  const top = shown === current.drawnSubject ? pane.scrollTop : 0;
  current.drawnFile = html;
  current.drawnSubject = shown;
  pane.innerHTML = html;
  pane.scrollTop = top;
  followHead(pane);
}

// The file tree's edge sets its width, which holds for every Code place as the person's preference; a double click returns it to the default.
const FILES_MIN = 200;
function bindTreeWidth(place: any) {
  const resizer = place.querySelector(":scope > .code-place-resizer");
  const apply = (width: any) => {
    if (!Number.isFinite(width)) {
      place.style.removeProperty("--code-files-width");
      resizer.removeAttribute("value");
      return null;
    }
    // The open file keeps at least half the place.
    const limit = Math.max(FILES_MIN, Math.round(place.getBoundingClientRect().width / 2));
    const shown = Math.min(Math.max(width, FILES_MIN), limit);
    place.style.setProperty("--code-files-width", `${shown}px`);
    resizer.setAttribute("value", String(shown));
    resizer.setAttribute("max", String(limit));
    return shown;
  };
  apply(preference("codeFiles.width"));
  // The stored width may arrive after the place first draws, and a width set in another window applies here too.
  const stop = onPreferencesChange((keys: any) => {
    if (!place.isConnected) stop();
    else if (keys.includes("codeFiles.width") && !resizer.hasAttribute("dragging")) apply(preference("codeFiles.width"));
  });
  resizer.addEventListener("prism-resize", (event: any) => {
    const shown = apply(event.detail.width);
    if (event.detail.done) void setPreference("codeFiles.width", shown).catch(() => {});
  });
  resizer.addEventListener("prism-resize-reset", () => {
    apply(null);
    void setPreference("codeFiles.width", null).catch(() => {});
  });
}

// The strip stands below the file's head, which stays at the pane's top, so the strip takes the head's height whenever the head changes size,
// measured after the frame's layout and set on the strip alone, so the many rows beside it are not styled again.
const heads = new WeakMap<object, ResizeObserver>();
function followHead(pane: any) {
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

// The page's controls answer through the container, so a redraw keeps them working.
// A view that the app builds again out of sight stays the one showing until it is drawn, so a click on the view still showing acts on the page being built:
// what it opens or closes is kept in memory, which the new view draws, rather than lost with the view it was made on.
function bind(current: any) {
  const container = current.container;
  if (container.dataset.codeBound) return;
  container.dataset.codeBound = "true";
  let keep = false;
  container.addEventListener("pointerdown", (event: any) => {
    if (event.button === 0) pressed = true;
  }, { capture: true });
  if (!releaseBound) {
    releaseBound = true;
    // The click follows the release in the same task, so the held redraw comes after the click has been handled.
    const release = () => {
      if (!pressed) return;
      setTimeout(() => {
        pressed = false;
        const current = held;
        held = null;
        if (current) draw(current);
      }, 0);
    };
    for (const name of ["pointerup", "pointercancel", "blur"]) window.addEventListener(name, release, { capture: true });
  }
  container.addEventListener("click", (event: any) => {
    keep = Boolean(event.ctrlKey || event.metaKey);
    const target = event.target.closest?.("[data-code-retry], [data-code-on], [data-code-back]");
    if (!target || !page) return;
    if (target.dataset.codeRetry !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      // Try again asks for the answer that failed again: a folder's listing, the open file's reads, or a repository's whole listing.
      const which = target.dataset.codeRetry;
      if (which === "file" || which.startsWith("repository:")) void sync(page, { fresh: true });
      else {
        page.cache.delete(filesUrl(page, which));
        void sync(page);
      }
    } else if (target.dataset.codeOn !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      if (target.hasAttribute("disabled")) return;
      target.setAttribute("disabled", "");
      void Promise.resolve(page.ctx.setCode?.(target.dataset.codeOn, true)).catch((error: any) => ({ message: error.message })).then((answer: any) => {
        if (answer?.message) page.ctx.showToast?.(answer.message);
        page.ctx.refresh?.();
        refreshCodePage();
      });
    } else if (target.dataset.codeBack !== undefined) {
      memory.screen = "tree";
      draw(page);
    }
  }, { capture: true });
  // Choosing a version reads its difference, and the picker names it once that came.
  container.addEventListener("change", (event: any) => {
    if (!page?.file || !event.target.matches?.(".code-place-version-picker")) return;
    memory.versions.set(`${page.file.repository}:${page.file.path}`, event.detail?.value ?? event.target.value);
    void sync(page);
  });
  // A Group by choice regroups the open list in place, so the popover stays open on it; the picker keeps the choice's change to itself.
  container.addEventListener("change", (event: any) => {
    if (!page?.file || !event.target.matches?.("[data-code-version-group]")) return;
    memory.grouping = event.detail?.value ?? event.target.value;
    const versions = answered(shownVersions(page));
    const list = event.target.closest("prism-picker")?.querySelector(".prism-picker-options");
    if (versions && list) list.innerHTML = versionOptionsHtml(versions, memory.grouping);
  }, { capture: true });
  // The conflict notes move between the head and the code when the window crosses the narrow width.
  globalThis.matchMedia?.(NARROW).addEventListener?.("change", () => {
    if (page && page.container === container) draw(page);
  });
  container.addEventListener("change", (event: any) => {
    if (!event.target.matches?.("[data-code-files]") || !page) return;
    memory.files.set(page.scope, event.detail?.value ?? event.target.value);
    draw(page);
    void sync(page);
  });
  container.addEventListener("prism-toggle", (event: any) => {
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
    // The tree already shows the item open or closed, and the page draws it again once the folder's listing came.
    void sync(page);
  });
  container.addEventListener("prism-select", (event: any) => {
    if (!page) return;
    const item = [...container.querySelectorAll("prism-tree-item")].find((node: any) => node.selected && node.getAttribute("value") === event.detail?.value) as any;
    const opened = page.file ? `${page.file.repository}/${page.file.path}` : null;
    const reselect = () => { for (const node of container.querySelectorAll("prism-tree-item")) (node as any).selected = node.getAttribute("value") === opened && node.hasAttribute("data-code-file"); };
    if (!item || item.hasAttribute("data-code-placeholder")) {
      reselect();
      return;
    }
    if (item.dataset.codeFile === undefined) {
      // A folder or repository opens or closes, and the open file stays the tree's current item; a folder opens once its listing came, so it opens with its files.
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
