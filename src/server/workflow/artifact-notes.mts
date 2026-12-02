import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "./artifact-store.mjs";
import { commentFolderOf, storedTime } from "./artifact-comments.mjs";
import { ARTIFACT_NOTES, ARTIFACTS, artifactLocation, NOTE_ID, storePathFits } from "./artifact-paths.mjs";
import { ARTIFACT_NOTE_FILE, FILES_PER_NOTE_MAX, NOTES_PER_ARTIFACT_MAX, resolveStatusFile } from "./record-store.mjs";
import { runGit, scheduleRecordSync } from "./record-store-sync.mjs";
import { parseStoreJson } from "./store-json.mjs";
import { BLOCK_KINDS, blockAtLine, documentBlocks, placeNote, wordStarts } from "../review/public/views/document-blocks.js";
import type { Block, WrittenBlock, Words } from "../review/public/views/document-blocks.js";

// Notes on a store artifact: each change to a note is one file of its own below artifact-notes/<the artifact's location>/<note id>/,
// so changes that two machines make never change the same file and a store sync brings each one as it is.
// A note's first file records the block it was written at, with its words, on the version it was written on, and a later file never rewrites it:
// a reply, an edit of a text, and a change of state each add a file, and a reader builds the note from its files in name order, which is their time order.
// A store sync brings files that no Prism checked, so a reader takes a file only in the exact form that Prism writes.

/** The most characters a note's or reply's text holds, and the most characters of words that a note is about. */
export const NOTE_TEXT_MAX = 4000;
export const NOTE_WORDS_MAX = 1000;
/** The most notes one read returns. */
export const NOTE_PAGE = 20;
// A note file holds its block's text twice, as written and as shown, and a block may be a whole diagram, so its bound is well above the largest artifact a write takes.
const NOTE_FILE_MAX = 4 * 1024 * 1024;
const MENTIONS_MAX = 100;
const VERSION_FORM = /^sha256:[0-9a-f]{64}$/;
const REPLY_ID = /^r-[0-9a-f]{16}$/;
const NEW_NOTE_ID = /^n-[0-9a-f]{16}$/;
const CARRIED_PREFIX = "c-";
const KINDS = new Set(["note", "reply", "edit", "state"]);
const STATES = new Set(["open", "addressed"]);
const TYPES = new Set(["comment", "question"]);

const isRecord = (value: any) => value !== null && typeof value === "object" && !Array.isArray(value);
const hasKeys = (value: any, keys: string[]) => isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const textOf = (value: any, min: number, max: number) => typeof value === "string" && value.length >= min && value.length <= max;
const nullableText = (value: any, max: number) => value === null || textOf(value, 1, max);
const noteText = (value: any) => textOf(value, 1, NOTE_TEXT_MAX) && value.trim() !== "";

export class NoteError extends Error {
  declare code: string;
  [detail: string]: unknown;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    // The tools report a note refusal as they report an artifact refusal, with its details beside its code.
    this.name = "ArtifactError";
    this.code = code;
    Object.assign(this, details);
  }
}
const fail = (code: string, message: string, details?: Record<string, unknown>) => new NoteError(code, message, details);

/** The store-relative folder of an artifact's notes: artifact-notes/<the artifact's location>. */
export const notesFolder = (scope: any, address: any) => path.posix.join(ARTIFACT_NOTES, artifactLocation(scope, address));

// A change file's name: its time with ":" and "." as "-", then "-", a random suffix, and ".json", so names never collide and name order is time order.
const nameTime = (at: string) => at.replace(/[:.]/g, "-");
const changeName = (at: string) => `${nameTime(at)}-${randomBytes(4).toString("hex")}.json`;
// The times this process writes only grow, so the changes of one call keep their order in their folder.
let lastAt = 0;
function nextTime() {
  lastAt = Math.max(Date.now(), lastAt + 1);
  return new Date(lastAt).toISOString();
}

/** Whether an author is of the form Prism writes: a person { type, name, host } or an agent { type, name, harness, model, workItem, session, startedBy, machine }. */
function storedAuthor(author: any) {
  if (author?.type === "person") return hasKeys(author, ["type", "name", "host"]) && textOf(author.name, 1, 200) && textOf(author.host, 0, 255);
  if (author?.type !== "agent" || !hasKeys(author, ["type", "name", "harness", "model", "workItem", "session", "startedBy", "machine"])) return false;
  return textOf(author.name, 1, 200) && nullableText(author.harness, 200) && nullableText(author.model, 200) && nullableText(author.workItem, 200)
    && textOf(author.session, 1, 200) && nullableText(author.startedBy, 200) && textOf(author.machine, 0, 255);
}

