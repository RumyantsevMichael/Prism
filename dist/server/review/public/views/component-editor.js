// Generated from src/server/review/public/views/component-editor.ts by scripts/native-build/compile.mjs.
const NAME_HINT = (repository, name) => `Short and unique in this repository. Agents name it in plans, as ${repository}/${name}.`;
const USES_HINT = "Components whose code this one calls, in this repository or another of the workspace, such as web/ui. Agents check them when this one changes.";
function refusedField(refusal) {
  if (refusal.rule === "component_overlap" || refusal.rule.startsWith("path_")) return "folder";
  if (refusal.rule === "component_dependency_unknown" || refusal.rule === "component_cycle") return "uses";
  if (refusal.rule === "component_invalid" && /folder/i.test(refusal.message)) return "folder";
  if (refusal.rule === "component_invalid" && /depend/i.test(refusal.message)) return "uses";
  return "name";
}
function editComponent({ repository, components, index, check, done, closed }) {
  const current = index === null ? null : components[index] ?? null;
  const dialog = document.createElement("prism-dialog");
  dialog.className = "component-editor";
  dialog.setAttribute("heading", "Edit component");
  dialog.setAttribute("subheading", repository);
  const form = document.createElement("div");
  form.className = "component-editor-form";
  const name = document.createElement("prism-field");
  name.setAttribute("label", "Name");
  name.setAttribute("hint", NAME_HINT(repository, current?.name || "<name>"));
  const folder = document.createElement("prism-field");
  folder.setAttribute("label", "Folder");
  const uses = document.createElement("prism-chip-list");
  uses.setAttribute("label", "Uses");
  uses.setAttribute("placeholder", "Add a component\u2026");
  uses.setAttribute("hint", USES_HINT);
  form.append(name, folder, uses);
  const start = document.createElement("span");
  start.slot = "footer-note";
  start.className = "component-editor-start";
  if (current) {
    const remove = document.createElement("prism-button");
    remove.setAttribute("variant", "danger");
    remove.textContent = "Remove component";
    remove.addEventListener("click", () => finish(components.filter((_, position) => position !== index)));
    start.append(remove);
  }
  const cancel = document.createElement("prism-button");
  cancel.slot = "footer";
  cancel.textContent = "Cancel";
  const confirm = document.createElement("prism-button");
  confirm.slot = "footer";
  confirm.setAttribute("variant", "primary");
  confirm.textContent = "Done";
  dialog.append(form, start, cancel, confirm);
  const fields = { name, folder, uses };
  let refused = null;
  let checks = 0;
  let busy = false;
  let finished = false;
  function edited() {
    const value = { name: String(name.value ?? "").trim(), folder: String(folder.value ?? "").trim(), dependsOn: uses.values };
    if (current?.testCommand) value.testCommand = current.testCommand;
    return index === null ? [...components, value] : components.map((component, position) => position === index ? value : component);
  }
  function mark(refusal) {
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
  async function checked() {
    const sequence = checks += 1;
    const refusal = await check(edited());
    return sequence === checks && !finished ? { refusal } : null;
  }
  function finish(result) {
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
      const marked = fields[refused];
      (marked.control ?? marked.querySelector("input, textarea"))?.focus();
      return;
    }
    finish(edited());
  });
  const recheck = async () => {
    if (!refused) return;
    const answer = await checked();
    if (answer) mark(answer.refusal);
  };
  form.addEventListener("input", () => void recheck());
  form.addEventListener("change", () => void recheck());
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("prism-close", (event) => {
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
export {
  editComponent
};
