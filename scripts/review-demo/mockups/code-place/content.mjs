// The approved Code place mockups, with the file view approved again on 29 November 2026: kit markup that draws the Code sidebar and page, injected into the demo app in place of its own; scenes.json lists the six approved scenes and their pictures.
// Mock of a Code place: its sidebar lists work items and other branches, its page is the files tree beside one file.
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const agent = (name, live = true) => `<prism-avatar slot="end" kind="agent" name="${esc(name)}" size="sm"${live ? " live" : ""}></prism-avatar>`;
const person = (name) => `<prism-avatar slot="end" kind="person" name="${esc(name)}" size="sm"></prism-avatar>`;
// The agent that the Code answers give as the owner of each verified line of work: the Code demo's Prism server only names itself, which never names a harness, so it reads Agent.
const CLIENT = "Agent";
const meta = (t) => `<span slot="end" class="nav-meta">${esc(t)}</span>`;
const flag = (t, tone = "is-warning") => `<span slot="end" class="prism-tree-flag ${tone}">${esc(t)}</span>`;
const icon = (n) => `<prism-icon slot="start" name="${n}" size="sm" aria-hidden="true"></prism-icon>`;
const item = (value, label, { start = "", end = "", children = "", expanded = false, selected = false, tip = "" } = {}) =>
  `<prism-tree-item value="${esc(value)}" label="${esc(label)}"${expanded ? " expanded" : ""}${selected ? " selected" : ""}${tip ? ` tip="${esc(tip)}"` : ""}>${start}${end}${children}</prism-tree-item>`;
const phase = (p, label) => `<prism-phase slot="start" phase="${p}" label="${esc(label)}"></prism-phase>`;
const status = (v, label) => `<prism-status slot="start" value="${v}" label="${esc(label)}" glyph-only></prism-status>`;
const heading = (t, n) => `<h3 class="prism-group-heading"><span>${esc(t)}</span><span class="prism-group-count">${n}</span></h3>`;

// pick: "" for All, or the value of the picked row; host is the claim label that the Code demo's verifications record, the short host name of the machine that runs them.
export function sidebar(pick = "", { host = "host" } = {}) {
  const sel = (v) => pick === v;
  const branch = (v, repo, name, end, tip) => item(v, `${repo} · ${name}`, { start: icon("branch"), end, tip, selected: sel(v) });
  return `<prism-field type="search" variant="filter" label="Filter work and branches" placeholder="Filter work and branches" class="nav-filter"><prism-icon name="filter" slot="start" size="sm"></prism-icon></prism-field>
  <prism-tree label="Code">${item("all", "All work and branches", { start: icon("code"), end: meta("10"), selected: sel(""), tip: "All work and branches · 10 lines of work" })}</prism-tree>
  ${heading("In progress", 3)}
  <prism-tree label="In progress" branching>
    ${item("i:retries", "Harden request retries", { start: status("in-progress", "In progress"), end: meta("6"), expanded: true, tip: "Harden request retries · In progress · 6 files changed", children: [
      item("s:deadline", "Retry timed-out requests until a deadline", { start: phase("build", "Build · In progress"), end: `${agent(host)}${meta("5")}`, selected: sel("s:deadline"), tip: `Retry timed-out requests until a deadline · api · claude/retry-deadline, from main · ${CLIENT} · 5 files changed` }),
      item("s:metrics", "Report retry attempts as metrics", { start: phase("build", "Build · In progress"), end: `${agent(host)}${meta("2")}`, selected: sel("s:metrics"), tip: `Report retry attempts as metrics · api · codex/retry-metrics, from main · ${CLIENT} · 2 files changed` })
    ].join("") })}
    ${item("i:export", "Export activity reports", { start: status("in-progress", "In progress"), end: meta("3"), expanded: true, tip: "Export activity reports · In progress · 3 files changed", children:
      item("s:download", "Download signed reports", { start: status("in-progress", "Split · In progress"), end: `${agent(host)}${meta("3")}`, expanded: true, tip: `Download signed reports · api · claude/signed-download, from main · api · claude/signed-download-ui, from main · ${CLIENT} · 3 files changed`, children: [
        branch("b:download", "api", "claude/signed-download", meta("2"), `api · claude/signed-download, from main · ${CLIENT} · 2 files changed`),
        branch("b:download-ui", "api", "claude/signed-download-ui", meta("1"), `api · claude/signed-download-ui, from main · ${CLIENT} · 1 file changed`)
      ].join("") }) })}
    ${item("i:tidy", "Tidy retry limits", { start: status("in-progress", "In progress"), end: `${agent(host)}${meta("1")}`, tip: `Tidy retry limits · api · claude/tidy, from main · ${CLIENT} · 1 file changed` })}
  </prism-tree>
  ${heading("Other branches", 5)}
  <prism-tree label="Other branches">
    ${branch("o:review", "api", "review/deadline", `${person("Dana Kim")}${meta("1")}`, "api · review/deadline, from main · Dana Kim · 1 file changed")}
    ${branch("o:charts", "web", "feature/charts", `${person("Dana Kim")}${meta("2")}`, "web · feature/charts, from main · Dana Kim · 2 files changed")}
    ${branch("o:http", "api", "feature/http", `${person("Dana Kim")}${meta("1")}`, "api · feature/http, from main · Dana Kim · 1 file changed")}
    ${branch("o:release", "api", "release/2026.11", `${person("Sam Ortiz")}${meta("1")}`, "api · release/2026.11, from main · Sam Ortiz · 1 file changed")}
    ${branch("o:pages", "api", "gh-pages", person("Ana Ruiz"), "api · gh-pages, sharing no history with another branch · Ana Ruiz")}
  </prism-tree>
  <p class="prism-foot-note"><span class="prism-foot-note-glyph"><prism-icon name="clock" size="xs"></prism-icon></span><span>1 quiet branch is hidden: no push in 30 days. <a href="#">Show them</a></span></p>`;
}