/** Whether two authors are the same one: a person by Git user name and host, an agent by its session. */
export const sameAuthor = (left: any, right: any) => left?.type === right?.type && (left.type === "person" ? left.name === right.name && left.host === right.host : left.session === right.session);

const storedMention = (mention: any) => hasKeys(mention, ["kind", "id"]) && (mention.kind === "item" || mention.kind === "session") && textOf(mention.id, 1, 200);
const storedMentions = (mentions: any) => Array.isArray(mentions) && mentions.length <= MENTIONS_MAX && mentions.every(storedMention)
  && new Set(mentions.map((mention: any) => `${mention.kind}:${mention.id}`)).size === mentions.length;
const storedBlock = (block: any) => hasKeys(block, ["index", "kind", "text", "shown"]) && Number.isSafeInteger(block.index) && block.index >= 0
  && BLOCK_KINDS.includes(block.kind) && typeof block.text === "string" && typeof block.shown === "string";
/** Whether a note's words are of the form Prism writes on its block: null, or { text, start } that the block's shown text holds at start. */
const storedWords = (words: any, block: any) => words === null
  || (hasKeys(words, ["text", "start"]) && block.kind !== "file" && textOf(words.text, 1, NOTE_WORDS_MAX) && words.text.trim() !== ""
    && Number.isSafeInteger(words.start) && words.start >= 0 && block.shown.slice(words.start, words.start + words.text.length) === words.text);

const FORMS: Record<string, { keys: string[]; check: (value: any) => boolean }> = {
  note: {
    keys: ["kind", "location", "version", "block", "words", "type", "text", "author", "mentions", "at"],
    check: (value) => textOf(value.location, 1, 4096) && VERSION_FORM.test(value.version) && storedBlock(value.block) && storedWords(value.words, value.block)
      && TYPES.has(value.type) && noteText(value.text) && storedAuthor(value.author) && storedMentions(value.mentions)
  },
  reply: { keys: ["kind", "reply", "text", "author", "mentions", "at"], check: (value) => REPLY_ID.test(value.reply) && noteText(value.text) && storedAuthor(value.author) && storedMentions(value.mentions) },
  edit: { keys: ["kind", "reply", "text", "mentions", "author", "at"], check: (value) => (value.reply === null || REPLY_ID.test(value.reply)) && noteText(value.text) && storedAuthor(value.author) && storedMentions(value.mentions) },
  state: { keys: ["kind", "state", "by", "at"], check: (value) => STATES.has(value.state) && storedAuthor(value.by) }
};

/**
 * The change that a note file's name and bytes hold, or null for a file that is not in the exact form Prism writes:
 * a name of the change form whose time part is the change's at, one line of JSON with exactly its kind's keys, and every value of the form and size that Prism writes.
 */
export function storedChange(name: string, bytes: any) {
  if (!bytes || bytes.length > NOTE_FILE_MAX || !ARTIFACT_NOTE_FILE.test(name)) return null;
  let value;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.replace(/\n$/, "").includes("\n")) return null;
    value = parseStoreJson(text);
  } catch { return null; }
  if (!isRecord(value) || typeof value.kind !== "string" || !KINDS.has(value.kind)) return null;
  const form = FORMS[value.kind];
  if (!hasKeys(value, form.keys) || !form.check(value)) return null;
  if (!storedTime(value.at) || !name.startsWith(`${nameTime(value.at)}-`)) return null;
  return value;
}

/** The bytes of a regular note file of at most NOTE_FILE_MAX bytes, or null: opened without following a link and without blocking. */
async function readNoteFile(target: string) {
  if (!constants.O_NOFOLLOW && !(await lstat(target).catch(() => null))?.isFile()) return null;
  let handle;
  try { handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)); }
  catch { return null; }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > NOTE_FILE_MAX) return null;
    const buffer = Buffer.alloc(info.size + 1);
    let filled = 0;
    for (let read; filled < buffer.length && (read = (await handle.read(buffer, filled, buffer.length - filled, filled)).bytesRead) > 0;) filled += read;
    return filled > info.size ? null : buffer.subarray(0, filled);
  } catch { return null; }
  finally { await handle.close().catch(() => {}); }
}

