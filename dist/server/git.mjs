// Generated from src/server/git.mts by scripts/native-build/compile.mjs.
import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
const MAX_BUFFER = 1024 * 1024;
const IDLE_MS = 2e3;
const ONE_BATCH = process.platform === "win32";
const CACHE_BYTES = 16 * 1024 * 1024;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const FOUND = /^([0-9a-f]{40}|[0-9a-f]{64}) (\S+) (\d+)$/;
const GLOBAL_WITH_VALUE = /* @__PURE__ */ new Set(["-c", "-C"]);
const GLOBAL_FLAGS = /* @__PURE__ */ new Set(["--literal-pathspecs", "--no-optional-locks", "--no-replace-objects", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs"]);
function locationOf(cwd, args) {
  let location = path.resolve(cwd ?? process.cwd());
  for (let index = 0; index < args.length && args[index].startsWith("-"); index += GLOBAL_WITH_VALUE.has(args[index]) ? 2 : 1) {
    if (args[index] === "-C" && args[index + 1] !== void 0) location = path.resolve(location, args[index + 1]);
  }
  return location;
}
function readOf(args, input) {
  let index = 0;
  while (index < args.length && args[index].startsWith("-")) {
    if (GLOBAL_WITH_VALUE.has(args[index])) index += 2;
    else if (GLOBAL_FLAGS.has(args[index])) index += 1;
    else return null;
  }
  if (index >= args.length) return null;
  const prefix = args.slice(0, index);
  const [command, ...rest] = args.slice(index);
  if (command === "cat-file") {
    if (rest.length === 1 && /^--batch(?:-check)?(?:=[^\n]*)?$/.test(rest[0]) && input !== void 0) {
      if (rest[0].startsWith("--batch=")) return null;
      const text = input.toString();
      const lines = text.split("\n");
      if (lines.at(-1) === "") lines.pop();
      if (lines.some((line) => line.includes("@{"))) return null;
      return { prefix, read: { kind: "batch", mode: rest[0], lines } };
    }
    if (input !== void 0 || rest.length !== 2 || rest[1].startsWith("-") || rest[1].includes("\n") || rest[1].includes("@{")) return null;
    const [option, spec] = rest;
    if (option === "-t") return { prefix, read: { kind: "info", spec, answer: "type" } };
    if (option === "-s") return { prefix, read: { kind: "info", spec, answer: "size" } };
    if (option === "-e") return { prefix, read: { kind: "info", spec, answer: "exists" } };
    if (option === "blob") return { prefix, read: { kind: "contents", spec, type: "blob" } };
    return null;
  }
  if (command === "rev-parse" && input === void 0) {
    const flags = rest.filter((arg) => arg.startsWith("-"));
    const names = rest.filter((arg) => !arg.startsWith("-"));
    const quiet = flags.filter((flag) => flag === "--quiet" || flag === "-q").length;
    if (names.length !== 1 || names[0].includes("\n") || names[0].includes("@{") || !flags.includes("--verify") || flags.length !== 1 + quiet) return null;
    return { prefix, read: { kind: "info", spec: names[0], answer: "id" } };
  }
  return null;
}
const cache = /* @__PURE__ */ new Map();
let cacheBytes = 0;
function cached(key) {
  const value = cache.get(key);
  if (value === void 0) return void 0;
  cache.delete(key);
  cache.set(key, value);
  return value;
}
function keep(key, value) {
  if (value.length > CACHE_BYTES / 4 || cache.has(key)) return;
  cache.set(key, value);
  cacheBytes += value.length + key.length;
  for (const [oldest, bytes] of cache) {
    if (cacheBytes <= CACHE_BYTES) break;
    cache.delete(oldest);
    cacheBytes -= bytes.length + oldest.length;
  }
}
class Reader {
  constructor(key, location, cwd, args, env, contents, onEnd) {
    this.key = key;
    this.location = location;
    this.cwd = cwd;
    this.args = args;
    this.env = env;
    this.contents = contents;
    this.onEnd = onEnd;
  }
  child = null;
  queue = [];
  buffer = Buffer.alloc(0);
  idle = null;
  ended = false;
  // With ONE_BATCH: whether the reader takes no more requests, and the requests answered while it waits for its process to exit.
  sealed = false;
  answered = [];
  /** The answer lines and bytes of the input lines, or null when the reader failed or took longer than timeoutMs. */
  ask(lines, timeoutMs) {
    if (this.ended || this.sealed || !this.child && !this.start()) return Promise.resolve(null);
    if (this.idle) {
      clearTimeout(this.idle);
      this.idle = null;
    }
    this.hold(true);
    return new Promise((resolve) => {
      const pending = { lines, contents: this.contents, answers: [], resolve, timer: null };
      if (timeoutMs > 0) pending.timer = setTimeout(() => this.end(), timeoutMs);
      this.queue.push(pending);
      this.child.stdin.write(lines.map((line) => `${line}
`).join(""));
      if (ONE_BATCH && this.queue.length === 1 && this.answered.length === 0) setImmediate(() => this.seal());
      if (lines.length === 0) this.settle();
    });
  }
  /** Keeps the process alive while a request waits, and lets it end without the reader's process once none waits. */
  hold(waiting) {
    const child = this.child;
    if (!child) return;
    for (const handle of [child, child.stdin, child.stdout]) {
      if (waiting) handle?.ref?.();
      else handle?.unref?.();
    }
  }
  /** Takes no more requests and ends the process's input, so it exits once it has answered the requests it has. */
  seal() {
    if (this.sealed || this.ended || !this.child) return;
    this.sealed = true;
    this.onEnd(this);
    try {
      this.child.stdin.end();
    } catch {
      this.end();
    }
  }
  start() {
    let child;
    try {
      child = spawn("git", this.args, { cwd: this.cwd, env: this.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch {
      this.end();
      return false;
    }
    this.child = child;
    const failed = () => {
      if (this.child === child) this.end();
    };
    child.on("error", failed);
    child.on("close", failed);
    child.stdin.on("error", failed);
    child.stdout.on("data", (chunk) => {
      if (this.child !== child) return;
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      this.settle();
    });
    return true;
  }
  /** Takes each whole answer from the output for the oldest request, and answers each request whose lines all have answers. */
  settle() {
    for (; ; ) {
      const pending = this.queue[0];
      if (!pending) break;
      while (pending.answers.length < pending.lines.length) {
        const end = this.buffer.indexOf(10);
        if (end < 0) return;
        const head = this.buffer.subarray(0, end);
        if (!pending.contents) {
          pending.answers.push(Buffer.from(head));
          this.buffer = this.buffer.subarray(end + 1);
          continue;
        }
        const found = FOUND.exec(head.toString("latin1"));
        if (!found) {
          pending.answers.push(Buffer.from(head));
          this.buffer = this.buffer.subarray(end + 1);
          continue;
        }
        const size = Number(found[3]);
        if (this.buffer.length < end + 1 + size + 1) return;
        pending.answers.push(Buffer.from(this.buffer.subarray(0, end + 1 + size + 1)));
        this.buffer = this.buffer.subarray(end + 1 + size + 1);
      }
      this.queue.shift();
      if (pending.timer) clearTimeout(pending.timer);
      if (ONE_BATCH) this.answered.push(pending);
      else pending.resolve(pending.answers);
    }
    if (this.queue.length === 0 && this.child && !ONE_BATCH) {
      this.hold(false);
      this.idle ??= setTimeout(() => this.end(), IDLE_MS);
      this.idle.unref();
    }
  }
  /** Ends the process, gives each answered request its answers, and answers every request still waiting with null, so each runs as its own process. */
  end() {
    this.ended = true;
    if (this.idle) {
      clearTimeout(this.idle);
      this.idle = null;
    }
    const child = this.child;
    this.child = null;
    this.buffer = Buffer.alloc(0);
    if (child) {
      try {
        child.stdin?.end();
      } catch {
      }
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    for (const pending of this.answered.splice(0)) pending.resolve(pending.answers);
    const waiting = this.queue.splice(0);
    for (const pending of waiting) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.onEnd(this);
  }
}
const readers = /* @__PURE__ */ new Map();
function environmentKey(env) {
  const hash = createHash("sha256");
  for (const name of Object.keys(env).sort()) if (env[name] !== void 0) hash.update(`${name}=${env[name]}\0`);
  return hash.digest("hex");
}
function readerFor(cwd, prefix, mode, env) {
  const key = JSON.stringify([cwd ?? process.cwd(), prefix, mode, environmentKey(env)]);
  let reader = readers.get(key);
  if (!reader) {
    reader = new Reader(key, locationOf(cwd, prefix), cwd, [...prefix, "cat-file", mode], env, mode === "--batch", (ended) => {
      if (readers.get(ended.key) === ended) readers.delete(ended.key);
    });
    readers.set(key, reader);
  }
  return reader;
}
async function readObject(cwd, prefix, env, spec, contents, timeoutMs) {
  const key = `${locationOf(cwd, prefix)}\0${contents ? "contents" : "info"}\0${spec}`;
  if (OBJECT_ID.test(spec)) {
    const kept = cached(key);
    if (kept) return kept;
  }
  const answers = await readerFor(cwd, prefix, contents ? "--batch" : "--batch-check", env).ask([spec], timeoutMs);
  const answer = answers?.[0];
  if (!answer || !FOUND.test(answer.subarray(0, Math.max(0, answer.indexOf(10) < 0 ? answer.length : answer.indexOf(10))).toString("latin1"))) return null;
  if (OBJECT_ID.test(spec)) keep(key, answer);
  return answer;
}
async function answerRead(read, cwd, prefix, env, timeoutMs, maxBuffer) {
  if (read.kind === "batch") {
    const answers = await readerFor(cwd, prefix, read.mode, env).ask(read.lines, timeoutMs);
    if (!answers) return null;
    const output = Buffer.concat(answers.map((answer2) => read.mode === "--batch" && FOUND.test(answer2.subarray(0, answer2.indexOf(10) < 0 ? answer2.length : answer2.indexOf(10)).toString("latin1")) ? answer2 : Buffer.concat([answer2, Buffer.from("\n")])));
    return output.length > maxBuffer ? null : output;
  }
  const answer = await readObject(cwd, prefix, env, read.spec, read.kind === "contents", timeoutMs);
  if (!answer) return null;
  const newline = answer.indexOf(10);
  const [, id, type, size] = FOUND.exec(answer.subarray(0, newline < 0 ? answer.length : newline).toString("latin1"));
  if (read.kind === "contents") {
    if (type !== read.type || Number(size) > maxBuffer) return null;
    return answer.subarray(newline + 1, newline + 1 + Number(size));
  }
  if (read.answer === "exists") return Buffer.alloc(0);
  return Buffer.from(`${read.answer === "type" ? type : read.answer === "size" ? size : id}
`);
}
const decoded = (bytes, encoding) => encoding === "buffer" ? bytes : bytes.toString(encoding);
function runProcess(args, options, callback) {
  const { input, ...rest } = options;
  const child = execFile("git", args, { ...rest, encoding: options.encoding ?? "utf8", maxBuffer: options.maxBuffer ?? MAX_BUFFER, windowsHide: true }, callback);
  child.stdin?.on("error", () => {
  });
  if (input !== void 0) child.stdin.end(input);
  return child;
}
function execGit(args, options, callback) {
  const read = readOf(args, options.input);
  if (!read) {
    if (process.platform === "win32") closeGitReaders(locationOf(options.cwd, args));
    runProcess(args, options, callback);
    return;
  }
  const env = options.env ?? process.env;
  answerRead(read.read, options.cwd, read.prefix, env, options.timeout ?? 0, options.maxBuffer ?? MAX_BUFFER).then((output) => {
    if (output === null) runProcess(args, options, callback);
    else callback(null, decoded(output, options.encoding ?? "utf8"), decoded(Buffer.alloc(0), options.encoding ?? "utf8"));
  }, () => runProcess(args, options, callback));
}
function execGitAsync(args, options = {}) {
  return new Promise((resolve, reject) => {
    execGit(args, options, ((error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    }));
  });
}
function spawnGit(args, options = {}) {
  if (process.platform === "win32") closeGitReaders(locationOf(typeof options.cwd === "string" ? options.cwd : void 0, args));
  return spawn("git", args, { ...options, windowsHide: true });
}
function closeGitReaders(folder) {
  const location = folder === void 0 ? void 0 : path.resolve(folder);
  for (const reader of [...readers.values()]) {
    if (location === void 0 || reader.location === location || reader.location.startsWith(`${location}${path.sep}`)) reader.end();
  }
}
function openGitReaders() {
  return readers.size;
}
export {
  closeGitReaders,
  execGit,
  execGitAsync,
  openGitReaders,
  spawnGit
};
