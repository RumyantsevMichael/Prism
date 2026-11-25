import "./fixtures/no-host-path.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { harnessSandbox, keptSandbox } from "../../dist/server/session/harness-sandbox.mjs";

const root = "/work/project";
const policy = (sandboxPolicy, sandboxCwd = root) => harnessSandbox({ root, env: {}, facts: { name: "codex-mcp-client", host: "codex", policy: { sandboxPolicy, sandboxCwd } } });

test("a workspace-write policy whose workspace holds the project is a sandbox Prism keeps", async () => {
  const sandbox = await policy({ type: "workspace-write" });
  assert.equal(sandbox.state, "sandboxed");
  assert.equal(sandbox.source, "harness");
  assert.deepEqual(await keptSandbox(sandbox, async () => true), { kept: "prism" });
  assert.deepEqual(await keptSandbox(sandbox, async () => false), { kept: null, reason: "unavailable" });
});

test("a workspace-write policy whose writable folders leave the project out has narrower limits", async () => {
  const sandbox = await policy({ type: "workspace-write", writable_roots: ["/work/other"] }, "/work/other");
  assert.equal(sandbox.limits, true);
  assert.deepEqual(await keptSandbox(sandbox, async () => true), { kept: null, reason: "limits" });
  assert.equal((await policy({ type: "workspace-write", writable_roots: ["/work"] }, "/work/other")).limits, false);
});

test("an unknown PRISM_HARNESS_SANDBOX value falls through to the next source", async () => {
  const sandbox = await harnessSandbox({ root, env: { PRISM_HARNESS_SANDBOX: "maybe" }, facts: { name: "x" } });
  assert.deepEqual([sandbox.state, sandbox.source], ["unknown", "none"]);
});
