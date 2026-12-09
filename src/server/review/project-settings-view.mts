import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { configuredStore, listMachineCheckouts } from "../workflow/machine-checkouts.mjs";
import { readProjectSettings, storeProjectSettings, type ProjectSettingsAnswer } from "../workflow/project-settings.mjs";
import { readProjectRecord } from "../workflow/project-settings-store.mjs";
import { isStoreWithoutCheckout } from "../workflow/record-store.mjs";
import { addressWithoutCredentials } from "../workflow/remote-url.mjs";
import { checkoutBranch, defaultBranch } from "../workflow/settings-git.mjs";
import { checkoutId, CONFIG_FILES } from "../workflow/settings-writes.mjs";
import { readWorkflowConfig } from "../workflow/workflow-config.mjs";
import { listAgents } from "./agents.mjs";

// What a session server's settings read answers: the workspace's project-wide settings, and every checkout of the workspace's store that this machine records,
// each with its branch, its default branch, and its settings. The review app reads a workspace's settings from its store and clones instead, in workspace-settings.
// A page names a checkout only by its id, so nothing here takes a path from a request.

/** The notice that every settings change and the screen give while an agent session of the workspace runs, which names no host. */
export const SETTINGS_NOTICE = "Running sessions keep the settings they started with. Sessions started after this change use it.";

export interface SettingsCheckout { id: string; root: string; repository: string | null; current: boolean }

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

/** One checkout of the screen's read, with its settings as get_project_settings answers them, or null and the refusal when its configuration cannot be read. */
export async function readCheckoutView(checkout: SettingsCheckout) {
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
    ...(problem ? { problem } : {})
  };
}

/**
 * GET /api/project-settings: { project, checkouts, sessions }, where project is { store, revision, settings }, the store's address without credentials or null,
 * the store's revision of its project-wide record, and the project-wide settings; checkouts lists this review's checkout first and every other recorded checkout of the store;
 * and sessions is { running, notice }.
 */
export async function readProjectSettingsView({ projectRoot, env = process.env }: { projectRoot: string; env?: NodeJS.ProcessEnv }) {
  const checkouts = await Promise.all((await settingsCheckouts(projectRoot, env)).map((checkout) => readCheckoutView(checkout)));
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
