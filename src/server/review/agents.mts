// The agents list: every launched session of this computer and every claim of the workspace that no launched session holds, one entry each,
// grouped by what needs the person, with the counts the top bar and the Agents page show. No entry names a claim holder or a launched session's host session id; a claim's entry carries the link to its session when the claim records one.
// Each entry names its harness by the label of Prism's list of hosts, and carries apart client, the name the agent's client gives itself, and label, its claim's label.
import { hostname } from "node:os";
import { archivedLaunches, listLaunches } from "../session/launched-sessions.mjs";
import { readRun } from "../workflow/migration-runs.mjs";
import { loadHeldClaims, loadRoadmapView, migrationRunTitle } from "./workspace-model.mjs";

const GROUPS = ["needs-you", "launched", "other", "expired", "archived"];
// A claim that expired this long ago or more leaves the counts, while the list keeps every expired claim.
const EXPIRED_COUNTED_MS = 24 * 60 * 60 * 1000;
const time = (value: any) => Date.parse(value ?? "") || 0;

const NO_RESULT = "ended-without-result";
const NEEDS_YOU = ["failed", NO_RESULT, "waiting"];
const launchAction = (launch: any) => (launch.state === "waiting" || (launch.state === NO_RESULT && typeof launch.questionGate === "string") ? "answer" : launch.state === "running" ? "stop" : "open");
const launchGroup = (state: any, archived: boolean) => (archived ? "archived" : NEEDS_YOU.includes(state) ? "needs-you" : "launched");

// A launch entry carries questionGate, the no-result gate it was asked, only while that gate is open, as it carries usage only for an ACP agent.
function launchEntry(launch: any, title: string, claim: any, archived: boolean) {
  return {
    id: `launch:${launch.id}`,
    kind: "launch",
    group: launchGroup(launch.state, archived),
    name: title,
    harness: launch.hostLabel ?? launch.host ?? null,
    client: claim?.client ?? null,
    label: claim?.label ?? null,
    model: launch.model ?? null,
    session: null,
    initiative: { id: launch.initiative, title },
    slice: claim ? { ref: claim.ref, title: claim.sliceTitle } : null,
    activity: claim ? claim.activity : null,
    state: launch.state,
    reason: launch.reason ?? null,
    expiresAt: null,
    // A format migration run's session names its run, whose page its name opens in place of an initiative's.
    launch: { id: launch.id, launchedAt: launch.launchedAt, runningMs: launch.runningMs, runs: launch.runs, endedAt: launch.endedAt, exit: launch.exit, resumeCommand: launch.resumeCommand, waitingGate: launch.waitingGate, ...(launch.migrationRun ? { migrationRun: launch.migrationRun } : {}), ...(typeof launch.questionGate === "string" ? { questionGate: launch.questionGate } : {}), ...(launch.usage ? { usage: launch.usage } : {}) },
    action: launchAction(launch)
  };
}

function claimEntry(claim: any, expired: any) {
  return {
    id: `claim:${claim.initiative}/${claim.slug}`,
    kind: "claim",
    group: expired ? "expired" : "other",
    name: claim.label,
    harness: claim.host ?? null,
    client: claim.client ?? null,
    label: claim.label ?? null,
    model: claim.model ?? null,
    session: claim.session ?? null,
    initiative: { id: claim.initiative, title: claim.initiativeTitle },
    slice: { ref: claim.ref, title: claim.sliceTitle },
    activity: claim.activity,
    state: expired ? "expired" : "working",
    reason: null,
    expiresAt: claim.expiresAt,
    launch: null,
    action: null
  };
}

// Within needs-you, failed ones first, then those that ended without a result, then waiting ones; launches the latest launched first; live claims the one that lapses first first; expired ones the latest to lapse first.
const rank = (state: any) => (NEEDS_YOU.includes(state) ? NEEDS_YOU.indexOf(state) : NEEDS_YOU.length);
function order(left: any, right: any) {
  const group = GROUPS.indexOf(left.group) - GROUPS.indexOf(right.group);
  if (group) return group;
  if (left.group === "needs-you" && left.state !== right.state) return rank(left.state) - rank(right.state);
  if (left.kind === "launch") return time(right.launch.launchedAt) - time(left.launch.launchedAt) || right.id.localeCompare(left.id);
  if (left.group === "other") return time(left.expiresAt) - time(right.expiresAt) || left.id.localeCompare(right.id);
  return time(right.expiresAt) - time(left.expiresAt) || left.id.localeCompare(right.id);
}

