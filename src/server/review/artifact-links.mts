import path from "node:path";
import { artifactAddress, artifactLocation, artifactPathOf, kindInScope, locationArtifact, repositoryScope, WORKSPACE_SCOPE } from "../workflow/artifact-paths.mjs";
import type { Scope } from "../workflow/artifact-paths.mjs";

// Links in a store artifact are mostly written for the paths a checkout gives artifacts, so each relative link is resolved against the artifact's store location first
// and then through its checkout path, mapped back to a store location of the same scope or the nearest scope above it, else of the one other scope that holds it, or to a code file of the artifact's repository.

// A link as the review page's Markdown renderer (public/views/markdown.js) renders it: [label](target), with no space in the target, and never an image, ![alt](target).
// The renderer and this extraction agree on what is a link, so every link the page shows comes resolved from the server.
const LINK = /(!?)\[([^\]]+)\]\(([^)\s]+)\)/g;
// A fence opens with three or more backticks or tildes and closes on a line that starts with the same character, as the renderer reads it.
const FENCE = /^(`{3,}|~{3,})/;
// A link with a scheme, a protocol-relative or root path, or only an anchor is no link relative to the artifact.
const NOT_RELATIVE = /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i;

// The path a link names without its anchor and query, decoded where it is percent-encoded, or null when nothing is left.
function linkPath(href: any) {
  const bare = href.split("#")[0].split("?")[0];
  if (!bare) return null;
  try { return decodeURIComponent(bare); }
  catch { return bare; }
}

// A path joined to a folder and normalized, or null when it climbs above the root.
function joined(folder: string, target: string) {
  const normalized = path.posix.normalize(path.posix.join(folder, target));
  return normalized === "." || normalized === ".." || normalized.startsWith("../") ? null : normalized;
}

/** The relative Markdown links of a text in order, as { line, href }, with line counted from 1; links inside fenced code blocks and inline code are left out. */
export function markdownLinks(content: any) {
  const links: any[] = [];
  let fence: any = null;
  String(content ?? "").split(/\r?\n/).forEach((text, index) => {
    const marker = text.trim().match(FENCE);
    if (marker) {
      fence = fence === null ? marker[1][0] : fence === marker[1][0] ? null : fence;
      return;
    }
    if (fence !== null) return;
    for (const [, image, , href] of text.replace(/`[^`]+`/g, (code) => " ".repeat(code.length)).matchAll(LINK)) {
      if (!image && !NOT_RELATIVE.test(href) && !href.startsWith("//")) links.push({ line: index + 1, href });
    }
  });
  return links;
}

/** The project-relative path that a checkout configured by kinds gives a store artifact address, or null when it configures none for the kind or the path names another kind. */
export function checkoutPathOf(kinds: any, { kind, rest }: { kind: any; rest: any }) {
  const file = artifactPathOf(kinds, kind, rest);
  if (file === null) return null;
  const address = artifactAddress(kinds, file);
  return address?.kind === kind && address!.rest === rest ? file : null;
}

/** The code-repository ref of a file, code:<repository>:<path>. */
export const codeRefOf = (repository: string, file: string) => `code:${repository}:${file}`;

/** The repository and path that a code-repository ref names, or null when it is no such ref. */
export function parseCodeRef(ref: any) {
  const match = /^code:([^:/]+):(.+)$/.exec(typeof ref === "string" ? ref : "");
  return match ? { repository: match[1], path: match[2] } : null;
}

/**
 * The links of a store artifact's text as { line, href, target, resolved }, with target store:<location> of the artifact the link names, code:<repository>:<path> of the code file it names, or null:
 * location is the artifact's location below artifacts/, kinds the configured artifact kinds of a checkout of its repository, or Prism's default paths, and has(location) whether the store holds an artifact there;
 * scopes lists every scope the store holds, or null to look only in the artifact's own scope and the scopes above it;
 * repository is the code repository of the artifact's scope, or null when the page reads through no checkout for the workspace scope, sources the review sources that registered checkouts of it list, or null when none is registered,
 * and cloned the files that the repository's code clone holds at the remote's default branch, without secrets, or null while its code content is off or it has no clone.
 * A link resolves against the location first, and then through the artifact's checkout path, to a location of the artifact's own scope or the nearest scope above it,
 * else to the one other scope that holds it, while one that several other scopes hold is unresolved with reason ambiguous and candidates listing their locations,
 * or, for a path the kinds give no artifact kind, to a code file, which with files true also carries file, its path in the repository: resolved when a checkout lists it or the clone holds it,
 * and otherwise resolved null with reason code_not_available when no checkout of the repository is registered;
 * a path under an artifact kind's folder that no scope holds resolves to the code file only when a checkout lists it or the clone holds it,  and is otherwise unresolved, with file when files is true.
 */
