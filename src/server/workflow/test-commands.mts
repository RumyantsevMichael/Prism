import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { componentPath, configuredCommand, findComponent, readComponents, type Component, type ComponentDeclaration } from "./components.mjs";
import { fitScopes, readInitiative, requireClaimedWork } from "./initiative.mjs";
import { readRecord, withRecordLock, writeRecord } from "./record-store.mjs";
import { refuseShipped } from "./shipped-history.mjs";
import { effectiveSettings, readCoordinationState, updateCoordinationState } from "./state.mjs";
import { parseStoreJson } from "./store-json.mjs";
import { readWorkflowConfig } from "./workflow-config.mjs";

// Each component's test command record: the commands that agents discovered for it, oldest first, which the person confirms or autonomy decides.
// The record is shared like the other records, in the record store when .prism/workflow.md names one and under .prism/test-commands/ otherwise.
// An entry's id, command, folder, sources, reason, needs, and manifests never change once written; its state, note, and answer follow the person's answer to its gate.

const run = promisify(execFile);

export class TestCommandError extends Error {
  declare code: string;
  [detail: string]: unknown;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "TestCommandError";
    this.code = code;
    Object.assign(this, details);
  }
}

const fail = (code: string, message: string, details?: Record<string, unknown>) => new TestCommandError(code, message, details);

export const TEST_COMMAND_STATES = Object.freeze(["pending", "confirmed", "decided", "rejected", "no-tests", "needs-missing"]);
export const NEED_KINDS = Object.freeze(["service", "container", "secret", "tool"]);
/** The states whose command verification may run. */
export const USABLE_STATES = Object.freeze(["confirmed", "decided"]);
const ENTRY_ID = /^test-command-[0-9a-f]{16}$/;
const ENTRIES_MAX = 500;
const COMMAND_MAX = 2000;
const SOURCES_MAX = 50;
const REASON_MAX = 1000;
const NEEDS_MAX = 20;
const NEED_NAME_MAX = 200;
const RECOMMENDATION_MAX = 500;
const CONTEXT_MAX = 8000;
export const SUPERSEDED_REASON = "A newer discovery replaced this test command.";
const APPLIED_REASON = "Prism applied the person's answer to the component's test command record.";
const REWRITTEN_REASON = "This question no longer showed the discovered test command, so Prism asked it again as it was recorded.";

