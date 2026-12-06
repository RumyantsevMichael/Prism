// Generated from src/server/review/project-settings-view.mts by scripts/native-build/compile.mjs.
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { configuredStore, listMachineCheckouts } from "../workflow/machine-checkouts.mjs";
import { readProjectSettings, storeProjectSettings } from "../workflow/project-settings.mjs";
import { readProjectRecord } from "../workflow/project-settings-store.mjs";
import { isStoreWithoutCheckout } from "../workflow/record-store.mjs";
import { addressWithoutCredentials } from "../workflow/remote-url.mjs";
import { checkoutBranch, defaultBranch } from "../workflow/settings-git.mjs";
import { checkoutId, CONFIG_FILES } from "../workflow/settings-writes.mjs";
import { readWorkflowConfig } from "../workflow/workflow-config.mjs";
import { listAgents } from "./agents.mjs";
const SETTINGS_NOTICE = "Running sessions keep the settings they started with. Sessions started after this change use it.";
async function runningSessions(projectRoot, env = process.env) {
  const listed = await listAgents({ projectRoot, env }).catch(() => null);
  const running = Number(listed?.counts?.working ?? 0) || 0;
  return { running, notice: running > 0 ? SETTINGS_NOTICE : null };
}
async function settingsCheckouts(projectRoot, env = process.env) {
  const own = await realpath(projectRoot);
  const withoutCheckout = await isStoreWithoutCheckout(own).catch(() => false);
  const named = await configuredStore(own, env).catch(() => ({ store: null, repository: null }));
  const listed = withoutCheckout ? [] : [{ id: checkoutId(own), root: own, repository: named.repository ?? (await readWorkflowConfig(own).catch(() => null))?.workspace?.repository ?? null, current: true }];
  if (named.store === null) return listed;
  for (const entry of await listMachineCheckouts(env)) {
    if (entry.store !== named.store || listed.some((item) => item.root === entry.path)) continue;
    listed.push({ id: checkoutId(entry.path), root: entry.path, repository: entry.repository, current: false });
  }
  return listed;
}
async function configFileUnsafe(root) {
  const kind = async (relative) => lstat(path.join(root, relative)).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const folder = await kind(".prism");
  if (folder && (folder.isSymbolicLink() || !folder.isDirectory())) return true;
  for (const file of Object.values(CONFIG_FILES)) {
    const info = await kind(file);
    if (info && (info.isSymbolicLink() || !info.isFile())) return true;
  }
  return false;
}
async function readCheckoutView(checkout) {
  const branch = await checkoutBranch(checkout.root);
  const known = await defaultBranch(checkout.root, branch);
  let settings = null;
  let problem = null;
  if (await configFileUnsafe(checkout.root)) problem = { code: "config_file_unsafe", message: "Prism reads and writes the configuration only as a regular file in a regular .prism folder of the checkout, and here .prism or the configuration file is a symbolic link or not a regular file." };
  else {
    try {
      settings = await readProjectSettings(checkout.root);
    } catch (error) {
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
    ...problem ? { problem } : {}
  };
}
async function readProjectSettingsView({ projectRoot, env = process.env }) {
  const checkouts = await Promise.all((await settingsCheckouts(projectRoot, env)).map((checkout) => readCheckoutView(checkout)));
  const source = checkouts.find((item) => item.settings !== null)?.settings ?? null;
  const store = source?.settings.find((item) => item.key === "store")?.value ?? null;
  let project = { revision: null, settings: source ? source.settings.filter((item) => item.key.startsWith("project.")) : [] };
  if (typeof store === "string") {
    const root = checkouts.find((item) => item.settings === source).path;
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
export {
  SETTINGS_NOTICE,
  configFileUnsafe,
  readCheckoutView,
  readProjectSettingsView,
  runningSessions,
  settingsCheckouts
};