// The files tree: repositories at the top in name order, a component badge on each folder or repository that is a component, Off on a repository with code content off.
const comp = (name, { tip = "", count = "" } = {}) => `<prism-chip slot="end" class="cv-comp" tone="neutral"${tip ? ` tip="${esc(tip)}"` : ""}><prism-icon slot="start" name="layers" size="xs" aria-hidden="true"></prism-icon>${esc(name)}${count ? `<span slot="meta">${esc(count)}</span>` : ""}</prism-chip>`;
// The people marks: the agent that the Code answers name for an owning slice's verification, and a person of a branch nobody owns.
const who = (...names) => `<span slot="end" class="cv-who">${names.map((n) => n === CLIENT ? `<prism-avatar kind="agent" name="${esc(n)}" size="sm"></prism-avatar>` : `<prism-avatar kind="person" name="${esc(n)}" size="sm"></prism-avatar>`).join("")}</span>`;
const folder = (label, inner, { end = "", open = true, repo = false, dim = false } = {}) => `<prism-tree-item label="${esc(label)}" value="${esc(label)}"${open ? " expanded" : ""}${dim ? ' class="cv-dim"' : ""}>${icon(repo ? "code" : "folder")}${end}${inner}</prism-tree-item>`;
const file = (label, { end = "", selected = false, dim = false } = {}) => `<prism-tree-item label="${esc(label)}" value="${esc(label)}"${selected ? " selected" : ""}${dim ? ' class="cv-dim"' : ""}>${icon("file")}${end}</prism-tree-item>`;