// The names of a folder's entries, read one batch at a time and no further than a bound, or [] for a missing folder.
async function boundedEntries(target: string, max: number) {
  const entries: { name: string; folder: boolean; file: boolean }[] = [];
  let folder;
  try { folder = await opendir(target, { bufferSize: 128 }); }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) return entries; throw error; }
  try {
    for await (const entry of folder) {
      entries.push({ name: entry.name, folder: entry.isDirectory(), file: entry.isFile() });
      if (entries.length >= max) break;
    }
  } finally { await folder.close().catch(() => {}); }
  return entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}

// The folder of an artifact's notes, or null when a link at artifact-notes/ or a folder below it would lead a read elsewhere.
const resolvedFolder = (seen: any, scope: any, address: any) => resolveStatusFile(seen, notesFolder(scope, address)).catch(() => null);

/** Every note folder of an artifact with its change files in name order, as [{ id, target, files: [{ name, target, change }] }], change null for a file that holds none. */
async function noteFolders(seen: any, scope: any, address: any) {
  const target = await resolvedFolder(seen, scope, address);
  if (!target) return [];
  const folders = [];
  // An artifact holds at most NOTES_PER_ARTIFACT_MAX notes and as many carried-over comments, so a listing reads no further than both.
  for (const entry of await boundedEntries(target, 2 * NOTES_PER_ARTIFACT_MAX + 1)) {
    if (!entry.folder || !NOTE_ID.test(entry.name)) continue;
    const folder = path.join(target, entry.name);
    const files = [];
    for (const file of await boundedEntries(folder, FILES_PER_NOTE_MAX + 1)) {
      if (!file.file || !ARTIFACT_NOTE_FILE.test(file.name)) continue;
      const bytes = await readNoteFile(path.join(folder, file.name));
      files.push({ name: file.name, target: path.join(folder, file.name), change: bytes ? storedChange(file.name, bytes) : null });
    }
    folders.push({ id: entry.name, target: folder, files });
  }
  return folders;
}

/**
 * What an artifact's note folder holds, for an update that moves or removes the artifact, or creates one at its location, while the caller holds the store's artifact lock:
 * every regular file below a note folder, as { relative, target, bytes }, with relative its path below the artifact's notes folder; a folder behind a link holds nothing Prism reads or removes.
 */
export async function noteFilesOf(seen: any, scope: any, address: any) {
  const target = await resolvedFolder(seen, scope, address);
  if (!target) return [];
  const found = [];
  for (const entry of await boundedEntries(target, Number.MAX_SAFE_INTEGER)) {
    if (!entry.folder) continue;
    for (const file of await boundedEntries(path.join(target, entry.name), Number.MAX_SAFE_INTEGER)) {
      if (!file.file) continue;
      const at = path.join(target, entry.name, file.name);
      found.push({ relative: `${entry.name}/${file.name}`, target: at, bytes: await readNoteFile(at) });
    }
  }
  return found;
}

/** The file that a note change takes in the notes folder of another location, with its bytes as they are. */
export const movedNoteFile = (seen: any, scope: any, address: any, relative: string) => resolveStatusFile(seen, `${notesFolder(scope, address)}/${relative}`);

// The text of an artifact's earlier versions, by location and version, from the record store's history; a version the history does not hold is looked for again after a minute.
const history = new Map<string, { content: string | null; until: number }>();
const HISTORY_REVISIONS_MAX = 500;
async function versionContent(seen: any, location: string, version: string) {
  const key = `${seen.store.base}\0${location}\0${version}`;
  const known = history.get(key);
  if (known && (known.content !== null || known.until > Date.now())) return known.content;
  let content: string | null = null;
  const file = `${ARTIFACTS}/${location}`;
  const listed = await runGit(seen.store.base, ["log", "--format=%H", `-n${HISTORY_REVISIONS_MAX}`, "--", file]).catch(() => null);
  for (const revision of listed?.ok ? listed.text.split("\n").filter(Boolean) : []) {
    const shown = await runGit(seen.store.base, ["show", `${revision}:${file}`]).catch(() => null);
    if (!shown?.ok) continue;
    if (`sha256:${createHash("sha256").update(shown.stdout).digest("hex")}` !== version) continue;
    try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(shown.stdout); } catch { content = null; }
    break;
  }
  if (history.size > 1000) history.clear();
  history.set(key, { content, until: Date.now() + 60000 });
  return content;
}

