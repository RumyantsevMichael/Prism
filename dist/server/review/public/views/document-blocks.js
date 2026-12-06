// Generated from src/server/review/public/views/document-blocks.ts by scripts/native-build/compile.mjs.
import { EXPLICIT_ANCHOR, FENCE, LIST_ITEM, QUOTE, renderText, startsBlock } from "./markdown.js";
import { escapeHtml } from "./util.js";
const BLOCK_KINDS = Object.freeze(["heading", "paragraph", "item", "table", "code", "quote", "file"]);
const BREAKING_TAG = /<\/?(?:p|li|ul|ol|blockquote|h[1-6]|table|thead|tbody|tr|th|td|div|pre|br|prism-code)\b[^>]*>/gi;
const ANY_TAG = /<[^>]*>/g;
const decodeEntities = (value) => value.replace(/&(?:quot|gt|lt|#39|#x27|amp);/g, (entity) => ({ "&quot;": '"', "&gt;": ">", "&lt;": "<", "&#39;": "'", "&#x27;": "'", "&amp;": "&" })[entity]);
function shownText(html) {
  return decodeEntities(html.replace(BREAKING_TAG, " ").replace(ANY_TAG, "")).replace(/\s+/g, " ").trim();
}
function sourceLines(content) {
  const lines = content.split("\n").map((line) => line.replace(/\r$/, ""));
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}
const joined = (lines) => lines.map((line) => line.trimEnd()).join("\n").trimEnd();
function documentBlocks(path, content) {
  const raw = sourceLines(content);
  if (!path.toLowerCase().endsWith(".md")) {
    const text = joined(raw);
    return [{ index: 0, kind: "file", startLine: 1, endLine: Math.max(1, raw.length), text, shown: text }];
  }
  const lines = raw.map((line) => escapeHtml(line));
  const spans = [];
  let fence = null;
  let paragraph = null;
  let quote = null;
  let item = null;
  let anchor = null;
  const lists = [];
  const endItem = () => {
    if (item) spans.push({ kind: "item", ...item });
    item = null;
  };
  const closeLists = (indent = -1) => {
    while (lists.length && lists.at(-1).indent > indent) lists.pop();
    if (!lists.length) endItem();
  };
  let filled = -1;
  const listContinues = (from) => {
    if (!lists.length) return false;
    if (filled < from) for (filled = from; filled < lines.length && !lines[filled].trim(); ) filled += 1;
    if (filled >= lines.length) return false;
    return LIST_ITEM.test(lines[filled]) || /^\s{2,}\S/.test(lines[filled]);
  };
  const flush = () => {
    if (paragraph) spans.push({ kind: "paragraph", ...paragraph });
    if (quote) spans.push({ kind: "quote", start: quote.start, end: quote.end });
    paragraph = null;
    quote = null;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const listed = line.match(LIST_ITEM);
    const marker = line.trim().match(FENCE)?.[1] ?? null;
    if (paragraph && (fence || !line.trim() || startsBlock(line, lines[index + 1]))) flush();
    if (quote && !QUOTE.test(line) && (!line.trim() || startsBlock(line, lines[index + 1]) || !quote.last.trim())) flush();
    if (fence && marker?.[0] === fence.marker) {
      spans.push({ kind: "code", start: fence.start, end: index });
      fence = null;
    } else if (fence) {
      if (line.trim()) fence.end = index;
    } else if (quote) {
      quote.end = index;
      quote.last = line.replace(QUOTE, "");
    } else if (paragraph) {
      paragraph.end = index;
    } else if (marker) {
      closeLists();
      fence = { marker: marker[0], start: index, end: index };
    } else if (line.trim().startsWith("|") && /^\s*\|?\s*:?-+/.test(lines[index + 1] ?? "")) {
      closeLists();
      const start = index;
      index += 2;
      while (index < lines.length && lines[index].trim().startsWith("|")) index += 1;
      index -= 1;
      spans.push({ kind: "table", start, end: index });
    } else if (EXPLICIT_ANCHOR.test(line)) {
      closeLists();
      anchor = /^#{1,6}\s/.test(lines[index + 1] ?? "") ? index : null;
      continue;
    } else if (/^#{1,6}\s/.test(line)) {
      closeLists();
      spans.push({ kind: "heading", start: anchor ?? index, end: index });
    } else if (listed) {
      const indent = listed[1].replace(/\t/g, "    ").length;
      const type = listed[3] === void 0 ? "ul" : "ol";
      closeLists(indent);
      const top = lists.at(-1);
      if (top && top.indent === indent && top.type !== type) closeLists(indent - 1);
      if (lists.at(-1)?.indent === indent) {
        if (lists.length === 1) {
          endItem();
          item = { start: index, end: index };
        } else item.end = index;
      } else {
        if (!lists.length) item = { start: index, end: index };
        else item.end = index;
        lists.push({ type, indent });
      }
    } else if (lists.length && /^\s{2,}\S/.test(line)) {
      item.end = index;
    } else if (QUOTE.test(line)) {
      closeLists();
      quote = { start: index, end: index, last: line.replace(QUOTE, "") };
    } else if (line.trim()) {
      closeLists();
      paragraph = { start: index, end: index };
    } else if (!listContinues(index + 1)) {
      closeLists();
    }
    anchor = null;
  }
  flush();
  if (fence) spans.push({ kind: "code", start: fence.start, end: fence.end });
  closeLists();
  return spans.map(({ kind, start, end }, position) => {
    const text = joined(raw.slice(start, end + 1));
    return { index: position, kind, startLine: start + 1, endLine: end + 1, text, shown: shownText(renderText(path, text)) };
  });
}
function blockAtLine(blocks, line) {
  return blocks.find((block) => block.startLine <= line && line <= block.endLine) ?? null;
}
function placeNote(written, blocks) {
  const gone = { status: "gone", index: null, line: null, words: null };
  const block = written.block;
  if (!block) return gone;
  const at = (status, target) => ({ status, index: target.index, line: target.startLine, words: placeWords(written.words, target) });
  if (block.kind === "file") {
    const file = blocks.length === 1 && blocks[0].kind === "file" ? blocks[0] : null;
    if (!file) return gone;
    return at(written.sameVersion || file.text === block.text ? "same" : "changed", file);
  }
  if (written.sameVersion && blocks[block.index]?.text === block.text) return at("same", blocks[block.index]);
  const nearer = (candidate, best2) => Math.abs(candidate.index - block.index) < Math.abs(best2.index - block.index) || Math.abs(candidate.index - block.index) === Math.abs(best2.index - block.index) && candidate.index > best2.index;
  const nearest = (candidates) => candidates.reduce((best2, candidate) => best2 === null || nearer(candidate, best2) ? candidate : best2, null);
  const found = lookup(blocks);
  const exact = nearest(found.byText.get(block.text) ?? []);
  if (exact) return at("same", exact);
  const words = wordSet(block.shown);
  const shared = /* @__PURE__ */ new Map();
  for (const word of words) for (const candidate of found.byWord.get(word) ?? []) if (candidate.kind === block.kind) shared.set(candidate, (shared.get(candidate) ?? 0) + 1);
  let best = null, bestShare = 0;
  for (const [candidate, count] of shared) {
    const share = count / Math.max(words.size, found.sizes[candidate.index]);
    if (share < 0.4) continue;
    if (share > bestShare || share === bestShare && best !== null && nearer(candidate, best)) {
      best = candidate;
      bestShare = share;
    }
  }
  return best ? at("changed", best) : gone;
}
const lookups = /* @__PURE__ */ new WeakMap();
function lookup(blocks) {
  let found = lookups.get(blocks);
  if (found) return found;
  found = { byText: /* @__PURE__ */ new Map(), byWord: /* @__PURE__ */ new Map(), sizes: [] };
  for (const candidate of blocks) {
    const sameText = found.byText.get(candidate.text);
    if (sameText) sameText.push(candidate);
    else found.byText.set(candidate.text, [candidate]);
    const words = wordSet(candidate.shown);
    found.sizes[candidate.index] = words.size;
    for (const word of words) {
      const holding = found.byWord.get(word);
      if (holding) holding.push(candidate);
      else found.byWord.set(word, [candidate]);
    }
  }
  lookups.set(blocks, found);
  return found;
}
const wordSet = (text) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
function wordStart(shown, text, occurrence = 1) {
  let found = 0;
  if (!text) return { start: null, found };
  for (let at = shown.indexOf(text); at !== -1; at = shown.indexOf(text, at + 1)) {
    found += 1;
    if (found === occurrence) return { start: at, found };
  }
  return { start: null, found };
}
function placeWords(words, block) {
  if (words === null) return null;
  const shown = block.shown;
  const from = Math.min(Math.max(words.start, 0), shown.length);
  if (shown.startsWith(words.text, from)) return { status: "kept", start: from };
  const after = firstStart(shown, words.text, from, shown.length);
  const before = lastStartBefore(shown, words.text, from, after === -1 ? from : after - from);
  if (after === -1 && before === -1) return { status: "gone", start: null };
  const start = before === -1 ? after : after === -1 ? before : from - before <= after - from ? before : after;
  return { status: "kept", start };
}
const appearsIn = (shown, text, lo, end) => firstStart(shown, text, lo, end) !== -1;
function firstStart(shown, text, from, end) {
  const last = Math.min(end, shown.length - text.length + 1);
  if (from >= last) return -1;
  const [anchor, offset] = rarest(text);
  const region = shown.slice(0, last - 1 + text.length);
  let compared = 0;
  for (let at = region.indexOf(anchor, from + offset); at !== -1; at = region.indexOf(anchor, at + 1)) {
    const start = at - offset;
    if (start >= last) return -1;
    if (region.startsWith(text, start)) return start;
    compared += text.length;
    if (compared > 4 * (at - from) + 4 * text.length) return linearStart(region, text, start + 1);
  }
  return -1;
}
function linearStart(shown, text, from) {
  const fallback = new Int32Array(text.length);
  for (let index = 1, matched = 0; index < text.length; index += 1) {
    while (matched > 0 && text.charCodeAt(index) !== text.charCodeAt(matched)) matched = fallback[matched - 1];
    if (text.charCodeAt(index) === text.charCodeAt(matched)) matched += 1;
    fallback[index] = matched;
  }
  for (let index = from, matched = 0; index < shown.length; index += 1) {
    const code = shown.charCodeAt(index);
    while (matched > 0 && code !== text.charCodeAt(matched)) matched = fallback[matched - 1];
    if (code === text.charCodeAt(matched)) matched += 1;
    if (matched === text.length) return index - text.length + 1;
  }
  return -1;
}
function rarest(text) {
  const counts = /* @__PURE__ */ new Map();
  for (const character of text) counts.set(character, (counts.get(character) ?? 0) + 1);
  let best = "", count = Infinity;
  for (const [character, times] of counts) if (times < count) {
    best = character;
    count = times;
  }
  return [best, text.indexOf(best)];
}
function lastStartBefore(shown, text, end, reach) {
  const floor = Math.max(0, end - reach);
  if (end <= floor) return -1;
  let limit = end;
  let width = Math.max(text.length, 64);
  let lo = Math.max(floor, end - width);
  while (!appearsIn(shown, text, lo, limit)) {
    if (lo === floor) return -1;
    limit = lo;
    width *= 2;
    lo = Math.max(floor, end - width);
  }
  let low = lo;
  while (limit - low > 1) {
    const middle = low + Math.floor((limit - low) / 2);
    if (appearsIn(shown, text, middle, limit)) low = middle;
    else limit = middle;
  }
  return low;
}
export {
  BLOCK_KINDS,
  blockAtLine,
  documentBlocks,
  placeNote,
  placeWords,
  shownText,
  wordStart
};
