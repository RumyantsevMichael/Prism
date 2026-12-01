// Generated from src/server/review/public/views/scroll-memory.ts by scripts/native-build/compile.mjs.
const STATE_CLASS = /^(is-|has-)|^(selected|current|active|open|busy|empty)$/;
function scrolled(node) {
  return node.scrollTop > 0 || node.scrollLeft > 0;
}
function nameOf(node) {
  const classes = [...node.classList].filter((name) => !STATE_CLASS.test(name)).sort().join(".");
  return `${node.tagName}${node.id ? `#${node.id}` : ""}${classes ? `.${classes}` : ""}`;
}
const namesakes = (parent, name) => [...parent.children].filter((sibling) => nameOf(sibling) === name);
function placeIn(scope, node) {
  const steps = [];
  for (let current = node; current && current !== scope; current = current.parentElement) {
    const name = nameOf(current);
    const parent = current.parentElement ?? current.parentNode;
    steps.push([name, parent ? namesakes(parent, name).indexOf(current) : 0]);
  }
  return steps.reverse();
}
function scrolledBoxes(scope, through = [], found = []) {
  for (const node of scope.querySelectorAll("*")) {
    if (scrolled(node)) found.push([[...through, placeIn(scope, node)], node]);
    if (node.shadowRoot) scrolledBoxes(node.shadowRoot, [...through, placeIn(scope, node)], found);
  }
  return found;
}
function boxAt(root, place) {
  let node = root;
  for (const [index, steps] of place.entries()) {
    if (index > 0) node = node.shadowRoot;
    if (!node) return null;
    for (const [name, position] of steps) {
      node = namesakes(node, name)[position];
      if (!node) return null;
    }
  }
  return node;
}
function captureScroll(root) {
  const offsets = [];
  if (!root) return offsets;
  offsets.push([null, root.scrollTop, root.scrollLeft]);
  for (const [place, node] of scrolledBoxes(root)) offsets.push([place, node.scrollTop, node.scrollLeft]);
  return offsets;
}
function restoreScroll(root, offsets, frame = globalThis.requestAnimationFrame) {
  if (!root || !offsets?.length) return;
  const short = [];
  for (const [place, top, left] of offsets) {
    const node = place ? boxAt(root, place) : root;
    if (!node || place && scrolled(node)) continue;
    node.scrollTop = top;
    node.scrollLeft = left;
    if (node.scrollTop < top || node.scrollLeft < left) short.push([node, top, left]);
  }
  if (short.length && frame) frame(() => {
    for (const [node, top, left] of short) {
      if (!node.isConnected) continue;
      node.scrollTop = Math.max(node.scrollTop, top);
      node.scrollLeft = Math.max(node.scrollLeft, left);
    }
  });
}
export {
  captureScroll,
  restoreScroll
};
