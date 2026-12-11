// Generated from src/server/workflow/dependency-notices.mts by scripts/native-build/compile.mjs.
const named = /* @__PURE__ */ new Map();
function dependencyNotice(tool, root, declaration) {
  if (!declaration) return [];
  const key = `${tool}\0${root}`;
  const components = declaration.ignored.map((item) => ({ component: item.component, dependsOn: [...item.dependsOn] }));
  const signature = components.length ? JSON.stringify([declaration.file, components]) : "";
  const previous = named.get(key);
  named.set(key, signature);
  if (!components.length || previous === signature) return [];
  const names = components.map((item) => item.component).join(", ");
  return [{
    code: "dependencies_ignored",
    file: declaration.file,
    components,
    message: `Prism ignores the dependencies that ${declaration.file} lists for ${names}, because it works out component dependencies itself; the next save of the components removes them from ${declaration.file}.`
  }];
}
export {
  dependencyNotice
};
