// The one place where Prism's servers start Git.
//
// Starting a process is slow, on Windows above all, and a server that starts one Git process for each record, file, or branch it reads
// spends its time starting processes: hundreds a second on a store of a few hundred records.
// So a command here that only reads one object, or a list of objects through cat-file --batch or --batch-check, is answered by a cat-file process
// that stays open for its repository and answers one request after another, and an object's answer is kept by its object id, which names content that never changes.
// Every other command starts its own Git process, as execFile and spawn would.
// A long-running cat-file sees each commit, ref update, packed ref, and repack that another Git process makes, so its answers match a new process's.
//
// The reader answers only what it finds: a command whose object is missing, ambiguous, or of another type runs as its own process,
// so its exit code and error text are Git's own.

import { spawn, execFile, type ChildProcess, type ChildProcessWithoutNullStreams, type ExecFileException, type SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

/** The options of a Git command: execFile's, and input, which is written to the command's standard input. */
export interface GitOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  maxBuffer?: number;
  encoding?: BufferEncoding | "buffer";
  input?: string | Buffer;
}
type Output = string | Buffer;
type Callback = (error: ExecFileException | null, stdout: Output, stderr: Output) => void;

const MAX_BUFFER = 1024 * 1024;
// A reader with no request for this long ends, so it holds no repository's files open longer than its reads need.
const IDLE_MS = 2000;
// Windows refuses to remove or rename a folder that a running process works in or holds a file of, and Git cannot repack it then.
// So on Windows a reader takes only the requests made before the event loop turns, ends its input, and answers them once its process has exited:
// reads made together share one process, and no process outlives the reads it answers.
const ONE_BATCH = process.platform === "win32";
// The object answers kept, by the bytes they hold, for each repository: an object id names the same content in each,
// but whether a repository holds the object is its own, as cat-file -e asks.
const CACHE_BYTES = 16 * 1024 * 1024;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const FOUND = /^([0-9a-f]{40}|[0-9a-f]{64}) (\S+) (\d+)$/;

