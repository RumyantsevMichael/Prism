import { escapeHtml } from "./util.js";

// A component identity is <repository>/<component>, each part a repository-style name.
const NAME = "[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?";
const IDENTITY = new RegExp(`^${NAME}/${NAME}$`);

/** What a component badge says on hover and keyboard focus, wherever the app shows one, so a reader learns the badge by its one icon and one sentence. */
export function componentTip(name: string, repository: string | null = null) {
  return repository ? `Component ${name} of repository ${repository}` : `Component ${name}`;
}

/** The icon every component badge leads with. */
export const COMPONENT_ICON = '<prism-icon slot="start" name="component" size="xs" aria-hidden="true"></prism-icon>';

/** The label of the component a slice records, by its <repository>/<component> identity, or "" for a slice without one. */
export function componentChip(component: any) {
  if (typeof component !== "string" || !IDENTITY.test(component)) return "";
  const [repository, name] = component.split("/");
  return `<prism-chip data-component="${escapeHtml(component)}" tip="${escapeHtml(componentTip(name, repository))}">${COMPONENT_ICON}${escapeHtml(component)}</prism-chip>`;
}
