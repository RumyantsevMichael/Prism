import { REPOSITORY_NAME } from "./repository-names.mjs";

// A repository's components: the folders it declares under ## Components in .prism/workflow.md, or under components in .prism/workflow.yaml, each with its own test command,
// and the root component, named after the repository, which holds every other file.
// A component's folder may lie inside another's, and each file belongs to the innermost declared component whose folder holds it.
// Each component is identified across the workspace as <repository>/<component>.
// Hand-written dependencies, a Depends on line or a dependsOn key, are ignored whatever their value, and the declaration lists them under ignored so that an answer can name them.
// Until Prism derives dependencies from the repository, the dependents' run still reads the ignored entries that name a component of this repository.

export const COMPONENT_NAME = REPOSITORY_NAME;
const ROOT_NAME = "root";

export type Component = { name: string; identity: string; folder: string; testCommand: string | null };
type DeclaredComponent = Component & { line: string; commandSet: boolean; shared?: undefined };
/** A component's ignored hand-written dependencies: its identity and the entries as written. */
export type IgnoredDependencies = { component: string; dependsOn: string[] };
export type ComponentDeclaration = { repository: string; file: string; root: Component; declared: Component[]; components: Component[]; sharedPaths: string[]; ignored: IgnoredDependencies[] };

export class ComponentError extends Error {
  declare code: string;
  [detail: string]: unknown;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ComponentError";
    this.code = code;
    Object.assign(this, details);
  }
}

// Labels match on the text before any parenthesized note and without case, as the labels of other sections do.
const label = (value: string) => value.replace(/\s*\(.*\)\s*$/, "").trim().toLowerCase();
const unquote = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, "$2").trim();
const none = (value: string) => value === "" || /^n\/a$/i.test(value);
const list = (value: string) => none(value.trim()) ? [] : value.split(",").map((item: string) => item.trim());

/** A project-relative folder or file path read without a trailing slash, or null when it is empty, ".", absolute, or holds a backslash, a colon, or an empty, ".", or ".." segment. */
export function componentPath(value: string) {
  const trimmed = value.trim().replace(/\/$/, "");
  if (trimmed === "" || trimmed.startsWith("/") || /[\\:]/.test(trimmed)) return null;
  return trimmed.split("/").some((segment: string) => segment === "" || segment === "." || segment === "..") ? null : trimmed;
}

const inside = (file: string, folder: string) => file === folder || file.startsWith(`${folder}/`);

// The Repository line under ## Workspace names the repository with or without a record store; the first one applies, as for other Workspace labels.
function repositoryOf(lines: string[]): { name?: string; line?: string } {
  for (const line of lines) {
    const entry = /^\s*-\s+([^:]+):\s*(.*?)\s*$/.exec(line);
    if (!entry || label(entry[1]) !== "repository") continue;
    const value = unquote(entry[2]);
    if (none(value)) return { name: ROOT_NAME };
    return COMPONENT_NAME.test(value) ? { name: value } : { line };
  }
  return { name: ROOT_NAME };
}

const invalid = (entry: string, reason: string) => new ComponentError("component_invalid", `The ## Components declaration in .prism/workflow.md is invalid: ${JSON.stringify(entry)} ${reason}`, { entry });
const invalidYaml = (entry: string, reason: string) => new ComponentError("component_invalid", `The components declaration in .prism/workflow.yaml is invalid: ${JSON.stringify(entry)} ${reason}`, { entry });
const NAME_RULE = "lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit.";

// The YAML configuration's data, for a configuration that .prism/workflow.yaml gave, else null.
const yamlData = (config: any): Record<string, any> | null => config?.format === "yaml" && config?.yaml?.data && typeof config.yaml.data === "object" ? config.yaml.data : null;

// The repository a YAML configuration names, with or without a record store, as repositoryOf reads it from Markdown.
function yamlRepositoryOf(data: Record<string, any>): { name?: string; entry?: string } {
  const value = typeof data.repository === "string" ? data.repository.trim() : "";
  if (none(value)) return { name: ROOT_NAME };
  return COMPONENT_NAME.test(value) ? { name: value } : { entry: `repository: ${value}` };
}

