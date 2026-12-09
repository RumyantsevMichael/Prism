import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { adrFile, artifactConfig, checkout, closeServers, commitFiles, eventually, exists, git, isolateGit, ok, refused, requirementFile, server, text, version, writeArtifact } from "./workspace-artifacts.mjs";
import { settled } from "./wait.mjs";

// The review app started in the test process, the checkouts it serves, and Git remotes that HTTPS and SSH spellings reach through insteadOf.
// A test file calls isolateGit before anything else, so every Git command and every Prism server shares one private Git configuration.
export { adrFile, artifactConfig, checkout, closeServers, commitFiles, eventually, exists, git, isolateGit, ok, refused, requirementFile, server, text, version, writeArtifact };

// Windows refuses to rename a folder while a running Git process holds a file in it, as a server's background fetch of a remote does for a moment,
// so a test that moves a remote away or back tries the rename again until that process lets go; any other failure is thrown at once.
const LOCKED = new Set(["EBUSY", "EPERM", "EACCES"]);
export async function moveFolder(from, to) {
  const failed = await settled(() => rename(from, to).then(() => null, (error) => { if (LOCKED.has(error.code)) throw error; return error; }), () => true, { timeout: 30000 });
  if (failed) throw failed;
}

export const sha16 = (value) => createHash("sha256").update(value).digest("hex").slice(0, 16);
/** The managed clone folder name of a store identity, and the workspace id of a store identity or of a checkout without a store. */
export const storeFolderId = (identity) => sha16(identity);
export const workspaceId = (identity) => sha16(`store:${identity}`);
export const projectWorkspaceId = (root) => sha16(`project:${root}`);
/** The Git blob hash of some bytes, as git hash-object gives it. */
export const blobOf = (bytes) => createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${Buffer.byteLength(bytes)}\0`), Buffer.from(bytes)])).digest("hex");

/** A folder for one test with the Prism application folder app inside it, removed after every server and sync has stopped. */
export async function place(context) {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-workspace-view-")));
  context.after(async () => {
    await closeServers();
    (await import("../../../dist/server/workflow/record-store-sync.mjs")).cancelRecordSyncs();
    await rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  return { parent, app: path.join(parent, "app"), sync: "on" };
}

/** Make Git reach target whenever a command names url, as a Git host or an SSH host alias would, replacing any earlier target of url. */
export function alias(url, target) {
  let listed = "";
  try { listed = git(os.tmpdir(), "config", "--global", "--get-regexp", "^url\\..*\\.insteadof$"); } catch { /* No alias is set yet. */ }
  for (const line of listed.split("\n").filter(Boolean)) {
    const separator = line.lastIndexOf(" ");
    if (line.slice(separator + 1) === url) git(os.tmpdir(), "config", "--global", "--fixed-value", "--unset-all", line.slice(0, separator), url);
  }
  git(os.tmpdir(), "config", "--global", "--add", `url.${target}.insteadOf`, url);
}

/**
 * A bare repository at <parent>/<name> whose main branch holds files, or no commit when files is null; branches maps other branch names to their own files on top of main.
 * Its upload-pack serves filtered clones, as Git hosts do.
 */
export async function bareRemote(parent, name, { files = { "README.md": "Prism store\n" }, branches = {} } = {}) {
  const bare = path.join(parent, name);
  git(parent, "init", "-q", "--bare", "-b", "main", bare);
  git(bare, "config", "uploadpack.allowFilter", "true");
  git(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
  if (files === null) return bare;
  const work = path.join(parent, `${name}.work`);
  git(parent, "clone", "-q", bare, work);
  git(work, "checkout", "-q", "-b", "main");
  await commitFiles(work, files, "main files");
  git(work, "push", "-q", "-u", "origin", "main");
  for (const [branch, own] of Object.entries(branches)) {
    git(work, "checkout", "-q", "-b", branch, "main");
    await commitFiles(work, own, `${branch} files`);
    git(work, "push", "-q", "origin", branch);
  }
  git(work, "checkout", "-q", "main");
  return bare;
}

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const mac = (key, value) => createHmac("sha256", key).update(value).digest("hex");

/** One HTTP request: { status, headers, body, json }, with json the parsed body or null. */
// A body names its length, as a browser's does: Node's client sends the body of a DELETE unframed, which the app reads as a malformed
// next request and answers by closing the keep-alive connection, so the request after it could find that connection reset.
// A test that blocks its event loop, as a synchronous Git command does, can send a request on a kept-alive connection whose idle time ran out meanwhile,
// which the app in this same process then closes, so a reset on a reused connection, which the app never read the request from, is sent once again on a connection of its own.
export async function request(url, options = {}) {
  try {
    return await requestOnce(url, options);
  } catch (error) {
    if (error.code !== "ECONNRESET" || !error.reusedSocket) throw error;
    return requestOnce(url, options, false);
  }
}

function requestOnce(url, { method = "GET", headers = {}, body } = {}, agent = undefined) {
  const payload = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  const framing = payload === undefined ? {} : { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(payload)) };
  return new Promise((resolve, reject) => {
    const outgoing = http.request(url, { method, agent, headers: { ...framing, ...headers } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* A page or plain text stays text. */ }
        resolve({ status: response.statusCode, headers: response.headers, body: text, json });
      });
    });
    outgoing.once("error", (error) => reject(Object.assign(error, { reusedSocket: outgoing.reusedSocket })));
    if (payload !== undefined) outgoing.write(payload);
    outgoing.end();
  });
}

/**
 * The review app in this process with the place's application folder: app, the started app; viewer, its viewer prefix URL without a trailing slash;
 * get, post, put, and del, requests below the viewer prefix that carry the write session once grant() took one; control(route, options), a signed control request;
 * register(root), a session's lease on a checkout; and grant(), which takes a write grant for the app's root and exchanges it for a write session.
 */
export async function startApp(context, where, options = {}) {
  process.env.PRISM_REVIEW_APP_DIR = where.app;
  const { startReviewApp } = await import("../../../dist/server/review/review-app-server.mjs");
  const app = await startReviewApp({ directory: where.app, ...options });
  context.after(() => app.close());
  const discovery = JSON.parse(await readFile(path.join(where.app, "review-app.json"), "utf8"));
  const viewer = app.viewerUrl.replace(/\/$/, "");
  const state = { headers: {} };
  const below = (route) => `${viewer}${route.startsWith("/") ? route : `/${route}`}`;
  const control = async (route, { method = "GET", body } = {}) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const nonce = randomBytes(16).toString("hex");
    const header = `${nonce}.${mac(discovery.controlToken, `${method}\n/control/${route}\n${nonce}\n${sha256(payload)}`)}`;
    return request(`http://127.0.0.1:${discovery.port}/control/${route}`, { method, headers: { "X-Prism-Control": header }, body: payload || undefined });
  };
  const handle = {
    app, viewer, discovery, control,
    get: (route, headers = {}) => request(below(route), { headers: { ...state.headers, ...headers } }),
    post: (route, body, headers = {}) => request(below(route), { method: "POST", body, headers: { ...state.headers, ...headers } }),
    put: (route, body, headers = {}) => request(below(route), { method: "PUT", body, headers: { ...state.headers, ...headers } }),
    del: (route, headers = {}) => request(below(route), { method: "DELETE", body: {}, headers: { ...state.headers, ...headers } }),
    async register(root, lease = `lease-${randomBytes(4).toString("hex")}`) {
      const answer = await control(`projects/${lease}`, { method: "PUT", body: { projectRoot: root } });
      assert.equal(answer.status, 200, answer.body);
      return answer.json;
    },
    async grant() {
      const presented = await control("present", { method: "POST", body: { open: true, acceptsGrant: true } });
      assert.equal(presented.status, 200, presented.body);
      assert.ok(presented.json.writeGrant, `the root present carries a write grant: ${presented.body}`);
      const exchanged = await request(below("/api/write-session"), { method: "POST", body: { grant: presented.json.writeGrant } });
      assert.equal(exchanged.status, 200, exchanged.body);
      state.headers = { "X-Prism-Write": exchanged.json.token };
      return state.headers;
    },
    async workspaces() {
      const listed = await handle.get("/api/workspaces");
      assert.equal(listed.status, 200, listed.body);
      return listed.json.workspaces;
    }
  };
  return handle;
}

