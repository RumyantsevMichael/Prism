// The branch model of one code clone: for each branch, the branch it most likely started from, where it forked, how many files it changes,
// when it last moved, and who committed to it, read from commits and trees alone, so no file's contents are fetched.
// Git records no branch that a branch started from, so the base is inferred: unowned branches, branches that receive merges, and branches that others were built on rank as bases.
// Every Git command names a commit, never a branch name, so a branch named like an option never reaches Git as one.
//
// The work grows with the number of branches times a constant: each branch is compared with the default branch, with the branches at the nearest tip of its first-parent history,
// with the first CANDIDATES branches of the ranking, and, when a slice owns it, with the CANDIDATES owned branches ranked nearest before it, and only those counts are held.
// Branches at one tip tie on every count, so of those candidates each tip weighs only its earliest ranked branch, however many branches point at it.
// The commits that the default branch lacks are walked once for each group of WALK_TIPS branches, which gives each branch its own commits and merges that the default branch lacks and its nearest tip,
// following its first-parent history only through those commits, and its count against that nearest tip excludes it, so no count walks a history that the branches of one group share more than once,
// and a chain of branches each built on the one before costs each branch only its own commits.
// The ranking and the base choice run without recursion and give way to the server's other work after at most TURN branches.
// All Git work runs in a background read, one at a time per clone, that a newer set of tips supersedes, and the answers are kept for their tips and default branch,
// one for each of the latest few sets of owners, so a request with its answer ready does no work that grows faster than the number of branches.

import { createHash } from "node:crypto";

const BRANCHES = "refs/heads/";
// How many Git commands of one model run at a time: on a busy machine more of them finish a read hardly sooner,
// while each takes a share of the processor that the server's other requests then wait for.
const PARALLEL = 2;
// How many of the first ranked branches, and of the owned branches ranked nearest before an owned branch, are a branch's candidate bases.
const CANDIDATES = 32;
// How many branches the ranking or the base choice handles before it gives way to the server's other work.
const TURN = 500;
// The longest author name that a branch's people hold as it is; a longer one is held as 12 bytes of its digest.
const NAME_KEPT = 20;
// How many sets of owners a clone's reader keeps a ready answer for, at most one model of the clone's branches each.
const ANSWERS = 8;

// A UTF-16 unit as it sorts in code-point order: a surrogate, which only a character above U+FFFF holds, sorts after every unit from U+E000 to U+FFFF.
const pointOrder = (unit: number) => (unit >= 0xe000 ? unit - 0x800 : unit >= 0xd800 ? unit + 0x2000 : unit);

/** Compare two names in code-point order, the order in which Git lists refs, rather than JavaScript's order of UTF-16 units. */
export function byCodePoint(left: string, right: string) {
  const shorter = Math.min(left.length, right.length);
  for (let at = 0; at < shorter; at += 1) {
    const a = left.charCodeAt(at);
    const b = right.charCodeAt(at);
    if (a !== b) return pointOrder(a) - pointOrder(b);
  }
  return left.length - right.length;
}
const byText = byCodePoint;
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

// A Git runner, which hands each output line to line as it arrives when it can, answering streamed true, and stops Git once line answers false.
// A streamed line longer than the runner keeps reaches line as a NUL and a digest of it, which no line of Git's output holds.
// input, when given, is written to Git's standard input.
type Git = (args: string[], options?: { line?: (line: string) => boolean; maxRecord?: number; input?: string }) => Promise<{ ok: boolean; text: string; stdout: Buffer; streamed?: boolean }>;
type Live = () => boolean;

/** Thrown by a read that a newer request superseded, so it stops before its next Git command. */
export class Superseded extends Error {}

const stopUnless = (live: Live) => {
  if (!live()) throw new Superseded("a newer read superseded this one");
};

// Map items through an async function with at most limit calls running at once, keeping their order, and stopping before the next call once live() is false.
async function mapLimit<T, R>(items: T[], limit: number, action: (item: T, index: number) => Promise<R>, live: Live = () => true): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      stopUnless(live);
      const index = next++;
      results[index] = await action(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const count = async (git: Git, args: string[]) => {
  const counted = await git(["rev-list", "--count", ...args]);
  return counted.ok ? Number(counted.text) : 0;
};

const lines = (text: string) => text.split("\n").filter(Boolean);

// Hand each line of a Git command's output to take in order until take answers false, as the lines arrive when the runner streams them, so no line after that is read.
async function eachLine(git: Git, args: string[], take: (line: string) => boolean, { maxRecord, input }: { maxRecord?: number; input?: string } = {}) {
  let going = true;
  const listed = await git(args, { line: (line) => (going = going && (!line || take(line))), ...(maxRecord ? { maxRecord } : {}), ...(input !== undefined ? { input } : {}) });
  if (!listed.streamed && listed.ok) for (const line of lines(listed.text)) if (!take(line)) break;
  return listed.ok;
}

/** The key of a clone's branch tips and default branch, from its HEAD ref and its branches as { name, commit } in name order, which a newer fetch changes. */
export const tipsKeyOf = (headRef: string, branches: { name: string; commit: string }[]) => [headRef, ...branches.map((branch) => `${branch.name}\0${branch.commit}`)].join("\n");

// The paths that differ between two commits, read from their trees alone, with a rename as a removal and an addition,
// each with its object at from and at to, or null where that commit holds nothing at the path.
async function changedBlobs(git: Git, from: string, to: string) {
  const changed = new Map<string, [string | null, string | null]>();
  if (from === to) return changed;
  const listed = await git(["diff-tree", "-r", "-z", "--no-renames", "--raw", "--no-abbrev", from, to]);
  const fields = listed.ok ? listed.stdout.toString("utf8").split("\0") : [];
  const object = (value: string) => (/^0+$/.test(value) ? null : value);
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, , before, after] = fields[index].split(" ");
    if (before === undefined || after === undefined || !fields[index + 1]) continue;
    changed.set(fields[index + 1], [object(before), object(after)]);
  }
  return changed;
}

