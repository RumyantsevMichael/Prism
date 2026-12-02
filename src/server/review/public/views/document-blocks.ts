import { EXPLICIT_ANCHOR, FENCE, LIST_ITEM, QUOTE, renderText, startsBlock } from "./markdown.js";
import { escapeHtml } from "./util.js";

// The blocks of a document that notes are written at, and where a note shows on a later version: the one rule that the server and the review page share.
// A Markdown file's blocks are its top-level rendered blocks in source order, split as renderText splits them;
// any other file, such as a diagram view, is one block of kind file that is the whole file.

export type BlockKind = "heading" | "paragraph" | "item" | "table" | "code" | "quote" | "file";
export type Block = { index: number; kind: BlockKind; startLine: number; endLine: number; text: string; shown: string };
export type WrittenBlock = { index: number; kind: BlockKind; text: string; shown: string };
export type Words = { text: string; start: number };
export type WordsPlacement = { status: "kept"; start: number } | { status: "gone"; start: null };
export type Placement = { status: "same" | "changed" | "gone"; index: number | null; line: number | null; words: WordsPlacement | null };

export const BLOCK_KINDS: readonly BlockKind[] = Object.freeze(["heading", "paragraph", "item", "table", "code", "quote", "file"]);

// The tags whose boundary a reader sees as a break between words: block elements, table cells, and line breaks; inline marks such as strong, em, code, and links join their text.
const BREAKING_TAG = /<\/?(?:p|li|ul|ol|blockquote|h[1-6]|table|thead|tbody|tr|th|td|div|pre|br|prism-code)\b[^>]*>/gi;
const ANY_TAG = /<[^>]*>/g;

