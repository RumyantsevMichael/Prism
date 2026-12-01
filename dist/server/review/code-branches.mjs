// Generated from src/server/review/code-branches.mts by scripts/native-build/compile.mjs.
import { createHash } from "node:crypto";
const BRANCHES = "refs/heads/";
const PARALLEL = 2;
const CANDIDATES = 32;
const TURN = 500;
const NAME_KEPT = 20;
const ANSWERS = 8;
const pointOrder = (unit) => unit >= 57344 ? unit - 2048 : unit >= 55296 ? unit + 8192 : unit;
function byCodePoint(left, right) {
  const shorter = Math.min(left.length, right.length);
  for (let at = 0; at < shorter; at += 1) {
    const a = left.charCodeAt(at);
    const b = right.charCodeAt(at);
    if (a !== b) return pointOrder(a) - pointOrder(b);
  }
  return left.length - right.length;
}
const byText = byCodePoint;
const pause = () => new Promise((resolve) => setImmediate(resolve));
class Superseded extends Error {
}
const stopUnless = (live) => {
  if (!live()) throw new Superseded("a newer read superseded this one");
};
async function mapLimit(items, limit, action, live = () => true) {
  const results = new Array(items.length);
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
const count = async (git, args) => {
  const counted = await git(["rev-list", "--count", ...args]);
  return counted.ok ? Number(counted.text) : 0;
};
const lines = (text) => text.split("\n").filter(Boolean);
async function eachLine(git, args, take, { maxRecord, input } = {}) {
  let going = true;
  const listed = await git(args, { line: (line) => going = going && (!line || take(line)), ...maxRecord ? { maxRecord } : {}, ...input !== void 0 ? { input } : {} });
  if (!listed.streamed && listed.ok) {
    for (const line of lines(listed.text)) if (!take(line)) break;
  }
  return listed.ok;
}
const tipsKeyOf = (headRef, branches) => [headRef, ...branches.map((branch) => `${branch.name}\0${branch.commit}`)].join("\n");
async function changedBlobs(git, from, to) {
  const changed = /* @__PURE__ */ new Map();
  if (from === to) return changed;
  const listed = await git(["diff-tree", "-r", "-z", "--no-renames", "--raw", "--no-abbrev", from, to]);
  const fields = listed.ok ? listed.stdout.toString("utf8").split("\0") : [];
  const object = (value) => /^0+$/.test(value) ? null : value;
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, , before, after] = fields[index].split(" ");
    if (before === void 0 || after === void 0 || !fields[index + 1]) continue;
    changed.set(fields[index + 1], [object(before), object(after)]);
  }
  return changed;
}
const WALK_LINE = 64 * 1024 * 1024;
const WALK_TIPS = 8192;
const nameKey = (name) => name.length <= NAME_KEPT ? name : `\0${createHash("sha1").update(name).digest().toString("base64", 0, 12)}`;
async function walkTips(git, negative, tips, tipIndex, live, { own, merges, nearest, sides }) {
  for (let from = 0; from < tips.length; from += WALK_TIPS) {
    stopUnless(live);
    const batch = tips.slice(from, from + WALK_TIPS);
    const words = Math.ceil(batch.length / 32);
    const pending = /* @__PURE__ */ new Map();
    const holds = (reach, row) => row >= from && row < from + batch.length && (reach.bits[row - from >>> 5] & 1 << (row - from & 31)) !== 0;
    const rowsOf = function* (reach) {
      for (let word = 0; word < words; word += 1) {
        for (let bits = reach.bits[word]; bits; bits &= bits - 1) yield from + word * 32 + 31 - Math.clz32(bits & -bits);
      }
    };
    const release = (reach) => {
      if (!reach || --reach.holders > 0 || !(reach.commits || reach.merges)) return;
      for (const row of rowsOf(reach)) {
        own[row] += reach.commits;
        if (merges) merges[row] += reach.merges;
        if (!sides) continue;
        if (reach.names) {
          const names = sides.names[row] ??= /* @__PURE__ */ new Set();
          for (const name of reach.names) names.add(name);
        }
        if (nearest[row] < 0 || !holds(reach, nearest[row])) {
          sides.ownOfNearest[row] += reach.commits;
          if (reach.names) {
            const names = sides.nearNames[row] ??= /* @__PURE__ */ new Set();
            for (const name of reach.names) names.add(name);
          }
        }
      }
    };
    const hold = (reach) => {
      reach.holders += 1;
      return reach;
    };
    const ownSet = (reach) => {
      if (reach && reach.holders === 1 && !reach.commits && !reach.merges) return reach;
      const made = { bits: reach ? reach.bits.slice() : new Uint32Array(words), commits: 0, merges: 0, names: null, holders: 1 };
      release(reach);
      return made;
    };
    let read = 0;
    let stopped = false;
    let long = false;
    let listedCommit = null;
    const visit = (commit, parents, author) => {
      const found = pending.get(commit) ?? { reach: null, seekers: null };
      pending.delete(commit);
      let { reach } = found;
      let seekers = found.seekers;
      const row = tipIndex.get(commit);
      if (row !== void 0 && nearest) {
        for (const seeker of seekers ?? []) nearest[seeker] = row;
        seekers = row >= from && row < from + batch.length ? [row] : null;
      }
      if (row !== void 0 && row >= from && row < from + batch.length) {
        reach = ownSet(reach);
        reach.bits[row - from >>> 5] |= 1 << (row - from & 31);
        if (sides && author !== null) sides.author[row] = author;
      }
      if (!reach) reach = hold({ bits: new Uint32Array(words), commits: 0, merges: 0, names: null, holders: 0 });
      reach.commits += 1;
      if (parents.length > 1) reach.merges += 1;
      if (author !== null) (reach.names ??= /* @__PURE__ */ new Set()).add(nameKey(author));
      parents.forEach((parent, index) => {
        const next = pending.get(parent) ?? { reach: null, seekers: null };
        if (!next.reach) next.reach = hold(reach);
        else if (next.reach !== reach) {
          const joined = ownSet(next.reach);
          for (let word = 0; word < words; word += 1) joined.bits[word] |= reach.bits[word];
          next.reach = joined;
        }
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
    const listed = await eachLine(git, ["rev-list", "--topo-order", "--parents", ...sides ? ["--format=>%aN"] : [], "--stdin"], (line) => {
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
    }, { maxRecord: WALK_LINE, input: `${batch.join("\n")}
^${negative}
` });
    if (stopped) throw new Superseded("a newer read superseded this one");
    if (long) throw new Error("Git listed a commit with more parents than a branch read keeps");
    if (!listed) throw new Error("Git could not list the commits that a branch read counts");
    const reached = sides ? new Uint32Array(batch.length) : null;
    const reachedOne = [];
    for (const [commit, { reach }] of pending) {
      if (sides && reach) {
        for (const row of rowsOf(reach)) {
          reached[row - from] += 1;
          reachedOne[row - from] = commit;
          if (nearest[row] >= 0 && !holds(reach, nearest[row])) sides.nearValid[row] = 0;
        }
      }
      release(reach);
    }
    if (!sides) continue;
    for (let row = from; row < from + batch.length; row += 1) {
      if (nearest[row] >= 0 && (nearest[row] < from || nearest[row] >= from + batch.length)) sides.nearValid[row] = 0;
      const count2 = reached[row - from];
      sides.fork[row] = own[row] === 0 ? tips[row] : count2 === 0 ? null : count2 === 1 ? reachedOne[row - from] : void 0;
    }
  }
}
async function ownColumn(git, commit, tips, tipIndex, live) {
  const column = new Uint32Array(tips.length);
  await walkTips(git, commit, tips, tipIndex, live, { own: column });
  return column;
}
async function readBranchFacts(git, live = () => true) {
  const head = await git(["symbolic-ref", "--quiet", "HEAD"]);
  if (!head.ok) throw new Error("Git could not read the clone's HEAD.");
  const headRef = head.text.trim();
  const listed = await git(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(committerdate:unix)", BRANCHES]);
  if (!listed.ok) throw new Error("Git could not list the clone's branches.");
  const read = lines(listed.text).map((line) => {
    const [ref, commit, date] = line.split("\0");
    return { name: ref.slice(BRANCHES.length), commit, committedAt: new Date(Number(date) * 1e3).toISOString(), tip: 0 };
  }).sort((left, right) => byText(left.name, right.name));
  const key = tipsKeyOf(headRef, read);
  if (!headRef.startsWith(BRANCHES)) return null;
  const defaultBranch = headRef.slice(BRANCHES.length);
  const main = read.find((branch) => branch.name === defaultBranch);
  if (!main) return null;
  const tips = [];
  const tipIndex = /* @__PURE__ */ new Map();
  for (const branch of read) {
    if (!tipIndex.has(branch.commit)) {
      tipIndex.set(branch.commit, tips.length);
      tips.push(branch.commit);
    }
    branch.tip = tipIndex.get(branch.commit);
  }
  const size = tips.length;
  const mainTip = main.tip;
  const ownOfMain = new Uint32Array(size);
  const merges = new Uint32Array(size);
  const nearest = new Int32Array(size).fill(-1);
  const sides = { ownOfNearest: new Uint32Array(size), nearValid: new Uint8Array(size).fill(1), fork: new Array(size), names: new Array(size), nearNames: new Array(size), author: new Array(size) };
  await walkTips(git, main.commit, tips, tipIndex, live, { own: ownOfMain, merges, nearest, sides });
  const { ownOfNearest } = sides;
  for (let row = 0; row < size; row += 1) if (nearest[row] < 0) ownOfNearest[row] = 0;
  await mapLimit(tips.flatMap((tip, row) => nearest[row] >= 0 && !sides.nearValid[row] ? [row] : []), PARALLEL, async (row) => {
    ownOfNearest[row] = await count(git, [tips[row], `^${tips[nearest[row]]}`]);
  }, live);
  return { key, defaultBranch, branches: read, tips, mainTip, ownOfMain, merges, nearest, ownOfNearest, sides, columns: /* @__PURE__ */ new Map(), pairs: /* @__PURE__ */ new Map() };
}
async function mergeRuns(left, right, compare) {
  const merged = [];
  let l = 0;
  let r = 0;
  while (l < left.length || r < right.length) {
    merged.push(r >= right.length || l < left.length && compare(left[l], right[r]) <= 0 ? left[l++] : right[r++]);
    if (merged.length % TURN === 0) await pause();
  }
  return merged;
}
async function sortInTurns(items, compare) {
  let runs = [];
  for (let at = 0; at < items.length; at += TURN) {
    runs.push(items.slice(at, at + TURN).sort(compare));
    await pause();
  }
  while (runs.length > 1) {
    const next = [];
    for (let at = 0; at < runs.length; at += 2) next.push(at + 1 < runs.length ? await mergeRuns(runs[at], runs[at + 1], compare) : runs[at]);
    runs = next;
  }
  return runs[0] ?? [];
}
async function rankBranches(facts, owned) {
  const main = facts.branches.find((branch) => branch.name === facts.defaultBranch);
  const others = facts.branches.filter((branch) => branch !== main);
  const ranked = await sortInTurns(others, (left, right) => Number(owned.has(left.name)) - Number(owned.has(right.name)) || facts.merges[right.tip] - facts.merges[left.tip] || facts.ownOfMain[right.tip] - facts.ownOfMain[left.tip] || byText(left.name, right.name));
  const byTip = /* @__PURE__ */ new Map();
  for (const branch of ranked) {
    if (!byTip.has(branch.tip)) byTip.set(branch.tip, []);
    byTip.get(branch.tip).push(branch);
  }
  const order = [];
  const placed = /* @__PURE__ */ new Set();
  const placedAt = /* @__PURE__ */ new Map();
  const settled = (tip) => (placedAt.get(tip) ?? 0) >= (byTip.get(tip)?.length ?? 0);
  let steps = 0;
  const step = async () => {
    if (++steps % TURN === 0) await pause();
  };
  const put = async (branch) => {
    placed.add(branch);
    placedAt.set(branch.tip, (placedAt.get(branch.tip) ?? 0) + 1);
    order.push(branch);
    await step();
  };
  for (let index = 0; index < ranked.length; index += 1) {
    await step();
    const branch = ranked[index];
    if (placed.has(branch)) continue;
    const chain = [];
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
async function readBranches(git, facts, owned, { live = () => true, derived = /* @__PURE__ */ new Map() } = {}) {
  const size = facts.tips.length;
  const main = facts.branches.find((branch) => branch.name === facts.defaultBranch);
  const order = await rankBranches(facts, owned);
  const position = new Map(order.map((branch, index) => [branch, index]));
  const firstAtTip = /* @__PURE__ */ new Map();
  for (const branch of order) if (!firstAtTip.has(branch.tip)) firstAtTip.set(branch.tip, branch);
  const first = order.slice(0, CANDIDATES);
  const columnTips = new Set(first.map((branch) => branch.tip).filter((tip) => tip !== facts.mainTip));
  const recent = [];
  const candidates = [];
  for (let index = 0; index < order.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const branch = order[index];
    const found = /* @__PURE__ */ new Map();
    const add = (other) => {
      if (!other || position.get(other) >= index) return;
      const kept = found.get(other.tip);
      if (!kept || position.get(other) < position.get(kept)) found.set(other.tip, other);
    };
    for (const other of first) add(other);
    add(firstAtTip.get(facts.nearest[branch.tip]));
    if (owned.has(branch.name)) {
      for (const other of recent) add(other);
      recent.push(branch);
      if (recent.length > CANDIDATES) recent.shift();
    }
    candidates.push([...found.values()].sort((left, right) => position.get(left) - position.get(right)));
  }
  const ownPair = (branch, other) => other.tip === branch.tip || other.tip === facts.mainTip || columnTips.has(other.tip) || facts.nearest[branch.tip] === other.tip ? null : branch.tip * size + other.tip;
  const known = (branch, other) => {
    if (other.tip === branch.tip) return 0;
    if (other.tip === facts.mainTip) return facts.ownOfMain[branch.tip];
    const column = facts.columns.get(other.tip);
    if (column) return column[branch.tip];
    if (facts.nearest[branch.tip] === other.tip) return facts.ownOfNearest[branch.tip];
    return facts.pairs.get(branch.tip * size + other.tip);
  };
  for (const tip of facts.columns.keys()) if (!columnTips.has(tip)) facts.columns.delete(tip);
  const tipIndex = new Map(facts.tips.map((tip, index) => [tip, index]));
  for (const tip of columnTips) {
    if (facts.columns.has(tip)) continue;
    stopUnless(live);
    facts.columns.set(tip, await ownColumn(git, facts.tips[tip], facts.tips, tipIndex, live));
  }
  const wanted = /* @__PURE__ */ new Set();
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
  const bases = /* @__PURE__ */ new Map();
  for (let index = 0; index < order.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const branch = order[index];
    let chosen = null;
    let fewest = Infinity;
    for (const other of [main, ...candidates[index]]) {
      const owns = known(branch, other);
      if (owns < fewest) {
        fewest = owns;
        chosen = other;
      }
    }
    bases.set(branch.name, chosen);
  }
  const used = /* @__PURE__ */ new Set();
  const missing = /* @__PURE__ */ new Map();
  for (let index = 0; index < facts.branches.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const branch = facts.branches[index];
    if (branch === main) continue;
    const base = bases.get(branch.name);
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
    const base = bases.get(branch.name);
    const { fork, files, paths, blobs, people } = derived.get(`${branch.commit}\0${base?.commit ?? ""}`);
    described.push({ name: branch.name, commit: branch.commit, default: false, base: fork === null ? null : base.name, fork, files, paths, blobs, committedAt: branch.committedAt, people });
  }
  return { defaultBranch: facts.defaultBranch, branches: described };
}
const DIFFS_PER_COMMAND = 128;
async function changedBlobsOf(git, pairs, live) {
  const chunks = [];
  for (let at = 0; at < pairs.length; at += DIFFS_PER_COMMAND) chunks.push(pairs.slice(at, at + DIFFS_PER_COMMAND));
  const read = await mapLimit(chunks, PARALLEL, async (chunk) => {
    const listed = await git(["diff-tree", "--stdin", "--always", "-r", "-z", "--no-renames", "--raw", "--no-abbrev"], { input: chunk.map(([from, to]) => `${to} ${from}
`).join("") });
    const fields = listed.ok ? listed.stdout.toString("utf8").split("\0") : null;
    const answers = [];
    const object = (value) => /^0+$/.test(value) ? null : value;
    let whole = fields !== null;
    for (let index = 0; whole && index < fields.length; index += 1) {
      const field = fields[index];
      if (!field) continue;
      if (field.startsWith(":")) {
        const [, , before, after] = field.split(" ");
        const file = fields[index + 1];
        index += 1;
        if (!answers.length || before === void 0 || after === void 0 || !file) whole = false;
        else answers[answers.length - 1].set(file, [object(before), object(after)]);
      } else if (field === chunk[answers.length]?.[1]) answers.push(/* @__PURE__ */ new Map());
      else whole = false;
    }
    if (whole && answers.length === chunk.length) return answers;
    const each = [];
    for (const [from, to] of chunk) {
      stopUnless(live);
      each.push(await changedBlobs(git, from, to));
    }
    return each;
  }, live);
  return read.flat();
}
async function deriveAll(git, facts, jobs, derived, known, live) {
  const sides = facts.sides ?? {};
  const forkOf = ({ branch, base }) => {
    if (!base) return null;
    if (base.tip === branch.tip || known(branch, base) === 0) return branch.commit;
    if (base.tip === facts.mainTip && sides.fork?.[branch.tip] !== void 0) return sides.fork[branch.tip];
    if (facts.nearest[branch.tip] === base.tip) return base.commit;
    return void 0;
  };
  const forks = /* @__PURE__ */ new Map();
  const unknown = [];
  for (let index = 0; index < jobs.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const fork = forkOf(jobs[index][1]);
    if (fork === void 0) unknown.push(jobs[index]);
    else forks.set(jobs[index][0], fork);
  }
  await mapLimit(unknown, PARALLEL, async ([key, { branch, base }]) => {
    const found = await git(["merge-base", branch.commit, base.commit]);
    forks.set(key, found.ok && found.text ? lines(found.text)[0] : null);
  }, live);
  const forked = jobs.filter(([key, { branch }]) => forks.get(key) && forks.get(key) !== branch.commit);
  const sinceFork = /* @__PURE__ */ new Map();
  (await changedBlobsOf(git, forked.map(([key, { branch }]) => [forks.get(key), branch.commit]), live)).forEach((changed, index) => sinceFork.set(forked[index][0], changed));
  const apart = forked.filter(([key, { base }]) => sinceFork.get(key).size && base.commit !== forks.get(key));
  const fromBase = /* @__PURE__ */ new Map();
  (await changedBlobsOf(git, apart.map(([, { branch, base }]) => [base.commit, branch.commit]), live)).forEach((changed, index) => fromBase.set(apart[index][0], new Set(changed.keys())));
  const peopleOf = (key, { branch, base }) => {
    const fork = forks.get(key);
    if (fork === branch.commit) return { last: null, count: 0 };
    if (base && base.tip === facts.mainTip && sides.fork?.[branch.tip] !== void 0 && fork === sides.fork[branch.tip]) return { last: sides.author[branch.tip] ?? null, count: sides.names[branch.tip]?.size ?? 0 };
    if (base && facts.nearest[branch.tip] === base.tip && sides.nearValid?.[branch.tip]) return { last: sides.author[branch.tip] ?? null, count: sides.nearNames[branch.tip]?.size ?? 0 };
    return void 0;
  };
  const people = /* @__PURE__ */ new Map();
  const unread = [];
  for (let index = 0; index < jobs.length; index += 1) {
    if (index % TURN === TURN - 1) await pause();
    const found = peopleOf(...jobs[index]);
    if (found) people.set(jobs[index][0], found);
    else unread.push(jobs[index]);
  }
  await mapLimit(unread, PARALLEL, async ([key, { branch }]) => {
    people.set(key, await peopleSince(git, branch.commit, forks.get(key)));
  }, live);
  for (const [key, { base }] of jobs) {
    const fork = forks.get(key);
    const changed = sinceFork.get(key);
    let paths = null;
    if (fork) {
      const held = changed ?? /* @__PURE__ */ new Map();
      const differs = fromBase.get(key) ?? (base.commit === fork ? new Set(held.keys()) : /* @__PURE__ */ new Set());
      paths = [...held.keys()].filter((file) => differs.has(file)).sort(byText);
    }
    derived.set(key, { fork, files: paths ? paths.length : null, paths, blobs: paths ? paths.map((file) => changed.get(file)) : null, people: people.get(key) });
  }
}
async function peopleSince(git, tip, fork) {
  const since = [tip, ...fork ? [`^${fork}`] : []];
  let last = null;
  const names = /* @__PURE__ */ new Set();
  await eachLine(git, ["log", "--format=%aN", ...since], (name) => {
    last ??= name;
    names.add(nameKey(name));
    return true;
  });
  if (last?.startsWith("\0")) {
    const newest = await git(["log", "-1", "--format=%aN", ...since]);
    last = newest.ok ? newest.text : null;
  }
  return { last, count: names.size };
}
function createBranchReader(git) {
  let facts = null;
  let factsKey = null;
  const answers = /* @__PURE__ */ new Map();
  const queued = /* @__PURE__ */ new Map();
  let latest = null;
  let running = null;
  let derived = /* @__PURE__ */ new Map();
  const keep = (key, model) => {
    answers.delete(key);
    answers.set(key, model);
    while (answers.size > ANSWERS) answers.delete(answers.keys().next().value);
  };
  async function readOne(job) {
    const live = () => latest === job.tipsKey;
    if (factsKey !== job.tipsKey) {
      facts = null;
      factsKey = null;
      derived = /* @__PURE__ */ new Map();
      answers.clear();
      const read = await readBranchFacts(git, live);
      factsKey = read?.key ?? job.tipsKey;
      facts = read;
    }
    if (facts === null) {
      keep(job.key, { defaultBranch: null, branches: [] });
      return;
    }
    const model = await readBranches(git, facts, job.owned, { live, derived });
    keep(`${factsKey}\0\0${[...job.owned].sort(byText).join("\0")}`, model);
  }
  function start() {
    let run = null;
    run = (async () => {
      await null;
      try {
        while (queued.size) {
          const job = queued.values().next().value;
          queued.delete(job.key);
          if (answers.has(job.key)) continue;
          try {
            await readOne(job);
          } catch {
          }
        }
      } finally {
        if (running === run) running = null;
      }
    })();
    running = run;
  }
  const keyOf = (tipsKey, names) => `${tipsKey}\0\0${[...names].sort(byText).join("\0")}`;
  return {
    /** The model for these tips and owners when it is read, and otherwise undefined, without queuing a read, for tips that a running fetch may still move. */
    ready(tipsKey, owned) {
      const key = keyOf(tipsKey, new Set(owned));
      if (!answers.has(key)) return void 0;
      const model = answers.get(key);
      keep(key, model);
      return model;
    },
    answer(tipsKey, owned) {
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
      while (queued.size > ANSWERS) queued.delete(queued.keys().next().value);
      if (!running) start();
      return void 0;
    },
    /** Whether a read is running, so a caller can hold back a fetch that would supersede it. */
    get reading() {
      return running !== null;
    },
    /** Settles once no read runs, for tests and for a caller that waits on the answer. */
    async idle() {
      while (running) await running;
    }
  };
}
export {
  Superseded,
  byCodePoint,
  createBranchReader,
  rankBranches,
  readBranchFacts,
  readBranches,
  tipsKeyOf
};
