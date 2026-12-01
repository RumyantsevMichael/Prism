// A refresh redraws parts of the app with new elements, so each scrolled box inside a redrawn part is found again by its place in the page and scrolled back to where it was.

// Classes that only mark a state, which a redraw can add or drop without the box becoming another one.
const STATE_CLASS = /^(is-|has-)|^(selected|current|active|open|busy|empty)$/;

function scrolled(node: any) {
  return node.scrollTop > 0 || node.scrollLeft > 0;
}

function nameOf(node: any) {
  const classes = [...node.classList].filter((name) => !STATE_CLASS.test(name)).sort().join(".");
  return `${node.tagName}${node.id ? `#${node.id}` : ""}${classes ? `.${classes}` : ""}`;
}

const namesakes = (parent: any, name: string) => [...parent.children].filter((sibling: any) => nameOf(sibling) === name);

// A box's place within `scope`: each element on the way down by its tag, id, and lasting classes, and by its position among the siblings that share that name.
function placeIn(scope: any, node: any) {
  const steps = [];
  for (let current = node; current && current !== scope; current = current.parentElement) {
    const name = nameOf(current);
    const parent = current.parentElement ?? current.parentNode;
    steps.push([name, parent ? namesakes(parent, name).indexOf(current) : 0]);
  }
  return steps.reverse();
}

// Every scrolled box under `scope` with its place, a kit element's own parts in its shadow included, since some kit elements scroll a part of their own.
function scrolledBoxes(scope: any, through: any[] = [], found: any[] = []) {
  for (const node of scope.querySelectorAll("*")) {
    if (scrolled(node)) found.push([[...through, placeIn(scope, node)], node]);
    if (node.shadowRoot) scrolledBoxes(node.shadowRoot, [...through, placeIn(scope, node)], found);
  }
  return found;
}

// The box at a place, or null when the redraw has no box there.
function boxAt(root: any, place: any[]) {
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

/** The scroll offsets of `root` and of every box inside it that is scrolled away from its start, each with the box's place under `root`. */
export function captureScroll(root: any) {
  const offsets: any[] = [];
  if (!root) return offsets;
  offsets.push([null, root.scrollTop, root.scrollLeft]);
  for (const [place, node] of scrolledBoxes(root)) offsets.push([place, node.scrollTop, node.scrollLeft]);
  return offsets;
}

/**
 * Scrolls `root` and each box under it that `offsets` names back to its offsets.
 * A box inside that its own view already scrolled, such as one kept by the line it showed, is left where that view put it,
 * and a box whose content is still drawing is tried again on the next frame, once, so it is not left short of where it was.
 */
export function restoreScroll(root: any, offsets: any, frame = globalThis.requestAnimationFrame) {
  if (!root || !offsets?.length) return;
  const short: any[] = [];
  for (const [place, top, left] of offsets) {
    const node = place ? boxAt(root, place) : root;
    if (!node || (place && scrolled(node))) continue;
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