// The declared components of a YAML configuration, in declaration order, checked for their own form.
function yamlDeclaration(data: Record<string, any>) {
  const repository = yamlRepositoryOf(data);
  if (repository.entry !== undefined) throw invalidYaml(repository.entry, `names the repository with a name that is not ${NAME_RULE}`);
  const stack = typeof data.stack?.testCommand === "string" ? data.stack.testCommand.trim() : "";
  const root: Component = { name: repository.name!, identity: `${repository.name}/${repository.name}`, folder: "", testCommand: none(stack) ? null : stack };
  const declared: DeclaredComponent[] = [];
  const ignored: IgnoredDependencies[] = [];
  for (const [name, spec] of Object.entries((data.components ?? {}) as Record<string, any>)) {
    const entry = `components.${name}`;
    if (!COMPONENT_NAME.test(name)) throw invalidYaml(entry, `names a component with a name that is not ${NAME_RULE}`);
    const folder = typeof spec?.folder === "string" ? componentPath(spec.folder) : null;
    if (folder === null) throw invalidYaml(entry, "names a folder that is not a project-relative path.");
    if (name === root.name) throw invalidYaml(entry, `declares the name of the root component ${root.name}.`);
    const command = typeof spec?.testCommand === "string" ? spec.testCommand.trim() : "";
    const component: DeclaredComponent = { name, identity: `${repository.name}/${name}`, folder, testCommand: none(command) ? null : command, line: entry, commandSet: true };
    const written = yamlEntries(spec?.dependsOn);
    if (written.length) ignored.push({ component: component.identity, dependsOn: written });
    declared.push(component);
  }
  const sharedPaths: string[] = [];
  for (const item of (data.sharedPaths ?? []) as string[]) {
    const shared = componentPath(item);
    if (shared === null) throw invalidYaml(`sharedPaths: ${item}`, "lists a shared path that is not a project-relative path.");
    sharedPaths.push(shared);
  }
  return { repository, root, declared, sharedPaths, ignored };
}

// The entries of an ignored dependsOn value as written: each item of a list, or a value that is not a list, as text; null and empty text give none.
function yamlEntries(value: unknown): string[] {
  const text = (item: unknown) => typeof item === "string" ? item.trim() : item === null || item === undefined ? "" : typeof item === "object" ? JSON.stringify(item) : String(item);
  return (Array.isArray(value) ? value : [value]).map(text).filter((item) => item !== "");
}

/**
 * Read a repository's components from its parsed workflow configuration: { repository, root, declared, components, sharedPaths }, where root is the root component,
 * declared lists the declared components in declaration order, and components lists the root component first and then the declared ones.
 * Each component is { name, identity, folder, testCommand }, where folder is "" for the root component; file names the configuration file read,
 * and ignored lists, in declaration order, each component whose hand-written dependencies were ignored, with the entries as written.
 * An invalid declaration throws a ComponentError: component_invalid, or component_overlap for two components of the same folder, the first problem in that order and then in declaration order.
 */
export function readComponents(config: any): ComponentDeclaration {
  const data = yamlData(config);
  const { repository, root, declared, sharedPaths, ignored } = data ? yamlDeclaration(data) : markdownDeclaration(config);
  const file = data ? ".prism/workflow.yaml" : ".prism/workflow.md";
  return checkedDeclaration(repository.name!, root, declared, sharedPaths, ignored, file);
}

