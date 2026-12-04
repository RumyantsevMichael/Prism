// Generated from src/server/workflow/initiative-graph.mts by scripts/native-build/compile.mjs.
import { parseStoreJson } from "./store-json.mjs";
const LEAF_STATUSES = Object.freeze(["not-started", "in-progress", "blocked", "deferred", "done"]);
const SLICE_STATUSES = Object.freeze([...LEAF_STATUSES, "split"]);
const SLUG_PATTERN = /^[A-Za-z0-9_-]+$/;
const REQUIREMENT_PATTERN = /^[^\s#]+#[^\s#]+$/;
class InitiativeGraphError extends Error {
  constructor(message, coverage) {
    super(message);
    this.name = "InitiativeGraphError";
    this.code = "invalid_initiative";
    if (coverage) this.coverage = coverage;
  }
}
const listed = (references) => references.join(", ");
function coverageMessage({ slug, unlisted, untaken }) {
  const reasons = [
    ...unlisted.length ? [`its parts cite ${listed(unlisted)}, which ${slug} does not list`] : [],
    ...untaken.length ? [`${slug} lists ${listed(untaken)}, which no part takes`] : []
  ];
  return `Incomplete child coverage of ${slug}: ${reasons.join("; and ")}`;
}
function requireCondition(condition, message) {
  if (!condition) throw new InitiativeGraphError(message);
}
function copySlices(input) {
  const slices = /* @__PURE__ */ Object.create(null);
  for (const [slug, slice] of Object.entries(input ?? {})) {
    slices[slug] = {
      title: slice.title,
      ...slice.outcome === void 0 ? {} : { outcome: slice.outcome },
      status: slice.status,
      parent: slice.parent ?? null,
      requirements: [...slice.requirements ?? []],
      dependencies: [...slice.dependencies ?? []],
      ...slice.fixes === void 0 ? {} : { fixes: { slice: slice.fixes?.slice, defects: Array.isArray(slice.fixes?.defects) ? [...slice.fixes.defects] : slice.fixes?.defects } }
    };
  }
  return slices;
}
function analyzeInitiative(input) {
  const slices = copySlices(input);
  const slugs = Object.keys(slices);
  requireCondition(slugs.length > 0, "Expected exactly one root");
  for (const slug of slugs) {
    const slice = slices[slug];
    requireCondition(SLUG_PATTERN.test(slug), "Invalid slice slug");
    requireCondition(typeof slice.title === "string" && slice.title.trim().length > 0 && !/[\r\n]/.test(slice.title), "Invalid slice title");
    requireCondition(slice.outcome === void 0 || typeof slice.outcome === "string" && !/[\r\n]/.test(slice.outcome), "Invalid slice outcome");
    requireCondition(SLICE_STATUSES.includes(slice.status), "Invalid slice status");
    requireCondition(slice.parent === null || Object.hasOwn(slices, slice.parent), "Unknown parent slice");
    requireCondition(slice.parent !== slug, "A slice cannot be its own parent");
    if (slice.fixes !== void 0) {
      requireCondition(slice.parent !== null && slice.fixes.slice === slice.parent, "A fix slice must sit below the slice it fixes");
      requireCondition(Array.isArray(slice.fixes.defects) && slice.fixes.defects.length > 0 && slice.fixes.defects.every((id) => typeof id === "string" && id.length > 0), "A fix slice must name the defects it fixes");
      requireCondition(slice.status !== "split", "A fix slice cannot split");
    }
  }
  const roots = slugs.filter((slug) => slices[slug].parent === null);
  requireCondition(roots.length === 1, "Expected exactly one root");
  for (const slug of slugs) {
    const slice = slices[slug];
    requireCondition(slice.requirements.length > 0, "Missing requirement assignment");
    requireCondition(new Set(slice.requirements).size === slice.requirements.length, "Duplicate requirement assignment");
    for (const reference of slice.requirements) requireCondition(typeof reference === "string" && REQUIREMENT_PATTERN.test(reference), "Invalid requirement reference");
    requireCondition(new Set(slice.dependencies).size === slice.dependencies.length, "Duplicate dependency");
    for (const target of slice.dependencies) requireCondition(typeof target === "string" && Object.hasOwn(slices, target), "Unknown dependency target");
  }
  const childrenOf = /* @__PURE__ */ Object.create(null);
  const fixesOf = /* @__PURE__ */ Object.create(null);
  for (const slug of slugs) {
    childrenOf[slug] = [];
    fixesOf[slug] = [];
  }
  for (const slug of slugs) if (slices[slug].parent !== null) (slices[slug].fixes ? fixesOf : childrenOf)[slices[slug].parent].push(slug);
  for (const slug of slugs) {
    const seen = /* @__PURE__ */ new Set();
    for (let owner = slug; owner !== null; owner = slices[owner].parent) {
      requireCondition(!seen.has(owner), "Parent cycle");
      seen.add(owner);
    }
  }
  const leaves = (slug) => [...childrenOf[slug].length ? childrenOf[slug].flatMap(leaves) : [slug], ...fixesOf[slug].flatMap(leaves)];
  for (const slug of slugs) {
    const slice = slices[slug];
    const children = childrenOf[slug];
    requireCondition(slice.status === "split" === children.length > 0, "Split status must match children");
    if (children.length) {
      const assigned = [...new Set(children.flatMap((child) => slices[child].requirements))];
      const gap = { slug, unlisted: assigned.filter((reference) => !slice.requirements.includes(reference)), untaken: slice.requirements.filter((reference) => !assigned.includes(reference)) };
      if (gap.unlisted.length || gap.untaken.length) throw new InitiativeGraphError(coverageMessage(gap), gap);
    }
  }
  const root = roots[0];
  const effectiveDependencies = {};
  for (const slug of leaves(root)) {
    const targets = /* @__PURE__ */ new Set();
    for (let owner = slug; owner !== null; owner = slices[owner].parent) {
      for (const dependency of slices[owner].dependencies) {
        for (const target of leaves(dependency)) targets.add(target);
      }
    }
    requireCondition(!targets.has(slug), "Expanded self-dependency");
    effectiveDependencies[slug] = [...targets].sort();
  }
  const visited = /* @__PURE__ */ new Set();
  const active = /* @__PURE__ */ new Set();
  const visit = (slug) => {
    requireCondition(!active.has(slug), "Expanded dependency cycle");
    if (visited.has(slug)) return;
    active.add(slug);
    effectiveDependencies[slug].forEach(visit);
    active.delete(slug);
    visited.add(slug);
  };
  Object.keys(effectiveDependencies).forEach(visit);
  const complete = Object.fromEntries(slugs.map((slug) => [slug, leaves(slug).every((leaf) => slices[leaf].status === "done")]));
  const leafSlugs = leaves(root).sort();
  const counts = Object.fromEntries(LEAF_STATUSES.map((status) => [status, leafSlugs.filter((slug) => slices[slug].status === status).length]));
  return {
    root,
    slices,
    children: Object.fromEntries(slugs.map((slug) => [slug, [...childrenOf[slug], ...fixesOf[slug]].sort()])),
    leaves: leafSlugs,
    counts,
    effectiveDependencies,
    complete,
    designCandidates: leafSlugs.filter((slug) => slices[slug].status === "not-started"),
    dependenciesComplete: Object.keys(effectiveDependencies).filter((slug) => effectiveDependencies[slug].every((target) => complete[target])).sort(),
    fixes: Object.fromEntries(slugs.filter((slug) => fixesOf[slug].length).sort().map((slug) => [slug, [...fixesOf[slug]].sort()]))
  };
}
const quoted = '"(?:[^"\\\\]|\\\\.)*"';
const declaration = new RegExp("^state (" + quoted + ") as (s_[0-9a-f]+) <<([a-z-]+)>>( \\{)?$");
const requirementLine = new RegExp("^(s_[0-9a-f]+) : requires (" + quoted + ")$");
function slugFor(alias) {
  const hex = alias.slice(2);
  const slug = Buffer.from(hex, "hex").toString("utf8");
  requireCondition(SLUG_PATTERN.test(slug) && Buffer.from(slug).toString("hex") === hex, "Invalid slice alias");
  return slug;
}
function parseLegacyMap(source) {
  const lines = source.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  requireCondition(lines.shift() === "@startuml" && lines.pop() === "@enduml", "Expected one PlantUML diagram");
  const title = /^title Initiative: ([A-Za-z0-9_-]+)$/.exec(lines.shift() ?? "");
  requireCondition(title, "Invalid initiative title");
  requireCondition(lines.shift() === "hide empty description", "Missing map header");
  const slices = /* @__PURE__ */ Object.create(null);
  const stack = [];
  for (const line of lines) {
    let match;
    if (match = declaration.exec(line)) {
      const [, titleJson, alias, status, opens] = match;
      const slug = slugFor(alias);
      requireCondition(!Object.hasOwn(slices, slug), "Duplicate slice");
      slices[slug] = { title: parseStoreJson(titleJson), status, parent: stack.at(-1) ?? null, requirements: [], dependencies: [] };
      if (opens) stack.push(slug);
    } else if (line === "}") {
      requireCondition(stack.length > 0, "Unexpected closing brace");
      stack.pop();
    } else if (match = requirementLine.exec(line)) {
      requireCondition(stack.length === 0, "Requirements must follow state declarations");
      const slug = slugFor(match[1]);
      requireCondition(Object.hasOwn(slices, slug), "Unknown requirement owner");
      slices[slug].requirements.push(parseStoreJson(match[2]));
    } else if (match = /^(s_[0-9a-f]+) --> (s_[0-9a-f]+) : depends on$/.exec(line)) {
      requireCondition(stack.length === 0, "Dependencies must follow state declarations");
      const from = slugFor(match[1]);
      requireCondition(Object.hasOwn(slices, from), "Unknown dependency target");
      slices[from].dependencies.push(slugFor(match[2]));
    } else {
      throw new InitiativeGraphError("Unsupported map syntax: " + line);
    }
  }
  requireCondition(stack.length === 0, "Unclosed state");
  return { id: title[1], slices: { ...analyzeInitiative(slices).slices } };
}
export {
  InitiativeGraphError,
  LEAF_STATUSES,
  REQUIREMENT_PATTERN,
  SLICE_STATUSES,
  SLUG_PATTERN,
  analyzeInitiative,
  parseLegacyMap
};