// The 1-based number of lines of a version as get_artifact numbers them.
const lineCount = (content: string) => { const lines = content.split("\n"); return lines.length > 1 && lines.at(-1) === "" ? lines.length - 1 : lines.length; };

/** The block a comment from before notes was written at: the block holding its line on its version, or the nearest block before a line that holds none, or null past the version's end. */
function commentBlock(blocks: Block[], content: string, line: number): WrittenBlock | null {
  if (line > lineCount(content)) return null;
  const block = blockAtLine(blocks, line) ?? blocks.filter((candidate) => candidate.endLine < line).at(-1) ?? blocks.find((candidate) => candidate.startLine > line) ?? null;
  return block ? { index: block.index, kind: block.kind, text: block.text, shown: block.shown } : null;
}

type Artifact = { name: string; content: string; version: string };

/**
 * The notes of an artifact as a read shows them on one of its versions, oldest first by their first file's time and then id, each with the facts that refusals and limits need:
 * { blocks, notes: [{ note, author, files }] }, where note is the note as get_artifact returns it and files the number of change files in its folder.
 */
async function readModel(seen: any, scope: any, address: any, artifact: Artifact) {
  const blocks = documentBlocks(artifact.name, artifact.content);
  const location = artifactLocation(scope, address);
  const folders = new Map((await noteFolders(seen, scope, address)).map((folder) => [folder.id, folder]));
  const models = [];
  const base = (id: string, start: any, extra: any) => ({ id, ...start, files: folders.get(id)?.files ?? [], ...extra });
  for (const folder of folders.values()) {
    if (!NEW_NOTE_ID.test(folder.id)) continue;
    const first = folder.files.find((file) => file.change?.kind === "note");
    if (!first) continue;
    const value = first.change;
    models.push(base(folder.id, { type: value.type, author: value.author, at: value.at, version: value.version, block: value.block, words: value.words, text: value.text, mentions: value.mentions, carriedOver: null, firstFile: first.name }, {}));
  }
  // A comment that people left before notes existed is an open note at the block holding its line on its version, which the record store's history gives by the version's hash.
  const comments = (await commentFolderOf(seen, scope, address)).entries.filter((entry: any) => entry.comment);
  for (const { name, comment } of comments) {
    const id = name.slice(0, -".json".length);
    const content = comment.version === artifact.version ? artifact.content : await versionContent(seen, location, comment.version);
    const block = content === null ? null : commentBlock(documentBlocks(artifact.name, content), content, comment.line);
    models.push(base(`${CARRIED_PREFIX}${id}`, {
      type: "comment", author: { type: "person", name: comment.author.name, host: comment.author.host }, at: comment.at, version: comment.version, block, words: null, text: comment.text,
      mentions: [], carriedOver: { comment: id, line: comment.line }, firstFile: null
    }, {}));
  }
  const notes = models.map((model) => buildNote(model, blocks, artifact.version));
  notes.sort((left, right) => left.note.at < right.note.at ? -1 : left.note.at > right.note.at ? 1 : left.note.id < right.note.id ? -1 : left.note.id > right.note.id ? 1 : 0);
  return { blocks, notes, location };
}