const decodeEntities = (value: string) => value.replace(/&(?:quot|gt|lt|#39|#x27|amp);/g, (entity) => ({ "&quot;": "\"", "&gt;": ">", "&lt;": "<", "&#39;": "'", "&#x27;": "'", "&amp;": "&" } as Record<string, string>)[entity]);

/** The text a reader sees of rendered HTML: without markup, with entities decoded, each block boundary, cell, and line break read as whitespace, every run of whitespace one space, and trimmed. */
export function shownText(html: string) {
  return decodeEntities(html.replace(BREAKING_TAG, " ").replace(ANY_TAG, "")).replace(/\s+/g, " ").trim();
}

// A file's lines as get_artifact numbers them; a line ending at the end of the file starts no further line.
function sourceLines(content: string) {
  const lines = content.split("\n").map((line) => line.replace(/\r$/, ""));
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

const joined = (lines: string[]) => lines.map((line) => line.trimEnd()).join("\n").trimEnd();

/**
 * The blocks of one version of a store artifact, numbered from 0 in source order, each as { index, kind, startLine, endLine, text, shown }:
 * a Markdown file splits as renderText renders it, each heading with an explicit anchor line directly above it, each paragraph, top-level list item with its nested lines, whole table, whole fenced block, and whole quote;
 * any other file is the one block 0 of kind file.
 */
export function documentBlocks(path: string, content: string): Block[] {
  const raw = sourceLines(content);
  if (!path.toLowerCase().endsWith(".md")) {
    const text = joined(raw);
    return [{ index: 0, kind: "file", startLine: 1, endLine: Math.max(1, raw.length), text, shown: text }];
  }
  const lines = raw.map((line) => escapeHtml(line));
  const spans: { kind: BlockKind; start: number; end: number }[] = [];
  let fence = null as { marker: string; start: number; end: number } | null;
  let paragraph = null as { start: number; end: number } | null;
  let quote = null as { start: number; end: number; last: string } | null;
  let item = null as { start: number; end: number } | null;
  let anchor = null as number | null;
  const lists: { type: string; indent: number }[] = [];
  const endItem = () => { if (item) spans.push({ kind: "item", ...item }); item = null; };
  const closeLists = (indent = -1) => {
    while (lists.length && lists.at(-1)!.indent > indent) lists.pop();
    if (!lists.length) endItem();
  };
  const listContinues = (from: number) => {
    let next = from;
    while (next < lines.length && !lines[next].trim()) next += 1;
    if (next >= lines.length || !lists.length) return false;
    return LIST_ITEM.test(lines[next]) || /^\s{2,}\S/.test(lines[next]);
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
      // An explicit anchor line belongs to the heading directly below it; one above anything else renders as no block.
      anchor = /^#{1,6}\s/.test(lines[index + 1] ?? "") ? index : null;
      continue;
    } else if (/^#{1,6}\s/.test(line)) {
      closeLists();
      spans.push({ kind: "heading", start: anchor ?? index, end: index });
    } else if (listed) {
      const indent = listed[1].replace(/\t/g, "    ").length;
      const type = listed[3] === undefined ? "ul" : "ol";
      closeLists(indent);
      const top = lists.at(-1);
      if (top && top.indent === indent && top.type !== type) closeLists(indent - 1);
      if (lists.at(-1)?.indent === indent) {
        if (lists.length === 1) { endItem(); item = { start: index, end: index }; }
        else item!.end = index;
      } else {
        if (!lists.length) item = { start: index, end: index };
        else item!.end = index;
        lists.push({ type, indent });
      }
    } else if (lists.length && /^\s{2,}\S/.test(line)) {
      item!.end = index;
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

/** The block that holds a 1-based line of a version, or null for a line past the end or one that lies between blocks. */
export function blockAtLine(blocks: Block[], line: number) {
  return blocks.find((block) => block.startLine <= line && line <= block.endLine) ?? null;
}

/**
 * Where a note written on one block shows on a version with these blocks: same at the nearest block whose text equals the written text exactly, on the note's own version its written block;
 * else changed at the block of the same kind whose distinct words share the largest part with the written text's, at least 0.4 of the larger set, the nearest on a tie; else gone.
 * A note on a file block is same on an unchanged file and changed on any other version, never gone.
 */
export function placeNote(written: { block: WrittenBlock | null; words: Words | null; sameVersion: boolean }, blocks: Block[]): Placement {
  const gone: Placement = { status: "gone", index: null, line: null, words: null };
  const block = written.block;
  if (!block) return gone;
  const at = (status: "same" | "changed", target: Block): Placement => ({ status, index: target.index, line: target.startLine, words: placeWords(written.words, target) });
  if (block.kind === "file") {
    const file = blocks.length === 1 && blocks[0].kind === "file" ? blocks[0] : null;
    if (!file) return gone;
    return at(written.sameVersion || file.text === block.text ? "same" : "changed", file);
  }
  if (written.sameVersion && blocks[block.index]?.text === block.text) return at("same", blocks[block.index]);
  // Of two blocks as near as each other, the later one wins, since text added above a block moves it down.
  const nearer = (candidate: Block, best: Block) => Math.abs(candidate.index - block.index) < Math.abs(best.index - block.index) || (Math.abs(candidate.index - block.index) === Math.abs(best.index - block.index) && candidate.index > best.index);
  const nearest = (candidates: Block[]) => candidates.reduce<Block | null>((best, candidate) => best === null || nearer(candidate, best) ? candidate : best, null);
  const exact = nearest(blocks.filter((candidate) => candidate.text === block.text));
  if (exact) return at("same", exact);
  const words = wordSet(block.shown);
  let best: Block | null = null, bestShare = 0;
  for (const candidate of blocks) {
    if (candidate.kind !== block.kind) continue;
    const other = wordSet(candidate.shown);
    const larger = Math.max(words.size, other.size);
    if (larger === 0) continue;
    let shared = 0;
    for (const word of words) if (other.has(word)) shared += 1;
    const share = shared / larger;
    if (share < 0.4) continue;
    if (share > bestShare || (share === bestShare && best !== null && nearer(candidate, best))) { best = candidate; bestShare = share; }
  }
  return best ? at("changed", best) : gone;
}

const wordSet = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []));

/** The starts of every appearance of words in a block's shown text, in order, overlapping ones too. */
export function wordStarts(shown: string, text: string) {
  const starts: number[] = [];
  if (!text) return starts;
  for (let at = shown.indexOf(text); at !== -1; at = shown.indexOf(text, at + 1)) starts.push(at);
  return starts;
}

/** Where a note's words show in a block: kept at the appearance whose start is nearest the written start, or gone when the block's shown text no longer holds them; null for a note about its whole block. */
export function placeWords(words: Words | null, block: Block): WordsPlacement | null {
  if (words === null) return null;
  const starts = wordStarts(block.shown, words.text);
  if (!starts.length) return { status: "gone", start: null };
  const start = starts.reduce((best, candidate) => Math.abs(candidate - words.start) < Math.abs(best - words.start) ? candidate : best);
  return { status: "kept", start };
}
