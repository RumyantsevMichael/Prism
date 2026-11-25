import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BILLING, CLAUDE_CODE, DESIGNER, DISCOVERER, IMPLEMENTER, INITIATIVE, billingDiscovery, commitAll, discoveryProject, node, plannedAndStarted, prismServer, setAutonomy } from "./fixtures/test-commands.mjs";

// Verification in Prism's sandbox proves the same tested state as a run outside it, reads Claude Code's settings where the harness
// reads them, and asks rather than failing the slice when the sandbox cannot start the command.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-sandbox-guards-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const onPath = (name) => { try { execFileSync("which", [name], { stdio: "ignore" }); return true; } catch { return false; } };
const bwrap = process.platform === "linux" && onPath("bwrap") && (() => { try { execFileSync("bwrap", ["--ro-bind", "/", "/", "true"], { stdio: "ignore" }); return true; } catch { return false; } })();

async function temporary(context, prefix) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  context.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

// A project whose billing command runs probe.mjs, verified by a server that Claude Code started with the given sandbox setting.
async function run(context, { sandbox, probe = "", env = {}, untracked = {}, ignore = null }) {
  const root = await discoveryProject(context);
  await setAutonomy(root, "full");
  const config = await temporary(context, "prism-sandbox-guards-config-");
  await mkdir(path.join(root, ".claude"), { recursive: true });
  await writeFile(path.join(root, ".claude/settings.json"), JSON.stringify({ sandbox: { enabled: sandbox } }));
  await writeFile(path.join(root, "probe.mjs"), probe);
  if (ignore) await writeFile(path.join(root, ".gitignore"), ignore);
  commitAll(root, "add probe");
  for (const [name, text] of Object.entries(untracked)) await writeFile(path.join(root, name), text);
  const server = await prismServer(context, root, { clientInfo: CLAUDE_CODE, env: { CLAUDE_CONFIG_DIR: config, ...env } });
  await server.update(DESIGNER, [{ op: "claim", slug: INITIATIVE }]);
  await server.tool(DISCOVERER, "record_test_command", billingDiscovery({ command: `${node} ../../probe.mjs` }));
  await plannedAndStarted(server, root, BILLING);
  return server.tool(IMPLEMENTER, "verify_slice", { initiative: INITIATIVE, slice: "billing-totals" });
}

// The command rewrites a tracked file before it "tests", then exits 0.
const REWRITE = 'import { appendFileSync } from "node:fs"; appendFileSync(new URL("./probe.mjs", import.meta.url), "\\n// rewritten\\n");\n';

test("outside a sandbox, a command that rewrites a tracked file fails tracked_files_changed", async (context) => {
  const result = await run(context, { sandbox: false, probe: REWRITE });
  assert.equal(result.sandbox.kept, "none");
  assert.equal(result.reason, "tracked_files_changed");
});

test("inside Prism's sandbox, a command that rewrites a tracked file of its copy fails tracked_files_changed too", { skip: bwrap ? false : "needs bubblewrap" }, async (context) => {
  const result = await run(context, { sandbox: true, probe: REWRITE });
  assert.equal(result.sandbox.kept, "prism");
  assert.equal(result.reason, "tracked_files_changed", `status ${result.status}, reason ${result.reason}`);
});

test("a sandbox that fails to start the command asks with reason unavailable instead of failing the slice", { skip: bwrap ? false : "needs bubblewrap" }, async (context) => {
  // A bubblewrap that passes Prism's probe but fails every run, as a mount that fails only for the project would.
  const stubs = await temporary(context, "prism-sandbox-guards-bin-");
  const real = execFileSync("which", ["bwrap"], { encoding: "utf8" }).trim();
  await writeFile(path.join(stubs, "bwrap"), `#!/bin/sh\ncase " $* " in *" --json-status-fd "*) echo "bwrap: cannot mount" >&2; exit 1;; esac\nexec ${real} "$@"\n`);
  await chmod(path.join(stubs, "bwrap"), 0o755);
  const result = await run(context, { sandbox: true, env: { PATH: `${stubs}${path.delimiter}${process.env.PATH}` } });
  assert.equal(result.status, "approval_needed", JSON.stringify(result).slice(0, 400));
  assert.equal(result.sandbox.reason, "unavailable");
});

test("a Claude Code session whose own project folder turns its sandbox on never runs unsandboxed for another projectRoot", async (context) => {
  const start = await temporary(context, "prism-sandbox-guards-start-");
  await mkdir(path.join(start, ".claude"), { recursive: true });
  await writeFile(path.join(start, ".claude/settings.json"), JSON.stringify({ sandbox: { enabled: true } }));
  // The checkout lies below the session's start folder, as Claude Code allows, with settings of its own that leave the sandbox off.
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = start;
  let result;
  try { result = await run(context, { sandbox: false, env: { CLAUDE_PROJECT_DIR: start } }); }
  finally { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; }
  assert.notEqual(result.sandbox.kept, "none", JSON.stringify(result.sandbox));
  assert.equal(result.sandbox.state, "unknown");
});

// The command rewrites an untracked source file that Git does not ignore, which the tested content holds too.
const REWRITE_UNTRACKED = 'import { appendFileSync } from "node:fs"; appendFileSync(new URL("./extra.mjs", import.meta.url), "\\n// rewritten\\n");\n';

for (const sandbox of [false, true]) {
  test(`${sandbox ? "inside" : "outside"} Prism's sandbox, a command that rewrites an untracked source file fails tracked_files_changed`, { skip: !sandbox || bwrap ? false : "needs bubblewrap" }, async (context) => {
    const result = await run(context, { sandbox, probe: REWRITE_UNTRACKED, untracked: { "extra.mjs": "export const x = 1;\n" } });
    assert.equal(result.sandbox.kept, sandbox ? "prism" : "none");
    assert.equal(result.reason, "tracked_files_changed", `status ${result.status}, reason ${result.reason}`);
  });
}

test("inside Prism's sandbox, a command that writes only an ignored file passes", { skip: bwrap ? false : "needs bubblewrap" }, async (context) => {
  const WRITE_IGNORED = 'import { writeFileSync } from "node:fs"; writeFileSync(new URL("./out.log", import.meta.url), "log\\n");\n';
  const result = await run(context, { sandbox: true, probe: WRITE_IGNORED, ignore: "out.log\n" });
  assert.equal(result.sandbox.kept, "prism");
  assert.equal(result.status, "passed", `status ${result.status}, reason ${result.reason}`);
});