// A note from its first record and its change files in name order: replies, edits of the note's and each reply's text by their own author, and every change of state.
function buildNote(model: any, blocks: Block[], version: string) {
  let text = model.text, mentions = model.mentions, textAt = model.at;
  const earlierTexts: any[] = [];
  const stateHistory: any[] = [];
  const replies = new Map<string, any>();
  for (const file of model.files) {
    const change = file.change;
    if (!change || file.name === model.firstFile || change.kind === "note") continue;
    if (change.kind === "reply" && !replies.has(change.reply)) {
      replies.set(change.reply, { id: change.reply, author: change.author, at: change.at, text: change.text, edited: false, earlierTexts: [], mentions: change.mentions, deliveries: [], textAt: change.at });
    } else if (change.kind === "edit" && change.reply === null && sameAuthor(change.author, model.author)) {
      earlierTexts.push({ text, at: textAt });
      text = change.text; mentions = change.mentions; textAt = change.at;
    } else if (change.kind === "edit" && change.reply !== null && replies.has(change.reply) && sameAuthor(change.author, replies.get(change.reply).author)) {
      const reply = replies.get(change.reply);
      reply.earlierTexts.push({ text: reply.text, at: reply.textAt });
      Object.assign(reply, { text: change.text, mentions: change.mentions, edited: true, textAt: change.at });
    } else if (change.kind === "state") {
      stateHistory.push({ state: change.state, by: change.by, at: change.at });
    }
  }
  const placement = placeNote({ block: model.block, words: model.words, sameVersion: model.version === version }, blocks);
  const note = {
    id: model.id, type: model.type, state: stateHistory.at(-1)?.state ?? "open", author: model.author, at: model.at, version: model.version, block: model.block, words: model.words, placement,
    text, edited: earlierTexts.length > 0, earlierTexts, mentions, deliveries: [], stateHistory,
    replies: [...replies.values()].map(({ textAt, ...reply }) => { void textAt; return reply; }), gate: null, carriedOver: model.carriedOver
  };
  return { note, author: model.author, files: model.files.length, replies: new Map([...replies].map(([id, reply]) => [id, reply.author])) };
}

/**
 * One page of the notes on an artifact as get_artifact returns them, with the blocks of the version it returns:
 * { notes, totalNotes, nextNoteOffset, blocks }, with at most NOTE_PAGE notes from the 1-based offset, oldest first.
 */
export async function listNotes(seen: any, scope: any, address: any, artifact: Artifact, offset = 1) {
  const { blocks, notes } = await readModel(seen, scope, address, artifact);
  const start = Math.min(offset, notes.length + 1) - 1;
  const page = notes.slice(start, start + NOTE_PAGE);
  const next = start + page.length;
  return { notes: page.map((entry) => entry.note), totalNotes: notes.length, nextNoteOffset: next < notes.length ? next + 1 : null, blocks };
}

const OPERATIONS: Record<string, { required: string[]; optional: string[] }> = {
  write: { required: ["version", "line", "text"], optional: ["words", "occurrence", "mentions"] },
  reply: { required: ["note", "text"], optional: ["mentions"] },
  edit: { required: ["note", "text"], optional: ["reply", "mentions"] },
  set_state: { required: ["note", "state"], optional: [] }
};

const invalid = (index: number, why: string) => fail("invalid_input", `Operation ${index + 1} of update_notes ${why}; nothing was stored.`);

// The shape of each operation, checked before any of them is looked at against the artifact.
function checkShape(operations: any) {
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > 20) throw fail("invalid_input", "update_notes takes operations, 1 to 20 of write, reply, edit, and set_state; nothing was stored.");
  operations.forEach((operation: any, index: number) => {
    if (!isRecord(operation) || typeof operation.op !== "string") throw invalid(index, "is no object with an op");
    const form = OPERATIONS[operation.op];
    if (!form) throw invalid(index, `has op ${JSON.stringify(operation.op)}, which is none of write, reply, edit, and set_state, and no operation removes a note, reply, or earlier text`);
    for (const key of Object.keys(operation)) if (key !== "op" && !form.required.includes(key) && !form.optional.includes(key)) throw invalid(index, `has the field ${key}, which ${operation.op} does not take`);
    for (const key of form.required) if (!Object.hasOwn(operation, key)) throw invalid(index, `needs ${key}`);
    if (Object.hasOwn(operation, "version") && typeof operation.version !== "string") throw invalid(index, "needs version, the version that the last get_artifact returned");
    if (Object.hasOwn(operation, "line") && (!Number.isSafeInteger(operation.line) || operation.line < 1)) throw invalid(index, "needs line, a 1-based line number");
    if (Object.hasOwn(operation, "occurrence") && (!Number.isSafeInteger(operation.occurrence) || operation.occurrence < 1)) throw invalid(index, "needs occurrence, a whole number from 1");
    for (const key of ["text", "words", "note", "reply"]) if (Object.hasOwn(operation, key) && typeof operation[key] !== "string") throw invalid(index, `needs ${key} as text`);
    if (Object.hasOwn(operation, "state") && !STATES.has(operation.state)) throw invalid(index, "needs state open or addressed");
    if (Object.hasOwn(operation, "mentions") && (!Array.isArray(operation.mentions) || operation.mentions.length > MENTIONS_MAX || !operation.mentions.every((mention: any) => hasKeys(mention, ["kind", "id"]) && (mention.kind === "item" || mention.kind === "session") && textOf(mention.id, 1, 200)))) {
      throw invalid(index, `needs mentions as at most ${MENTIONS_MAX} of { kind: "item" | "session", id }`);
    }
  });
}