// The longest line of a walk below that a streamed runner keeps: a commit and its parents, so only an octopus merge of over 1.6 million parents passes it,
// and a longer line, which reaches the walk as a digest without its parents, fails the read rather than drop what that commit reaches.
const WALK_LINE = 64 * 1024 * 1024;
// How many tips one walk follows: each walk is its own Git command, handed at most this many tips, since Git's own limited walk grows with the square of the tips it starts from,
// and the set of tips that the walk keeps for a pending commit holds at most WALK_TIPS bits, so a walk holds at most WALK_TIPS / 8 bytes for each pending commit.
const WALK_TIPS = 8192;

// A set of tip positions of one walk as a bit array that commits share while no tip joins it, with the commits and merges counted for every tip that it holds,
// the author names of those commits when the walk reads them, and how many pending commits hold it.
type Reach = { bits: Uint32Array; commits: number; merges: number; names: Set<string> | null; holders: number };

// How a branch's people hold an author name: as it is up to NAME_KEPT characters, and otherwise as 12 bytes of its digest, which no name can equal because no author name holds a NUL.
const nameKey = (name: string) => (name.length <= NAME_KEPT ? name : `\0${createHash("sha1").update(name).digest().toString("base64", 0, 12)}`);

/**
 * What a walk from the default branch also gives each tip, by tip position, so that a branch based on the default branch or on its nearest tip needs no Git command of its own:
 * ownOfNearest, own(tip, its nearest tip), and nearNames, the author names of those commits, both held only where nearValid is 1;
 * fork, its merge base with the default branch, null when they share no commit, or undefined where the walk cannot tell it, as when the tip reaches more than one commit that the default branch holds;
 * names, the author names of the commits that the default branch lacks; and author, the author of the tip's own commit when the default branch lacks it.
 */
type Sides = { ownOfNearest: Uint32Array; nearValid: Uint8Array; fork: (string | null | undefined)[]; names: (Set<string> | undefined)[]; nearNames: (Set<string> | undefined)[]; author: (string | undefined)[] };

/**
 * Walks of the commits that each tip holds and the commit negative lacks, children before parents, which give every tip, by tip position, own(tip, negative) in own,
 * and, when merges and nearest are given, its merge commits that negative lacks and the position of its nearest tip, the first commit of its first-parent history
 * after itself that is a tip and that negative lacks, or -1, and, when sides are given with them, what Sides holds.
 * The tips are walked WALK_TIPS at a time, each walk its own Git command handed those tips from the facts' own listing on its standard input, so every count reads
 * the tips that the facts listed, whatever a fetch moves meanwhile, and a newer read stops the walks between and within them.
 * Each commit of one walk is read once however many of its tips hold it, so branches that share a history through merges never walk it again each, and a first-parent history
 * is followed only through commits that negative lacks, up to its nearest tip. As Git's ahead-behind does, a walk keeps the set of its tips that reach each pending commit,
 * shared by the commits of one line of history, and a commit or merge counts once for the set that reaches it, which its tips take when no pending commit holds that set any more.
 * A tip's count against its nearest tip takes only the sets without that tip, and holds once every commit that negative holds and the tip reaches is also reached by its nearest tip,
 * so no commit outside the walk separates them; the commits that negative holds and a walk reaches are the pending commits left at its end,
 * and a tip that reaches exactly one of them forks from negative there, since every commit that both hold is reached through it.
 * It throws Superseded once live() is false, also when it stopped a listing, so a stopped walk never counts as whole, and an Error when Git could not list a walk
 * or listed a line longer than WALK_LINE, which a later read tries again.
 */
