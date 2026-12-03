import { createHash } from "node:crypto";
import { readSettingsOfFiles, storeProjectSettings } from "../workflow/project-settings.mjs";
import { readProjectRecord, type ProjectRecord } from "../workflow/project-settings-store.mjs";
import { addressWithoutCredentials } from "../workflow/remote-url.mjs";
import { readWorkspaceName } from "../workflow/roadmap.mjs";
import { configurationAt, defaultTip, type SettingsClone } from "../workflow/settings-clone.mjs";
import { REPOSITORY_KEYS } from "../workflow/settings-writes.mjs";
import { runningSessions } from "./project-settings-view.mjs";

// What the review app's workspace settings window reads: the workspace's name and store address, the store's project-wide settings,
// and each registered repository's code-bound settings from the configuration at its clone's default branch tip, never from a checkout, and never a folder of this machine.

/**
 * The parts of a workspace of the review app that its settings read and save use: the store's address the app lists it by, its registrations,
 * each repository's code state and clone, and the application folder.
 */
export interface WorkspaceSettingsAccess {
  address(): string | null;
  registrations(): Promise<Map<string, string[]>>;
  state(repository: string): Promise<{ state: string; message?: string | null }>;
  clone(repository: string): Promise<SettingsClone | null>;
  /** Clone a repository being added from its address before it is registered; settle ends the add's hold on the clone. */
  add(repository: string, remote: string): Promise<{ ok: boolean; reason: string | null; settle: () => Promise<void> }>;
  /** Follow the store's registrations now, as a workspace fetch does, answering them. */
  follow(): Promise<Map<string, string[]>>;
  directory: string;
}

const revisionOfText = (text: string | null) => text === null ? "none" : `sha256:${createHash("sha256").update(text).digest("hex")}`;

// The file name endings of each language that a repository's languages list, in the order the table gives them.
const LANGUAGES: [string, string[]][] = [
  ["TypeScript", [".ts", ".tsx", ".mts", ".cts"]], ["JavaScript", [".js", ".jsx", ".mjs", ".cjs"]], ["Python", [".py"]], ["Go", [".go"]], ["Rust", [".rs"]],
  ["Java", [".java"]], ["Kotlin", [".kt", ".kts"]], ["Swift", [".swift"]], ["Ruby", [".rb"]], ["PHP", [".php"]], ["C#", [".cs"]], ["C", [".c", ".h"]],
  ["C++", [".cc", ".cpp", ".cxx", ".hpp"]], ["Scala", [".scala"]], ["SQL", [".sql"]], ["Shell", [".sh"]], ["HTML", [".html"]], ["CSS", [".css", ".scss"]]
];
const LANGUAGE_OF = new Map(LANGUAGES.flatMap(([language, endings]) => endings.map((ending) => [ending, language] as [string, string])));
const LANGUAGES_SHOWN = 5;

/** The languages of a commit's files, read from the clone's trees without fetching any file's contents: most files first and then by name, at most five. */
export async function languagesAt(clone: Pick<SettingsClone, "git">, commit: string) {
  const listed = await clone.git(["ls-tree", "-r", "-z", "--name-only", commit]);
  if (!listed.ok) return [];
  const counts = new Map<string, number>();
  for (const file of listed.stdout.toString("utf8").split("\0")) {
    const dot = file.lastIndexOf(".");
    if (dot < 0 || dot < file.lastIndexOf("/")) continue;
    const language = LANGUAGE_OF.get(file.slice(dot));
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  // Names tie-break without letter case, as a person reads them, so Shell comes before SQL.
  const byName = (left: string, right: string) => left.toLowerCase() < right.toLowerCase() ? -1 : left.toLowerCase() > right.toLowerCase() ? 1 : 0;
  return [...counts].sort(([left, many], [right, more]) => more - many || byName(left, right)).slice(0, LANGUAGES_SHOWN).map(([language]) => language);
}

/**
 * One repository's entry of the read: { name, address, defaultBranch, state, message, format, revision, settings, languages, notes, conversion },
 * read from the configuration at its clone's default branch tip, with every field after state null while the state is not on.
 */
export async function repositoryEntry(access: WorkspaceSettingsAccess, name: string, remotes: string[], record: ProjectRecord | null) {
  const first = remotes[0];
  const known = await access.state(name);
  const base = { name, address: typeof first === "string" ? addressWithoutCredentials(first) : null, defaultBranch: null as string | null, state: known.state, message: known.message ?? null, format: null, revision: null, settings: null, languages: null, notes: null, conversion: null };
  if (known.state !== "on") return base;
  const clone = await access.clone(name);
  const tip = clone ? await defaultTip(clone) : null;
  if (!clone || !tip) return { ...base, state: "unreachable", message: `Prism's clone of ${name} names no default branch, so Prism cannot read its settings.` };
  let files;
  let answer;
  try {
    files = await configurationAt(clone, tip.tip);
    answer = files.unsafe ? null : await readSettingsOfFiles({ yaml: files.yaml, markdown: files.markdown, record });
  } catch (error) {
    return { ...base, defaultBranch: tip.branch, state: "unreachable", message: `Prism cannot read the settings of ${name} on ${tip.branch}: ${String(error?.message ?? error)}` };
  }
  if (!answer) return { ...base, defaultBranch: tip.branch, state: "unreachable", message: `The .prism folder or configuration file of ${name} on ${tip.branch} is a symbolic link or not a regular file, so Prism reads no settings from it.` };
  return {
    ...base,
    defaultBranch: tip.branch,
    format: answer.format,
    revision: files.revision,
    settings: REPOSITORY_KEYS.map((key) => answer.settings.find((item) => item.key === key)!).map(({ key, label, description, value }) => ({ key, label, description, value })),
    languages: await languagesAt(clone, tip.tip),
    notes: answer.notes,
    conversion: answer.conversion
  };
}

/** The workspace's name and its revision, the revision of the name's text, or none while the store keeps no name. */
export async function workspaceNameOf(projectRoot: string) {
  const name = await readWorkspaceName(projectRoot);
  return { name, revision: revisionOfText(name) };
}

/** The store's project-wide record and its revision, none while the store holds no record. */
export async function projectRecordOf(projectRoot: string) {
  const { record, revision } = await readProjectRecord(projectRoot);
  return { record, revision: revision ?? "none" };
}

/**
 * GET <base>/api/project-settings in the review app: { workspace, project, repositories, sessions }, where workspace is { name, address, revision },
 * project { revision, settings } the store's project-wide settings with their descriptions, repositories each registered repository in name order as repositoryEntry reads it,
 * and sessions { running, notice }. It reads the clone and store state of the latest workspace fetch and names no folder of this machine.
 */
export async function readWorkspaceSettings({ projectRoot, access, env = process.env }: { projectRoot: string; access: WorkspaceSettingsAccess; env?: NodeJS.ProcessEnv }) {
  const [named, project, registrations] = await Promise.all([workspaceNameOf(projectRoot), projectRecordOf(projectRoot), access.registrations()]);
  const names = [...registrations.keys()].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return {
    workspace: { name: named.name, address: access.address(), revision: named.revision },
    project: { revision: project.revision, settings: storeProjectSettings(project.record) },
    repositories: await Promise.all(names.map((name) => repositoryEntry(access, name, registrations.get(name) ?? [], project.record))),
    sessions: await runningSessions(projectRoot, env)
  };
}
