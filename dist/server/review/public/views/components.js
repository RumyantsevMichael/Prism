// Generated from src/server/review/public/views/components.ts by scripts/native-build/compile.mjs.
import { escapeHtml } from "./util.js";
const NAME = "[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?";
const IDENTITY = new RegExp(`^${NAME}/${NAME}$`);
function componentTip(name, repository = null) {
  return repository ? `Component ${name} of repository ${repository}` : `Component ${name}`;
}
const COMPONENT_ICON = '<prism-icon slot="start" name="component" size="xs" aria-hidden="true"></prism-icon>';
function componentChip(component) {
  if (typeof component !== "string" || !IDENTITY.test(component)) return "";
  const [repository, name] = component.split("/");
  return `<prism-chip data-component="${escapeHtml(component)}" tip="${escapeHtml(componentTip(name, repository))}">${COMPONENT_ICON}${escapeHtml(component)}</prism-chip>`;
}
export {
  COMPONENT_ICON,
  componentChip,
  componentTip
};