// The declared components of a Markdown configuration's ## Components section, in declaration order, checked for their own form.
function markdownDeclaration(config: any) {
  const lines = config?.lines ?? {};
  const repository = repositoryOf(lines.Workspace ?? []);
  if (repository.line !== undefined) throw invalid(repository.line, "names the repository with a name that is not lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit.");
  const stack = Object.entries((config?.sections?.Stack ?? {}) as Record<string, string>).find(([key]) => label(key) === "test command")?.[1];
  const root: Component = { name: repository.name!, identity: `${repository.name}/${repository.name}`, folder: "", testCommand: stack === undefined || none(stack) ? null : stack };
  const declared: DeclaredComponent[] = [];
  const sharedPaths: string[] = [];
  const written = new Map<DeclaredComponent, string[]>();
  let current: DeclaredComponent | { line: string; shared: true } | null = null as DeclaredComponent | { line: string; shared: true } | null;
  for (const line of lines.Components ?? []) {
    const top = /^-\s+(.*?)\s*$/.exec(line);
    const nested = top ? null : /^\s+-\s+(.*?)\s*$/.exec(line);
    if (!top && !nested) continue;
    const [, key = "", value = ""] = /^([^:]*):\s*(.*)$/.exec((top ?? nested)![1]) ?? [null, (top ?? nested)![1], ""];
    if (top) {
      current = null;
      if (label(key) === "shared paths") {
        for (const item of list(unquote(value))) {
          const shared = componentPath(item);
          if (shared === null) throw invalid(line, "lists a shared path that is not a project-relative path.");
          sharedPaths.push(shared);
        }
        current = { line, shared: true };
        continue;
      }
      const name = key.trim();
      if (!COMPONENT_NAME.test(name)) throw invalid(line, "names a component with a name that is not lowercase letters, digits, hyphens, or underscores of at most 64 characters that start and end with a letter or digit.");
      const folder = componentPath(unquote(value));
      if (folder === null) throw invalid(line, "names a folder that is not a project-relative path.");
      if (name === root.name) throw invalid(line, `declares the name of the root component ${root.name}.`);
      if (declared.some((component) => component.name === name)) throw invalid(line, `declares the component ${name} a second time.`);
      current = { name, identity: `${repository.name}/${name}`, folder, testCommand: null, line, commandSet: false };
      declared.push(current);
      continue;
    }
    if (current === null || current.shared) throw invalid(line, "is a nested item before any component.");
    const nestedLabel = label(key);
    if (nestedLabel === "test command") {
      const command = unquote(value);
      if (!current.commandSet && !none(command)) current.testCommand = command;
      current.commandSet = true;
    } else if (nestedLabel === "depends on") {
      const entries = list(unquote(value)).filter((item) => item !== "");
      if (entries.length) written.set(current, [...(written.get(current) ?? []), ...entries]);
    } else {
      throw invalid(line, "uses a label other than Test command or Depends on.");
    }
  }
  const ignored = declared.filter((component) => written.has(component)).map((component) => ({ component: component.identity, dependsOn: written.get(component)! }));
  return { repository, root, declared, sharedPaths, ignored };
}

// A declaration checked for two components of the same folder; one folder may lie inside another's.
function checkedDeclaration(repositoryName: string, root: Component, declared: DeclaredComponent[], sharedPaths: string[], ignored: IgnoredDependencies[], file: string): ComponentDeclaration {
  for (const [index, left] of declared.entries()) {
    const right = declared.slice(index + 1).find((other) => other.folder === left.folder);
    if (right) {
      throw new ComponentError("component_overlap", `The components ${left.name} and ${right.name} declared in ${file} name the same folder ${left.folder}: each component needs a folder of its own.`, { components: [{ name: left.name, folder: left.folder }, { name: right.name, folder: right.folder }] });
    }
  }
  const view = ({ name, identity, folder, testCommand }: Component): Component => ({ name, identity, folder, testCommand });
  const rootComponent = view(root);
  const components = declared.map(view);
  return { repository: repositoryName, file, root: rootComponent, declared: components, components: [rootComponent, ...components], sharedPaths, ignored: ignored.map((item) => ({ component: item.component, dependsOn: [...item.dependsOn] })) };
}

/** Whether the configuration lists a component under ## Components, valid or not, rather than only shared paths or nothing. */
export function listsComponents(config: any) {
  const data = yamlData(config);
  if (data) return data.components !== null && typeof data.components === "object" && Object.keys(data.components).length > 0;
  return (config?.lines?.Components ?? []).some((line: string) => {
    const top = /^-\s+(.*?)\s*$/.exec(line);
    return top !== null && label(/^([^:]*)/.exec(top[1])![1]) !== "shared paths";
  });
}

/**
 * The components a repository declares, for reading without refusing: { repository, declared, problem? }, where declared lists the root component and then
 * the declared ones in declaration order as { component, folder, testCommand },
 * and an invalid declaration gives an empty declared and problem { code, message }, and repository null when the Repository line itself is invalid.
 */
export function listComponents(config: any) {
  let declaration: ComponentDeclaration;
  try {
    declaration = readComponents(config);
  } catch (error: unknown) {
    if (!(error instanceof ComponentError)) throw error;
    const data = yamlData(config);
    return { repository: (data ? yamlRepositoryOf(data) : repositoryOf(config?.lines?.Workspace ?? [])).name ?? null, declared: [], problem: { code: error.code, message: error.message } };
  }
  return {
    repository: declaration.repository,
    declared: declaration.components.map((component) => ({ component: component.identity, folder: component.folder, testCommand: component.testCommand }))
  };
}