export function resolveLinks({ content, location, kinds, has, scopes = null, repository = null, sources = null, cloned = null, files = false }: { content: any; location: any; kinds: any; has: any; scopes?: readonly Scope[] | null; repository?: string | null; sources?: any; cloned?: any; files?: boolean }) {
  // A code file's path in its repository is named only for a reader that follows it itself, and the page's answer keeps its own shape.
  const named = (file: string) => files ? { file } : {};
  const artifact = locationArtifact(location);
  const own = artifact ? checkoutPathOf(kinds, artifact) : null;
  return markdownLinks(content).map(({ line, href }) => {
    const found = resolveLink(href, { location, artifact, own, kinds, has, scopes });
    if (found?.store) return { line, href, target: found.store, resolved: true };
    if (found?.ambiguous) return { line, href, target: null, resolved: false, reason: "ambiguous", candidates: found.ambiguous };
    if (found?.checkout) {
      if (repository !== null && (sources?.has(found.checkout) || cloned?.has(found.checkout))) return { line, href, target: codeRefOf(repository, found.checkout), ...named(found.checkout), resolved: true };
      return { line, href, target: null, ...named(found.checkout), resolved: false };
    }
    if (found?.code) {
      if (repository !== null && (sources?.has(found.code) || cloned?.has(found.code))) return { line, href, target: codeRefOf(repository, found.code), ...named(found.code), resolved: true };
      if (sources === null) return { line, href, target: repository === null ? null : codeRefOf(repository, found.code), ...named(found.code), resolved: null, reason: "code_not_available" };
    }
    return { line, href, target: null, resolved: false };
  });
}

// The scopes a link of an artifact in scope looks in first, nearest first: its own, its repository's for a component, and the workspace.
function nearestScopes(scope: Scope): Scope[] {
  if (scope.kind === "workspace") return [WORKSPACE_SCOPE];
  if (scope.kind === "component") return [scope, repositoryScope(scope.repository), WORKSPACE_SCOPE];
  return [scope, WORKSPACE_SCOPE];
}

// What a link names: { store } with the store ref of an artifact, { ambiguous } with the locations of several, { code } with the checkout path of a file outside every artifact kind,
// { checkout } with the checkout path of a file under an artifact kind's folder that no scope holds, or null.
function resolveLink(href: any, { location, artifact, own, kinds, has, scopes }: { location: any; artifact: any; own: any; kinds: any; has: any; scopes: readonly Scope[] | null }) {
  const wanted = linkPath(href);
  if (wanted === null) return null;
  const direct = joined(path.posix.dirname(location), wanted);
  if (direct !== null && has(direct)) return { store: `store:${direct}` };
  if (!artifact || own === null) return null;
  const file = joined(path.posix.dirname(own), wanted);
  if (file === null) return null;
  const address = artifactAddress(kinds, file);
  if (!address) return { code: file };
  if (address.rest === "") return null;
  const near = nearestScopes(artifact.scope);
  for (const scope of near) {
    const candidate = artifactLocation(scope, address);
    if (has(candidate)) return { store: `store:${candidate}` };
  }
  // A link written for a checkout's layout names no scope, so one that no nearer scope holds names the artifact that exactly one other scope holds, as a read by path finds it.
  const tried = new Set(near.map((scope) => artifactLocation(scope, address)));
  const others = [...new Set((scopes ?? []).filter((scope) => kindInScope(address.kind, scope)).map((scope) => artifactLocation(scope, address)))]
    .filter((candidate) => !tried.has(candidate) && has(candidate));
  if (others.length === 1) return { store: `store:${others[0]}` };
  if (others.length > 1) return { ambiguous: others.sort() };
  // A file under an artifact kind's folder that no scope holds may still be one its checkout keeps, such as a frozen test beside a plan.
  return { checkout: file };
}

// The project-relative targets of a Markdown document's links, resolved against the document's folder, without their anchors.
export function relativeLinkTargets(source: any, documentPath: any) {
  const targets = [];
  for (const match of (source ?? "").matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const raw = match[1].split("#")[0];
    if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("/")) continue;
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch { /* keep the raw target */ }
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(documentPath), decoded));
    if (!target.startsWith("../")) targets.push(target);
  }
  return targets;
}
