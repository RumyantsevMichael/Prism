// Generated from src/server/workflow/yaml-edit.mts by scripts/native-build/compile.mjs.
import { isAlias, isMap, isPair, isScalar, isSeq, parseDocument } from "../../../vendor/yaml/index.js";
class YamlEditError extends Error {
  constructor(key, line, reason) {
    super(`Prism cannot change ${key} in .prism/workflow.yaml${line === null ? "" : ` at line ${line}`}, because ${reason}; change it by hand (config_edit_unsupported).`);
    this.name = "YamlEditError";
    this.code = "config_edit_unsupported";
    this.key = key;
    this.line = line;
  }
}
const UNIT = 2;
const lineOf = (text, offset) => text.slice(0, offset).split("\n").length;
const lineStart = (text, offset) => text.lastIndexOf("\n", offset - 1) + 1;
const columnOf = (text, offset) => offset - lineStart(text, offset);
function lineEnd(text, offset) {
  const next = text.indexOf("\n", offset);
  if (next === -1) return text.length;
  return next > 0 && text[next - 1] === "\r" ? next - 1 : next;
}
const parse = (text) => parseDocument(text, { uniqueKeys: true });
function plainReads(value, flow) {
  if (value === "" || /[\r\n]/.test(value) || value !== value.trim()) return false;
  const document = parse(flow ? `k: [${value}]
` : `k: ${value}
`);
  if (document.errors.length || !isMap(document.contents) || document.contents.items.length !== 1) return false;
  let node = document.contents.items[0].value;
  if (flow) {
    if (!isSeq(node) || node.items.length !== 1) return false;
    node = node.items[0];
  }
  return isScalar(node) && node.type === "PLAIN" && node.value === value && !node.comment && !node.tag && !node.anchor;
}
const scalar = (value, flow, safe) => !safe && plainReads(value, flow) ? value : JSON.stringify(value);
function render(value, safe) {
  if (value === null) return { inline: "null", lines: [] };
  if (typeof value === "string") {
    if (!safe && value.includes("\n") && !value.endsWith("\n") && !value.includes("\r")) {
      const lines2 = value.split("\n");
      const indicator = /^\s/.test(lines2[0]) ? String(UNIT) : "";
      return { inline: `|${indicator}-`, lines: lines2 };
    }
    return { inline: scalar(value, false, safe), lines: [] };
  }
  if (Array.isArray(value) && value.some((item) => typeof item !== "string")) {
    const lines2 = [];
    for (const item of value) {
      const nested = render(item, safe);
      if (nested.inline !== null) {
        lines2.push(`- ${nested.inline}`);
        continue;
      }
      nested.lines.forEach((line, index) => lines2.push(index === 0 ? `- ${line}` : line === "" ? "" : `${" ".repeat(UNIT)}${line}`));
    }
    return { inline: null, lines: lines2 };
  }
  if (Array.isArray(value)) return { inline: `[${value.map((item) => scalar(item, true, safe)).join(", ")}]`, lines: [] };
  const entries = Object.entries(value);
  if (!entries.length) return { inline: "{}", lines: [] };
  const lines = [];
  for (const [key, item] of entries) {
    const nested = render(item, safe);
    lines.push(nested.inline === null ? `${scalar(key, false, false)}:` : `${scalar(key, false, false)}: ${nested.inline}`);
    lines.push(...nested.lines.map((line) => line === "" ? "" : `${" ".repeat(UNIT)}${line}`));
  }
  return { inline: null, lines };
}
function contentEnd(node) {
  if ((isMap(node) || isSeq(node)) && !node.flow && node.items.length) {
    const last = node.items.at(-1);
    if (isPair(last)) return last.value && last.value.range ? contentEnd(last.value) : last.key.range[1];
    return contentEnd(last);
  }
  return node.range[1];
}
function anchored(node) {
  if (!node || typeof node !== "object") return null;
  if (node.anchor) return node;
  if (isPair(node)) return anchored(node.key) ?? anchored(node.value);
  if (isMap(node) || isSeq(node)) for (const item of node.items) {
    const found = anchored(item);
    if (found) return found;
  }
  return null;
}
function simpleFlow(node, text) {
  if (!(isMap(node) || isSeq(node)) || !node.flow) return false;
  const source = text.slice(node.range[0], node.range[1]);
  if (/[#\n]/.test(source)) return false;
  const plain = (item) => isScalar(item) && !item.anchor && !item.tag;
  return node.items.every((item) => isPair(item) ? plain(item.key) && (item.value === null || plain(item.value)) : plain(item));
}
const indented = (lines, column, eol) => lines.map((line) => `${eol}${line === "" ? "" : `${" ".repeat(column)}${line}`}`).join("");
const nestedValue = (path, value) => path.reduceRight((inner, key) => ({ [key]: inner }), value);
function editYamlValue(text, path, value, { key = path.join("."), safe = false } = {}) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const document = parse(text);
  if (document.errors.length) throw new YamlEditError(key, null, "the file is not valid YAML");
  const refuse = (node, reason) => {
    throw new YamlEditError(key, node?.range ? lineOf(text, node.range[0]) : null, reason);
  };
  let map = document.contents;
  for (let depth = 0; depth < path.length; depth += 1) {
    if (!isMap(map)) refuse(map, "the mapping that holds it is not a block mapping");
    if (map.flow) refuse(map, "the mapping that holds it is written in flow style");
    if (map.anchor || map.tag) refuse(map, "the mapping that holds it carries an anchor or a tag");
    const pair = map.items.find((item) => isScalar(item.key) && item.key.value === path[depth]);
    if (!pair) {
      if (value === null) return text;
      return append(text, map, depth === 0 && map === document.contents, path[depth], nestedValue(path.slice(depth + 1), value), eol, safe);
    }
    const node = pair.value;
    if (isAlias(node)) refuse(node, "its value is an alias");
    const last = depth === path.length - 1;
    if (!last && isMap(node)) {
      map = node;
      continue;
    }
    if (!last && !(node === null || isScalar(node) && node.value === null)) refuse(node, "a value that is not a mapping holds it");
    if (node && (node.anchor || node.tag)) refuse(node, "its value carries an anchor or a tag");
    if (node && (isMap(node) || isSeq(node)) && node.flow && !simpleFlow(node, text)) refuse(node, "its value is written in flow style");
    const lost = anchored(node);
    if (lost) refuse(lost, "its value holds an anchor that an alias may name");
    if (last && value === null && (node === null || isScalar(node) && node.value === null)) return text;
    return replace(text, pair, last ? value : nestedValue(path.slice(depth + 1), value), eol, safe);
  }
  return text;
}
function replace(text, pair, value, eol, safe) {
  const rendered = render(value, safe);
  const colon = text.indexOf(":", pair.key.range[1]);
  const keyColumn = columnOf(text, pair.key.range[0]);
  const node = pair.value;
  const keyLineEnd = lineEnd(text, colon);
  let inlineStart = colon + 1;
  let inlineEnd = colon + 1;
  let prefix = " ";
  let rest = null;
  let childColumn = keyColumn + UNIT;
  const empty = node === null || isScalar(node) && node.value === null && node.range[0] === node.range[1];
  if (!empty && node.range[0] > keyLineEnd) {
    let start = lineStart(text, node.range[0]) - 1;
    if (start > 0 && text[start - 1] === "\r") start -= 1;
    rest = [start, lineEnd(text, contentEnd(node))];
    childColumn = columnOf(text, node.range[0]);
  } else if (!empty && isScalar(node) && (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED")) {
    const header = /^[|>][0-9+-]*/.exec(text.slice(node.range[0]))[0];
    inlineStart = node.range[0];
    inlineEnd = node.range[0] + header.length;
    prefix = "";
    let end = node.range[1];
    while (end > inlineEnd && /[\r\n]/.test(text[end - 1])) end -= 1;
    rest = [lineEnd(text, node.range[0]), Math.max(end, lineEnd(text, node.range[0]))];
  } else if (!empty) {
    inlineStart = node.range[0];
    inlineEnd = node.range[1];
    prefix = "";
  }
  if (rendered.inline === null && prefix === "") {
    inlineStart = colon + 1;
  }
  const inline = rendered.inline === null ? "" : `${prefix}${rendered.inline}`;
  const block = indented(rendered.lines, childColumn, eol);
  if (rest) return `${text.slice(0, inlineStart)}${inline}${text.slice(inlineEnd, rest[0])}${block}${text.slice(rest[1])}`;
  const anchor = Math.max(lineEnd(text, inlineEnd), inlineEnd);
  return `${text.slice(0, inlineStart)}${inline}${text.slice(inlineEnd, anchor)}${block}${text.slice(anchor)}`;
}
function append(text, map, top, key, value, eol, safe) {
  const rendered = render(value, safe);
  const column = top ? 0 : columnOf(text, map.items[0].key.range[0]);
  const head = `${" ".repeat(column)}${scalar(key, false, false)}:${rendered.inline === null ? "" : ` ${rendered.inline}`}`;
  const lines = `${head}${indented(rendered.lines, column + UNIT, eol)}`;
  if (top || !map.items.length) {
    const ended = text === "" || /\n$/.test(text) ? text : `${text}${eol}`;
    return `${ended}${lines}${eol}`;
  }
  const anchor = lineEnd(text, contentEnd(map));
  const edited = `${text.slice(0, anchor)}${eol}${lines}${text.slice(anchor)}`;
  return /\n$/.test(edited) ? edited : `${edited}${eol}`;
}
export {
  YamlEditError,
  editYamlValue
};