/**
 * A store remote reached by the HTTPS URL https://example.invalid/<owner>/<name>.git, where owner is the test's own folder name, so no test reaches another test's remote.
 * It returns { bare, url, identity, owner, name }.
 */
export async function networkStore(where, name = "store", options = {}) {
  const bare = await bareRemote(where.parent, `${name}-remote.git`, options);
  const owner = path.basename(where.parent);
  const url = `https://example.invalid/${owner}/${name}.git`;
  alias(url, bare);
  return { bare, url, identity: `example.invalid/${owner}/${name}`, owner, name };
}

/** A checkout of a new repository that names store as its record store with sync on, registered in the store by one record read. */
// The server that made the read stops before the checkout is returned: Windows refuses to remove a folder that a running process works in,
// so a test that removes the checkout, as one whose checkout leaves the machine does, would otherwise fail with EBUSY.
export async function storeCheckout(context, where, name, store, options = {}) {
  const root = await checkout(where, name, { store, sync: "on", ...options });
  const reader = await server(context, where, root);
  ok(await reader.call("get_roadmap", {}));
  await reader.close();
  return root;
}

/** A clone of a bare remote at a new folder in the place, made over Git's transport as another machine's clone is; it returns the folder. */
// A clone from a local path copies the remote's object folder file by file, and that folder holds the quarantine of a push still being received,
// which Git removes once the push lands, so a background store push from this machine's servers could make the clone fail mid-copy.
export function anotherMachineClone(where, bare) {
  const work = path.join(where.parent, `push-${randomBytes(4).toString("hex")}`);
  git(where.parent, "clone", "-q", "--no-local", bare, work);
  return work;
}

/** Write a store file straight into a bare remote's main branch, as another machine's push would. */
export async function pushToRemote(where, bare, files, message = "another machine") {
  const work = anotherMachineClone(where, bare);
  await commitFiles(work, files, message);
  // This machine's servers push their own store writes in the background, so one can land between the clone and the push.
  // Another machine then does what Git asks of it: it rebases its commit onto the remote's new work, keeping its own version of a file both changed, and pushes again.
  // A push that lands while the remote updates main for another push is refused as a failed ref lock rather than a non-fast-forward, and is handled the same way.
  for (let attempt = 1; ; attempt += 1) {
    try {
      git(work, "push", "-q", "origin", "HEAD:main");
      break;
    } catch (error) {
      if (attempt >= 10 || !/\[(?:remote )?rejected\]|fetch first|non-fast-forward|cannot lock ref/.test(`${error.stderr ?? ""}${error.message}`)) throw error;
      git(work, "pull", "-q", "--rebase", "-X", "theirs", "origin", "main");
    }
  }
  await rm(work, { recursive: true, force: true });
}

/** Write a JSON file, making its folder. */
export async function writeJson(target, value) {
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`);
}