/** `{ agents, counts }` for the checkout: a launch holds every claim of its initiative whose holder is the launch's holder. */
export async function listAgents({ projectRoot, env = process.env, now = Date.now() }: { projectRoot: string; env?: NodeJS.ProcessEnv; now?: number }) {
  const [{ launches }, { claims }, roadmap] = await Promise.all([
    listLaunches({ projectRoot, env, now }),
    loadHeldClaims(projectRoot).catch(() => ({ claims: [] })),
    loadRoadmapView(projectRoot).catch(() => ({ items: [] }))
  ]);
  const titles = new Map((roadmap.items ?? []).map((item: any) => [item.id, item.title ?? item.id]));
  for (const claim of claims) if (!titles.has(claim.initiative)) titles.set(claim.initiative, claim.initiativeTitle);
  const lapsed = (claim: any) => claim.expired || time(claim.expiresAt) <= now;
  const holds = (launch: any, claim: any) => typeof launch.holder === "string" && claim.holder === launch.holder && claim.initiative === launch.initiative;
  const archived = await archivedLaunches({ launches, env });
  const agents: any[] = [];
  for (const launch of launches) {
    const live = claims.find((claim: any) => holds(launch, claim) && !lapsed(claim)) ?? null;
    // A format migration run belongs to no initiative and is named by its run's type.
    const run = launch.migrationRun ? await readRun(projectRoot, launch.migrationRun).catch(() => null) : null;
    const title = launch.migrationRun ? (run ? migrationRunTitle(run) : "Format migration") : titles.get(launch.initiative) ?? launch.initiative;
    agents.push(launchEntry(launch, title, live, archived.has(launch.id)));
  }
  for (const claim of claims) {
    if (launches.some((launch) => holds(launch, claim))) continue;
    agents.push(claimEntry(claim, lapsed(claim)));
  }
  agents.sort(order);
  // The counts leave archived sessions and claims that expired a day ago or more out.
  const counted = agents.filter((agent: any) => agent.group !== "archived" && !(agent.group === "expired" && now - time(agent.expiresAt) >= EXPIRED_COUNTED_MS));
  const count = (accept: any) => counted.filter(accept).length;
  const counts = {
    all: counted.length,
    needsYou: count((agent: any) => agent.group === "needs-you"),
    failed: count((agent: any) => agent.kind === "launch" && agent.state === "failed"),
    waiting: count((agent: any) => agent.kind === "launch" && agent.state === "waiting"),
    endedWithoutResult: count((agent: any) => agent.kind === "launch" && agent.state === NO_RESULT),
    thisComputer: count((agent: any) => agent.kind === "launch"),
    other: count((agent: any) => agent.group === "other"),
    expired: count((agent: any) => agent.group === "expired"),
    working: count((agent: any) => (agent.kind === "launch" ? agent.state === "running" || agent.state === "waiting" : agent.group === "other"))
  };
  return { agents, counts };
}

/**
 * The agent sessions a note may mention: one per session holder id that an entry of the agents list stands for, also a session that wrote no note,
 * with its name, harness, claim label, activity, work item, machine where known, and whether it runs. Only the mention picker reads this, so the agents list itself names no holder.
 */
export async function listMentionSessions({ projectRoot, env = process.env, now = Date.now() }: { projectRoot: string; env?: NodeJS.ProcessEnv; now?: number }) {
  const [{ launches }, { claims }, roadmap] = await Promise.all([
    listLaunches({ projectRoot, env, now }),
    loadHeldClaims(projectRoot).catch(() => ({ claims: [] })),
    loadRoadmapView(projectRoot).catch(() => ({ items: [] }))
  ]);
  const titles = new Map((roadmap.items ?? []).map((item: any) => [item.id, item.title ?? item.id]));
  const lapsed = (claim: any) => claim.expired || time(claim.expiresAt) <= now;
  const sessions = new Map<string, any>();
  const add = (entry: any) => {
    const known = sessions.get(entry.id);
    // A session listed twice keeps the entry that says it runs, else the first.
    if (!known || (!known.running && entry.running)) sessions.set(entry.id, entry);
  };
  const machine = hostname();
  for (const launch of launches) {
    if (typeof launch.holder !== "string" || !launch.holder || launch.migrationRun) continue;
    const live = claims.find((claim: any) => claim.holder === launch.holder && claim.initiative === launch.initiative && !lapsed(claim)) ?? null;
    add({
      id: launch.holder,
      name: live?.client ?? launch.hostLabel ?? launch.host ?? "Agent session",
      harness: launch.hostLabel ?? launch.host ?? null,
      label: live?.label ?? null,
      activity: live?.activity ?? null,
      workItem: { id: launch.initiative, title: titles.get(launch.initiative) ?? launch.initiative },
      machine,
      running: launch.state === "running" || launch.state === "waiting",
      state: launch.state ?? null
    });
  }
  for (const claim of claims) {
    if (typeof claim.holder !== "string" || !claim.holder) continue;
    // A claim names no machine apart from its label, which names who runs it and where.
    add({
      id: claim.holder,
      name: claim.client ?? claim.host ?? claim.label ?? "Agent session",
      harness: claim.host ?? null,
      label: claim.label ?? null,
      activity: claim.activity ?? null,
      workItem: { id: claim.initiative, title: titles.get(claim.initiative) ?? claim.initiativeTitle ?? claim.initiative },
      machine: null,
      running: !lapsed(claim),
      state: lapsed(claim) ? "expired" : "working"
    });
  }
  return { sessions: [...sessions.values()].sort((left, right) => Number(right.running) - Number(left.running) || String(left.name).localeCompare(String(right.name)) || left.id.localeCompare(right.id)) };
}
