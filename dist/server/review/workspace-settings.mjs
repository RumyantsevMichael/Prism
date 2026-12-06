// Generated from src/server/review/workspace-settings.mts by scripts/native-build/compile.mjs.
import { createHash } from "node:crypto";
import { readSettingsOfFiles, storeProjectSettings } from "../workflow/project-settings.mjs";
import { readProjectRecord } from "../workflow/project-settings-store.mjs";
import { addressWithoutCredentials } from "../workflow/remote-url.mjs";
import { readWorkspaceName } from "../workflow/roadmap.mjs";
import { configurationAt, defaultTip } from "../workflow/settings-clone.mjs";
import { REPOSITORY_KEYS } from "../workflow/settings-writes.mjs";
import { runningSessions } from "./project-settings-view.mjs";
const revisionOfText = (text) => text === null ? "none" : `sha256:${createHash("sha256").update(text).digest("hex")}`;
const LANGUAGES = [
  ["TypeScript", [".ts", ".tsx", ".mts", ".cts"]],
  ["JavaScript", [".js", ".jsx", ".mjs", ".cjs"]],
  ["Python", [".py"]],
  ["Go", [".go"]],
  ["Rust", [".rs"]],
  ["Java", [".java"]],
  ["Kotlin", [".kt", ".kts"]],
  ["Swift", [".swift"]],
  ["Ruby", [".rb"]],
  ["PHP", [".php"]],
  ["C#", [".cs"]],
  ["C", [".c", ".h"]],
  ["C++", [".cc", ".cpp", ".cxx", ".hpp"]],
  ["Scala", [".scala"]],
  ["SQL", [".sql"]],
  ["Shell", [".sh"]],
  ["HTML", [".html"]],
  ["CSS", [".css", ".scss"]]
];
const LANGUAGE_OF = new Map(LANGUAGES.flatMap(([language, endings]) => endings.map((ending) => [ending, language])));
const LANGUAGES_SHOWN = 5;
async function languagesAt(clone, commit) {
  const listed = await clone.git(["ls-tree", "-r", "-z", "--name-only", commit]);
  if (!listed.ok) return [];
  const counts = /* @__PURE__ */ new Map();
  for (const file of listed.stdout.toString("utf8").split("\0")) {
    const dot = file.lastIndexOf(".");
    if (dot < 0 || dot < file.lastIndexOf("/")) continue;
    const language = LANGUAGE_OF.get(file.slice(dot));
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  const byName = (left, right) => left.toLowerCase() < right.toLowerCase() ? -1 : left.toLowerCase() > right.toLowerCase() ? 1 : 0;
  return [...counts].sort(([left, many], [right, more]) => more - many || byName(left, right)).slice(0, LANGUAGES_SHOWN).map(([language]) => language);
}
async function repositoryEntry(access, name, remotes, record) {
  const first = remotes[0];
  const known = await access.state(name);
  const base = { name, address: typeof first === "string" ? addressWithoutCredentials(first) : null, defaultBranch: null, state: known.state, message: known.message ?? null, format: null, revision: null, settings: null, languages: null, notes: null, conversion: null };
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
    settings: REPOSITORY_KEYS.map((key) => answer.settings.find((item) => item.key === key)).map(({ key, label, description, value }) => ({ key, label, description, value })),
    languages: await languagesAt(clone, tip.tip),
    notes: answer.notes,
    conversion: answer.conversion
  };
}
async function workspaceNameOf(projectRoot) {
  const name = await readWorkspaceName(projectRoot);
  return { name, revision: revisionOfText(name) };
}
async function projectRecordOf(projectRoot) {
  const { record, revision } = await readProjectRecord(projectRoot);
  return { record, revision: revision ?? "none" };
}
async function readWorkspaceSettings({ projectRoot, access, env = process.env }) {
  const [named, project, registrations] = await Promise.all([workspaceNameOf(projectRoot), projectRecordOf(projectRoot), access.registrations()]);
  const names = [...registrations.keys()].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  return {
    workspace: { name: named.name, address: access.address(), revision: named.revision },
    project: { revision: project.revision, settings: storeProjectSettings(project.record) },
    repositories: await Promise.all(names.map((name) => repositoryEntry(access, name, registrations.get(name) ?? [], project.record))),
    sessions: await runningSessions(projectRoot, env)
  };
}
export {
  languagesAt,
  projectRecordOf,
  readWorkspaceSettings,
  repositoryEntry,
  workspaceNameOf
};
