// Generated from src/server/review/public/views/component-editor.ts by scripts/native-build/compile.mjs.
const NAME_HINT = (repository, name) => `Short and unique in this repository. Agents name it in plans, as ${repository}/${name}.`;
const DEPENDENCIES_HINT = "Prism works these out from manifests, code references, and recorded runtime calls each time it picks the tests to run.";
const NO_DEPENDENCIES = "Prism found no dependencies.";
const NEW_DEPENDENCIES = "Prism works out its dependencies once it is saved.";
const KINDS = { manifest: "Manifest", code: "Code", runtime: "Runtime" };
function note(text, className = "component-editor-note") {
  const line = document.createElement("p");
  line.className = className;
  line.textContent = text;
  return line;
}
function dependenciesOf(name, read) {
  const section = document.createElement("div");
  section.className = "component-editor-dependencies";
  const list = document.createElement("prism-facts");
  list.setAttribute("layout", "list");
  list.setAttribute("label", "Depends on");
  if (name === null || !read) {
    section.append(list, note(NEW_DEPENDENCIES));
    return section;
  }
  const status = note("Prism is reading its dependencies.");
  section.append(note(DEPENDENCIES_HINT, "component-editor-hint"), status);
  void read().then((answer) => {
    if (!answer.ok) {
      status.textContent = `Prism could not read its dependencies: ${answer.message}`;
      return;
    }
    const named = (identity) => identity.slice(identity.indexOf("/") + 1) === name;
    const entry = answer.components.find((item) => named(item.component));
    if (!entry) {
      status.textContent = NEW_DEPENDENCIES;
      return;
    }
    for (const dependency of entry.dependencies) {
      const item = document.createElement("div");
      const term = document.createElement("dt");
      term.textContent = dependency.dependsOn;
      item.append(term);
      for (const evidence of dependency.evidence) {
        const line = document.createElement("dd");
        line.textContent = `${KINDS[evidence.kind] ?? evidence.kind}: ${evidence.file} \u2014 ${evidence.detail}`;
        item.append(line);
      }
      if (dependency.omitted > 0) {
        const more = document.createElement("dd");
        more.textContent = `And ${dependency.omitted} more.`;
        item.append(more);
      }
      list.append(item);
    }
    const unread = answer.unreadCode.find((item) => named(item.component));
    const lines = [...entry.dependencies.length ? [] : [note(NO_DEPENDENCIES)], ...unread ? [note(`Code references not read: ${unread.reason}`)] : []];
    status.replaceWith(list, ...lines);
  }, () => {
    status.textContent = "Prism could not read its dependencies. Open the dialog again in a moment.";
  });
  return section;
}
function refusedField(refusal) {
  if (refusal.rule === "component_overlap" || refusal.rule.startsWith("path_")) return "folder";
  if (refusal.rule === "component_invalid" && /folder/i.test(refusal.message)) return "folder";
  return "name";
}
function editComponent({ repository, components, index, check, done, closed, dependencies }) {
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
  form.append(name, folder, dependenciesOf(current?.name ?? null, dependencies));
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
  const fields = { name, folder };
  let refused = null;
  let checks = 0;
  let busy = false;
  let finished = false;
  function edited() {
    const value = { name: String(name.value ?? "").trim(), folder: String(folder.value ?? "").trim() };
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
  dialog.show();
  return dialog;
}
export {
  editComponent
};
