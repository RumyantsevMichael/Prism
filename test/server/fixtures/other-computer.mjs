// Another computer that shares a project's records: its own review app folder, and so its own machine id and kept sessions, and
// its own environment, answering a gate through the same review app actions that its page applies.
// A teammate is the same records answered under another Git email, as a teammate's checkout records it.
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defer } from "./teardown.mjs";

/** A computer of the person, or of a teammate when email is given, whose environment adds env to this process's. */
export async function otherComputer(context, { env = {}, email = null } = {}) {
  const app = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-other-computer-")));
  defer(context, () => rm(app, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const environment = () => ({ ...process.env, PRISM_REVIEW_APP_DIR: app, ...env });
  /** Answers a gate target on that computer, with its environment and, for a teammate, its Git email; returns the apply result. */
  const answer = async (root, target, input) => {
    const { applyAction, listActions } = await import("../../../dist/server/workflow/actions.mjs");
    const listed = await listActions({ projectRoot: root, target, env: environment() });
    const action = listed.actions.find((item) => item.id === "gate.answer");
    const previous = email ? execFileSync("git", ["config", "user.email"], { cwd: root, encoding: "utf8" }).trim() : null;
    if (email) execFileSync("git", ["config", "user.email", email], { cwd: root });
    try {
      return await applyAction({ projectRoot: root, target, action: "gate.answer", input, revision: action.revision, env: environment() });
    } finally {
      if (email) execFileSync("git", ["config", "user.email", previous], { cwd: root });
    }
  };
  return { app, env: environment, answer };
}
