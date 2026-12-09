// The review app's own workspaces: the Add workspace dialog, which connects to an existing workspace from its store's address or creates one in an empty repository,
// then continues into that workspace's settings window, and Remove workspace, which says whether the store's clone was deleted or kept and why.
// Both change only the app's state on this machine, with the tab's write session, so a tab that can only read is told so instead.
import { openWorkspaceSettings } from "./workspace-settings.js";

const READ_ONLY = "This tab can only read, so it cannot add or remove workspaces. Run prism review --workspaces to open a tab that can.";
const NO_COMMIT = "This repository holds no commit yet. Choose Create a new workspace to start one there.";

/**
 * appRoot is the app's root URL path, writeHeaders() the tab's write session header, canWrite() whether the tab has one,
 * confirm({ title, message }) the page's confirmation dialog, toast(message, options) its toast, and open(url, notice) opens a workspace's page,
 * which shows notice, { message, tone } or null, once it loads; added() tells the page that a workspace was added, so its context selector lists it.
 */
export function createWorkspaceForms({ appRoot, writeHeaders, canWrite, confirm, toast, open, added }: { appRoot: any; writeHeaders: any; canWrite: any; confirm: any; toast: any; open: any; added: () => void }) {
  const dialog: any = document.getElementById("workspace-add-dialog");
  const choice: any = document.getElementById("workspace-add-choice");
  const parts: Record<string, any> = { connect: document.getElementById("workspace-add-connect"), create: document.getElementById("workspace-add-create") };
  const address: any = document.getElementById("workspace-add-url");
  const name: any = document.getElementById("workspace-add-name");
  const store: any = document.getElementById("workspace-add-store");
  const progress: any = document.getElementById("workspace-add-progress");
  const submit: any = document.getElementById("workspace-add-submit");
  const cancel: any = document.getElementById("workspace-add-cancel");
  const fields = [address, name, store];
  let busy = false;

  const mode = () => (choice.value === "create" ? "create" : "connect");
  const showProgress = (text: string | null) => {
    progress.textContent = text ?? "";
    progress.hidden = !text;
  };
  const showError = (field: any, message: string) => {
    field.setAttribute("invalid", "");
    field.setAttribute("error", message);
    field.control?.focus();
  };
  const clearError = (field: any) => {
    field.removeAttribute("invalid");
    field.removeAttribute("error");
  };
  const label = () => (busy ? (mode() === "create" ? "Creating…" : "Connecting…") : mode() === "create" ? "Create" : "Connect");
  const setBusy = (value: boolean) => {
    busy = value;
    submit.toggleAttribute("disabled", value);
    for (const option of choice.querySelectorAll("prism-choice-option")) option.toggleAttribute("disabled", value);
    for (const field of fields) field.toggleAttribute("disabled", value);
    submit.textContent = label();
  };
  // The chosen part shows its own fields and names the footer's button.
  const showPart = () => {
    for (const [key, part] of Object.entries(parts)) part.hidden = key !== mode();
    submit.textContent = label();
  };

  async function request(method: string, route: string, body: any) {
    const response = await fetch(`${appRoot}${route}`, { method, headers: { "Content-Type": "application/json", ...writeHeaders() }, body: JSON.stringify(body) }).catch(() => null);
    if (!response) return { status: 0, json: { message: "The review app did not answer. Try again in a moment." } };
    return { status: response.status, json: await response.json().catch(() => ({ message: "The review app returned an unreadable answer." })) };
  }

  // The same place goes on into the workspace's settings window: a created workspace on Repositories, which it fills in next, and a connected one on Project.
  function continueInto(workspace: any, created: boolean, merged: boolean, typedName: string) {
    const shown = workspace.name || typedName;
    const note = created ? `${shown} created` : merged ? `${shown} already holds this store, so the address joined it.` : `Added ${shown}.`;
    dialog.close();
    openWorkspaceSettings({ id: workspace.id, name: shown }, {
      appRoot,
      writeHeaders,
      canWrite,
      toast,
      arrival: { section: created ? "repositories" : "project", note, open: { label: `Open ${shown}`, go: () => open(workspace.url, null) } }
    });
  }

  async function add() {
    if (busy) return;
    const creating = mode() === "create";
    for (const field of fields) clearError(field);
    const url = (creating ? store : address).value.trim();
    const typedName = creating ? name.value : "";
    if (creating && !typedName.trim()) {
      showError(name, "Give the workspace a name.");
      return;
    }
    if (!url) {
      showError(creating ? store : address, creating ? "Give the empty repository's address." : "Give the workspace's address.");
      return;
    }
    setBusy(true);
    showProgress(creating ? "Creating the workspace. Prism clones the repository and pushes its first commit." : "Cloning the workspace's store. A large store can take a while.");
    const answer = await request("POST", "api/workspaces", creating ? { url, create: { name: typedName } } : { url });
    setBusy(false);
    showProgress(null);
    if (answer.status === 200 && answer.json.workspace) {
      added();
      continueInto(answer.json.workspace, answer.json.created === true, answer.json.merged === true, typedName.trim());
      return;
    }
    if (!creating) showError(address, answer.json.code === "store_empty" ? NO_COMMIT : answer.json.message || "The workspace could not be added.");
    else showError(answer.json.code === "name_invalid" ? name : store, answer.json.message || "The workspace could not be created.");
  }

  submit.addEventListener("click", () => void add());
  cancel.addEventListener("click", () => dialog.close());
  choice.addEventListener("change", () => {
    for (const field of fields) clearError(field);
    showPart();
  });
  for (const field of fields) {
    field.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        void add();
      }
    });
    field.addEventListener("input", () => clearError(field));
  }

  function openAdd() {
    if (!canWrite()) {
      toast(READ_ONLY, { tone: "warning" });
      return;
    }
    for (const field of fields) {
      field.value = "";
      clearError(field);
    }
    choice.value = "connect";
    showProgress(null);
    setBusy(false);
    showPart();
    dialog.show();
    requestAnimationFrame(() => address.control?.focus());
  }

  // entry is the workspace's listing entry; the answer, { removed, clone, message } or null when nothing was removed, says what happened to its clone.
  async function remove(entry: any) {
    if (!canWrite()) {
      toast(READ_ONLY, { tone: "warning" });
      return null;
    }
    // A workspace whose folder is gone leaves only the list: nothing on disk or in its store changes.
    const accepted = await confirm(entry.missing ? {
      title: `Remove ${entry.name} from the list?`,
      message: `Its folder is missing: ${entry.missingCheckouts.join(", ")}. The app stops listing it. Nothing is deleted: its records and its store stay as they are, and a Prism session started in the folder lists it again.`
    } : {
      title: `Remove ${entry.name}?`,
      message: "The app stops listing this workspace unless a checkout of it is registered. Its store's clone on this machine is deleted only when no checkout here names the store and it holds nothing that is not pushed; the store itself is not changed."
    });
    if (!accepted) return null;
    const answer = await request("DELETE", `api/workspaces/${entry.id}`, {});
    if (answer.status !== 200) {
      toast(answer.json.message || "The workspace could not be removed.", { tone: "danger" });
      return null;
    }
    return answer.json;
  }

  return { openAdd, remove };
}