/** The component a project-relative file belongs to: the innermost declared component whose folder holds it, the first declared of equal folders, otherwise the root component. */
export function componentOf<C extends { folder: string }>(declaration: { declared: C[]; root: C }, file: string): C {
  const normalized = file.replace(/\/$/, "");
  let owner: C | null = null;
  for (const component of declaration.declared) {
    if (inside(normalized, component.folder) && (owner === null || component.folder.length > owner.folder.length)) owner = component;
  }
  return owner ?? declaration.root;
}

/** Whether a project-relative file equals a shared path or lies inside one. */
export function underSharedPath(declaration: ComponentDeclaration, file: string) {
  const normalized = file.replace(/\/$/, "");
  return declaration.sharedPaths.some((shared) => inside(normalized, shared));
}

/**
 * The component a name gives, bare or as <repository>/<component>, or null when it names no component of this repository.
 */
export function findComponent(declaration: ComponentDeclaration, given: string) {
  const parts = given.split("/");
  if (parts.length > 2) return null;
  if (parts.length === 2 && parts[0] !== declaration.repository) return null;
  const name = parts.at(-1);
  return declaration.components.find((component) => component.name === name) ?? null;
}

// The components of this repository that a component depends on directly, read from its ignored hand-written entries until Prism derives them:
// an entry that names a component of this repository counts, bare or as <repository>/<component>, and every other entry is skipped.
function localDependencies(declaration: ComponentDeclaration, component: Component): Component[] {
  const written = declaration.ignored.find((item) => item.component === component.identity)?.dependsOn ?? [];
  const found = written.map((entry) => findComponent(declaration, entry)).filter((dependency): dependency is Component => dependency !== null && dependency.identity !== component.identity);
  return [...new Map(found.map((dependency) => [dependency.identity, dependency])).values()];
}

// The components each component reaches through its dependencies, itself excluded unless a cycle leads back to it.
function reachedBy(declaration: ComponentDeclaration) {
  const reached = new Map<string, Set<string>>();
  for (const component of declaration.components) {
    const seen = new Set<string>();
    const pending = localDependencies(declaration, component);
    while (pending.length) {
      const next = pending.pop()!;
      if (seen.has(next.identity)) continue;
      seen.add(next.identity);
      pending.push(...localDependencies(declaration, next));
    }
    reached.set(component.identity, seen);
  }
  return reached;
}

/**
 * The repository's components in dependency order: every component after the components of this repository it depends on, the members of one cycle together in declaration order,
 * ties in declaration order, the root component first.
 */
export function dependencyOrder(declaration: ComponentDeclaration) {
  const reached = reachedBy(declaration);
  // A component's group is itself and every component in a cycle with it; a group is placed once every component its members depend on outside it is placed.
  const group = (component: Component) => declaration.components.filter((other) => other.identity === component.identity || (reached.get(component.identity)!.has(other.identity) && reached.get(other.identity)!.has(component.identity)));
  const placed = new Set<string>();
  const order: Component[] = [];
  while (order.length < declaration.components.length) {
    const next = declaration.components.find((component) => {
      if (placed.has(component.identity)) return false;
      const members = new Set(group(component).map((member) => member.identity));
      return [...members].every((identity) => [...reached.get(identity)!].every((dependency) => members.has(dependency) || placed.has(dependency)));
    });
    if (!next) break;
    for (const member of group(next)) {
      placed.add(member.identity);
      order.push(member);
    }
  }
  return order;
}

/**
 * The components of this repository that depend, directly or through other components of this repository, on any of the given components, in dependency order.
 * A given component is listed only when it depends on another given one, and a dependency on another repository's component makes nothing depend on it here.
 */
export function dependentsOf(declaration: ComponentDeclaration, components: Component[]) {
  const given = new Set(components.map((component) => component.identity));
  const reached = reachedBy(declaration);
  return dependencyOrder(declaration).filter((component) => [...reached.get(component.identity)!].some((dependency) => dependency !== component.identity && given.has(dependency)));
}
