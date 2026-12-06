// Prism's notes on a format migration's proposed file: each point about a missing value, an entry, or a conflicting definition shows at its block as a question note by Prism,
// with Prism's recommendation and an answer control that records the answer to that one point through the run's migration-run.answer action, and each point Prism settled without asking
// shows there as an addressed note whose text is Prism's reason. The banner's Accept Prism's recommendations records every open point's recommendation through migration-run.accept.
// Every text from the run, an agent, or the file is set as text, never as markup.
import type { SuppliedNote } from "./document-notes.js";

export const PRISM = Object.freeze({ type: "prism", name: "Prism" });
const APPLIES = "Prism applies this file once its last point is answered.";

// The answers a choice point takes, worded as the run's answer action words them.
const CHOICES: Record<string, { value: string; label: string; detail: string }[]> = {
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

// What each kind of point is about, under its question.
const CONTEXTS: Record<string, string> = {
  unknown: "The source never gave this value, so the format marks it unknown until you give it.",
  entry: "The source and this file both hold this entry. Say whether they mean the same, or which one stays.",
  conflict: "The source and this file define this entry differently. Say which definition stays.",
  leftover: "The format of the new files has no place for this statement. Say where it belongs.",
  "remove-source": "A format migration moves this file's text into other files. Say whether this file goes once they apply."
};

export function make(tag: string, attributes: Record<string, string | boolean | null | undefined> = {}, ...children: (Node | string)[]) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === "class") element.className = String(value);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children);
  return element;
}

export type Context = { api: any; state: any; refresh: () => void };

const isChoice = (point: any) => Object.hasOwn(CHOICES, point.kind);
const choiceLabel = (point: any, value: string | null) => CHOICES[point.kind]?.find((option) => option.value === value)?.label ?? value ?? "";
const answerWords = (point: any, answer: any) => isChoice(point) ? choiceLabel(point, answer.choice) : String(answer.value ?? "");
const recommendedValue = (point: any) => isChoice(point) ? point.recommended ?? CHOICES[point.kind][0].value : String(point.recommendation ?? "");

/** The run action that answers points or accepts a file's recommendations, applied as the page's person; resolves null once recorded, or the refusal's text. */
async function applyRunAction(api: any, run: string, id: string, input: any) {
  const target = `migration-run:${run}`;
  let action;
  try {
    action = ((await api.list(target)).actions ?? []).find((item: any) => item.id === id);
  } catch (error: any) {
    return error?.message ?? "The run's actions could not be read.";
  }
  if (!action) return "This tab can only read. Open the review page from your agent's session to answer.";
  if (!action.available) return action.reason ?? "The run takes no answer now.";
  const answer = await api.apply({ action: action.id, target, input, revision: action.revision ?? null, confirmed: true });
  if (answer.status === 200) return null;
  return answer.json?.reason ?? answer.json?.message ?? "The answer was not recorded.";
}

// A value point's text box or an entry or conflict point's choice, starting from the person's unsent draft, else the answer, else Prism's recommendation.
function control(point: any, value: string) {
  // A leftover's home may take several lines, while a run refuses a missing value with a line break.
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

const fieldValue = (field: any) => String(field?.value ?? field?.getAttribute?.("value") ?? "");

// The answer form of one point: its control, the hint, a refusal where one shows, and its send.
function answerForm(point: any, run: string, ctx: Context, label: string) {
  const drafts = (ctx.state.migrationDrafts ??= {});
  const errors = (ctx.state.migrationErrors ??= {});
  const value = Object.hasOwn(drafts, point.id) ? drafts[point.id] : point.answer ? (isChoice(point) ? point.answer.choice ?? "" : point.answer.value ?? "") : recommendedValue(point);
  const field: any = control(point, value);
  const error = make("p", { class: "note-composer-error", role: "alert", "data-point-error": "" }, errors[point.id] ?? "");
  error.hidden = !errors[point.id];
  const send: any = make("prism-button", { variant: "primary", size: "sm", "data-send-point": point.id }, label);
  const form = make("div", { class: "note-gate-form migration-answer" }, field, make("p", { class: "muted migration-answer-hint" }, APPLIES), error, make("div", { class: "migration-answer-actions" }, send));
  const sync = () => {
    drafts[point.id] = fieldValue(field);
    send.toggleAttribute("disabled", !fieldValue(field).trim());
  };
  field.addEventListener("input", sync);
  field.addEventListener("change", sync);
  // A choice reads its value only once it is in the page, so the send starts from the value it is given.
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

// A question note's body: what the point is about, Prism's recommendation, and the answer control while it takes one, or the answer with who gave it and when.
export function questionBody(point: any, run: string, ctx: Context) {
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
    // An answer can change until its file continues; the form opens on request so the answer reads first.
    const changing = (ctx.state.migrationChanging ??= {});
    const toggle: any = make("prism-button", { size: "sm", variant: "ghost", "aria-expanded": String(Boolean(changing[point.id])) }, "Change answer");
    const holder = make("div", { class: "migration-change" });
    const draw = () => holder.replaceChildren(...(changing[point.id] ? [answerForm(point, run, ctx, "Send answer")] : []));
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

/** The notes that a proposed file's page supplies beside its stored notes: Prism's question notes and settled notes at their blocks, or none for any other file. */
export function migrationNotes(data: any, ctx: Context): SuppliedNote[] {
  const proposed = data.artifact?.proposed;
  if (!proposed) return [];
  return (proposed.points ?? []).map((point: any) => point.settled
    ? { id: `prism-${point.id}`, block: point.block ?? null, type: "comment", state: "addressed", author: PRISM, at: proposed.proposedAt, text: String(point.settled.reason ?? "") }
    : { id: `prism-${point.id}`, block: point.block ?? null, type: "question", state: point.open ? "open" : "addressed", author: PRISM, at: proposed.proposedAt, text: String(point.question ?? ""), body: () => questionBody(point, proposed.run, ctx) });
}

/** Binds the proposed file's banner: its Accept Prism's recommendations records each open point's recommendation for this file in one step, then reads the page again. */
export function mountProposedBanner(root: any, data: any, ctx: Context) {
  const proposed = data.artifact?.proposed;
  const accept: any = root.querySelector("[data-proposed] [data-accept-recommendations]");
  if (!proposed || !accept) return;
  const error = root.querySelector("[data-proposed] [data-accept-error]");
  accept.addEventListener("click", async () => {
    if (accept.hasAttribute("disabled")) return;
    accept.setAttribute("disabled", "");
    const refusal = await applyRunAction(ctx.api, proposed.run, "migration-run.accept", { migration: proposed.migration });
    accept.removeAttribute("disabled");
    if (refusal) {
      if (error) { error.textContent = refusal; error.hidden = false; }
      return;
    }
    for (const point of proposed.points ?? []) delete ctx.state.migrationDrafts?.[point.id];
    ctx.api.toast?.("Prism's recommendations recorded for this file.");
    ctx.refresh();
  });
}