async function walkTips(git: Git, negative: string, tips: string[], tipIndex: Map<string, number>, live: Live,
  { own, merges, nearest, sides }: { own: Uint32Array; merges?: Uint32Array; nearest?: Int32Array; sides?: Sides }) {
  for (let from = 0; from < tips.length; from += WALK_TIPS) {
    stopUnless(live);
    const batch = tips.slice(from, from + WALK_TIPS);
    const words = Math.ceil(batch.length / 32);
    const pending = new Map<string, { reach: Reach | null; seekers: number[] | null }>();
    const holds = (reach: Reach, row: number) => row >= from && row < from + batch.length && (reach.bits[(row - from) >>> 5] & (1 << ((row - from) & 31))) !== 0;
    const rowsOf = function* (reach: Reach) {
      for (let word = 0; word < words; word += 1) {
        for (let bits = reach.bits[word]; bits; bits &= bits - 1) yield from + word * 32 + 31 - Math.clz32(bits & -bits);
      }
    };
    const release = (reach: Reach | null) => {
      if (!reach || --reach.holders > 0 || !(reach.commits || reach.merges)) return;
      for (const row of rowsOf(reach)) {
        own[row] += reach.commits;
        if (merges) merges[row] += reach.merges;
        if (!sides) continue;
        if (reach.names) {
          const names = (sides.names[row] ??= new Set());
          for (const name of reach.names) names.add(name);
        }
        // A nearest tip not found yet is not listed yet, so no set holds it.
        if (nearest![row] < 0 || !holds(reach, nearest![row])) {
          sides.ownOfNearest[row] += reach.commits;
          if (reach.names) {
            const names = (sides.nearNames[row] ??= new Set());
            for (const name of reach.names) names.add(name);
          }
        }
      }
    };
    const hold = (reach: Reach) => {
      reach.holders += 1;
      return reach;
    };
    // A set that no other commit holds and that counted nothing yet is changed in place, and otherwise copied, so no tip takes a count made before it joined.
    const ownSet = (reach: Reach | null) => {
      if (reach && reach.holders === 1 && !reach.commits && !reach.merges) return reach;
      const made: Reach = { bits: reach ? reach.bits.slice() : new Uint32Array(words), commits: 0, merges: 0, names: null, holders: 1 };
      release(reach);
      return made;
    };
    let read = 0;
    let stopped = false;
    let long = false;
    // With sides, each commit is listed as a line of itself and its parents after "commit ", and then a line of its author's name after ">".
    let listedCommit: string[] | null = null;
    const visit = (commit: string, parents: string[], author: string | null) => {
      const found = pending.get(commit) ?? { reach: null, seekers: null };
      pending.delete(commit);
      let { reach } = found;
      let seekers = found.seekers;
      const row = tipIndex.get(commit);
      if (row !== undefined && nearest) {
        // A tip is the nearest tip of every first-parent history that reached it, and one of this walk follows its own from here.
        for (const seeker of seekers ?? []) nearest[seeker] = row;
        seekers = row >= from && row < from + batch.length ? [row] : null;
      }
      if (row !== undefined && row >= from && row < from + batch.length) {
        reach = ownSet(reach);
        reach.bits[(row - from) >>> 5] |= 1 << ((row - from) & 31);
        if (sides && author !== null) sides.author[row] = author;
      }
      if (!reach) reach = hold({ bits: new Uint32Array(words), commits: 0, merges: 0, names: null, holders: 0 });
      reach.commits += 1;
      if (parents.length > 1) reach.merges += 1;
      if (author !== null) (reach.names ??= new Set()).add(nameKey(author));
      parents.forEach((parent, index) => {
        const next = pending.get(parent) ?? { reach: null, seekers: null };
        if (!next.reach) next.reach = hold(reach!);
        else if (next.reach !== reach) {
          const joined = ownSet(next.reach);
          for (let word = 0; word < words; word += 1) joined.bits[word] |= reach!.bits[word];
          next.reach = joined;
        }
        // Only the first parent carries the first-parent histories on, the longer list taking the shorter, so the seekers move in time that grows with the tips alone.
        if (index === 0 && seekers?.length) {
          if (!next.seekers) next.seekers = seekers;
          else {
            const [longer, shorter] = next.seekers.length >= seekers.length ? [next.seekers, seekers] : [seekers, next.seekers];
            for (const seeker of shorter) longer.push(seeker);
            next.seekers = longer;
          }
        }
        pending.set(parent, next);
      });
      release(reach);
    };
    const listed = await eachLine(git, ["rev-list", "--topo-order", "--parents", ...(sides ? ["--format=>%aN"] : []), "--stdin"], (line) => {
      if (++read % 4096 === 0 && !live()) {
        stopped = true;
        return false;
      }
      if (line.startsWith("\0")) {
        long = true;
        return false;
      }
      if (!sides) {
        const [commit, ...parents] = line.split(" ");
        visit(commit, parents, null);
      } else if (line.startsWith("commit ")) listedCommit = line.slice("commit ".length).split(" ");
      else if (listedCommit && line.startsWith(">")) {
        const [commit, ...parents] = listedCommit;
        listedCommit = null;
        visit(commit, parents, line.slice(1));
      }
      return true;
    }, { maxRecord: WALK_LINE, input: `${batch.join("\n")}\n^${negative}\n` });
    if (stopped) throw new Superseded("a newer read superseded this one");
    if (long) throw new Error("Git listed a commit with more parents than a branch read keeps");
    if (!listed) throw new Error("Git could not list the commits that a branch read counts");
    // The parents left are those that negative holds, which the walk does not list: their first-parent histories reach no nearest tip, and their sets count their commits.
    const reached = sides ? new Uint32Array(batch.length) : null;
    const reachedOne: (string | undefined)[] = [];
    for (const [commit, { reach }] of pending) {
      if (sides && reach) {
        for (const row of rowsOf(reach)) {
          reached![row - from] += 1;
          reachedOne[row - from] = commit;
          if (nearest![row] >= 0 && !holds(reach, nearest![row])) sides.nearValid[row] = 0;
        }
      }
      release(reach);
    }
    if (!sides) continue;
    for (let row = from; row < from + batch.length; row += 1) {
      // A nearest tip of another walk holds no bit of this one, so this walk cannot tell which sets lack it.
      if (nearest![row] >= 0 && (nearest![row] < from || nearest![row] >= from + batch.length)) sides.nearValid[row] = 0;
      const count = reached![row - from];
      sides.fork[row] = own[row] === 0 ? tips[row] : count === 0 ? null : count === 1 ? reachedOne[row - from] : undefined;
    }
  }
}

