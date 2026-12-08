// Generated from src/server/review/public/views/migration-notes.ts by scripts/native-build/compile.mjs.
const PRISM = Object.freeze({ type: "prism", name: "Prism" });
const APPLIES = "Prism applies this file once its last point is answered.";
const CHOICES = {
  entry: [
    { value: "same", label: "They mean the same", detail: "The target keeps its words, and the source's text counts as kept." },
    { value: "target", label: "They differ: keep the target's", detail: "The target's entry stays as it is." },
    { value: "source", label: "They differ: take the source's", detail: "The source's text replaces the target's entry." }
  ],
  conflict: [
    { value: "target", label: "Keep the target's definition", detail: "The target's entry stays as it is." },
    { value: "source", label: "Take the source's definition", detail: "The source's version replaces the target's entry." }
  ],
  "remove-source": [
    { value: "remove", label: "Remove the source", detail: "The source file is removed once its file applies, since its statements now live in the target." }
  ]
};
const CONTEXTS = {
  unknown: "The source never gave this value, so the format marks it unknown until you give it.",
  entry: "The source and this file both hold this entry. Say whether they mean the same, or which one stays.",
  conflict: "The source and this file define this entry differently. Say which definition stays.",
  leftover: "The format of the new files has no place for this statement. Say where it belongs.",
  "remove-source": "A format migration moves this file's text into other files. Say whether this file goes once they apply."
};
function make(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === void 0 || value === false) continue;
    if (name === "class") element.className = String(value);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children);
  return element;
}
const isChoice = (point) => Object.hasOwn(CHOICES, point.kind);
const choiceLabel = (point, value) => CHOICES[point.kind]?.find((option) => option.value === value)?.label ?? value ?? "";
const answerWords = (point, answer) => isChoice(point) ? choiceLabel(point, answer.choice) : String(answer.value ?? "");
const recommendedValue = (point) => isChoice(point) ? point.recommended ?? CHOICES[point.kind][0].value : String(point.recommendation ?? "");
async function applyRunAction(api, run, id, input) {
  const target = `migration-run:${run}`;
  let action;
  try {
    action = ((await api.list(target)).actions ?? []).find((item) => item.id === id);
  } catch (error) {
    return error?.message ?? "The run's actions could not be read.";
  }
  if (!action) return "This tab can only read. Open the review page from your agent's session to answer.";
  if (!action.available) return action.reason ?? "The run takes no answer now.";
  const answer = await api.apply({ action: action.id, target, input, revision: action.revision ?? null, confirmed: true });
  if (answer.status === 200) return null;
  return answer.json?.reason ?? answer.json?.message ?? "The answer was not recorded.";
}
function control(point, value) {
  if (point.kind === "leftover") return make("prism-field", { type: "textarea", label: "Home", value, required: true, "data-point-field": point.id });
  if (!isChoice(point)) return make("prism-field", { type: "text", label: "Value", value, required: true, "data-point-field": point.id });
  const choice = make("prism-choice", { label: "Your answer", value, "data-point-field": point.id });
  for (const option of CHOICES[point.kind]) {
    const item = make("prism-choice-option", { value: option.value }, option.label);
    if (option.value === point.recommended) item.append(" ", make("prism-badge", { tone: "accent" }, "Recommended"));
    item.append(make("span", { slot: "detail" }, option.detail));
    choice.append(item);
  }
  return choice;
}
const fieldValue = (field) => String(field?.value ?? field?.getAttribute?.("value") ?? "");
function answerForm(point, run, ctx, label) {
  const drafts = ctx.state.migrationDrafts ??= {};
  const errors = ctx.state.migrationErrors ??= {};
  const value = Object.hasOwn(drafts, point.id) ? drafts[point.id] : point.answer ? isChoice(point) ? point.answer.choice ?? "" : point.answer.value ?? "" : recommendedValue(point);
  const field = control(point, value);
  const error = make("p", { class: "note-composer-error", role: "alert", "data-point-error": "" }, errors[point.id] ?? "");
  error.hidden = !errors[point.id];
  const send = make("prism-button", { variant: "primary", size: "sm", "data-send-point": point.id }, label);
  const form = make("div", { class: "note-gate-form migration-answer" }, field, make("p", { class: "muted migration-answer-hint" }, APPLIES), error, make("div", { class: "migration-answer-actions" }, send));
  const sync = () => {
    drafts[point.id] = fieldValue(field);
    send.toggleAttribute("disabled", !fieldValue(field).trim());
  };
  field.addEventListener("input", sync);
  field.addEventListener("change", sync);
  if (!String(value ?? "").trim()) send.setAttribute("disabled", "");
  send.addEventListener("click", async () => {
    if (send.hasAttribute("disabled")) return;
    const given = fieldValue(field).trim();
    if (!given) return;
    send.setAttribute("disabled", "");
    error.hidden = true;
    const refusal = await applyRunAction(ctx.api, run, "migration-run.answer", { [point.id]: given });
    send.removeAttribute("disabled");
    if (refusal) {
      errors[point.id] = refusal;
      error.textContent = refusal;
      error.hidden = false;
      return;
    }
    delete drafts[point.id];
    delete errors[point.id];
    ctx.api.toast?.("Answer recorded.");
    ctx.refresh();
  });
  return form;
}
function questionBody(point, run, ctx) {
  const box = make("div", { class: "note-gate", "data-migration-point": point.id });
  box.append(make("p", { class: "note-gate-context" }, CONTEXTS[point.kind] ?? ""));
  const recommended = isChoice(point) ? `${choiceLabel(point, point.recommended)}: ${point.recommendation ?? ""}` : String(point.recommendation ?? "");
  box.append(make("p", { class: "note-gate-recommended" }, make("prism-icon", { name: "info", size: "xs", "aria-hidden": "true" }), make("span", {}, make("strong", {}, "Recommended: "), recommended)));
  if (point.answer) {
    const line = make("p", { class: "note-gate-answer" }, make("strong", {}, "Answered: "), answerWords(point, point.answer), ` by ${point.answer.by?.name ?? "a person"}`);
    if (point.answer.at) line.append(" ", make("prism-time", { datetime: point.answer.at }));
    box.append(line);
  }
  if (point.open) box.append(answerForm(point, run, ctx, "Send answer"));
  else if (point.answer && !point.closed) {
    const changing = ctx.state.migrationChanging ??= {};
    const toggle = make("prism-button", { size: "sm", variant: "ghost", "aria-expanded": String(Boolean(changing[point.id])) }, "Change answer");
    const holder = make("div", { class: "migration-change" });
    const draw = () => holder.replaceChildren(...changing[point.id] ? [answerForm(point, run, ctx, "Send answer")] : []);
    toggle.addEventListener("click", () => {
      changing[point.id] = !changing[point.id];
      toggle.setAttribute("aria-expanded", String(Boolean(changing[point.id])));
      draw();
    });
    draw();
    box.append(make("div", { class: "migration-answer-actions" }, toggle), holder);
  }
  return [box];
}
function migrationNotes(data, ctx) {
  const proposed = data.artifact?.proposed;
  if (!proposed) return [];
  return (proposed.points ?? []).map((point) => point.settled ? { id: `prism-${point.id}`, block: point.block ?? null, type: "comment", state: "addressed", author: PRISM, at: proposed.proposedAt, text: String(point.settled.reason ?? "") } : { id: `prism-${point.id}`, block: point.block ?? null, type: "question", state: point.open ? "open" : "addressed", author: PRISM, at: proposed.proposedAt, text: String(point.question ?? ""), body: () => questionBody(point, proposed.run, ctx) });
}
function mountProposedBanner(root, data, ctx) {
  const proposed = data.artifact?.proposed;
  const accept = root.querySelector("[data-proposed] [data-accept-recommendations]");
  if (!proposed || !accept) return;
  const error = root.querySelector("[data-proposed] [data-accept-error]");
  accept.addEventListener("click", async () => {
    if (accept.hasAttribute("disabled")) return;
    accept.setAttribute("disabled", "");
    const refusal = await applyRunAction(ctx.api, proposed.run, "migration-run.accept", { migration: proposed.migration });
    accept.removeAttribute("disabled");
    if (refusal) {
      if (error) {
        error.textContent = refusal;
        error.hidden = false;
      }
      return;
    }
    for (const point of proposed.points ?? []) delete ctx.state.migrationDrafts?.[point.id];
    ctx.api.toast?.("Prism's recommendations recorded for this file.");
    ctx.refresh();
  });
}
export {
  PRISM,
  make,
  migrationNotes,
  mountProposedBanner,
  questionBody
};
