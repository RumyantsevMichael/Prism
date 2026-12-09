import { rm } from "node:fs/promises";

// node:test runs a test's after hooks in the order they were added, so a folder that a test made before it started a server would be
// removed while the server still runs in it. Windows refuses to remove a folder that a running process works in or holds open, so
// steps given to defer run last first, like a stack: a server started in a folder stops before the folder is removed.
// Folders given to removeLast are removed after every deferred step has run, whatever order the test made them in, so no server,
// browser, or Git process that a step stops still works in them, and the removal retries a file that Windows holds a moment longer.
const teardowns = new WeakMap();
const REMOVE = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };

function teardownOf(context) {
  let teardown = teardowns.get(context);
  if (!teardown) {
    teardown = { stack: [], folders: [] };
    teardowns.set(context, teardown);
    context.after(async () => {
      const errors = [];
      while (teardown.stack.length) {
        try { await teardown.stack.pop()(); } catch (error) { errors.push(error); }
      }
      while (teardown.folders.length) {
        try { await rm(teardown.folders.pop(), REMOVE); } catch (error) { errors.push(error); }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Several teardown steps failed.");
    });
  }
  return teardown;
}

export function defer(context, step) {
  teardownOf(context).stack.push(step);
}

/** Removes a folder that the test made once every step given to defer for the same context has run. */
export function removeLast(context, folder) {
  teardownOf(context).folders.push(folder);
}