// Global options that may stand before cat-file or rev-parse and that a reader started with the same options honors the same way.
const GLOBAL_WITH_VALUE = new Set(["-c", "-C"]);
const GLOBAL_FLAGS = new Set(["--literal-pathspecs", "--no-optional-locks", "--no-replace-objects", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs"]);

/** The folder that a command's -C options and working directory name, by which readers of one repository are found and ended. */
function locationOf(cwd: string | undefined, args: string[]) {
  let location = path.resolve(cwd ?? process.cwd());
  for (let index = 0; index < args.length && args[index].startsWith("-"); index += GLOBAL_WITH_VALUE.has(args[index]) ? 2 : 1) {
    if (args[index] === "-C" && args[index + 1] !== undefined) location = path.resolve(location, args[index + 1]);
  }
  return location;
}

/** A read that a reader answers: info is an object's id, type, and size, contents is its bytes, and batch passes input lines to a reader of that mode. */
type Read =
  | { kind: "info"; spec: string; answer: "type" | "size" | "exists" | "id" }
  | { kind: "contents"; spec: string; type: string }
  | { kind: "batch"; mode: string; lines: string[] };

/** The read a command asks for, or null when the command does more than read objects and so runs as its own process. */
function readOf(args: string[], input: string | Buffer | undefined): { prefix: string[]; read: Read } | null {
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
    if (rest.length === 1 && /^--batch(?:-check)?(?:=[^\n]*)?$/.test(rest[0]) && input !== undefined) {
      // A --batch with a format has no size to tell where an object's bytes end, so only --batch-check takes one.
      if (rest[0].startsWith("--batch=")) return null;
      const text = input.toString();
      const lines = text.split("\n");
      if (lines.at(-1) === "") lines.pop();
      // A name with @{ can make cat-file stop with an error, as for a branch without an upstream, which would end the reader that other reads share.
      if (lines.some((line) => line.includes("@{"))) return null;
      return { prefix, read: { kind: "batch", mode: rest[0], lines } };
    }
    if (input !== undefined || rest.length !== 2 || rest[1].startsWith("-") || rest[1].includes("\n") || rest[1].includes("@{")) return null;
    const [option, spec] = rest;
    if (option === "-t") return { prefix, read: { kind: "info", spec, answer: "type" } };
    if (option === "-s") return { prefix, read: { kind: "info", spec, answer: "size" } };
    if (option === "-e") return { prefix, read: { kind: "info", spec, answer: "exists" } };
    if (option === "blob") return { prefix, read: { kind: "contents", spec, type: "blob" } };
    return null;
  }
  if (command === "rev-parse" && input === undefined) {
    const flags = rest.filter((arg) => arg.startsWith("-"));
    const names = rest.filter((arg) => !arg.startsWith("-"));
    const quiet = flags.filter((flag) => flag === "--quiet" || flag === "-q").length;
    if (names.length !== 1 || names[0].includes("\n") || names[0].includes("@{") || !flags.includes("--verify") || flags.length !== 1 + quiet) return null;
    return { prefix, read: { kind: "info", spec: names[0], answer: "id" } };
  }
  return null;
}

/** Answers kept by object id, bounded by their bytes, the oldest dropped first. */
const cache = new Map<string, Buffer>();
let cacheBytes = 0;
function cached(key: string) {
  const value = cache.get(key);
  if (value === undefined) return undefined;
  cache.delete(key);
  cache.set(key, value);
  return value;
}
function keep(key: string, value: Buffer) {
  if (value.length > CACHE_BYTES / 4 || cache.has(key)) return;
  cache.set(key, value);
  cacheBytes += value.length + key.length;
  for (const [oldest, bytes] of cache) {
    if (cacheBytes <= CACHE_BYTES) break;
    cache.delete(oldest);
    cacheBytes -= bytes.length + oldest.length;
  }
}

interface Pending { lines: string[]; contents: boolean; answers: Buffer[]; resolve: (answers: Buffer[] | null) => void; timer: NodeJS.Timeout | null }

/** One cat-file process of one mode for one repository, its environment, and its global options, answering requests in order. */
class Reader {
  private child: ChildProcess | null = null;
  private queue: Pending[] = [];
  private buffer: Buffer = Buffer.alloc(0);
  private idle: NodeJS.Timeout | null = null;
  private ended = false;
  // With ONE_BATCH: whether the reader takes no more requests, and the requests answered while it waits for its process to exit.
  sealed = false;
  private answered: Pending[] = [];
  constructor(readonly key: string, readonly location: string, private readonly cwd: string | undefined, private readonly args: string[], private readonly env: NodeJS.ProcessEnv, private readonly contents: boolean, private readonly onEnd: (reader: Reader) => void) {}

  /** The answer lines and bytes of the input lines, or null when the reader failed or took longer than timeoutMs. */
  ask(lines: string[], timeoutMs: number): Promise<Buffer[] | null> {
    if (this.ended || this.sealed || (!this.child && !this.start())) return Promise.resolve(null);
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    this.hold(true);
    return new Promise((resolve) => {
      const pending: Pending = { lines, contents: this.contents, answers: [], resolve, timer: null };
      if (timeoutMs > 0) pending.timer = setTimeout(() => this.end(), timeoutMs);
      this.queue.push(pending);
      this.child!.stdin!.write(lines.map((line) => `${line}\n`).join(""));
      if (ONE_BATCH && this.queue.length === 1 && this.answered.length === 0) setImmediate(() => this.seal());
      if (lines.length === 0) this.settle();
    });
  }

  /** Keeps the process alive while a request waits, and lets it end without the reader's process once none waits. */
  private hold(waiting: boolean) {
    const child = this.child;
    if (!child) return;
    for (const handle of [child, child.stdin, child.stdout] as unknown as { ref?: () => void; unref?: () => void }[]) {
      if (waiting) handle?.ref?.();
      else handle?.unref?.();
    }
  }

  /** Takes no more requests and ends the process's input, so it exits once it has answered the requests it has. */
  private seal() {
    if (this.sealed || this.ended || !this.child) return;
    this.sealed = true;
    this.onEnd(this);
    try { this.child.stdin!.end(); } catch { this.end(); }
  }

  private start() {
    let child: ChildProcess;
    try {
      child = spawn("git", this.args, { cwd: this.cwd, env: this.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch {
      this.end();
      return false;
    }
    this.child = child;
    const failed = () => { if (this.child === child) this.end(); };
    child.on("error", failed);
    // close comes after exit and after the last of the output, so every answer the process wrote is read before the reader ends.
    child.on("close", failed);
    child.stdin!.on("error", failed);
    child.stdout!.on("data", (chunk: Buffer) => {
      if (this.child !== child) return;
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      this.settle();
    });
    return true;
  }

  /** Takes each whole answer from the output for the oldest request, and answers each request whose lines all have answers. */
  private settle() {
    for (;;) {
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
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const child = this.child;
    this.child = null;
    this.buffer = Buffer.alloc(0);
    if (child) {
      try { child.stdin?.end(); } catch {}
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

const readers = new Map<string, Reader>();

function environmentKey(env: NodeJS.ProcessEnv) {
  const hash = createHash("sha256");
  for (const name of Object.keys(env).sort()) if (env[name] !== undefined) hash.update(`${name}=${env[name]}\0`);
  return hash.digest("hex");
}

function readerFor(cwd: string | undefined, prefix: string[], mode: string, env: NodeJS.ProcessEnv) {
  const key = JSON.stringify([cwd ?? process.cwd(), prefix, mode, environmentKey(env)]);
  let reader = readers.get(key);
  if (!reader) {
    reader = new Reader(key, locationOf(cwd, prefix), cwd, [...prefix, "cat-file", mode], env, mode === "--batch", (ended) => { if (readers.get(ended.key) === ended) readers.delete(ended.key); });
    readers.set(key, reader);
  }
  return reader;
}

/** The bytes of one object's answer from a reader, kept by object id when the request named the object by its id, or null when the reader did not find it. */
async function readObject(cwd: string | undefined, prefix: string[], env: NodeJS.ProcessEnv, spec: string, contents: boolean, timeoutMs: number) {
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

/** The output of a read that a reader answered, or null when the command must run as its own process. */
async function answerRead(read: Read, cwd: string | undefined, prefix: string[], env: NodeJS.ProcessEnv, timeoutMs: number, maxBuffer: number): Promise<Buffer | null> {
  if (read.kind === "batch") {
    const answers = await readerFor(cwd, prefix, read.mode, env).ask(read.lines, timeoutMs);
    if (!answers) return null;
    const output = Buffer.concat(answers.map((answer) => read.mode === "--batch" && FOUND.test(answer.subarray(0, answer.indexOf(10) < 0 ? answer.length : answer.indexOf(10)).toString("latin1")) ? answer : Buffer.concat([answer, Buffer.from("\n")])));
    return output.length > maxBuffer ? null : output;
  }
  const answer = await readObject(cwd, prefix, env, read.spec, read.kind === "contents", timeoutMs);
  if (!answer) return null;
  const newline = answer.indexOf(10);
  const [, id, type, size] = FOUND.exec(answer.subarray(0, newline < 0 ? answer.length : newline).toString("latin1"))!;
  if (read.kind === "contents") {
    if (type !== read.type || Number(size) > maxBuffer) return null;
    return answer.subarray(newline + 1, newline + 1 + Number(size));
  }
  if (read.answer === "exists") return Buffer.alloc(0);
  return Buffer.from(`${read.answer === "type" ? type : read.answer === "size" ? size : id}\n`);
}

const decoded = (bytes: Buffer, encoding: BufferEncoding | "buffer") => encoding === "buffer" ? bytes : bytes.toString(encoding);

/** Runs Git as its own process, like execFile, writing input to its standard input. */
function runProcess(args: string[], options: GitOptions, callback: Callback) {
  const { input, ...rest } = options;
  const child = execFile("git", args, { ...rest, encoding: (options.encoding ?? "utf8") as BufferEncoding, maxBuffer: options.maxBuffer ?? MAX_BUFFER, windowsHide: true }, callback as never);
  child.stdin?.on("error", () => {});
  if (input !== undefined) child.stdin!.end(input);
  return child;
}

/**
 * Runs a Git command with execFile's options and callback, and answers a command that only reads objects from the repository's reader.
 * options.input is written to the command's standard input.
 */
export function execGit(args: string[], options: GitOptions & { encoding: "buffer" }, callback: (error: ExecFileException | null, stdout: Buffer, stderr: Buffer) => void): void;
export function execGit(args: string[], options: GitOptions, callback: (error: ExecFileException | null, stdout: string, stderr: string) => void): void;
export function execGit(args: string[], options: GitOptions, callback: (error: ExecFileException | null, stdout: any, stderr: any) => void): void {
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

/** execGit as a promise of { stdout, stderr }, rejecting as promisify(execFile) does, with the error's stdout and stderr. */
export function execGitAsync(args: string[], options: GitOptions & { encoding: "buffer" }): Promise<{ stdout: Buffer; stderr: Buffer }>;
export function execGitAsync(args: string[], options?: GitOptions): Promise<{ stdout: string; stderr: string }>;
export function execGitAsync(args: string[], options: GitOptions = {}): Promise<{ stdout: Output; stderr: Output }> {
  return new Promise((resolve, reject) => {
    execGit(args, options, ((error: ExecFileException | null, stdout: Output, stderr: Output) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    }) as Callback);
  });
}

/** Starts Git as its own process with spawn's options, for a command whose output a caller streams; it never goes to a reader. */
export function spawnGit(args: string[], options: SpawnOptions = {}): ChildProcessWithoutNullStreams {
  if (process.platform === "win32") closeGitReaders(locationOf(typeof options.cwd === "string" ? options.cwd : undefined, args));
  return spawn("git", args, { ...options, windowsHide: true }) as ChildProcessWithoutNullStreams;
}

/**
 * Ends the readers of a folder and the folders below it, or every reader without one, so no reader holds the repository's files open,
 * as before a folder is removed or renamed on Windows; a later read starts a new reader.
 */
export function closeGitReaders(folder?: string) {
  const location = folder === undefined ? undefined : path.resolve(folder);
  for (const reader of [...readers.values()]) {
    if (location === undefined || reader.location === location || reader.location.startsWith(`${location}${path.sep}`)) reader.end();
  }
}

/** How many readers are open, for tests. */
export function openGitReaders() {
  return readers.size;
}