/** The manifest files that a component's folder holds at its top level by name, and the name patterns that count as manifests there. */
export const MANIFEST_NAMES = Object.freeze(["package.json", "deno.json", "deno.jsonc", "bunfig.toml", "Cargo.toml", "go.mod", "pyproject.toml", "setup.py", "setup.cfg", "tox.ini", "pytest.ini", "noxfile.py", "Gemfile", "Rakefile", "mix.exs", "composer.json", "pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "build.sbt", "CMakeLists.txt", "Makefile", "justfile", "Justfile", "Taskfile.yml", "Taskfile.yaml", "Package.swift", "pubspec.yaml"]);
const MANIFEST_PATTERNS = [/\.csproj$/, /\.fsproj$/, /\.sln$/, /^jest\.config\./, /^vitest\.config\./, /^playwright\.config\./, /^karma\.conf\./];
export const isManifestName = (name: string) => MANIFEST_NAMES.includes(name) || MANIFEST_PATTERNS.some((pattern) => pattern.test(name));

const recordKey = (declaration: ComponentDeclaration, component: Component) => ({ kind: "test-commands", repository: declaration.repository, component: component.name });
const joined = (folder: string, name: string) => (folder === "" ? name : `${folder}/${name}`);
const where = (folder: string) => (folder === "" ? "the project root" : folder);
const isRecord = (value: unknown): value is Record<string, any> => value !== null && typeof value === "object" && !Array.isArray(value);

async function declarationOf(projectRoot: string) {
  return readComponents(await readWorkflowConfig(projectRoot));
}

function unknownComponent(declaration: ComponentDeclaration, given: string) {
  const components = declaration.components.map((component) => component.identity);
  return fail("component_unknown", `${JSON.stringify(given)} is not a component of the repository ${declaration.repository}; its components are ${components.join(", ")}.`, { component: given, components });
}

// The component's record as stored, or an empty one; a damaged record reads as empty, so a new discovery replaces it.
async function readComponentRecord(projectRoot: string, declaration: ComponentDeclaration, component: Component) {
  let value: any = null;
  try {
    const { bytes } = await readRecord(projectRoot, recordKey(declaration, component));
    value = bytes ? parseStoreJson(bytes.toString("utf8")) : null;
  } catch (error: any) {
    if (!error?.tooLarge && !(error instanceof SyntaxError)) throw error;
    value = null;
  }
  const entries = isRecord(value) && Array.isArray(value.entries) ? value.entries.filter((entry: any) => isRecord(entry) && typeof entry.id === "string" && TEST_COMMAND_STATES.includes(entry.state)) : [];
  return { component: component.identity, entries };
}

const recordContents = (record: any) => `${JSON.stringify({ component: record.component, entries: record.entries.slice(-ENTRIES_MAX) }, null, 2)}\n`;

/** The Git blob id of each project-relative file in the work tree, or null for a file that is absent or no regular file. */
export async function blobIds(projectRoot: string, files: string[]) {
  const ids = new Map<string, string | null>();
  const present: string[] = [];
  for (const file of files) {
    const info = await lstat(path.join(projectRoot, file)).catch(() => null);
    if (info?.isFile()) present.push(file);
    else ids.set(file, null);
  }
  if (present.length) {
    let hashed: string[] | null = null;
    try {
      const child = run("git", ["hash-object", "--stdin-paths"], { cwd: projectRoot, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      child.child.stdin!.end(`${present.join("\n")}\n`);
      hashed = (await child).stdout.trim().split("\n");
      if (hashed.length !== present.length) hashed = null;
    } catch {
      hashed = null;
    }
    for (const [index, file] of present.entries()) {
      if (hashed) { ids.set(file, hashed[index]); continue; }
      // Without Git the blob id is computed as Git computes it for a file without filters.
      const bytes = await readFile(path.join(projectRoot, file)).catch(() => null);
      ids.set(file, bytes === null ? null : createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"));
    }
  }
  return ids;
}

// The manifest files at the top level of a folder now: each listed name, present or not, and each present file whose name matches a pattern.
async function folderManifests(projectRoot: string, folder: string) {
  const files = new Set(MANIFEST_NAMES.map((name) => joined(folder, name)));
  let names: any[] = [];
  try { names = await readdir(path.join(projectRoot, folder), { withFileTypes: true }); }
  catch { names = []; }
  for (const entry of names) if (entry.isFile() && isManifestName(entry.name)) files.add(joined(folder, entry.name));
  return files;
}

/**
 * The manifest files of a component's command and their Git blob ids now, sorted by path: each source, each manifest file at the top level of folder,
 * and, for a configured command, .prism/workflow.md; a listed name that is absent maps to null.
 */
export async function manifestDigests(projectRoot: string, folder: string, sources: string[] = [], { configured = false } = {}) {
  const files = new Set([...sources, ...await folderManifests(projectRoot, folder), ...(configured ? [".prism/workflow.md"] : [])]);
  const ids = await blobIds(projectRoot, [...files]);
  return Object.fromEntries([...files].sort().map((file) => [file, ids.get(file) ?? null]));
}

/** The manifest files that changed since manifests was recorded, sorted: a file that appeared, disappeared, or changed in the work tree. */
export async function changedManifests(projectRoot: string, folder: string, manifests: Record<string, string | null>, { sources = [] as string[], configured = false } = {}) {
  const now = await manifestDigests(projectRoot, folder, sources, { configured });
  const files = new Set([...Object.keys(manifests ?? {}), ...Object.keys(now)]);
  const extra = [...files].filter((file) => !Object.hasOwn(now, file));
  const ids = extra.length ? await blobIds(projectRoot, extra) : new Map();
  const current = (file: string) => (Object.hasOwn(now, file) ? now[file] : ids.get(file) ?? null);
  return [...files].filter((file) => (manifests?.[file] ?? null) !== current(file)).sort();
}

const missingNeeds = (needs: any[]) => (Array.isArray(needs) ? needs : []).filter((need) => need?.available === false);

/** The view of a component's state that get_test_commands returns, from its record as read. */
async function itemOf(projectRoot: string, declaration: ComponentDeclaration, component: Component, record: any) {
  const latest = record.entries.at(-1) ?? null;
  if (latest === null) {
    const configured = configuredCommand(declaration, component);
    const placeholder = configured.command !== null && /^none yet$/i.test(configured.command.trim());
    const state = configured.command === null ? "none" : placeholder ? "no-tests" : "configured";
    return {
      component: component.identity,
      folder: state === "configured" ? configured.folder : component.folder,
      state,
      command: state === "configured" ? configured.command : null,
      chosenBy: state === "configured" ? "configuration" : null,
      sources: [], reason: null, needs: [], missing: [], gate: null, note: null, stale: false, changedManifests: [], recordedAt: null
    };
  }
  const usable = USABLE_STATES.includes(latest.state);
  const changed = usable ? await changedManifests(projectRoot, latest.folder ?? component.folder, latest.manifests ?? {}, { sources: latest.sources ?? [] }) : [];
  return {
    component: component.identity,
    folder: latest.folder ?? component.folder,
    state: latest.state,
    command: ["no-tests", "needs-missing"].includes(latest.state) ? null : latest.command ?? null,
    chosenBy: latest.state === "confirmed" ? "person" : latest.state === "decided" ? "autonomy" : null,
    sources: [...(latest.sources ?? [])],
    reason: latest.reason ?? null,
    needs: [...(latest.needs ?? [])],
    missing: missingNeeds(latest.needs),
    gate: latest.gate ?? null,
    note: latest.note ?? null,
    stale: changed.length > 0,
    changedManifests: changed,
    recordedAt: latest.recordedAt ?? null
  };
}

async function gateChange(projectRoot: string, initiative: string, changes: any) {
  for (let attempt = 0; ; attempt += 1) {
    const current = await readCoordinationState({ projectRoot, initiative });
    try {
      return await updateCoordinationState({ projectRoot, initiative, expectedRevision: current.revision ?? null, changes, prism: true });
    } catch (error: any) {
      if (error?.code !== "revision_conflict" || attempt >= 3) throw error;
    }
  }
}

// The gate with id, from the pending gates or the closed ones, with whether it is pending, or null.
function gateOf(state: any, id: string) {
  const pending = (state?.pending ?? []).find((item: any) => isRecord(item) && item.id === id);
  if (pending) return { gate: pending, pending: true };
  const closed = (state?.closed ?? []).find((item: any) => isRecord(item) && item.id === id);
  return closed ? { gate: closed, pending: false } : null;
}

// What the person is shown of a decision gate, which an agent may rewrite on an unanswered gate through update_coordination_state.
const shown = (gate: any) => JSON.stringify([gate?.kind, gate?.slice ?? null, gate?.question, gate?.context ?? null, gate?.artifacts ?? [], gate?.options ?? null, gate?.recommended ?? null]);

// The decision gate that record_test_command asks for a pending entry, from the entry's fields, which never change.
const entryGate = (entry: any, identity: string) => decisionGate(entry.slice, identity, entry.command, entry.folder, entry.sources ?? [], entry.reason);

// Ask a pending entry's decision gate again, as record_test_command asked it, closing the gate that no longer shows it; returns the new gate's id, or null when it cannot be asked.
async function askAgain(projectRoot: string, entry: any, identity: string, pending: boolean) {
  const operations: any[] = [];
  if (pending) operations.push({ op: "resolve", id: entry.gate, reason: REWRITTEN_REASON });
  operations.push({ op: "ask", ...entryGate(entry, identity) });
  const result = await gateChange(projectRoot, entry.initiative, { gateOperations: operations }).catch(() => null);
  return result?.openedGates?.at(-1)?.id ?? null;
}

/**
 * Apply the person's answer to the gate of a component's pending entry, under the record's lock: confirm makes it confirmed, reject makes it rejected with the note,
 * and Prism then closes the gate, while an answer with only a note keeps it pending with that note.
 * A gate that no longer shows what record_test_command asked, answered or not, decides nothing: Prism closes it and asks the entry's question again.
 * A gate that left the coordination state, or closed without a confirm or reject choice, cannot be answered any more, so Prism asks the entry's question again.
 * With reask false, as when a new entry is about to supersede the pending one, Prism asks nothing again and only applies a faithful gate's answer.
 * Returns the record, written when it changed.
 */
async function applyAnswers(projectRoot: string, declaration: ComponentDeclaration, component: Component, record: any, reask = true) {
  const latest = record.entries.at(-1);
  if (!latest || latest.state !== "pending" || typeof latest.gate !== "string" || typeof latest.initiative !== "string") return { record, close: null };
  const state = await readCoordinationState({ projectRoot, initiative: latest.initiative }).then((read: any) => read.state, () => null);
  if (!state) return { record, close: null };
  const found = gateOf(state, latest.gate);
  const updated = { ...latest };
  let close = null;
  const decisive = (answer: any) => answer?.choice === "confirm" || answer?.choice === "reject";
  if (!found || (!found.pending && !decisive(found.gate.answer))) {
    // The gate left the state, or closed without the person's choice, so nothing can settle it: ask the entry's question again, keeping a note-only answer's note.
    const note = found?.gate.answer?.note;
    if (typeof note === "string" && shown(found!.gate) === shown(entryGate(latest, component.identity))) updated.note = note;
    const gate = reask ? await askAgain(projectRoot, latest, component.identity, false) : null;
    if (gate !== null) updated.gate = gate;
  } else if (shown(found.gate) !== shown(entryGate(latest, component.identity))) {
    // A rewritten gate decides nothing; a superseding entry closes it, so it is asked again only when the entry stays latest.
    const gate = reask ? await askAgain(projectRoot, latest, component.identity, found.pending) : null;
    if (gate !== null) Object.assign(updated, { gate, note: null });
  } else if (found.gate.answer) {
    const { choice, note } = found.gate.answer;
    const answeredAt = found.gate.answer.answeredAt ?? new Date().toISOString();
    if (choice === "confirm") Object.assign(updated, { state: "confirmed", note: null, answeredAt });
    else if (choice === "reject") Object.assign(updated, { state: "rejected", note: note ?? null, answeredAt });
    else if (typeof note === "string") updated.note = note;
    if ((choice === "confirm" || choice === "reject") && found.pending) close = { initiative: latest.initiative, gate: latest.gate };
  }
  const changed = JSON.stringify(updated) !== JSON.stringify(latest);
  const next = changed ? { ...record, entries: [...record.entries.slice(0, -1), updated] } : record;
  if (changed) await writeRecord(projectRoot, recordKey(declaration, component), recordContents(next));
  return { record: next, close };
}

// Close a gate whose answer Prism applied; a gate that is gone or an initiative that cannot change any more leaves the record as it is.
async function closeAnswered(projectRoot: string, close: { initiative: string; gate: string } | null) {
  if (!close) return;
  await gateChange(projectRoot, close.initiative, { gateOperations: [{ op: "resolve", id: close.gate, reason: APPLIED_REASON }] }).catch(() => {});
}

/** A component's record after Prism applied the person's answers to it, read under its lock. */
export async function readTestCommandRecord(projectRoot: string, declaration: ComponentDeclaration, component: Component) {
  const { record, close } = await withRecordLock(projectRoot, recordKey(declaration, component), async () => applyAnswers(projectRoot, declaration, component, await readComponentRecord(projectRoot, declaration, component)));
  await closeAnswered(projectRoot, close);
  return record;
}

/** The state of one component's test command, as an item of get_test_commands, with its latest entry. */
export async function testCommandState(projectRoot: string, declaration: ComponentDeclaration, component: Component) {
  const record = await readTestCommandRecord(projectRoot, declaration, component);
  return { ...await itemOf(projectRoot, declaration, component, record), latest: record.entries.at(-1) ?? null };
}

/** get_test_commands: { repository, components }, one item per named component, or per component with the root component first and then in ## Components order. */
export async function getTestCommands({ projectRoot, components }: { projectRoot: string; components?: unknown }) {
  if (components !== undefined && (!Array.isArray(components) || components.length > 200 || components.some((name) => typeof name !== "string" || name === "" || name.length > 200))) {
    throw fail("validation_failed", "components must be a list of at most 200 component names, bare or as <repository>/<component>.");
  }
  const declaration = await declarationOf(projectRoot);
  let named: Component[];
  if (components === undefined) named = declaration.components;
  else {
    named = [];
    for (const given of components as string[]) {
      const component = findComponent(declaration, given);
      if (component === null) throw unknownComponent(declaration, given);
      if (!named.includes(component)) named.push(component);
    }
  }
  const items = [];
  for (const component of named) {
    const { latest, ...item } = await testCommandState(projectRoot, declaration, component);
    items.push(item);
  }
  return { repository: declaration.repository, components: items };
}

const RECORD_KEYS = new Set(["projectRoot", "initiative", "slice", "component", "command", "noTests", "sources", "reason", "needs"]);
const NEED_KEYS = new Set(["kind", "name", "available"]);
const bounded = (value: unknown, max: number) => typeof value === "string" && value.trim() !== "" && value.length <= max;

function validateRecordInput(input: any) {
  const problems: string[] = [];
  for (const key of Object.keys(input ?? {})) if (!RECORD_KEYS.has(key)) problems.push(`${key} is not an argument of record_test_command`);
  if (typeof input?.initiative !== "string" || input.initiative === "") problems.push("initiative must name an initiative");
  if (typeof input?.slice !== "string" || input.slice === "") problems.push("slice must name the slice or scope the command serves");
  if (typeof input?.component !== "string" || input.component === "") problems.push("component must name a component, bare or as <repository>/<component>");
  const hasCommand = input?.command !== undefined;
  const noTests = input?.noTests !== undefined;
  if (hasCommand === noTests) problems.push("give exactly one of command and noTests: true");
  if (noTests && input.noTests !== true) problems.push("noTests must be true when given");
  if (hasCommand && (typeof input.command !== "string" || input.command.trim() === "" || input.command.length > COMMAND_MAX || /[\r\n]/.test(input.command))) problems.push(`command must hold 1 to ${COMMAND_MAX} characters and no line break`);
  if (!Array.isArray(input?.sources) || input.sources.length === 0 || input.sources.length > SOURCES_MAX) problems.push(`sources must list 1 to ${SOURCES_MAX} project-relative paths`);
  else input.sources.forEach((source: any, index: number) => {
    if (typeof source !== "string" || /[\u0000-\u001f]/.test(source) || componentPath(source) !== source) problems.push(`sources[${index}] must be a normalized project-relative path`);
  });
  if (!bounded(input?.reason, REASON_MAX)) problems.push(`reason must hold 1 to ${REASON_MAX} characters`);
  if (input?.needs !== undefined) {
    if (!Array.isArray(input.needs) || input.needs.length > NEEDS_MAX) problems.push(`needs must list at most ${NEEDS_MAX} items`);
    else input.needs.forEach((need: any, index: number) => {
      if (!isRecord(need) || Object.keys(need).some((key) => !NEED_KEYS.has(key)) || !NEED_KINDS.includes(need.kind) || !bounded(need.name, NEED_NAME_MAX) || typeof need.available !== "boolean") {
        problems.push(`needs[${index}] must be { kind, name, available } with kind one of ${NEED_KINDS.join(", ")}, a name of 1 to ${NEED_NAME_MAX} characters, and available true or false`);
      }
    });
  }
  if (problems.length) throw fail("validation_failed", `record_test_command was refused: ${problems.join("; ")}.`, { problems });
}

const sourceList = (sources: string[]) => sources.map((source) => `- \`${source}\``).join("\n");
const clipped = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
const needName = (need: any) => `${need.kind} ${need.name}`;
const listed = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

function decisionGate(slice: string, identity: string, command: string, folder: string, sources: string[], reason: string) {
  return {
    kind: "decision",
    slice,
    question: `Should Prism run \`${command}\` in ${where(folder)} as the test command of the component ${identity}?`,
    context: clipped(`An agent discovered this command for the component ${identity}, to run all of its tests from ${where(folder)}.\n\nIt read the command from:\n${sourceList(sources)}\n\nIts reason: ${reason}\n\nConfirming it lets verification run it for the slices of this component; rejecting it, with a note on what is wrong, makes Prism discover the command again.`, CONTEXT_MAX),
    artifacts: sources,
    options: [
      { id: "confirm", label: "Confirm this command", consequence: "Verification of this component's slices runs this command in this folder." },
      { id: "reject", label: "Reject this command", consequence: "No slice of this component verifies with it, and an agent discovers the command again with your note." }
    ],
    recommended: { option: "confirm", reason: clipped(reason, RECOMMENDATION_MAX) }
  };
}

function assistanceGate(slice: string, identity: string, missing: any[], sources: string[]) {
  const names = listed(missing.map(needName));
  return {
    kind: "assistance",
    slice,
    question: `The tests of the component ${identity} need ${names}, which this machine does not have. Make ${missing.length === 1 ? "it" : "them"} available, then answer done.`,
    context: clipped(`An agent that looked for the test command of the component ${identity} found that its tests need ${names}, and could not reach ${missing.length === 1 ? "it" : "them"} here.\n\nIt read the tests' needs from:\n${sourceList(sources)}\n\nUntil ${missing.length === 1 ? "it is" : "they are"} available, no slice of this component can verify, so Prism discovers the command again once you answer.`, CONTEXT_MAX),
    artifacts: sources
  };
}

/**
 * record_test_command: write a new entry of a component's discovered test command and return { component, entry, state, command, gate, missing, message }.
 * Under conservative autonomy a command waits for the person's decision gate; under broad or full autonomy it is decided, kept as a closed decision gate;
 * a need that is not available asks an assistance gate, and noTests records that the component has no tests.
 */
export async function recordTestCommand(input: any) {
  validateRecordInput(input);
  const { projectRoot, initiative, slice } = input;
  await refuseShipped(projectRoot, initiative);
  const { loaded } = await readInitiative(projectRoot, initiative).catch(() => ({ loaded: null }));
  const record = loaded?.record;
  const sliceRecord = record?.slices?.[slice];
  if (!isRecord(sliceRecord)) throw fail("validation_failed", `The initiative ${initiative} holds no slice ${slice}.`, { slice });
  const declaration = await declarationOf(projectRoot);
  const component = findComponent(declaration, input.component);
  if (component === null) throw unknownComponent(declaration, input.component);
  const sources = [...new Set<string>(input.sources)];
  const absent = [];
  for (const source of sources) {
    const info = await lstat(path.join(projectRoot, source)).catch(() => null);
    if (!info?.isFile()) absent.push(source);
  }
  if (absent.length) throw fail("test_source_missing", `Each source of a test command must be a file in the work tree; ${absent.join(", ")} ${absent.length === 1 ? "is" : "are"} not.`, { paths: absent });
  if (sliceRecord.status === "done" && !fitScopes(record).includes(slice)) throw fail("slice_done", `The slice ${slice} is done and is not a fit scope, so no command is recorded for it.`, { slice });
  await requireClaimedWork({ projectRoot, initiative, tool: "record_test_command", work: [{ slug: slice, own: false }] });

  const needs = (input.needs ?? []).map((need: any) => ({ kind: need.kind, name: need.name.trim(), available: need.available }));
  const missing = missingNeeds(needs);
  const command = input.noTests ? null : input.command.trim();
  const reason = input.reason.trim();
  const folder = component.folder;
  const state = command === null ? "no-tests" : missing.length ? "needs-missing" : null;
  const autonomy = effectiveSettings((await readCoordinationState({ projectRoot, initiative })).state).autonomy;
  const key = recordKey(declaration, component);
  const { written, close, superseded } = await withRecordLock(projectRoot, key, async () => {
    // The pending entry is superseded below, so its question is never asked again here.
    const answered = await applyAnswers(projectRoot, declaration, component, await readComponentRecord(projectRoot, declaration, component), false);
    const current = answered.record;
    const earlier = current.entries.at(-1);
    const replaced = earlier?.state === "pending" && typeof earlier.gate === "string" && typeof earlier.initiative === "string" ? earlier : null;
    let entryState = state;
    let gate: string | null = null;
    const operations: any[] = [];
    if (replaced && replaced.initiative === initiative) operations.push({ op: "resolve", id: replaced.gate, reason: SUPERSEDED_REASON });
    let opened: any = null;
    if (entryState === "needs-missing") {
      opened = { op: "ask", ...assistanceGate(slice, component.identity, missing, sources) };
    } else if (entryState === null) {
      const decided = autonomy === "broad" || autonomy === "full";
      entryState = decided ? "decided" : "pending";
      const asked = decisionGate(slice, component.identity, command!, folder, sources, reason);
      const { kind, ...decision } = asked;
      opened = decided ? { op: "decide", ...decision, choice: "confirm", reason } : { op: "ask", ...asked };
    }
    if (opened) {
      const before = await readCoordinationState({ projectRoot, initiative });
      const known = new Set([...(before.state?.closed ?? [])].map((item: any) => item?.id));
      let result: any;
      try {
        result = await gateChange(projectRoot, initiative, { gateOperations: [...operations.filter((operation) => isPendingIn(before.state, operation.id)), opened] });
      } catch (error: any) {
        if (error?.code !== "unknown_gate") throw error;
        result = await gateChange(projectRoot, initiative, { gateOperations: [opened] });
      }
      if (opened.op === "ask") gate = result.openedGates?.at(-1)?.id ?? null;
      else gate = [...(result.state?.closed ?? [])].reverse().find((item: any) => item?.kind === "decision" && item.question === opened.question && !known.has(item.id))?.id ?? null;
    } else if (operations.length) {
      await gateChange(projectRoot, initiative, { gateOperations: operations }).catch(() => {});
    }
    const now = new Date().toISOString();
    const entry = {
      id: `test-command-${randomBytes(8).toString("hex")}`,
      state: entryState,
      command,
      folder,
      sources,
      reason,
      needs,
      manifests: await manifestDigests(projectRoot, folder, sources),
      initiative,
      slice,
      gate,
      note: null,
      recordedAt: now
    };
    const entries = [...current.entries];
    if (replaced) entries[entries.length - 1] = { ...replaced, supersededBy: entry.id };
    entries.push(entry);
    const next = { ...current, entries };
    await writeRecord(projectRoot, key, recordContents(next));
    return { written: entry, close: answered.close, superseded: replaced && replaced.initiative !== initiative ? replaced : null };
  });
  await closeAnswered(projectRoot, close);
  if (superseded) await gateChange(projectRoot, superseded.initiative, { gateOperations: [{ op: "resolve", id: superseded.gate, reason: SUPERSEDED_REASON }] }).catch(() => {});
  const place = where(folder);
  const message = written.state === "needs-missing"
    ? `The tests of ${component.identity} need ${listed(missing.map(needName))}, which ${missing.length === 1 ? "is" : "are"} not available; Prism asked the person to make ${missing.length === 1 ? "it" : "them"} available with the gate ${written.gate}.`
    : written.state === "no-tests" ? `Prism recorded that the component ${component.identity} has no tests.`
      : written.state === "decided" ? `Prism decided under ${autonomy} autonomy to run \`${command}\` in ${place} for ${component.identity}, and kept the decision as the closed gate ${written.gate}.`
        : `Prism asked the person to confirm \`${command}\` in ${place} for ${component.identity} with the gate ${written.gate}; verification runs it only once the person confirms it.`;
  return {
    component: component.identity,
    entry: written.id,
    state: written.state,
    command: ["no-tests", "needs-missing"].includes(written.state!) ? null : command,
    gate: written.gate,
    missing,
    message
  };
}

const isPendingIn = (state: any, id: string) => (state?.pending ?? []).some((item: any) => isRecord(item) && item.id === id);

/** Whether a string is an entry id that record_test_command writes. */
export const isTestCommandEntryId = (value: unknown) => typeof value === "string" && ENTRY_ID.test(value);

const componentName = { type: "string", minLength: 1, maxLength: 200 };
const projectRootSchema = { type: "string", minLength: 1, maxLength: 2000 };
const slugSchema = { type: "string", minLength: 1, maxLength: 120 };

export const TEST_COMMAND_TOOLS = Object.freeze([
  {
    name: "get_test_commands",
    description: "Read the test command record of this repository's components: each component's command as agents discovered it and the person confirmed it or autonomy decided it, kept in the record store when .prism/workflow.md names one and otherwise in the checkout at .prism/test-commands/<repository>/<component>.json. components lists identities <repository>/<component> or bare names; without it every component is listed, the root component first and then in ## Components order, and a name that is no component of this repository is refused with component_unknown, whose components lists the identities. It returns { repository, components }, each item { component, folder, state, command, chosenBy, sources, reason, needs, missing, gate, note, stale, changedManifests, recordedAt }: state is the latest entry's pending, confirmed, decided, rejected, no-tests, or needs-missing, or for a component without entries configured when .prism/workflow.md gives it a command (its own Test command run in its folder, else the repository's under ## Stack run in the project root), no-tests when that command is none yet, and none otherwise; chosenBy is person, autonomy, configuration, or null; folder is project-relative and \"\" for the project root; stale is true when a confirmed or decided command's manifest files (its sources and the package manifests, build files, and test runner configurations at the top level of its folder) appeared, disappeared, or changed in the work tree since it was recorded, and changedManifests lists them. Each read applies the person's answer to a pending command's gate first: confirm makes it confirmed, reject makes it rejected with the note, and Prism closes the gate, while an answer with only a note keeps it pending with that note; a gate whose question, context, or options no longer show the recorded command decides nothing, and Prism closes it and asks the question again.",
    inputSchema: { type: "object", additionalProperties: false, required: ["projectRoot"], properties: { projectRoot: projectRootSchema, components: { type: "array", maxItems: 200, items: componentName } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "record_test_command",
    description: "Record the test command that an agent discovered for a component, as a new entry of the component's test command record, for the slice or scope it serves. Give exactly one of command (1 to 2000 characters, no line break, run from the component's folder and running all of its tests) and noTests: true for a component without tests, with sources (1 to 50 project-relative files in the work tree it read the command from), reason (1 to 1000 characters), and optional needs, at most 20 items { kind, name, available } with kind service, container, secret, or tool. Under conservative autonomy the entry is pending and Prism asks the person a decision gate on the slice, confirm or reject, which only the person's answer in the review app answers; under broad or full autonomy it is decided and Prism keeps the decision as a closed decision gate with the agent's reason, so no question opens. A need that is not available makes it needs-missing and asks an assistance gate naming each missing need; noTests makes it no-tests and asks nothing. A new entry supersedes the component's earlier pending one and closes its unanswered gate. It returns { component, entry, state, command, gate, missing, message }. Prism refuses, writing nothing and asking nothing, other arguments or a slice the initiative does not hold with validation_failed, a source that is not a file in the work tree with test_source_missing and paths, an unknown component with component_unknown, a shipped initiative with initiative_shipped, a done slice that is not a fit scope with slice_done, and a slice that another holder's live claim covers with slice_claimed.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectRoot", "initiative", "slice", "component", "sources", "reason"],
      properties: {
        projectRoot: projectRootSchema,
        initiative: slugSchema,
        slice: slugSchema,
        component: componentName,
        command: { type: "string", minLength: 1, maxLength: COMMAND_MAX },
        noTests: { type: "boolean", const: true },
        sources: { type: "array", minItems: 1, maxItems: SOURCES_MAX, items: { type: "string", minLength: 1, maxLength: 1000 } },
        reason: { type: "string", minLength: 1, maxLength: REASON_MAX },
        needs: { type: "array", maxItems: NEEDS_MAX, items: { type: "object", additionalProperties: false, required: ["kind", "name", "available"], properties: { kind: { enum: [...NEED_KINDS] }, name: { type: "string", minLength: 1, maxLength: NEED_NAME_MAX }, available: { type: "boolean" } } } }
      }
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }
]);