export function filesTree({ only = false } = {}) {
  const skip = (touched) => only && !touched;
  const f = (label, touched, opts) => skip(touched) ? "" : file(label, opts);
  const d = (label, touched, inner, opts) => skip(touched) ? "" : folder(label, inner, opts);
  const api = folder("api", [
    d(".prism", false, "", { open: false }),
    d("assets", false, "", { open: false }),
    folder("docs", f("retries.feature", true, { end: `${flag("2 versions")}${who(CLIENT)}` })),
    folder("src", [
      folder("http", f("client.ts", true, { end: only ? `${flag("2 versions")}${who(CLIENT)}` : `${flag("3 versions")}${who(CLIENT, "Dana Kim")}` })),
      d("reports", false, ["button.ts", "route.ts", "sign.ts"].map((name) => file(name, { end: `${flag("New", "is-muted")}${who(CLIENT)}` })).join("")),
      folder("retry", [
        f("backoff.ts", false, {}),
        f("deadline.ts", true, { end: `${flag("New", "is-muted")}${who(CLIENT)}` }),
        f("legacy.ts", true, { end: `${flag("Removed", "is-muted")}${who(CLIENT)}` }),
        f("metrics.ts", false, { end: `${flag("New", "is-muted")}${who(CLIENT)}` }),
        f("strategy.ts", true, { end: only ? `${flag("2 versions")}${who(CLIENT)}` : `${flag("4 versions")}${who(CLIENT, "Dana Kim")}`, selected: true })
      ].join(""))
    ].join("")),
    d("test", false, "", { open: false }),
    f("README.md", false, {}),
    f("check.mjs", false, {}),
    f("package.json", false, { end: `${flag("2 versions")}${who("Sam Ortiz")}` })
  ].join(""), { repo: true, end: comp("api") });
  const infra = only ? "" : folder("infra", "", { repo: true, open: false, end: comp("infra") });
  const mobile = only ? "" : `<prism-tree-item label="mobile" value="mobile" class="cv-dim">${icon("code")}${flag("Off", "is-muted")}</prism-tree-item>`;
  const web = only ? "" : folder("web", [
    folder(".prism", "", { open: false, end: who("Dana Kim") }),
    folder("packages", [
      folder("charts", "", { open: false, end: `${comp("charts", { tip: "Declared only on feature/charts", count: "1 branch" })}${who("Dana Kim")}` }),
      folder("reports", "", { open: false, end: comp("report-ui") }),
      folder("shell", "", { open: false, end: comp("shell") })
    ].join(""))
  ].join(""), { repo: true });
  // Every file steps in one level under the folder that holds it, as the kit's folders tree draws it.
  return `<prism-tree label="Files of every repository" class="cv-tree" folders>${api}${infra}${mobile}${web}</prism-tree>`;
}

// The difference of the deadline slice's version of api/src/retry/strategy.ts from its fork on main, which opens first because its slice comes first in the sidebar.
// Its two changes meet the metrics slice's lines 2 to 4, so their rows are in conflict while the metrics version is shown, and not when only the deadline slice is picked.
const DEADLINE = [
  ["same", 1, 1, "export class RequestRetryStrategy {"],
  ["del", 2, null, "  constructor(private attempts = 3) {}", true],
  ["add", null, 2, "  constructor(private attempts = 3, private deadlineMs = 10_000) {}", true],
  ["same", 3, 3, ""],
  ["del", 4, null, "  shouldRetry(error: Error, attempt: number) {", true],
  ["add", null, 4, "  shouldRetry(error: Error, attempt: number, elapsedMs: number) {", true],
  ["add", null, 5, "    if (elapsedMs >= this.deadlineMs) return false;", true],
  ["same", 5, 6, "    return attempt < this.attempts && error.name === \"TimeoutError\";"],
  ["same", 6, 7, "  }"],
  ["same", 7, 8, ""],
  ["same", 8, 9, "  delayFor(attempt: number) {"],
  ["same", 9, 10, "    return Math.min(2 ** attempt * 100, 2_000);"],
  ["same", 10, 11, "  }"],
  ["same", 11, 12, "}"]
];

// The language's colours, as the app's highlighter marks a TypeScript line: keywords, strings, numbers, types after a colon, and called names.
const TOKENS = /("(?:[^"\\]|\\.)*")|\b(export|class|private|return|if|const|new|this|false|true)\b|\b(\d[\d_]*)\b|(:\s*)(Error|number|boolean)\b|\b([A-Za-z_]\w*)(?=\()/g;
function lit(line) {
  let html = "";
  let at = 0;
  for (const match of line.matchAll(TOKENS)) {
    html += esc(line.slice(at, match.index));
    const [whole, string, keyword, number, colon, type, call] = match;
    if (string) html += `<span class="tok-string">${esc(string)}</span>`;
    else if (keyword) html += `<span class="tok-keyword">${keyword}</span>`;
    else if (number) html += `<span class="tok-number">${number}</span>`;
    else if (type) html += `${esc(colon)}<span class="tok-type">${type}</span>`;
    else html += `<span class="tok-function">${esc(call)}</span>`;
    at = match.index + whole.length;
  }
  return html + esc(line.slice(at));
}

