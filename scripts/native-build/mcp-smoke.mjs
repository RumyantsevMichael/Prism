import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { mkdtemp, mkdir, realpath, readFile, writeFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHUNKER_VERSION } from "../../dist/native-runtime/versions.mjs";

let manifest = process.argv[2] && process.argv[2] !== "--default" ? path.resolve(process.argv[2]) : null;
const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-native-mcp-")));
if (manifest && !manifest.endsWith(".json")) {
  const platform = `${process.platform}-${process.arch}`;
  const pinned = JSON.parse(await readFile(new URL("../../vendor/native-runtime/manifest.json", import.meta.url), "utf8"));
  pinned.bundles = JSON.parse(await readFile(path.join(manifest, platform + ".json"), "utf8"));
  pinned.bundles[platform].url = pathToFileURL(path.join(manifest, `prism-native-${platform}.tar.gz`)).href;
  manifest = path.join(temporary, "manifest.json");
  await writeFile(manifest, JSON.stringify(pinned));
}
const projectRoot = path.join(temporary, "project");
await mkdir(projectRoot);
await writeFile(path.join(projectRoot, "retry.ts"), "export function retryRequest() { return 1; }\n");
await writeFile(path.join(projectRoot, "instructions.md"), "# Retry\n\nRepeat temporary network failures.\n");
const server = fileURLToPath(new URL("../../dist/server/mcp.mjs", import.meta.url));
const environment = { ...process.env, PRISM_REVIEW_APP: "off", PATH: "", PLUGIN_DATA: path.join(temporary, "cache"), CLAUDE_PROJECT_DIR: projectRoot };
delete environment.PRISM_NATIVE_ASSET_MANIFEST;
if (manifest) environment.PRISM_NATIVE_ASSET_MANIFEST = manifest;
delete environment.NODE_OPTIONS; delete environment.NODE_PATH;
let child, counter = 0;
const requests = new Map();
function start(offline = false) {
  const args = offline ? ["--import", "data:text/javascript,globalThis.fetch=async()=>{throw new Error('Offline smoke test')}", server] : [server];
  child = spawn(process.execPath, args, { cwd: projectRoot, env: environment, stdio: ["pipe", "pipe", "inherit"] });
  readline.createInterface({ input: child.stdout }).on("line", line => {
    const response = JSON.parse(line), pending = requests.get(response.id);
    requests.delete(response.id);
    if (response.error) pending.reject(Object.assign(new Error(response.error.message), { data: response.error.data }));
    else pending.resolve(response.result.structuredContent || response.result);
  });
  child.on("exit", () => { for (const request of requests.values()) request.reject(new Error("MCP exited.")); requests.clear(); });
}
function request(method, params) {
  return new Promise((resolve, reject) => { const id = ++counter; requests.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
}
const call = (name, args = {}) => request("tools/call", { name, arguments: { projectRoot, ...args } });
async function ready(name, args) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const result = await call(name, args);
    if (result.status !== "preparing") return result;
    await call("get_repository_intelligence_status", { waitMs: 30000 });
  }
  throw new Error("Native preparation did not finish.");
}
async function stop() { const done = new Promise(resolve => child.once("exit", resolve)); child.stdin.end(); await done; }
try {
  start();
  // The server starts preparation in the background as soon as it knows the project, so discovery can already see it running.
  assert.ok(["unprepared", "preparing"].includes((await call("discover_repository_intelligence")).status));
  const key = { initiative: "plans", slice: "demo" };
  const baseline = await call("capture_repository_snapshot", key);
  const cold = ready("search_repository_concepts", { snapshotId: baseline.snapshotId, query: "retryRequest", filters: { domains: ["code"] } });
  const begin = performance.now();
  assert.ok((await request("tools/list")).tools.some(tool => tool.name === "search_repository_concepts"));
  assert.ok(performance.now() - begin < 2000, "Discovery must stay responsive during preparation.");
  const found = await cold;
  assert.equal(found.status, "ready", JSON.stringify(found));
  assert.equal((await call("get_repository_intelligence_status")).versions.chunker, CHUNKER_VERSION);
  assert.ok(found.results.every(candidate => !Object.hasOwn(candidate, "embeddingText")));
  assert.equal(found.results[0].file, "retry.ts");
  assert.ok(Number.isFinite(found.results[0].cosineSimilarity));
  const retained = await ready("search_repository_concepts", { snapshotId: baseline.snapshotId, query: "total retry deadline", limit: 5 });
  assert.equal(retained.status, "ready"); assert.ok(retained.receiptId);
  const receipt = await call("get_conservation_evidence", { evidenceId: retained.receiptId, section: "candidates" });
  assert.equal(receipt.snapshotId, baseline.snapshotId); assert.equal(receipt.capabilities.semanticSearch, true);
  const live = await ready("search_repository_concepts", { query: "retryRequest", filters: { domains: ["code"] } });
  const plan = await ready("plan_repository_context", { task: "Change retryRequest", hints: { symbols: ["retryRequest"] }, expectedSnapshot: live.snapshot });
  assert.ok(plan.tokenEstimate.expected > 0, JSON.stringify(plan));
  const fit = await request("tools/call", { name: "evaluate_repository_fit", arguments: {
    session: { harness: "codex-cli", harnessVersion: "0.147.0", provider: "openai", model: "gpt-5.6-sol" },
    costs: { baseSessionContextTokens: 20000, featureDesignContextTokens: 10000, implementationReserveTokens: 90000 },
    tokenEstimate: { lower: plan.tokenEstimate.lower, expected: plan.tokenEstimate.expected, upper: plan.tokenEstimate.upper }
  } });
  assert.equal(fit.fit, "FIT");
  await stop(); start(true);
  const warm = await ready("search_repository_concepts", { query: "network failures", filters: { domains: ["instruction"] }, expectedSnapshot: live.snapshot });
  assert.equal(warm.status, "ready"); assert.equal(warm.indexRevision, live.indexRevision);
  assert.equal((await call("get_repository_intelligence_status")).versions.chunker, CHUNKER_VERSION);
  assert.equal(warm.results[0].file, "instructions.md");
  const retainedOffline = await ready("search_repository_concepts", { snapshotId: baseline.snapshotId, query: "total retry deadline", limit: 5 });
  assert.equal(retainedOffline.status, "ready"); assert.equal(retainedOffline.indexRevision, retained.indexRevision);
  const retryCandidate = retainedOffline.results.find(candidate => candidate.file === "retry.ts" && candidate.kind === "function");
  assert.ok(retryCandidate?.span, "The native parser must supply the function's exact source span.");
  await rename(path.join(projectRoot, "retry.ts"), path.join(projectRoot, "renamed.ts"));
  await assert.rejects(call("search_repository_concepts", { query: "retryRequest", expectedSnapshot: live.snapshot }), error => error.data?.code === "stale_snapshot");
  const renamed = await ready("search_repository_concepts", { query: "retryRequest" });
  assert.equal(renamed.results[0].file, "renamed.ts");
  assert.notEqual(renamed.snapshot, live.snapshot);
  const original = await ready("search_repository_concepts", { snapshotId: baseline.snapshotId, query: "retryRequest", filters: { domains: ["code"] } });
  assert.equal(original.results[0].file, "retry.ts", "Baseline search must never substitute renamed live source.");
  await rm(path.join(projectRoot, "renamed.ts")); await rm(path.join(projectRoot, "instructions.md"));
  await rm(path.join(projectRoot, ".prism"), { recursive: true, force: true });
  const empty = await ready("search_repository_concepts", { query: "retryRequest" });
  assert.equal(empty.status, "ready"); assert.deepEqual(empty.results, []);
  process.stdout.write(JSON.stringify({ platform: `${process.platform}-${process.arch}`, defaultManifest: manifest === null, mcp: true, numericNativeEstimate: plan.tokenEstimate.expected,
    fit: fit.fit, responsiveDiscovery: true, warmOffline: true, retainedSemanticReceipt: true, retainedOffline: true, baselineAfterRename: true, renameFreshness: true, deletionFreshness: true, emptyRepository: true }) + "\n");
} finally { if (child?.exitCode === null) await stop(); await rm(temporary, { recursive: true, force: true }); }