function checkText(text: string) {
  if (!noteText(text)) throw fail("text_invalid", `A note's or reply's text holds 1 to ${NOTE_TEXT_MAX} characters and not only whitespace; nothing was stored.`);
}

// Mentions as a note keeps them: each once, in the order given; an agent mentions work items only, each one the roadmap holds.
async function checkMentions(mentions: any[] | undefined, author: any, itemExists: (id: string) => Promise<boolean>) {
  const kept = [];
  const seenKeys = new Set();
  for (const mention of mentions ?? []) {
    if (author.type === "agent" && mention.kind === "session") throw fail("agent_mention_session", "An agent may mention work items only, never a session, so the note was not stored; mention the work item instead.");
    if (mention.kind === "item" && !(await itemExists(mention.id))) throw fail("mention_unknown", `The roadmap holds no entry ${JSON.stringify(mention.id)}, so the note was not stored; mention a roadmap entry by its id.`);
    const key = `${mention.kind}:${mention.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    kept.push({ kind: mention.kind, id: mention.id });
  }
  return kept;
}

/**
 * Apply update_notes operations to an artifact while the caller holds the store's artifact lock: every operation is checked against the artifact as the earlier ones leave it before any file is written,
 * so a refused call stores nothing. author is the caller's author record, and itemExists tells whether the roadmap holds an entry.
 * Returns { results, notes }: for each operation { note, reply? } with the ids it touched, and each touched note as get_artifact returns it.
 */
export async function applyNoteOperations(seen: any, scope: any, address: any, artifact: Artifact, operations: any[], { author, itemExists }: { author: any; itemExists: (id: string) => Promise<boolean> }) {
  checkShape(operations);
  const model = await readModel(seen, scope, address, artifact);
  const byId = new Map(model.notes.map((entry) => [entry.note.id, { ...entry, open: entry.note.state === "open", index: entry.note.placement.status === "gone" ? null : entry.note.placement.index }]));
  let total = model.notes.length;
  const writes: { id: string; at: string; value: any }[] = [];
  const results = [];
  const known = (id: string) => {
    const note = byId.get(id);
    if (!note) throw fail("note_unknown", `This artifact holds no note ${JSON.stringify(id)}; read its notes with get_artifact; nothing was stored.`);
    if (note.files >= FILES_PER_NOTE_MAX) throw fail("note_limit", `The note ${id} already holds the ${FILES_PER_NOTE_MAX} changes that a note may hold, so nothing was stored.`);
    return note;
  };
  const add = (id: string, value: any) => {
    const at = nextTime();
    writes.push({ id, at, value: { ...value, at } });
    const note = byId.get(id);
    if (note) note.files += 1;
  };
  for (const operation of operations) {
    if (operation.op === "write") {
      if (operation.version !== artifact.version) throw fail("stale_version", `${artifact.name} is at another version now; read it again with get_artifact and write the note on its current version; nothing was stored.`, { version: artifact.version });
      const block = blockAtLine(model.blocks, operation.line);
      if (!block) throw fail("block_not_found", `Line ${operation.line} of ${artifact.name} ${operation.line > lineCount(artifact.content) ? "lies past its end" : "holds no block"}; name a line of the block the note is about; nothing was stored.`);
      checkText(operation.text);
      let words: Words | null = null;
      if (operation.words !== undefined) {
        if (!textOf(operation.words, 1, NOTE_WORDS_MAX) || operation.words.trim() === "") throw fail("text_invalid", `A note's words hold 1 to ${NOTE_WORDS_MAX} characters and not only whitespace; nothing was stored.`);
        const starts = block.kind === "file" ? [] : wordStarts(block.shown, operation.words);
        const occurrence = operation.occurrence ?? 1;
        if (starts.length < occurrence) {
          throw fail("words_not_found", block.kind === "file"
            ? `A note on ${artifact.name} is about the whole file, so it takes no words; write it without words; nothing was stored.`
            : `The block at line ${operation.line} shows ${JSON.stringify(operation.words)} ${starts.length === 0 ? "nowhere" : `only ${starts.length} time${starts.length === 1 ? "" : "s"}`}; quote the words as the block's shown text in get_artifact's blocks gives them, without Markdown marks; nothing was stored.`);
        }
        words = { text: operation.words, start: starts[occurrence - 1] };
      }
      const mentions = await checkMentions(operation.mentions, author, itemExists);
      const open = [...byId.values()].find((note) => note.open && note.author.type === "agent" && sameAuthor(note.author, author) && note.index === block.index);
      if (open) throw fail("note_open_on_block", `This session already has the open note ${open.note.id} on this block; reply to it with reply instead of adding another note, or mark it addressed first; nothing was stored.`, { note: open.note.id });
      if (total >= NOTES_PER_ARTIFACT_MAX) throw fail("note_limit", `${artifact.name} already holds the ${NOTES_PER_ARTIFACT_MAX} notes that an artifact may hold, so nothing was stored.`);
      const id = `n-${randomBytes(8).toString("hex")}`;
      const written = { index: block.index, kind: block.kind, text: block.text, shown: block.shown };
      add(id, { kind: "note", location: model.location, version: artifact.version, block: written, words, type: "comment", text: operation.text, author, mentions });
      byId.set(id, { note: { id } as any, author, files: 1, replies: new Map(), open: true, index: block.index });
      total += 1;
      results.push({ note: id });
    } else if (operation.op === "reply") {
      const note = known(operation.note);
      checkText(operation.text);
      const mentions = await checkMentions(operation.mentions, author, itemExists);
      const reply = `r-${randomBytes(8).toString("hex")}`;
      add(operation.note, { kind: "reply", reply, text: operation.text, author, mentions });
      note.replies.set(reply, author);
      results.push({ note: operation.note, reply });
    } else if (operation.op === "edit") {
      const note = known(operation.note);
      const reply = operation.reply ?? null;
      if (reply !== null && !note.replies.has(reply)) throw fail("note_unknown", `The note ${operation.note} holds no reply ${JSON.stringify(reply)}; nothing was stored.`);
      if (!sameAuthor(reply === null ? note.author : note.replies.get(reply), author)) throw fail("not_author", `Only the author of ${reply ?? operation.note} may edit its text; reply to it instead; nothing was stored.`);
      checkText(operation.text);
      const mentions = await checkMentions(operation.mentions, author, itemExists);
      add(operation.note, { kind: "edit", reply, text: operation.text, mentions, author });
      results.push({ note: operation.note, ...(reply === null ? {} : { reply }) });
    } else {
      const note = known(operation.note);
      add(operation.note, { kind: "state", state: operation.state, by: author });
      note.open = operation.state === "open";
      results.push({ note: operation.note });
    }
  }
  // Every file is checked in the form a reader takes and at a path a store shares before the first is written.
  const files = [];
  for (const { id, at, value } of writes) {
    const name = changeName(at);
    const bytes = Buffer.from(`${JSON.stringify(value)}\n`, "utf8");
    if (!storedChange(name, bytes)) throw fail("text_invalid", "The note change is not of the form that every reader takes, so nothing was stored.");
    const relative = `${notesFolder(scope, address)}/${id}/${name}`;
    if (!storePathFits(relative)) throw fail("artifact_path_too_long", `${artifact.name} lies at a location too long for its notes' files to fit a store path, so nothing was stored.`);
    files.push({ target: await resolveStatusFile(seen, relative), bytes });
  }
  for (const { target, bytes } of files) {
    await mkdir(path.dirname(target), { recursive: true });
    await writeAtomically(target, bytes);
  }
  if (files.length && seen.store.sync) scheduleRecordSync(seen.store.base);
  const touched = new Set(results.map((result) => result.note));
  const after = await readModel(seen, scope, address, artifact);
  return { results, notes: after.notes.filter((entry) => touched.has(entry.note.id)).map((entry) => entry.note) };
}
