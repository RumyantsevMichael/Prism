import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { configuredStore, listMachineCheckouts } from "../workflow/machine-checkouts.mjs";
import { readProjectSettings, storeProjectSettings, type ProjectSettingsAnswer } from "../workflow/project-settings.mjs";
import { readProjectRecord } from "../workflow/project-settings-store.mjs";
import { isStoreWithoutCheckout } from "../workflow/record-store.mjs";
import { addressWithoutCredentials } from "../workflow/remote-url.mjs";
import { branchHolds, checkoutBranch, committedContent, defaultBranch, inGitWorkTree, upstreamHolds, upstreamOf } from "../workflow/settings-git.mjs";
import { checkoutId, CONFIG_FILES, readCheckoutWrites } from "../workflow/settings-writes.mjs";
import { readWorkflowConfig } from "../workflow/workflow-config.mjs";
import { listAgents } from "./agents.mjs";

// What the review app's settings screen reads: the workspace's project-wide settings, and every checkout of the workspace's store that this machine records,
// each with its branch, its default branch, its settings, and whether the app's own change waits there to be committed or pushed.
// A page names a checkout only by its id, so nothing here takes a path from a request.

/** The notice that every settings change and the screen give while an agent session of the workspace runs, which names no host. */
export const SETTINGS_NOTICE = "Running sessions keep the settings they started with. Sessions started after this change use it.";

export interface SettingsCheckout { id: string; root: string; repository: string | null; current: boolean }

const revisionOf = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The working agent sessions of the workspace, as GET /api/agents counts them, and the notice while any runs. */
export async function runningSessions(projectRoot: string, env = process.env) {
  const listed = await listAgents({ projectRoot, env }).catch(() => null);
  const running = Number(listed?.counts?.working ?? 0) || 0;
  return { running, notice: running > 0 ? SETTINGS_NOTICE : null };
}

/**
 * The checkouts whose settings the page reads and changes: the page's own checkout first, then every other checkout of the same store that this machine records,
 * by repository name and folder, each once. A checkout whose configuration names no store has only itself.
 */
export async function settingsCheckouts(projectRoot: string, env = process.env): Promise<SettingsCheckout[]> {
  const own = await realpath(projectRoot);
  const withoutCheckout = await isStoreWithoutCheckout(own).catch(() => false);
  const named = await configuredStore(own, env).catch(() => ({ store: null, repository: null }));
  const listed: SettingsCheckout[] = withoutCheckout ? [] : [{ id: checkoutId(own), root: own, repository: named.repository ?? (await readWorkflowConfig(own).catch(() => null))?.workspace?.repository ?? null, current: true }];
  if (named.store === null) return listed;
  for (const entry of await listMachineCheckouts(env)) {
    if (entry.store !== named.store || listed.some((item) => item.root === entry.path)) continue;
    listed.push({ id: checkoutId(entry.path), root: entry.path, repository: entry.repository, current: false });
  }
  return listed;
}

/** The YAML configuration file of a checkout as it is now: { revision, content }, with revision none and content null when it has none. */
export async function yamlFileState(root: string) {
  const bytes = await readFile(path.join(root, CONFIG_FILES.yaml)).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  return { revision: bytes ? revisionOf(bytes) : "none", content: bytes ? bytes.toString("utf8") : null };
}

/** Whether .prism or its configuration files are a symbolic link, or not a regular folder or file, which no settings action writes or commits through. */
export async function configFileUnsafe(root: string) {
  const kind = async (relative: string) => lstat(path.join(root, relative)).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  const folder = await kind(".prism");
  if (folder && (folder.isSymbolicLink() || !folder.isDirectory())) return true;
  for (const file of Object.values(CONFIG_FILES)) {
    const info = await kind(file);
    if (info && (info.isSymbolicLink() || !info.isFile())) return true;
  }
  return false;
}