// own(B, commit) for every tip B, as commits that B holds and that commit does not, by tip position, read for the tips that the facts listed.
async function ownColumn(git: Git, commit: string, tips: string[], tipIndex: Map<string, number>, live: Live) {
  const column = new Uint32Array(tips.length);
  await walkTips(git, commit, tips, tipIndex, live, { own: column });
  return column;
}

/**
 * The facts of a clone's branches that depend only on their tips and default branch:
 * { key, defaultBranch, branches, tips, mainTip, ownOfMain, merges, nearest, ownOfNearest, sides, columns, pairs },
 * with each branch { name, commit, committedAt, tip } in name order and tip its position in tips, and, by tip position, own(tip, default branch),
 * its merge commits that the default branch lacks, the position of the nearest tip of its first-parent history or -1, and own(tip, that nearest tip),
 * with sides holding what the walk from the default branch also tells of each tip, which a branch's fork and people take where it can.
 * columns and pairs keep the counts that a base choice for the current owners read, so a later read reuses them.
 * It answers null when the clone names no default branch that it holds, throws Superseded once live() is false,
 * and throws an Error when Git cannot read HEAD or list the branches, as while another Git process rewrites HEAD on Windows, so no answer is kept for that failed read.
 */
export async function readBranchFacts(git: Git, live: Live = () => true) {
  const head = await git(["symbolic-ref", "--quiet", "HEAD"]);
  if (!head.ok) throw new Error("Git could not read the clone's HEAD.");
  const headRef = head.text.trim();
  const listed = await git(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(committerdate:unix)", BRANCHES]);
  if (!listed.ok) throw new Error("Git could not list the clone's branches.");
  const read = lines(listed.text).map((line) => {
    const [ref, commit, date] = line.split("\0");
    return { name: ref.slice(BRANCHES.length), commit, committedAt: new Date(Number(date) * 1000).toISOString(), tip: 0 };
  }).sort((left, right) => byText(left.name, right.name));
  const key = tipsKeyOf(headRef, read);
  if (!headRef.startsWith(BRANCHES)) return null;
  const defaultBranch = headRef.slice(BRANCHES.length);
  const main = read.find((branch) => branch.name === defaultBranch);
  if (!main) return null;
  const tips: string[] = [];
  const tipIndex = new Map<string, number>();
  for (const branch of read) {
    if (!tipIndex.has(branch.commit)) {
      tipIndex.set(branch.commit, tips.length);
      tips.push(branch.commit);
    }
    branch.tip = tipIndex.get(branch.commit)!;
  }
  const size = tips.length;
  const mainTip = main.tip;
  const ownOfMain = new Uint32Array(size);
  const merges = new Uint32Array(size);
  const nearest = new Int32Array(size).fill(-1);
  const sides: Sides = { ownOfNearest: new Uint32Array(size), nearValid: new Uint8Array(size).fill(1), fork: new Array(size), names: new Array(size), nearNames: new Array(size), author: new Array(size) };
  await walkTips(git, main.commit, tips, tipIndex, live, { own: ownOfMain, merges, nearest, sides });
  const { ownOfNearest } = sides;
  for (let row = 0; row < size; row += 1) if (nearest[row] < 0) ownOfNearest[row] = 0;
  // A count against the nearest tip that the walk could not tell is read on its own.
  await mapLimit(tips.flatMap((tip, row) => (nearest[row] >= 0 && !sides.nearValid[row] ? [row] : [])), PARALLEL, async (row) => {
    ownOfNearest[row] = await count(git, [tips[row], `^${tips[nearest[row]]}`]);
  }, live);
  return { key, defaultBranch, branches: read, tips, mainTip, ownOfMain, merges, nearest, ownOfNearest, sides, columns: new Map<number, Uint32Array>(), pairs: new Map<number, number>() };
}

type Facts = NonNullable<Awaited<ReturnType<typeof readBranchFacts>>>;
type Branch = Facts["branches"][number];

// Merge two sorted runs, giving way after every TURN items.
async function mergeRuns<T>(left: T[], right: T[], compare: (a: T, b: T) => number) {
  const merged: T[] = [];
  let l = 0;
  let r = 0;
  while (l < left.length || r < right.length) {
    merged.push(r >= right.length || (l < left.length && compare(left[l], right[r]) <= 0) ? left[l++] : right[r++]);
    if (merged.length % TURN === 0) await pause();
  }
  return merged;
}

// Sort items stably in runs of TURN items that are then merged, giving way between them.
async function sortInTurns<T>(items: T[], compare: (a: T, b: T) => number) {
  let runs: T[][] = [];
  for (let at = 0; at < items.length; at += TURN) {
    runs.push(items.slice(at, at + TURN).sort(compare));
    await pause();
  }
  while (runs.length > 1) {
    const next: T[][] = [];
    for (let at = 0; at < runs.length; at += 2) next.push(at + 1 < runs.length ? await mergeRuns(runs[at], runs[at + 1], compare) : runs[at]);
    runs = next;
  }
  return runs[0] ?? [];
}

/**
 * Order the branches other than the default one as clause 8 ranks them, given the names of the branches that a slice owns,
 * without recursion and giving way to the server's other work after every TURN branches.
 */
export async function rankBranches(facts: Facts, owned: Set<string>) {
  const main = facts.branches.find((branch) => branch.name === facts.defaultBranch)!;
  const others = facts.branches.filter((branch) => branch !== main);
  const ranked = await sortInTurns(others, (left, right) =>
    Number(owned.has(left.name)) - Number(owned.has(right.name))
    || facts.merges[right.tip] - facts.merges[left.tip]
    || facts.ownOfMain[right.tip] - facts.ownOfMain[left.tip]
    || byText(left.name, right.name));
  const byTip = new Map<number, Branch[]>();
  for (const branch of ranked) {
    if (!byTip.has(branch.tip)) byTip.set(branch.tip, []);
    byTip.get(branch.tip)!.push(branch);
  }
  // A branch moves before every branch whose first-parent history holds its tip: those histories reach it through the chain of nearest tips,
  // so each branch is placed after the branches of every tip up that chain, nearest the default branch first and each tip's branches in ranked order.
  const order: Branch[] = [];
  const placed = new Set<Branch>();
  const placedAt = new Map<number, number>();
  const settled = (tip: number) => (placedAt.get(tip) ?? 0) >= (byTip.get(tip)?.length ?? 0);
  // Every branch handled or tip followed counts, so placing a whole chain of nearest tips gives way too.
  let steps = 0;
  const step = async () => {
    if (++steps % TURN === 0) await pause();
  };
  const put = async (branch: Branch) => {
    placed.add(branch);
    placedAt.set(branch.tip, (placedAt.get(branch.tip) ?? 0) + 1);
    order.push(branch);
    await step();
  };
  for (let index = 0; index < ranked.length; index += 1) {
    await step();
    const branch = ranked[index];
    if (placed.has(branch)) continue;
    const chain: number[] = [];
    for (let tip = facts.nearest[branch.tip]; tip >= 0 && !settled(tip) && chain.length < facts.tips.length; tip = facts.nearest[tip]) {
      chain.push(tip);
      await step();
    }
    for (let link = chain.length - 1; link >= 0; link -= 1) {
      for (const other of byTip.get(chain[link]) ?? []) if (!placed.has(other)) await put(other);
    }
    await put(branch);
  }
  return order;
}

/**
 * The branch model of a clone: { defaultBranch, branches } with each branch, in name order, as { name, commit, default, base, fork, files, paths, committedAt, people },
 * where paths lists the changed files that files counts, in code-point order, or is null with files, blobs gives each one's [object at the fork, object at the tip], null where absent, given the facts that readBranchFacts read and the names of the branches that a slice owns.
 * derived keeps each branch's fork, files, paths, and people by its tip and its base's tip, so a later read reuses them, and it throws Superseded once live() is false.
 */
export async function readBranches(git: Git, facts: Facts, owned: Set<string>, { live = () => true, derived = new Map() }: { live?: Live; derived?: Map<string, any> } = {}) {
  const size = facts.tips.length;
  const main = facts.branches.find((branch) => branch.name === facts.defaultBranch)!;
  const order = await rankBranches(facts, owned);
  // Each branch's candidates other than the default branch, in ranked order: the first CANDIDATES ranked before it, the branches at its nearest tip,
  // and, for an owned branch, the CANDIDATES owned branches ranked nearest before it.
  // Branches at one tip hold the same commits, so they tie on every count and only the earliest ranked of them can be the base: each tip keeps that one candidate,
  // so however many branches share a tip, a branch weighs at most 2 * CANDIDATES + 1 candidates.
  const position = new Map(order.map((branch, index) => [branch, index]));
  const firstAtTip = new Map<number, Branch>();
  for (const branch of order) if (!firstAtTip.has(branch.tip)) firstAtTip.set(branch.tip, branch);
  const first = order.slice(0, CANDIDATES);
  const columnTips = new Set(first.map((branch) => branch.tip).filter((tip) => tip !== facts.mainTip));
  const recent: Branch[] = [];
  const candidates: Branch[][] = [];
  for (let index = 0; index < order.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const branch = order[index];
    const found = new Map<number, Branch>();
    const add = (other: Branch | undefined) => {
      if (!other || position.get(other)! >= index) return;
      const kept = found.get(other.tip);
      if (!kept || position.get(other)! < position.get(kept)!) found.set(other.tip, other);
    };
    for (const other of first) add(other);
    add(firstAtTip.get(facts.nearest[branch.tip]));
    if (owned.has(branch.name)) {
      for (const other of recent) add(other);
      recent.push(branch);
      if (recent.length > CANDIDATES) recent.shift();
    }
    candidates.push([...found.values()].sort((left, right) => position.get(left)! - position.get(right)!));
  }
  // own(B, C) from the counts that the facts hold, where a pair that no column, the default branch, or the nearest tip covers reads its own count.
  const ownPair = (branch: Branch, other: Branch) => (other.tip === branch.tip || other.tip === facts.mainTip || columnTips.has(other.tip) || facts.nearest[branch.tip] === other.tip
    ? null : branch.tip * size + other.tip);
  const known = (branch: Branch, other: Branch) => {
    if (other.tip === branch.tip) return 0;
    if (other.tip === facts.mainTip) return facts.ownOfMain[branch.tip];
    const column = facts.columns.get(other.tip);
    if (column) return column[branch.tip];
    if (facts.nearest[branch.tip] === other.tip) return facts.ownOfNearest[branch.tip];
    return facts.pairs.get(branch.tip * size + other.tip)!;
  };
  // Only the counts of this ranking's candidates are kept: one column for each tip of the first CANDIDATES branches, and one count for each other pair.
  for (const tip of facts.columns.keys()) if (!columnTips.has(tip)) facts.columns.delete(tip);
  const tipIndex = new Map(facts.tips.map((tip, index) => [tip, index]));
  for (const tip of columnTips) {
    if (facts.columns.has(tip)) continue;
    stopUnless(live);
    facts.columns.set(tip, await ownColumn(git, facts.tips[tip], facts.tips, tipIndex, live));
  }
  const wanted = new Set<number>();
  for (let index = 0; index < order.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    for (const other of candidates[index]) {
      const pair = ownPair(order[index], other);
      if (pair !== null) wanted.add(pair);
    }
  }
  for (const pair of facts.pairs.keys()) if (!wanted.has(pair)) facts.pairs.delete(pair);
  await mapLimit([...wanted].filter((pair) => !facts.pairs.has(pair)), PARALLEL, async (pair) => {
    facts.pairs.set(pair, await count(git, [facts.tips[Math.floor(pair / size)], `^${facts.tips[pair % size]}`]));
  }, live);
  const bases = new Map<string, Branch | null>();
  for (let index = 0; index < order.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const branch = order[index];
    let chosen: Branch | null = null;
    let fewest = Infinity;
    // The default branch comes first and the candidates follow in ranked order, so a tie goes to the default branch and then to the earlier ranked one.
    // A candidate that shares no commit with this branch counts every commit of it, as many as any candidate can, so the fewest goes to one that shares a commit
    // whenever any does, and when it shares none, no allowed candidate does: its fork, read once the base is chosen, is then null and so is its base.
    for (const other of [main, ...candidates[index]]) {
      const owns = known(branch, other);
      if (owns < fewest) {
        fewest = owns;
        chosen = other;
      }
    }
    bases.set(branch.name, chosen);
  }
  const used = new Set<string>();
  const missing = new Map<string, { branch: Branch; base: Branch | null }>();
  for (let index = 0; index < facts.branches.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const branch = facts.branches[index];
    if (branch === main) continue;
    const base = bases.get(branch.name)!;
    const key = `${branch.commit}\0${base?.commit ?? ""}`;
    used.add(key);
    if (!derived.has(key) && !missing.has(key)) missing.set(key, { branch, base });
  }
  for (const key of derived.keys()) if (!used.has(key)) derived.delete(key);
  await deriveAll(git, facts, [...missing.entries()], derived, known, live);
  const described = [];
  for (let index = 0; index < facts.branches.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const branch = facts.branches[index];
    if (branch === main) {
      described.push({ name: branch.name, commit: branch.commit, default: true, base: null, fork: null, files: 0, paths: [], blobs: [], committedAt: branch.committedAt, people: { last: null, count: 0 } });
      continue;
    }
    const base = bases.get(branch.name)!;
    const { fork, files, paths, blobs, people } = derived.get(`${branch.commit}\0${base?.commit ?? ""}`);
    described.push({ name: branch.name, commit: branch.commit, default: false, base: fork === null ? null : base!.name, fork, files, paths, blobs, committedAt: branch.committedAt, people });
  }
  return { defaultBranch: facts.defaultBranch, branches: described };
}

// How many comparisons of two commits one diff-tree command reads from its standard input.
const DIFFS_PER_COMMAND = 128;

// The changed files of each pair [from, to], as changedBlobs reads them, with the pairs read DIFFS_PER_COMMAND at a time by one diff-tree each,
// which prints each pair's later commit and then its changes; a command that fails or answers otherwise than asked has its pairs read one at a time.
async function changedBlobsOf(git: Git, pairs: [string, string][], live: Live) {
  const chunks: [string, string][][] = [];
  for (let at = 0; at < pairs.length; at += DIFFS_PER_COMMAND) chunks.push(pairs.slice(at, at + DIFFS_PER_COMMAND));
  const read = await mapLimit(chunks, PARALLEL, async (chunk) => {
    const listed = await git(["diff-tree", "--stdin", "--always", "-r", "-z", "--no-renames", "--raw", "--no-abbrev"], { input: chunk.map(([from, to]) => `${to} ${from}\n`).join("") });
    const fields = listed.ok ? listed.stdout.toString("utf8").split("\0") : null;
    const answers: Map<string, [string | null, string | null]>[] = [];
    const object = (value: string) => (/^0+$/.test(value) ? null : value);
    let whole = fields !== null;
    for (let index = 0; whole && index < fields!.length; index += 1) {
      const field = fields![index];
      if (!field) continue;
      if (field.startsWith(":")) {
        const [, , before, after] = field.split(" ");
        const file = fields![index + 1];
        index += 1;
        if (!answers.length || before === undefined || after === undefined || !file) whole = false;
        else answers[answers.length - 1].set(file, [object(before), object(after)]);
      } else if (field === chunk[answers.length]?.[1]) answers.push(new Map());
      else whole = false;
    }
    if (whole && answers.length === chunk.length) return answers;
    const each: Map<string, [string | null, string | null]>[] = [];
    for (const [from, to] of chunk) {
      stopUnless(live);
      each.push(await changedBlobs(git, from, to));
    }
    return each;
  }, live);
  return read.flat();
}

/**
 * Each branch's fork with its base, the files it changes in code-point order with their objects at the fork and the tip and their number, and its people since the fork,
 * read from commits and trees alone, into derived by key. A fork or people that the walk from the default branch, the nearest tip, or a count already tells needs no Git command,
 * every comparison of trees is read in batches, and only what none of those tells is read for one branch at a time.
 */
async function deriveAll(git: Git, facts: Facts, jobs: [string, { branch: Branch; base: Branch | null }][], derived: Map<string, any>,
  known: (branch: Branch, other: Branch) => number, live: Live) {
  // Facts made without a walk's sides, as a caller may hand in, tell no fork or people, which are then read for each branch.
  const sides: Partial<Sides> = (facts as Partial<Facts>).sides ?? {};
  // The base's fork, from the facts where they tell it: a branch at its base's tip or holding no commit that its base lacks forks at its own tip,
  // a branch based on the default branch takes the fork that the walk found, and one based on its nearest tip, which its first-parent history holds, forks at that tip.
  const forkOf = ({ branch, base }: { branch: Branch; base: Branch | null }): string | null | undefined => {
    if (!base) return null;
    if (base.tip === branch.tip || known(branch, base) === 0) return branch.commit;
    if (base.tip === facts.mainTip && sides.fork?.[branch.tip] !== undefined) return sides.fork[branch.tip];
    if (facts.nearest[branch.tip] === base.tip) return base.commit;
    return undefined;
  };
  const forks = new Map<string, string | null>();
  const unknown: [string, { branch: Branch; base: Branch | null }][] = [];
  for (let index = 0; index < jobs.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const fork = forkOf(jobs[index][1]);
    if (fork === undefined) unknown.push(jobs[index]);
    else forks.set(jobs[index][0], fork);
  }
  await mapLimit(unknown, PARALLEL, async ([key, { branch, base }]) => {
    const found = await git(["merge-base", branch.commit, base!.commit]);
    forks.set(key, found.ok && found.text ? lines(found.text)[0] : null);
  }, live);
  // A changed file differs between the fork and the tip, and the base does not hold it as the tip does now; a base at the fork holds every file as the fork does.
  const forked = jobs.filter(([key, { branch }]) => forks.get(key) && forks.get(key) !== branch.commit);
  const sinceFork = new Map<string, Map<string, [string | null, string | null]>>();
  (await changedBlobsOf(git, forked.map(([key, { branch }]) => [forks.get(key)!, branch.commit]), live)).forEach((changed, index) => sinceFork.set(forked[index][0], changed));
  const apart = forked.filter(([key, { base }]) => sinceFork.get(key)!.size && base!.commit !== forks.get(key));
  const fromBase = new Map<string, Set<string>>();
  (await changedBlobsOf(git, apart.map(([, { branch, base }]) => [base!.commit, branch.commit]), live)).forEach((changed, index) => fromBase.set(apart[index][0], new Set(changed.keys())));
  // The people since the fork, from the walk where the commits that the tip holds and the fork lacks are those it walked:
  // all that the default branch lacks for a fork that the walk found, and those that the nearest tip does not reach for a fork at the nearest tip.
  const peopleOf = (key: string, { branch, base }: { branch: Branch; base: Branch | null }) => {
    const fork = forks.get(key)!;
    if (fork === branch.commit) return { last: null, count: 0 };
    if (base && base.tip === facts.mainTip && sides.fork?.[branch.tip] !== undefined && fork === sides.fork[branch.tip]) return { last: sides.author![branch.tip] ?? null, count: sides.names![branch.tip]?.size ?? 0 };
    if (base && facts.nearest[branch.tip] === base.tip && sides.nearValid?.[branch.tip]) return { last: sides.author![branch.tip] ?? null, count: sides.nearNames![branch.tip]?.size ?? 0 };
    return undefined;
  };
  const people = new Map<string, { last: string | null; count: number }>();
  const unread: [string, { branch: Branch; base: Branch | null }][] = [];
  for (let index = 0; index < jobs.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const found = peopleOf(...jobs[index]);
    if (found) people.set(jobs[index][0], found);
    else unread.push(jobs[index]);
  }
  await mapLimit(unread, PARALLEL, async ([key, { branch }]) => {
    people.set(key, await peopleSince(git, branch.commit, forks.get(key)!));
  }, live);
  for (const [key, { base }] of jobs) {
    const fork = forks.get(key)!;
    const changed = sinceFork.get(key);
    let paths: string[] | null = null;
    if (fork) {
      const held = changed ?? new Map();
      const differs = fromBase.get(key) ?? (base!.commit === fork ? new Set(held.keys()) : new Set<string>());
      paths = [...held.keys()].filter((file) => differs.has(file)).sort(byText);
    }
    derived.set(key, { fork, files: paths ? paths.length : null, paths, blobs: paths ? paths.map((file) => changed!.get(file)!) : null, people: people.get(key)! });
  }
}

// A branch's people since its fork, read from its author log line by line, so only its distinct names are held, however long the history, and a long name is held as its digest.
// A name longer than a streamed runner keeps reaches it as a NUL and its digest, so the newest author's name, when it is such a name, is read again on its own.
async function peopleSince(git: Git, tip: string, fork: string | null) {
  const since = [tip, ...(fork ? [`^${fork}`] : [])];
  let last: string | null = null;
  const names = new Set<string>();
  await eachLine(git, ["log", "--format=%aN", ...since], (name) => {
    last ??= name;
    names.add(nameKey(name));
    return true;
  });
  if ((last as string | null)?.startsWith("\0")) {
    const newest = await git(["log", "-1", "--format=%aN", ...since]);
    last = newest.ok ? newest.text : null;
  }
  return { last, count: names.size };
}

/**
 * The branch reader of one clone, which runs at most one read at a time and keeps the answers of the latest ANSWERS sets of owners for the clone's current tips,
 * since workspaces that share a clone each name their own owned branches.
 * answer(tipsKey, owned) gives the model for the clone's current tips key and owned branch names when it is read, and otherwise queues its read and gives undefined;
 * a read whose tips a later call changed stops before its next Git command, and a read for other owners runs to its end, so each set of owners asked is answered in turn.
 */
export function createBranchReader(git: Git) {
  type Job = { key: string; tipsKey: string; owned: Set<string> };
  let facts: Facts | null = null;
  let factsKey: string | null = null;
  // The ready answers by key, least recently asked first.
  const answers = new Map<string, any>();
  // The reads asked for and not yet started, oldest first, all of the newest tips asked.
  const queued = new Map<string, Job>();
  let latest: string | null = null;
  let running: Promise<void> | null = null;
  let derived = new Map<string, any>();

  const keep = (key: string, model: any) => {
    answers.delete(key);
    answers.set(key, model);
    while (answers.size > ANSWERS) answers.delete(answers.keys().next().value!);
  };

  async function readOne(job: Job) {
    const live = () => latest === job.tipsKey;
    if (factsKey !== job.tipsKey) {
      // Only the newest tips' facts and answers are kept, so a read holds the counts of one set of tips at a time.
      facts = null;
      factsKey = null;
      derived = new Map();
      answers.clear();
      const read = await readBranchFacts(git, live);
      // A clone that names no default branch it holds answers the same for every set of owners, so its empty answer is kept for its tips as facts are.
      factsKey = read?.key ?? job.tipsKey;
      facts = read;
    }
    if (facts === null) {
      keep(job.key, { defaultBranch: null, branches: [] });
      return;
    }
    const model = await readBranches(git, facts!, job.owned, { live, derived });
    // A fetch between the request and the read changes the tips that the read found, so the answer is kept under the tips that it read.
    keep(`${factsKey}\0\0${[...job.owned].sort(byText).join("\0")}`, model);
  }

  function start() {
    let run: Promise<void> | null = null;
    run = (async () => {
      await null;
      try {
        while (queued.size) {
          const job: Job = queued.values().next().value!;
          queued.delete(job.key);
          if (answers.has(job.key)) continue;
          try {
            await readOne(job);
          } catch {
            // A superseded read is dropped, and a failed one is tried again at the next request, from the facts already read for the same tips.
          }
        }
      } finally {
        // Cleared in the same step that ends the loop, so a request that arrives after it starts a new read.
        if (running === run) running = null;
      }
    })();
    running = run;
  }

  const keyOf = (tipsKey: string, names: Set<string>) => `${tipsKey}\0\0${[...names].sort(byText).join("\0")}`;

  return {
    /** The model for these tips and owners when it is read, and otherwise undefined, without queuing a read, for tips that a running fetch may still move. */
    ready(tipsKey: string, owned: Iterable<string>) {
      const key = keyOf(tipsKey, new Set(owned));
      if (!answers.has(key)) return undefined;
      const model = answers.get(key);
      keep(key, model);
      return model;
    },
    answer(tipsKey: string, owned: Iterable<string>) {
      const names = new Set(owned);
      const key = keyOf(tipsKey, names);
      if (answers.has(key)) {
        const model = answers.get(key);
        keep(key, model);
        return model;
      }
      if (latest !== tipsKey) {
        latest = tipsKey;
        queued.clear();
      }
      if (!queued.has(key)) queued.set(key, { key, tipsKey, owned: names });
      while (queued.size > ANSWERS) queued.delete(queued.keys().next().value!);
      if (!running) start();
      return undefined;
    },
    /** Whether a read is running, so a caller can hold back a fetch that would supersede it. */
    get reading() { return running !== null; },
    /** Settles once no read runs, for tests and for a caller that waits on the answer. */
    async idle() { while (running) await running; }
  };
}