// One code element draws a row per line: the line's numbers at the fork and at the tip, the + or − mark, and the highlighted text, in conflict where it meets another version's lines.
const MARKS = { add: "+", del: "−", same: " " };
const codeRows = (rows, conflicts) => `<div class="cv-code" data-mode="diff">${rows.map(([op, a, b, t, conflict]) => `<div class="cv-row" data-op="${op}"${conflicts && conflict ? " data-conflict" : ""}><span class="cv-num">${a ?? ""}</span><span class="cv-num">${b ?? ""}</span><span class="cv-mark" aria-hidden="true">${MARKS[op]}</span><span class="cv-text">${lit(t) || " "}</span></div>`).join("")}</div>`;

// The strip beside the pane's scrollbar: one mark per run of added, removed, or conflicting rows, at the run's place in the file, and the box of the part in view.
function stripRuns(rows, conflicts) {
  const runs = [];
  rows.forEach(([op, , , , conflict], index) => {
    const kind = op === "same" ? null : conflicts && conflict ? "conflict" : op;
    const last = runs.at(-1);
    if (kind && last?.kind === kind && last.to === index - 1) last.to = index;
    else if (kind) runs.push({ kind, from: index, to: index });
  });
  return runs;
}
// The runs with every version shown, where the deadline version conflicts with the metrics version, and with only the deadline slice picked, where it conflicts with none.
const RUNS = { all: stripRuns(DEADLINE, true), picked: stripRuns(DEADLINE, false) };
const strip = (which) => `<div class="cv-strip" aria-hidden="true">${RUNS[which].map((run, index) => `<i data-kind="${run.kind}" class="cv-run-${which}-${index}"></i>`).join("")}<b data-kind="view"></b></div>`;
const runRules = Object.entries(RUNS).flatMap(([which, runs]) => runs.map((run, index) => `.cv-run-${which}-${index}{top:${((run.from / DEADLINE.length) * 100).toFixed(3)}%;height:max(3px,${(((run.to - run.from + 1) / DEADLINE.length) * 100).toFixed(3)}%)}`)).join("");

const option = (label, metaText, { value, start = "", detail = "" } = {}) => `<prism-list-item value="${esc(value)}">${start}${esc(label)}<span slot="meta">${metaText}</span><span slot="detail">${esc(detail)}</span></prism-list-item>`;
// The file view of 1 December 2026: a head that stays at the pane's top with the file's name and its badge, and at the end of their row the version picker,
// which names the open version and opens a list of the base and the versions grouped by their branch's prefix, with a Group by choice beside its filter;
// on a wide window the conflict note follows in the head, and on a phone the picker takes its own row and the note sits above the code.
export function fileView({ picked = false, phone = false } = {}) {
  const av = (k, n) => `<prism-avatar slot="icon" kind="${k}" name="${esc(n)}"></prism-avatar>`;
  const counts = (added, removed) => `<prism-line-delta added="${added}" removed="${removed}"></prism-line-delta> · verified`;
  const note = picked ? "" : `<p class="cv-overlap"><prism-icon name="warning" size="xs" aria-hidden="true"></prism-icon><span>Report retry attempts as metrics also changes lines 2–4, so whichever merges second will conflict.</span></p>`;
  const deadline = option("Retry timed-out requests until a deadline", counts(3, 2), { value: "deadline", start: av("agent", CLIENT), detail: picked ? `api · claude/retry-deadline, from main · ${CLIENT}` : `api · claude/retry-deadline, from main · api · review/deadline, from main · ${CLIENT}` });
  const tidy = option("Tidy retry limits", counts(1, 1), { value: "tidy", start: av("agent", CLIENT), detail: `api · claude/tidy, from main · ${CLIENT}` });
  const metrics = option("Report retry attempts as metrics", counts(4, 3), { value: "metrics", start: av("agent", CLIENT), detail: `api · codex/retry-metrics, from main · ${CLIENT}` });
  const count = picked ? 2 : 4;
  return `<div class="cv-file">
    <div class="cv-file-head">
      <div class="cv-head-row"><div class="cv-title"><span class="cv-name">strategy.ts</span><prism-chip tone="neutral" class="cv-comp"><prism-icon slot="start" name="layers" size="xs" aria-hidden="true"></prism-icon>api</prism-chip></div>
      <div class="cv-versions" role="group" aria-label="Versions of this file">
        <prism-picker heading="Versions of strategy.ts" filter-label="Filter versions" value="deadline" display="Retry timed-out requests until a deadline" detail="+3 −2 · ${count} versions">
          <span slot="tools" class="cv-grouping"><span class="cv-grouping-label" aria-hidden="true">Group by</span><prism-segmented label="Group by" value="prefix"><span value="prefix">Prefix</span><span value="work">Work item</span></prism-segmented></span>
          <prism-menu-group label="Base">${option("main", "base", { value: "base:main", start: `<prism-icon slot="icon" name="branch" size="sm" aria-hidden="true"></prism-icon>`, detail: "The file on main" })}</prism-menu-group>
          <prism-menu-group label="claude/ · ${picked ? 1 : 2}">${deadline}${picked ? "" : tidy}</prism-menu-group>
          ${picked ? "" : `<prism-menu-group label="codex/ · 1">${metrics}</prism-menu-group>`}
        </prism-picker>
      </div></div>
      ${phone ? "" : note}
    </div>
    ${phone ? note : ""}
    <div class="cv-body">${codeRows(DEADLINE, !picked)}${strip(picked ? "picked" : "all")}</div>
  </div>`;
}

