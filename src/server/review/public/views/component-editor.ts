// The Edit component dialog of the workspace settings window: a repository section's Add component and each row's Edit open it over the window.
// It holds the component's Name, Folder, and Uses; Done checks the repository's components with the edit through the check the window gives,
// marks the field a refusal names and stays open with Done disabled until the values pass, and hands the edited components back to the window.
// Remove component hands them back without the component, and Cancel or Escape changes nothing.

/** A component as the settings window holds it, the value of a repository's components setting. */
export interface ComponentValue {
  name: string;
  folder: string;
  testCommand?: string | null;
  dependsOn?: string[] | null;
}

/** What a check of the components with the edit says: null when they pass, or the refusal's rule and message. */
export type ComponentRefusal = { rule: string; message: string } | null;

export interface ComponentEditorOptions {
  /** The repository whose components these are. */
  repository: string;
  /** The repository's components as the window shows them now, in the window's order. */
  components: ComponentValue[];
  /** The edited component's index in components, or null to add one. */
  index: number | null;
  /** Checks the repository's components with the edit, as settings.check checks them. */
  check: (components: ComponentValue[]) => Promise<ComponentRefusal>;
  /** Takes the edited components once Done passes or Remove component is chosen. */
  done: (components: ComponentValue[]) => void;
  /** Runs when the dialog has closed, whatever closed it. */
  closed?: () => void;
}

const NAME_HINT = (repository: string, name: string) => `Short and unique in this repository. Agents name it in plans, as ${repository}/${name}.`;
const USES_HINT = "Components whose code this one calls, in this repository or another of the workspace, such as web/ui. Agents check them when this one changes.";

type Field = "name" | "folder" | "uses";

// The field a refusal of the components setting is about: a folder's rules mark Folder, a dependency's rules mark Uses, and the rest mark Name.
function refusedField(refusal: { rule: string; message: string }): Field {
  if (refusal.rule === "component_overlap" || refusal.rule.startsWith("path_")) return "folder";
  if (refusal.rule === "component_dependency_unknown" || refusal.rule === "component_cycle") return "uses";
  if (refusal.rule === "component_invalid" && /folder/i.test(refusal.message)) return "folder";
  if (refusal.rule === "component_invalid" && /depend/i.test(refusal.message)) return "uses";
  return "name";
}

/** Opens the Edit component dialog over the page and returns it. */
export function editComponent({ repository, components, index, check, done, closed }: ComponentEditorOptions) {
  const current = index === null ? null : components[index] ?? null;
  const dialog: any = document.createElement("prism-dialog");
  dialog.className = "component-editor";
  dialog.setAttribute("heading", "Edit component");
  dialog.setAttribute("subheading", repository);

  const form = document.createElement("div");
  form.className = "component-editor-form";
  const name: any = document.createElement("prism-field");
  name.setAttribute("label", "Name");
  name.setAttribute("hint", NAME_HINT(repository, current?.name || "<name>"));
  const folder: any = document.createElement("prism-field");
  folder.setAttribute("label", "Folder");
  const uses: any = document.createElement("prism-chip-list");
  uses.setAttribute("label", "Uses");
  uses.setAttribute("placeholder", "Add a component…");
  uses.setAttribute("hint", USES_HINT);
  form.append(name, folder, uses);

  // Remove component stands at the start of the footer, where its note would be, apart from Cancel and Done.
  const start = document.createElement("span");
  start.slot = "footer-note";
  start.className = "component-editor-start";
  if (current) {
    const remove: any = document.createElement("prism-button");
    remove.setAttribute("variant", "danger");
    remove.textContent = "Remove component";
    remove.addEventListener("click", () => finish(components.filter((_, position) => position !== index)));
    start.append(remove);
  }
  const cancel: any = document.createElement("prism-button");
  cancel.slot = "footer";
  cancel.textContent = "Cancel";
  const confirm: any = document.createElement("prism-button");
  confirm.slot = "footer";
  confirm.setAttribute("variant", "primary");
  confirm.textContent = "Done";
  dialog.append(form, start, cancel, confirm);

  const fields: Record<Field, any> = { name, folder, uses };
  let refused: Field | null = null;
  let checks = 0;
  let busy = false;
  let finished = false;

  // The repository's components with the dialog's values in place of the edited one, or after the others for a new one.
  function edited() {
    const value: ComponentValue = { name: String(name.value ?? "").trim(), folder: String(folder.value ?? "").trim(), dependsOn: uses.values };
    if (current?.testCommand) value.testCommand = current.testCommand;
    return index === null ? [...components, value] : components.map((component, position) => (position === index ? value : component));
  }

  function mark(refusal: ComponentRefusal) {
    refused = refusal ? refusedField(refusal) : null;
    for (const [key, control] of Object.entries(fields)) {
      const error = refusal && key === refused ? refusal.message : null;
      control.toggleAttribute("invalid", Boolean(error));
      if (error) control.setAttribute("error", error);
      else control.removeAttribute("error");
    }
    sync();
  }

  function sync() {
    confirm.toggleAttribute("disabled", busy || refused !== null);
  }

  // Only the latest check marks the fields, since an earlier one read values that have changed since.
  async function checked() {
    const sequence = (checks += 1);
    const refusal = await check(edited());
    return sequence === checks && !finished ? { refusal } : null;
  }

  function finish(result: ComponentValue[]) {
    if (finished) return;
    finished = true;
    dialog.close();
    done(result);
  }

  confirm.addEventListener("click", async () => {
    if (busy || refused) return;
    busy = true;
    sync();
    const answer = await checked();
    busy = false;
    if (!answer) return sync();
    if (answer.refusal) {
      mark(answer.refusal);
      const marked = fields[refused!];
      (marked.control ?? marked.querySelector("input, textarea"))?.focus();
      return;
    }
    finish(edited());
  });

  // While a field is marked, each change checks the values again, so Done turns back on once they pass.
  const recheck = async () => {
    if (!refused) return;
    const answer = await checked();
    if (answer) mark(answer.refusal);
  };
  form.addEventListener("input", () => void recheck());
  form.addEventListener("change", () => void recheck());

  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("prism-close", (event: any) => {
    if (event.target !== dialog) return;
    finished = true;
    queueMicrotask(() => dialog.remove());
    closed?.();
  });

  document.body.append(dialog);
  name.value = current?.name ?? "";
  folder.value = current?.folder ?? "";
  uses.values = current?.dependsOn ?? [];
  dialog.show();
  return dialog;
}
