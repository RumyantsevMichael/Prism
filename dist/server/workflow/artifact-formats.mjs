// Generated from src/server/workflow/artifact-formats.mts by scripts/native-build/compile.mjs.
const MAX_TEXT_BYTES = 1024 * 1024;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UNKNOWN = "unknown";
const LINK = /\[[^\]]*\]\(([^)\s]+)\)/;
const LINK_LIST = /^\[[^\]]*\]\([^)\s]+\)(\s*,\s*\[[^\]]*\]\([^)\s]+\))*$/;
const TERM_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const finding = (rule, line, message) => ({ rule, line, message });
function validDate(value) {
  if (!DATE.test(value)) return false;
  const date = /* @__PURE__ */ new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function decode(type, input) {
  if (typeof input === "string") {
    return Buffer.byteLength(input, "utf8") > MAX_TEXT_BYTES ? { failure: finding(`${type}.text`, null, "The file is larger than 1 MiB.") } : { text: input };
  }
  if (input instanceof Uint8Array) {
    if (input.length > MAX_TEXT_BYTES) return { failure: finding(`${type}.text`, null, "The file is larger than 1 MiB.") };
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(input) };
    } catch {
      return { failure: finding(`${type}.text`, null, "The file is not UTF-8 text.") };
    }
  }
  return { failure: finding(`${type}.text`, null, "The artifact has no text.") };
}
function linesOf(text) {
  const result = [];
  let fence = null;
  text.split(/\r?\n/).forEach((value, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(value);
    const inside = fence !== null;
    if (marker && (fence === null || marker[1][0] === fence[0] && marker[1].length >= fence.length)) fence = fence === null ? marker[1] : null;
    result.push({ value, line: index + 1, fenced: inside || Boolean(marker) });
  });
  return result;
}
const blank = (item) => item.value.trim() === "";
function paragraphs(items) {
  const result = [];
  let current = null;
  for (const item of items) {
    if (blank(item) && !item.fenced) {
      current = null;
      continue;
    }
    if (!current) result.push(current = []);
    current.push(item);
  }
  return result;
}
function markdownSections(items) {
  const sections = [];
  const head = [];
  let current = null;
  for (const [index, item] of items.entries()) {
    const heading = !item.fenced && /^##\s+(.*?)\s*$/.exec(item.value);
    if (heading) {
      current = { title: heading[1], line: item.line, index, body: [] };
      sections.push(current);
      continue;
    }
    (current ? current.body : head).push(item);
  }
  return { head, sections };
}
const bodyText = (body) => body.filter((item) => !blank(item)).map((item) => item.value.trim()).join("\n");
function header(type, head, labels, findings) {
  const fields = head.filter((item) => !blank(item) && item.line > 1 && !/^<a id=/.test(item.value));
  const found = fields.map((item) => ({ item, match: /^([A-Za-z][A-Za-z ]*):\s*(.*?)\s*$/.exec(item.value) }));
  const order = found.map((entry) => entry.match?.[1] ?? null);
  const values = {};
  for (const entry of found) if (entry.match && !(entry.match[1] in values)) values[entry.match[1]] = { value: entry.match[2], line: entry.item.line };
  if (order.length < labels.length || labels.some((label, index) => order[index] !== label) || order.slice(labels.length).some((label) => label === null || labels.includes(label))) {
    const missing = labels.filter((label) => !order.includes(label));
    const detail = missing.length ? `${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} missing` : `found ${order.map((label) => label ?? "text").join(", ")}`;
    findings.push(finding(`${type}.header`, fields[0]?.line ?? 1, `The header must be ${labels.map((label) => `${label}:`).join(", then ")} before any section; ${detail}.`));
  }
  return values;
}
function title(type, items, findings, noun) {
  const first = items[0]?.value ?? "";
  if (!/^# \S/.test(first)) findings.push(finding(`${type}.title`, 1, `The first line must be "# <${noun}>".`));
}
const isLinkTo = (target, { anchor }) => {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) return false;
  const match = /^([^#]*)(?:#([A-Za-z0-9_-]+))?$/.exec(target);
  if (!match) return false;
  if (match[1] === "") return anchor !== "required-path" && anchor !== "optional-path" && match[2] !== void 0;
  if (!match[1].endsWith(".md")) return false;
  if (anchor === "required" || anchor === "required-path") return match[2] !== void 0;
  if (anchor === "none") return match[2] === void 0;
  return true;
};
const linkTargets = (value) => [...value.matchAll(new RegExp(LINK.source, "g"))].map((match) => match[1]);
const REQUIREMENT_SECTIONS = ["Problem", "Goals", "Non-goals", "Design questions"];
const REQUIREMENT_FIELDS = ["Pattern", "Disposition", "Requirement", "Rationale", "Related"];
const PATTERNS = ["Ubiquitous", "State-driven", "Event-driven", "Optional feature", "Unwanted behavior", "Complex"];
const requirementStatus = (value) => ["Draft", "Approved", "Withdrawn"].includes(value) || /^Superseded by .*\[[^\]]*\]\([^)\s]+\)/.test(value);
const disposition = (value) => value === "Active" || /^Withdrawn(?: \d{4}-\d{2}-\d{2})?(?::\s*\S.*)?$/.test(value) || /^Superseded by .*\[[^\]]*\]\([^)\s]+\)/.test(value);
function requirementOutline(text) {
  const items = linesOf(text);
  const { head, sections } = markdownSections(items);
  const status = head.map((item) => /^Status:\s*(.*?)\s*$/.exec(item.value)?.[1]).find((value) => value !== void 0) ?? null;
  const numbered = sections.map((section) => {
    const match = /^(\d+)\.\s+\S/.exec(section.title);
    if (!match) return null;
    const field = (label) => section.body.map((item) => new RegExp(`^${label}:\\s*(.*?)\\s*$`).exec(item.value)?.[1]).find((value) => value !== void 0) ?? null;
    return { number: Number(match[1]), title: section.title.slice(match[0].length - 1).trim(), disposition: field("Disposition"), pattern: field("Pattern"), requirement: field("Requirement") };
  }).filter(Boolean);
  const title2 = items.map((item) => !item.fenced && /^#\s+(.*?)\s*$/.exec(item.value)?.[1]).find(Boolean) ?? null;
  return { status, title: title2, sections: numbered };
}
const inspectRequirements = (oneShall) => (text) => inspectRequirementFile(text, oneShall);
function inspectRequirementFile(text, oneShall) {
  const type = "requirements";
  const findings = [], unknowns = [];
  const items = linesOf(text);
  title(type, items, findings, "capability");
  const { head, sections } = markdownSections(items);
  const values = header(type, head, ["Status", "Created", "Approved"], findings);
  const status = values.Status;
  if (status && !requirementStatus(status.value)) findings.push(finding(`${type}.status`, status.line, `Status must be Draft, Approved, Withdrawn, or Superseded by <link>, not "${status.value}".`));
  for (const label of ["Created", "Approved"]) {
    const entry = values[label];
    if (!entry) continue;
    if (entry.value === UNKNOWN) {
      unknowns.push({ line: entry.line, field: label });
      continue;
    }
    if (label === "Created" && !validDate(entry.value)) findings.push(finding(`${type}.dates`, entry.line, `Created must be a YYYY-MM-DD date, not "${entry.value}".`));
    if (label === "Approved") {
      if (status?.value === "Approved" && !validDate(entry.value)) findings.push(finding(`${type}.dates`, entry.line, `Approved must be a YYYY-MM-DD date when the status is Approved, not "${entry.value}".`));
      else if (status?.value === "Draft" && entry.value !== "n/a") findings.push(finding(`${type}.dates`, entry.line, `Approved must be n/a while the status is Draft, not "${entry.value}".`));
      else if (status?.value !== "Approved" && status?.value !== "Draft" && entry.value !== "n/a" && !validDate(entry.value)) findings.push(finding(`${type}.dates`, entry.line, `Approved must be a YYYY-MM-DD date or n/a, not "${entry.value}".`));
    }
  }
  const firstNumbered = sections.findIndex((section) => /^\d+\./.test(section.title));
  const named = (firstNumbered === -1 ? sections : sections.slice(0, firstNumbered)).filter((section) => !/^\d+\./.test(section.title));
  const order = named.map((section) => section.title);
  const expected = REQUIREMENT_SECTIONS;
  const counted = expected.filter((name) => order.filter((value) => value === name).length === 1);
  const inOrder = order.filter((name) => expected.includes(name)).join("\n") === expected.join("\n");
  if (counted.length !== expected.length || !inOrder) {
    const missing = expected.filter((name) => !order.includes(name));
    findings.push(finding(`${type}.sections`, named[0]?.line ?? null, `The sections ${expected.map((name) => `## ${name}`).join(", ")} must appear once each in that order before the first numbered section${missing.length ? `; missing ${missing.map((name) => `## ${name}`).join(", ")}` : ""}.`));
  }
  for (const section of named) {
    if (!expected.includes(section.title)) continue;
    const body = bodyText(section.body.filter((item) => item.fenced || !/^<a id="[^"]*"><\/a>\s*$/.test(item.value)));
    if (body === UNKNOWN) unknowns.push({ line: section.body.find((item) => !blank(item)).line, field: section.title });
    else if (body === "") findings.push(finding(`${type}.sections`, section.line, `The section ## ${section.title} is empty.`));
  }
  const seen = /* @__PURE__ */ new Set();
  for (const [position, section] of sections.entries()) {
    if (firstNumbered === -1 || position < firstNumbered) continue;
    const match = /^(\d+)\.\s+\S/.exec(section.title);
    const before = items[section.index - 1];
    const anchor = before && /^<a id="([^"]*)"><\/a>\s*$/.exec(before.value);
    if (!match || Number(match[1]) < 1) {
      findings.push(finding(`${type}.numbering`, section.line, `Each section after the first numbered one must be "## <n>. <title>", not "## ${section.title}".`));
      continue;
    }
    const number = match[1];
    if (!anchor || anchor[1] !== number) findings.push(finding(`${type}.numbering`, section.line, `Section ${number} must directly follow <a id="${number}"></a>.`));
    if (seen.has(number)) findings.push(finding(`${type}.numbering`, section.line, `Section number ${number} repeats.`));
    seen.add(number);
    inspectRequirementSection(section, number, findings, unknowns, oneShall);
  }
  for (const item of items) {
    if (item.fenced) continue;
    const anchor = /^<a id="([^"]*)"><\/a>\s*$/.exec(item.value);
    if (!anchor) continue;
    const next = items[item.line];
    if (!next || !/^## \d+\./.test(next.value)) findings.push(finding(`${type}.numbering`, item.line, `The anchor ${anchor[1]} must directly precede its numbered section.`));
  }
  return { findings, unknowns };
}
const relatedLinks = (value) => {
  const links = value.replace(/\.$/, "");
  return LINK_LIST.test(links) && linkTargets(links).every((target) => isLinkTo(target, { anchor: "optional" }));
};
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|approx|incl|resp)\.$/i;
function requirementsIn(value) {
  const text = String(value);
  const masked = text.replace(/`[^`]*`/g, (span) => "x".repeat(span.length));
  const found = [];
  let from = 0;
  const push = (to) => {
    const piece = text.slice(from, to).trim();
    if (piece) found.push({ text: piece });
  };
  for (const match of masked.matchAll(/[.!?]["'\u2019\u201d)\]]*(\s+)/g)) {
    const next = match.index + match[0].length;
    if (ABBREVIATION.test(masked.slice(from, match.index + 1)) && /^[a-z0-9]/.test(masked.slice(next))) continue;
    push(next - match[1].length);
    from = next;
  }
  push(text.length);
  return found.filter((sentence) => /\bshall\b/i.test(sentence.text));
}
const CODE_SPAN = /`[^`]+`/;
const WORD_EDGES = /^[("'‘“[{<]+|[.,;:!?)"'’”\]}>]+$/g;
function isFilePath(word) {
  if (word.includes("://")) return false;
  if (/^(\/|\.\/|\.\.\/|~\/)/.test(word) && word.length > 1) return true;
  if (/[^\\]\\[^\\]/.test(word)) return true;
  if (/[^/]\/[^/]+\/[^/]/.test(word)) return true;
  return (word.match(/\//g) ?? []).length === 1 && /[^/]\/[^/]/.test(word) && /\.[A-Za-z0-9]{1,10}$/.test(word);
}
function describesImplementation(statement) {
  if (CODE_SPAN.test(statement)) return true;
  return statement.replace(/`[^`]*`/g, " ").split(/\s+/).map((word) => word.replace(WORD_EDGES, "")).some((word) => word !== "" && isFilePath(word));
}
function implementationText(input) {
  const { text } = decode("requirements", input);
  if (typeof text !== "string") return [];
  const warnings = [];
  for (const section of markdownSections(linesOf(text)).sections) {
    const match = /^(\d+)\.\s+\S/.exec(section.title);
    if (!match) continue;
    const field = section.body.find((item) => !item.fenced && /^Requirement:/.test(item.value));
    const statement = field ? /^Requirement:\s*(.*?)\s*$/.exec(field.value)[1] : "";
    if (!field || !statement || !describesImplementation(statement)) continue;
    warnings.push({ rule: "requirements.implementation-text", section: Number(match[1]), line: field.line, text: statement, message: `Section ${match[1]}'s requirement holds a code span or a file path, so it may describe implementation rather than the behavior a person observes; state what the system does, and leave how to the design.` });
  }
  return warnings;
}
function inspectRequirementSection(section, number, findings, unknowns, oneShall) {
  const type = "requirements";
  const labels = [...REQUIREMENT_FIELDS, "Supersedes"];
  const fields = [];
  for (const item of section.body) {
    if (item.fenced) continue;
    const match = /^([A-Z][A-Za-z ]*):\s*(.*?)\s*$/.exec(item.value);
    if (match && labels.includes(match[1])) fields.push({ label: match[1], value: match[2], line: item.line });
  }
  const order = fields.map((field) => field.label);
  const supersedes = order.flatMap((label, index) => label === "Supersedes" ? [index] : []);
  const valid = order.filter((label) => label !== "Supersedes").join(",") === REQUIREMENT_FIELDS.join(",") && supersedes.length <= 1 && supersedes.every((index) => index > order.indexOf("Disposition"));
  if (!valid) {
    const missing = REQUIREMENT_FIELDS.filter((label) => !order.includes(label));
    findings.push(finding(`${type}.fields`, section.line, `Section ${number} must hold ${REQUIREMENT_FIELDS.map((label) => `${label}:`).join(", ")} once each in that order, with at most one optional Supersedes: anywhere after Disposition:${missing.length ? `; ${missing.map((label) => `${label}:`).join(", ")} ${missing.length === 1 ? "is" : "are"} missing` : ""}.`));
  }
  for (const field of fields) {
    if (field.label === "Supersedes") continue;
    if (field.value === UNKNOWN) {
      unknowns.push({ line: field.line, field: field.label });
      continue;
    }
    if (field.value === "") findings.push(finding(`${type}.fields`, field.line, `Section ${number} has an empty ${field.label}:.`));
    else if (oneShall && field.label === "Requirement" && requirementsIn(field.value).length > 1) {
      findings.push(finding(`${type}.shall`, field.line, `Section ${number} states ${requirementsIn(field.value).length} requirements in one Requirement line; give each its own numbered section.`));
    } else if (field.label === "Pattern" && !PATTERNS.includes(field.value)) findings.push(finding(`${type}.pattern`, field.line, `Pattern must be one of ${PATTERNS.join(", ")}, not "${field.value}".`));
    else if (field.label === "Disposition" && !disposition(field.value)) findings.push(finding(`${type}.disposition`, field.line, `Disposition must be Active, Withdrawn with an optional date and reason, or Superseded by <link>, not "${field.value}".`));
    else if (field.label === "Related" && field.value !== "n/a" && !relatedLinks(field.value)) {
      findings.push(finding(`${type}.links`, field.line, `Related must be n/a or comma-separated Markdown links to relative .md paths or #anchors, optionally followed by one period, not "${field.value}".`));
    }
  }
}
const ADR_SECTIONS = ["Requirements", "Problem", "Decision", "Rationale", "Alternatives", "Consequences", "Mechanism", "Decision Log"];
const DRAFT_ADR_SECTIONS = Object.freeze(["Requirements", "Problem", "Decision drivers", "Options", "Decision Log"]);
const DECIDED_SECTIONS = ["Decision", "Rationale", "Alternatives", "Consequences", "Mechanism"];
const adrStatus = (drafts) => (value) => ["Proposed", "Accepted", "Declined", ...drafts ? ["Draft"] : []].includes(value) || /^Superseded by .*\[[^\]]*\]\([^)\s]+\)/.test(value);
function adrStatusOf(text) {
  const { head } = markdownSections(linesOf(text));
  return head.map((item) => /^Status:\s*(.*?)\s*$/.exec(item.value)?.[1]).find((value) => value !== void 0) ?? null;
}
const sectionsOf = (text) => markdownSections(linesOf(text));
const OPTION_HEADING = /^###\s+(.*?)\s*$/;
const COSTS = /^Costs:\s*(.*?)\s*$/;
const RULES_OUT = /^Rules out:\s*(.*?)\s*$/;
const PREFERRED = /^Preferred by:\s*(.*?)\s*$/;
const PREFERENCE = /^\S.*?, because \S/;
function draftOptions(body) {
  const options = [];
  let current = null;
  for (const item of body) {
    const heading = !item.fenced && OPTION_HEADING.exec(item.value);
    if (heading) {
      options.push(current = { title: heading[1], line: item.line, body: [], costs: [], rulesOut: [], preferred: [] });
      continue;
    }
    if (!current) continue;
    current.body.push(item);
    if (item.fenced) continue;
    const value = item.value.trim();
    for (const [pattern, field] of [[COSTS, "costs"], [RULES_OUT, "rulesOut"], [PREFERRED, "preferred"]]) {
      const match = pattern.exec(value);
      if (match) current[field].push(match[1]);
    }
  }
  return options;
}
const draftOptionsOf = (text) => draftOptions(sectionsOf(text).sections.find((section) => section.title === "Options")?.body ?? []);
function draftShaped(status, sections) {
  if (status === "Draft") return true;
  const titles = sections.map((section) => section.title);
  return status === "Declined" && titles.includes("Options") && !titles.includes("Decision");
}
const inspectAdr = (version) => (text) => {
  const type = "adr";
  const findings = [], unknowns = [];
  const items = linesOf(text);
  title(type, items, findings, "decision");
  const { head, sections } = markdownSections(items);
  const values = header(type, head, ["Status", "Created"], findings);
  const drafts = version >= 2;
  if (values.Status && !adrStatus(drafts)(values.Status.value)) findings.push(finding(`${type}.status`, values.Status.line, `Status must be ${drafts ? "Draft, " : ""}Proposed, Accepted, Declined, or Superseded by <link>, not "${values.Status.value}".`));
  if (values.Created) {
    if (values.Created.value === UNKNOWN) unknowns.push({ line: values.Created.line, field: "Created" });
    else if (!validDate(values.Created.value)) findings.push(finding(`${type}.dates`, values.Created.line, `Created must be a YYYY-MM-DD date, not "${values.Created.value}".`));
  }
  const draft = drafts && draftShaped(values.Status?.value, sections);
  const required = draft ? DRAFT_ADR_SECTIONS : ADR_SECTIONS;
  const order = sections.map((section) => section.title).filter((name) => required.includes(name));
  const once = required.every((name) => order.filter((value) => value === name).length === 1);
  if (!once || order.join("\n") !== required.join("\n")) {
    const missing = required.filter((name) => !order.includes(name));
    findings.push(finding(`${type}.sections`, sections[0]?.line ?? null, `The sections ${required.map((name) => `## ${name}`).join(", ")} must appear once each in that order${draft ? " in a Draft ADR" : ""}${missing.length ? `; missing ${missing.map((name) => `## ${name}`).join(", ")}` : ""}.`));
  }
  if (draft) {
    const decided = sections.filter((section) => DECIDED_SECTIONS.includes(section.title));
    if (decided.length) findings.push(finding(`${type}.sections`, decided[0].line, `A Draft ADR states no decision, so it has none of ${DECIDED_SECTIONS.map((name) => `## ${name}`).join(", ")}; found ${[...new Set(decided.map((section) => `## ${section.title}`))].join(", ")}.`));
  }
  for (const section of sections) {
    if (!required.includes(section.title)) continue;
    const body = bodyText(section.body);
    if (body === UNKNOWN) {
      unknowns.push({ line: section.body.find((item) => !blank(item)).line, field: section.title });
      continue;
    }
    if (body === "") {
      if (section.title !== "Decision Log") findings.push(finding(`${type}.sections`, section.line, `The section ## ${section.title} is empty.`));
      continue;
    }
    if (section.title === "Options") {
      inspectOptions(section, findings);
      continue;
    }
    if (section.title !== "Requirements" || body === "n/a") continue;
    for (const item of section.body) {
      if (blank(item) || item.fenced) continue;
      const wrong = linkTargets(item.value).filter((target) => !isLinkTo(target, { anchor: "optional-path" }));
      if (wrong.length) {
        findings.push(finding(`${type}.requirements`, item.line, `Every Markdown link in the Requirements section must target a relative <path>.md with an optional #<anchor>, or the section must be n/a; found ${wrong.map((target) => `"${target}"`).join(", ")}.`));
      }
    }
  }
  return { findings, unknowns };
};
function inspectOptions(section, findings) {
  const type = "adr";
  const options = draftOptions(section.body);
  if (options.length < 2) findings.push(finding(`${type}.sections`, section.line, `The section ## Options of a Draft ADR holds at least two options, each a ### <option> heading; found ${options.length}.`));
  const titles = options.map((option) => option.title);
  for (const option of options) {
    const named = `The option "${option.title}"`;
    if (titles.filter((value) => value === option.title).length > 1) findings.push(finding(`${type}.sections`, option.line, `${named} is named by more than one ### heading.`));
    if (option.costs.length !== 1 || !option.costs[0]) findings.push(finding(`${type}.sections`, option.line, `${named} must hold one non-empty Costs: line.`));
    if (option.rulesOut.length !== 1 || !option.rulesOut[0]) findings.push(finding(`${type}.sections`, option.line, `${named} must hold one non-empty Rules out: line.`));
    if (option.preferred.length > 1) findings.push(finding(`${type}.sections`, option.line, `${named} holds more than one Preferred by: line.`));
    else if (option.preferred.length === 1 && !PREFERENCE.test(option.preferred[0])) findings.push(finding(`${type}.sections`, option.line, `${named} must write its preference as "Preferred by: <who>, because <why>", not "Preferred by: ${option.preferred[0]}".`));
  }
}
function inspectFeature(text) {
  const type = "feature";
  const findings = [], unknowns = [];
  const items = text.split(/\r?\n/).map((value, index) => ({ value, trimmed: value.trim(), line: index + 1 }));
  const first = items.find((item) => item.trimmed !== "" && !item.trimmed.startsWith("#"));
  if (!first || !/^Feature:\s*\S/.test(first.trimmed)) findings.push(finding(`${type}.header`, first?.line ?? null, 'The first line that is neither blank nor a comment must be "Feature: <capability>".'));
  const rules = [];
  let rule = null, example = null, docString = null;
  const close = () => {
    if (!example) return;
    const order = example.steps;
    const given = order.indexOf("Given"), when = order.indexOf("When"), then = order.indexOf("Then");
    const sorted = order.every((step, index) => index === 0 || ["Given", "When", "Then"].indexOf(step) >= ["Given", "When", "Then"].indexOf(order[index - 1]));
    const whens = order.filter((step) => step === "When").length;
    if (given !== 0 || when === -1 || then === -1 || whens !== 1 || !sorted || example.dangling) {
      findings.push(finding(`${type}.steps`, example.line, `The example "${example.name}" must have at least one Given, exactly one When, and at least one Then, in that order.`));
    }
    example = null;
  };
  for (const item of items) {
    const value = item.trimmed;
    if (docString) {
      if (value.startsWith(docString)) docString = null;
      continue;
    }
    if (value.startsWith('"""') || value.startsWith("```")) {
      docString = value.slice(0, 3);
      continue;
    }
    if (value === "" || value.startsWith("|") || value.startsWith("@")) continue;
    if (value.startsWith("#")) {
      if (rule && !rule.examples && /^#\s*Requirement:/.test(value)) {
        if (/^#\s*Requirement:\s*\[[^\]]+\]\(([^)\s]+)\)\s*$/.test(value) && isLinkTo(/\(([^)\s]+)\)/.exec(value)[1], { anchor: "required-path" })) rule.requirement = true;
        else findings.push(finding(`${type}.requirement`, item.line, 'A requirement comment must be "# Requirement: [<title>](<path>.md#<anchor>)".'));
      } else if (rule && !rule.examples && /^#\s*ADR:/.test(value) && !(/^#\s*ADR:\s*\[[^\]]+\]\(([^)\s]+)\)\s*$/.test(value) && isLinkTo(/\(([^)\s]+)\)/.exec(value)[1], { anchor: "none" }))) {
        findings.push(finding(`${type}.requirement`, item.line, 'An ADR comment must be "# ADR: [<title>](<path>.md)".'));
      }
      continue;
    }
    const keyword = /^(Feature|Rule|Background|Example|Scenario|Scenario Outline|Scenario Template|Examples|Scenarios):\s*(.*)$/.exec(value);
    if (keyword) {
      close();
      const [, word, name] = keyword;
      if (word === "Rule") rules.push(rule = { name, line: item.line, requirement: false, examples: 0 });
      else if (["Example", "Scenario", "Scenario Outline", "Scenario Template"].includes(word)) {
        if (!rule) findings.push(finding(`${type}.rules`, item.line, `The example "${name}" must sit under a Rule.`));
        else rule.examples += 1;
        example = { name, line: item.line, steps: [], dangling: false };
      }
      continue;
    }
    const step = /^(Given|When|Then|And|But|\*)\s+(.*)$/.exec(value);
    if (step && example) {
      const word = step[1];
      if (["And", "But", "*"].includes(word)) {
        if (!example.steps.length) example.dangling = true;
      } else example.steps.push(word);
      if (step[2].trim() === UNKNOWN) unknowns.push({ line: item.line, field: word });
    }
  }
  close();
  if (!rules.length) findings.push(finding(`${type}.rules`, null, "The feature must have at least one Rule."));
  for (const entry of rules) {
    if (!entry.requirement) findings.push(finding(`${type}.requirement`, entry.line, `The rule "${entry.name}" must have at least one "# Requirement: [<title>](<path>.md#<anchor>)" comment before its first example.`));
    if (!entry.examples) findings.push(finding(`${type}.examples`, entry.line, `The rule "${entry.name}" must have at least one example.`));
  }
  return { findings, unknowns };
}
const LEANING = /^(It|This|That|These|They|See)\b/;
function glossarySources(value, { proposal = false } = {}) {
  const sources = [];
  let rest = value.trim();
  while (rest) {
    const link = /^\[[^\]]*\]\(([^)\s]+)\)/.exec(rest);
    const migration = /^migration(?:\s+(migration-[0-9a-f]+))?(?![\w-])/.exec(rest);
    if (link) {
      const target = link[1];
      if (isLinkTo(target, { anchor: "required-path" }) && /#\d+$/.test(target)) sources.push({ kind: "requirement", target });
      else if (isLinkTo(target, { anchor: "none" }) && !target.startsWith("#")) sources.push({ kind: "adr", target });
      else return null;
      rest = rest.slice(link[0].length);
    } else if (migration && (migration[1] || proposal)) {
      sources.push({ kind: "migration", target: migration[0], id: migration[1] ?? null });
      rest = rest.slice(migration[0].length);
    } else return null;
    rest = rest.trimStart();
    if (!rest) break;
    if (!rest.startsWith(",")) return null;
    rest = rest.slice(1).trimStart();
    if (!rest) return null;
  }
  return sources.length ? sources : null;
}
const sourceLabel = (source) => source.target;
function inspectGlossary(text, context = {}) {
  const type = "glossary";
  const findings = [], unknowns = [];
  const items = linesOf(text);
  title(type, items, findings, "name");
  const firstTerm = items.findIndex((item, index) => index > 0 && !item.fenced && (/^<a id=/.test(item.value) || /^## /.test(item.value)));
  const purposeItems = items.slice(1, firstTerm === -1 ? items.length : firstTerm);
  const purpose = paragraphs(purposeItems);
  if (purpose.length !== 1) findings.push(finding(`${type}.purpose`, purpose[1]?.[0].line ?? 2, "One paragraph must follow the title before the first term."));
  else if (bodyText(purpose[0]) === UNKNOWN) unknowns.push({ line: purpose[0][0].line, field: "Purpose" });
  const { sections } = markdownSections(items);
  const terms = sections.map((section) => {
    const before = items[section.index - 1];
    const anchor = before && /^<a id="([^"]*)"><\/a>\s*$/.exec(before.value);
    return { section, id: anchor ? anchor[1] : null };
  });
  const ids = /* @__PURE__ */ new Map();
  for (const { id } of terms) if (id !== null) ids.set(id, (ids.get(id) ?? 0) + 1);
  for (const { section, id } of terms) {
    if (id === null) findings.push(finding(`${type}.identity`, section.line, `The term "${section.title}" must directly follow <a id="<id>"></a>.`));
    else if (!TERM_ID.test(id)) findings.push(finding(`${type}.identity`, section.line, `The term id "${id}" must be lowercase letters and digits joined by single hyphens.`));
    else if (ids.get(id) > 1) findings.push(finding(`${type}.identity`, section.line, `The term id "${id}" repeats.`));
  }
  for (const item of items) {
    if (item.fenced || !/^<a id=/.test(item.value)) continue;
    const next = items[item.line];
    if (!/^<a id="[^"]*"><\/a>\s*$/.test(item.value) || !next || !/^## /.test(next.value)) findings.push(finding(`${type}.identity`, item.line, `Each anchor must be <a id="<id>"></a> directly before its term's heading.`));
  }
  for (const { section, id } of terms) inspectTerm(section, id, ids, findings, unknowns, context);
  return { findings, unknowns };
}
function inspectTerm(section, id, ids, findings, unknowns, context) {
  const type = "glossary";
  const body = section.body.filter((item) => !/^<a id=/.test(item.value) || item.fenced);
  const groups = paragraphs(body);
  const isField = (item) => /^(Source|Aliases|Not to be confused with):/.test(item.value);
  const definition = groups[0];
  if (!definition || isField(definition[0])) {
    findings.push(finding(`${type}.definition`, section.line, `The term "${section.title}" must start with a definition paragraph.`));
  } else {
    const joined = definition.map((item) => item.value.trim()).join(" ");
    if (joined === UNKNOWN) unknowns.push({ line: definition[0].line, field: "Definition" });
    else {
      const sentence = joined.split(/(?<=[.!?])\s+/)[0];
      if (!sentence.endsWith(".") || LEANING.test(sentence)) findings.push(finding(`${type}.definition`, definition[0].line, `The first sentence of "${section.title}" must end with a period and stand on its own, starting with none of It, This, That, These, They, or See.`));
    }
  }
  const lines = body.filter((item) => !blank(item));
  const sourceIndex = lines.findIndex((item) => /^Source:/.test(item.value));
  if (sourceIndex === -1) {
    findings.push(finding(`${type}.fields`, section.line, `The term "${section.title}" has no Source: line.`));
    return;
  }
  const fields = lines.slice(sourceIndex);
  let stage = 0;
  for (const [position, item] of fields.entries()) {
    if (position === 0) continue;
    if (/^Aliases:\s*\S/.test(item.value) && stage < 1) {
      stage = 1;
      continue;
    }
    const distinction = /^Not to be confused with:\s*\[[^\]]+\]\(#([^)\s]+)\):\s*\S/.exec(item.value);
    if (distinction) {
      stage = 2;
      if (distinction[1] === id || !ids.has(distinction[1])) findings.push(finding(`${type}.fields`, item.line, `The distinction of "${section.title}" must link another term of the glossary, not #${distinction[1]}.`));
      continue;
    }
    findings.push(finding(`${type}.fields`, item.line, `After the definition of "${section.title}" come one Source: line, an optional Aliases: line, and optional Not to be confused with: lines, and nothing else; found "${item.value.trim()}".`));
  }
  const sourceLine = fields[0];
  const value = /^Source:\s*(.*?)\s*$/.exec(sourceLine.value)[1];
  if (value === UNKNOWN) {
    unknowns.push({ line: sourceLine.line, field: "Source" });
    return;
  }
  const sources = glossarySources(value, { proposal: context.proposal === true });
  if (!sources) {
    findings.push(finding(`${type}.source`, sourceLine.line, `The Source of "${section.title}" must be comma-separated Markdown links to a requirement section <path>.md#<n> or an ADR file, or migration <id>; found "${value}".`));
    return;
  }
  if (typeof context.resolveSource !== "function") return;
  const resolved = sources.map((source) => ({ source, ...context.resolveSource(source) }));
  const undecided2 = resolved.filter((entry) => !entry.decided);
  if (undecided2.length) {
    findings.push(finding(`${type}.source-decided`, sourceLine.line, `The term "${section.title}" cites sources that are not decided: ${undecided2.map((entry) => `${sourceLabel(entry.source)} (${entry.reason})`).join(", ")}.`));
    return;
  }
  if (!resolved.some((entry) => entry.inForce)) {
    findings.push(finding(`${type}.source-withdrawn`, sourceLine.line, `Every source of the term "${section.title}" is withdrawn or superseded: ${resolved.map((entry) => `${sourceLabel(entry.source)} (${entry.reason})`).join(", ")}.`));
  }
}
function undecided(type, text, context) {
  if (type === "requirements") return (context.status ?? requirementOutline(text).status) === "Draft";
  if (type === "adr") return (context.status ?? adrStatusOf(text)) === "Proposed";
  return false;
}
function withUnknownRule(type, text, result, context) {
  if (context.proposal === true || !result.unknowns.length || undecided(type, text, context)) return result;
  const unknown = result.unknowns.map((item) => finding(`${type}.unknown`, item.line, `${item.field} is unknown, which only a Draft requirement file or a Proposed ADR may leave.`));
  return { ...result, findings: [...result.findings, ...unknown] };
}
function format(type, version, reference, rules, defaults, corresponding, inspect) {
  const run = (input, context = {}) => {
    const decoded = decode(type, input);
    if (decoded.failure) return { findings: [decoded.failure], unknowns: [] };
    return withUnknownRule(type, decoded.text, inspect(decoded.text, context), context);
  };
  return Object.freeze({ type, version, reference, rules: Object.freeze([...rules, `${type}.unknown`, `${type}.reported`]), defaults: Object.freeze(defaults), corresponding: Object.freeze(corresponding), inspect: run, check: (input) => run(input, {}).findings });
}
const REQUIREMENT_RULES = ["requirements.text", "requirements.title", "requirements.header", "requirements.status", "requirements.dates", "requirements.sections", "requirements.numbering", "requirements.fields", "requirements.pattern", "requirements.disposition", "requirements.links"];
const requirementFormat = (version) => format(
  "requirements",
  version,
  "skills/write-requirements/references/requirement-format.md",
  version >= 2 ? [...REQUIREMENT_RULES, "requirements.shall"] : REQUIREMENT_RULES,
  { Status: "Draft", Approved: "n/a", "Design questions": "n/a", Disposition: "Active", Related: "n/a" },
  { Problem: ["Context", "Background", "Motivation"], Goals: ["Objectives"], "Non-goals": ["Out of scope"], "Design questions": ["Open questions", "Questions"] },
  inspectRequirements(version >= 2)
);
const adrFormat = (version) => format(
  "adr",
  version,
  "skills/write-adr/references/adr-format.md",
  ["adr.text", "adr.title", "adr.header", "adr.status", "adr.dates", "adr.sections", "adr.requirements"],
  { Status: "Proposed", Requirements: "n/a", ...version >= 2 ? { "Decision drivers": "n/a" } : {}, "Decision Log": "n/a" },
  { Requirements: ["Drivers", "Decision drivers"], Problem: ["Context", "Background", "Problem Statement", "Goals", "Non-Goals"], Decision: ["Outcome"], Rationale: ["Reasons", "Justification"], Alternatives: ["Options considered", "Considered options"], Consequences: ["Implications"], "Decision Log": ["History", "Status history", "Decision Log \u2014 <date> <title>"] },
  inspectAdr(version)
);
const ARTIFACT_FORMATS = Object.freeze([
  requirementFormat(2),
  adrFormat(2),
  format(
    "glossary",
    1,
    "skills/workflow/references/glossary-format.md",
    ["glossary.text", "glossary.title", "glossary.purpose", "glossary.identity", "glossary.definition", "glossary.fields", "glossary.source", "glossary.source-decided", "glossary.source-withdrawn"],
    { Title: "Glossary" },
    {},
    inspectGlossary
  ),
  format(
    "feature",
    1,
    "skills/write-feature/references/feature-format.md",
    ["feature.text", "feature.header", "feature.rules", "feature.requirement", "feature.examples", "feature.steps"],
    {},
    {},
    inspectFeature
  )
]);
const ARTIFACT_TYPES = Object.freeze(ARTIFACT_FORMATS.map((entry) => entry.type));
const FORMAT_VERSIONS = Object.freeze([requirementFormat(1), adrFormat(1), ...ARTIFACT_FORMATS]);
const formatsOf = (type, formats) => formats.filter((entry) => entry.type === type).sort((a, b) => a.version - b.version);
function inspectArtifact(type, input, { formats = FORMAT_VERSIONS, context } = {}) {
  const versions = formatsOf(type, formats);
  if (!versions.length) throw new Error(`No format of the type ${type}.`);
  const current = versions.at(-1);
  const run = (entry) => typeof entry.inspect === "function" ? entry.inspect(input, context ?? {}) : { findings: entry.check(input), unknowns: [] };
  const { findings, unknowns } = run(current);
  if (!findings.length) return { conforms: true, findings: [], unknowns, earlierFormat: null, version: current.version };
  const earlier = versions.slice(0, -1).reverse().find((entry) => run(entry).findings.length === 0);
  return { conforms: false, findings, unknowns, earlierFormat: earlier ? { version: earlier.version } : null, version: current.version };
}
function checkArtifactText(type, text, { formats = FORMAT_VERSIONS } = {}) {
  const { conforms, findings, earlierFormat } = inspectArtifact(type, text, { formats });
  return { conforms, findings, earlierFormat };
}
const folded = (heading) => heading.trim().replace(/\s+/g, " ").toLowerCase();
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const datedHeading = (declared) => {
  const match = /^(.+?) — <date>(?: <title>)?$/.exec(declared);
  return match ? new RegExp(`^${escaped(folded(match[1]))} [-\u2013\u2014] \\d{4}-\\d{2}-\\d{2}(?: .*)?$`) : null;
};
const declares = (declared, from) => {
  const dated = datedHeading(declared);
  return dated ? dated.test(folded(from)) : folded(declared) === folded(from);
};
const sectionNumber = (heading) => /^(\d+)(?:\.(?:\s+\S.*)?)?$/.exec(heading.trim())?.[1] ?? null;
function corresponds(type, from, to) {
  const entry = formatsOf(type, ARTIFACT_FORMATS).at(-1);
  if (!entry) throw new Error(`No format of the type ${type}.`);
  if (from === null || to === null) return from === null && to === null;
  if (typeof from !== "string" || typeof to !== "string") return false;
  if (folded(from) === folded(to)) return true;
  if (type === "requirements") {
    const [left, right] = [sectionNumber(from), sectionNumber(to)];
    if (left !== null || right !== null) return left !== null && left === right;
  }
  const target = Object.keys(entry.corresponding).find((heading) => folded(heading) === folded(to));
  return target !== void 0 && entry.corresponding[target].some((heading) => declares(heading, from));
}
export {
  ARTIFACT_FORMATS,
  ARTIFACT_TYPES,
  COSTS,
  DRAFT_ADR_SECTIONS,
  FORMAT_VERSIONS,
  PATTERNS,
  PREFERRED,
  RULES_OUT,
  adrStatusOf,
  checkArtifactText,
  corresponds,
  describesImplementation,
  draftOptions,
  draftOptionsOf,
  glossarySources,
  implementationText,
  inspectArtifact,
  requirementOutline,
  requirementsIn,
  sectionsOf
};