export function page({ picked = false, only = false, mode = "both" } = {}) {
  if (mode === "file") return `<div class="cv-ide cv-one"><section class="cv-view"><prism-button size="sm" variant="ghost" class="cv-back"><prism-icon name="back" size="xs" aria-hidden="true"></prism-icon><span>Files</span></prism-button>${fileView({ picked, phone: true })}</section></div>`;
  return `<div class="cv-ide${mode === "tree" ? " cv-one" : ""}">
    <aside class="cv-tree-pane">
      <div class="cv-tree-tools">${picked ? `<p class="cv-scope">Showing what <b>Retry timed-out requests until a deadline</b> changes</p>` : ""}<prism-segmented label="Files" value="${only ? "touched" : "all"}"><prism-option value="all"${only ? "" : " selected"}>All files</prism-option><prism-option value="touched"${only ? " selected" : ""}>Touched</prism-option></prism-segmented></div>
      ${filesTree({ only })}
    </aside>
    ${mode === "tree" ? "" : `<section class="cv-view">${fileView({ picked })}</section>`}
  </div>`;
}

export const CSS = `
#artifact.cv-host{padding:0}
.cv-ide{display:grid;grid-template-columns:minmax(240px,var(--prism-list-width)) minmax(0,1fr);height:100%;min-height:0}
.cv-tree-pane{border-inline-end:1px solid var(--prism-color-line);padding:var(--prism-space-2);overflow:auto;display:flex;flex-direction:column;gap:var(--prism-space-2)}
.cv-tree-tools{display:flex;flex-direction:column;gap:var(--prism-space-2)}
.cv-scope{margin:0;font-size:var(--prism-font-size-sm);color:var(--prism-color-ink-muted)}
.cv-tree .prism-tree-twisty.is-gone{display:grid}
.cv-view{display:flex;flex-direction:column;min-height:0;overflow:auto;padding:0 var(--prism-space-4) var(--prism-space-3)}
.cv-file{display:flex;flex:1 0 auto;flex-direction:column;gap:var(--prism-space-2)}
.cv-file-head{position:sticky;top:0;z-index:1;display:flex;flex-direction:column;gap:var(--prism-space-2);margin-inline:calc(-1 * var(--prism-space-4));padding:var(--prism-space-3) var(--prism-space-4);background:var(--prism-color-surface);border-bottom:var(--prism-stroke) solid var(--prism-color-line)}
.cv-head-row{display:flex;align-items:center;justify-content:space-between;gap:var(--prism-space-4);min-width:0}.cv-title{display:flex;flex-wrap:wrap;align-items:center;gap:var(--prism-space-2);min-width:0}.cv-grouping{display:inline-flex;align-items:center;gap:var(--prism-space-2)}.cv-grouping-label{color:var(--prism-color-ink-muted);font-size:var(--prism-font-size-xs);white-space:nowrap}
.cv-name{font-family:var(--prism-font-code);font-size:var(--prism-font-size-md);font-weight:var(--prism-font-weight-bold)}
.cv-versions{flex:0 1 auto;min-width:0;max-width:50%}
.cv-overlap{display:flex;align-items:center;gap:var(--prism-space-2);margin:0;color:var(--prism-color-warning);font-size:var(--prism-font-size-sm)}
.cv-add{color:var(--prism-color-diff-added)} .cv-del{color:var(--prism-color-diff-removed)}
.cv-who{display:inline-flex;gap:2px}
.cv-dim > .prism-tree-row{color:var(--prism-color-ink-faint)}
.cv-body{display:grid;flex:1 0 auto;grid-template-columns:minmax(0,1fr) var(--prism-space-4);gap:var(--prism-space-2);margin-inline-end:calc(-1 * var(--prism-space-4));margin-bottom:calc(-1 * var(--prism-space-3))}
.cv-code{align-self:start;min-width:0;overflow-x:auto;padding-block:var(--prism-space-3);border:var(--prism-stroke) solid var(--prism-color-line);border-radius:var(--prism-radius-md);background:var(--prism-color-sunken);color:var(--prism-color-ink);font-family:var(--prism-font-code);font-size:var(--prism-font-size-sm);line-height:var(--prism-line-height-code)}
.cv-row{display:grid;grid-template-columns:calc(4ch + var(--prism-space-4)) calc(4ch + var(--prism-space-4)) calc(1ch + var(--prism-space-5)) minmax(max-content,1fr);min-width:max-content}
.cv-row > span{box-sizing:border-box;white-space:pre}
.cv-num{padding-inline-end:var(--prism-space-3);color:var(--prism-color-ink-muted);font-variant-numeric:tabular-nums;text-align:end;user-select:none}
.cv-num + .cv-num{border-inline-end:var(--prism-stroke) solid var(--prism-color-line)}
.cv-mark{color:var(--prism-color-ink-muted);text-align:center;user-select:none}
.cv-text{padding-inline-end:var(--prism-space-6)}
.cv-row[data-op="add"] > span{background:var(--prism-color-diff-added-soft)}
.cv-row[data-op="del"] > span{background:var(--prism-color-diff-removed-soft)}
.cv-row[data-op="add"] .cv-mark{color:var(--prism-color-diff-added)}
.cv-row[data-op="del"] .cv-mark{color:var(--prism-color-diff-removed)}
.cv-row[data-conflict] > .cv-mark{box-shadow:inset var(--prism-stroke-strong) 0 0 var(--prism-color-warning)}
.cv-code [class*="tok-"]{color:var(--prism-color-ink)}
.cv-code .tok-keyword{color:var(--prism-color-syntax-keyword)}
.cv-code .tok-string{color:var(--prism-color-syntax-string)}
.cv-code .tok-number{color:var(--prism-color-syntax-number)}
.cv-code .tok-type{color:var(--prism-color-syntax-type)}
.cv-code .tok-function{color:var(--prism-color-syntax-function)}
.cv-strip{position:relative;border-inline-start:var(--prism-stroke) solid var(--prism-color-line);background:var(--prism-color-surface)}
.cv-strip > i{position:absolute;inset-inline:var(--prism-stroke);border-radius:var(--prism-stroke)}
.cv-strip > i[data-kind="add"]{background:var(--prism-color-diff-added)}
.cv-strip > i[data-kind="del"]{background:var(--prism-color-diff-removed)}
.cv-strip > i[data-kind="conflict"]{background:var(--prism-color-warning)}
.cv-strip > b{position:absolute;inset:0;background:color-mix(in srgb, var(--prism-color-ink) 12%, transparent);pointer-events:none}
${runRules}
.cv-one{grid-template-columns:minmax(0,1fr)}.cv-one .cv-tree-pane{border-inline-end:0}.cv-back{align-self:flex-start;margin-top:var(--prism-space-3);margin-bottom:var(--prism-space-2)}
@media (max-width:760px){.cv-ide{grid-template-columns:minmax(0,1fr)}.cv-tree-pane{border-inline-end:0}}
@media (max-width:720px){.cv-head-row{flex-direction:column;align-items:stretch}.cv-versions{max-width:none}}
`;