/** Whether a configuration file differs from what HEAD holds; a checkout outside Git has no committed content to differ from. */
export async function differsFromCommitted(root: string, file: string) {
  if (!(await inGitWorkTree(root))) return false;
  const [now, committed] = await Promise.all([readFile(path.join(root, file)).catch(() => null), committedContent(root, file)]);
  if (now === null || committed === null) return now !== committed;
  return !now.equals(committed);
}

/**
 * What the app's own change waits for in a checkout: { written, commit }, whether the configuration file holds a change the app wrote and has not committed,
 * and the newest commit the app made there that the upstream does not hold, or null.
 */
export async function checkoutPending(root: string, env = process.env) {
  const writes = await readCheckoutWrites(root, env);
  const { revision } = await yamlFileState(root).catch(() => ({ revision: "none" }));
  const written = writes.written !== null && writes.written === revision && await differsFromCommitted(root, CONFIG_FILES.yaml);
  const upstream = await upstreamOf(root, await checkoutBranch(root));
  // The newest commit the app made that the branch still holds waits for a push until the upstream holds it; one the person reset away waits for nothing.
  let commit: string | null = null;
  for (const made of [...writes.commits].reverse()) {
    if (!(await branchHolds(root, made))) continue;
    commit = (await upstreamHolds(root, made, upstream)) ? null : made;
    break;
  }
  return { written, commit };
}

/** One checkout of the screen's read, with its settings as get_project_settings answers them, or null and the refusal when its configuration cannot be read. */
export async function readCheckoutView(checkout: SettingsCheckout, env = process.env) {
  const branch = await checkoutBranch(checkout.root);
  const known = await defaultBranch(checkout.root, branch);
  let settings: ProjectSettingsAnswer | null = null;
  let problem: { code: string; message: string } | null = null;
  // A configuration behind a link is never read, so nothing outside the checkout reaches the page.
  if (await configFileUnsafe(checkout.root)) problem = { code: "config_file_unsafe", message: "Prism reads and writes the configuration only as a regular file in a regular .prism folder of the checkout, and here .prism or the configuration file is a symbolic link or not a regular file." };
  else {
    try { settings = await readProjectSettings(checkout.root); }
    catch (error) {
      if (typeof error?.code !== "string") throw error;
      problem = { code: error.code, message: error.message };
    }
  }
  return {
    id: checkout.id,
    repository: checkout.repository,
    path: checkout.root,
    current: checkout.current,
    branch,
    defaultBranch: known,
    onDefaultBranch: branch === null || known === null ? null : branch === known,
    settings,
    ...(problem ? { problem } : {}),
    pending: await checkoutPending(checkout.root, env)
  };
}

/**
 * GET /api/project-settings: { project, checkouts, sessions }, where project is { store, revision, settings }, the store's address without credentials or null,
 * the store's revision of its project-wide record, and the project-wide settings; checkouts lists this review's checkout first and every other recorded checkout of the store;
 * and sessions is { running, notice }.
 */
export async function readProjectSettingsView({ projectRoot, env = process.env }: { projectRoot: string; env?: NodeJS.ProcessEnv }) {
  const checkouts = await Promise.all((await settingsCheckouts(projectRoot, env)).map((checkout) => readCheckoutView(checkout, env)));
  const source = checkouts.find((item) => item.settings !== null)?.settings ?? null;
  const store = source?.settings.find((item) => item.key === "store")?.value ?? null;
  // With a store, the project section is the store's record, even beside a checkout still configured in Markdown, whose own settings keep its file's values until it converts.
  let project = { revision: null as string | null, settings: source ? source.settings.filter((item) => item.key.startsWith("project.")) : [] };
  if (typeof store === "string") {
    const root = checkouts.find((item) => item.settings === source)!.path;
    const stored = await readProjectRecord(root).catch(() => null);
    project = { revision: stored ? stored.revision : source?.revision.store ?? null, settings: storeProjectSettings(stored?.record ?? null) };
  }
  return {
    project: {
      store: typeof store === "string" ? addressWithoutCredentials(store) : null,
      ...project
    },
    checkouts,
    sessions: await runningSessions(projectRoot, env)
  };
}
