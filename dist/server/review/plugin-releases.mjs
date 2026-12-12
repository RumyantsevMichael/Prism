// Generated from src/server/review/plugin-releases.mts by scripts/native-build/compile.mjs.
import path from "node:path";
const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const QUOTABLE = /^[^\u0000-\u001f\u007f"]{1,4096}$/;
function compareReleases(a, b) {
  const left = RELEASE.exec(a), right = RELEASE.exec(b);
  if (!left || !right) return null;
  for (let index = 1; index <= 3; index += 1) {
    const difference = BigInt(left[index]) - BigInt(right[index]);
    if (difference !== 0n) return difference < 0n ? -1 : 1;
  }
  return 0;
}
function quotablePluginRoot(value) {
  return value !== null && QUOTABLE.test(value) && path.isAbsolute(value) ? value : null;
}
function alignmentSentence({ plugin, server, startedBy, pluginRoot }) {
  if (compareReleases(plugin, server) === -1) {
    return `To align them, update the Prism plugin of this harness to release ${server} and start a new session: in Claude Code run /plugin marketplace update prism and then /plugin update prism@prism, in Codex run codex plugin marketplace upgrade prism, and in Antigravity update Prism from Settings -> Harnesses or run agy plugin install <path>.`;
  }
  if (startedBy === "desktop") return `To align them, update the Prism desktop app, which started your personal Prism server, to release ${plugin}.`;
  const root = quotablePluginRoot(pluginRoot);
  const command = root === null ? `the restart-server command of dist/server/cli.mjs in the Prism plugin of release ${plugin}` : `node "${path.join(root, "dist", "server", "cli.mjs")}" restart-server`;
  return `To align them, run ${command}, which restarts your personal Prism server at release ${plugin} once its calls in progress end, and update the Prism plugin of your other harnesses to release ${plugin}.`;
}
function releaseNotice(releases) {
  return `This session's Prism plugin is release ${releases.plugin}, and your personal Prism server runs release ${releases.server}, which answers this session's tool calls and runs its hooks, while the skills this session loaded are of release ${releases.plugin}. ${alignmentSentence(releases)}`;
}
function toolUnavailable(id, tool, releases) {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32603,
      message: `This session's Prism plugin is release ${releases.plugin}, and your personal Prism server runs release ${releases.server}, which has no tool ${tool}. ${alignmentSentence(releases)}`,
      data: { code: "tool_unavailable", tool, pluginRelease: releases.plugin, serverRelease: releases.server }
    }
  };
}
function withNotice(result, notice) {
  const content = [...Array.isArray(result?.content) ? result.content : [], { type: "text", text: notice }];
  const structured = result?.structuredContent;
  if (!structured || typeof structured !== "object" || Array.isArray(structured)) return { ...result, content };
  return { ...result, content, structuredContent: { ...structured, notes: [...Array.isArray(structured.notes) ? structured.notes : [], notice] } };
}
const movedNotice = ({ plugin, release, folder }) => `Prism moved this session from release ${plugin} to release ${release}, which answers its tool calls from now on, while the skills and hooks this session loaded at its start stay of release ${plugin}. Before you follow a skill of this session, read its newer text in ${path.join(folder, "skills", "<skill>", "SKILL.md")}, and if a tool that the newer text names is not among this session's tools, start a new session to use it.`;
const notRunNotice = ({ release, folder, reason, answering }) => `Prism found release ${release} of its plugin installed in ${folder} but does not run it, because ${reason}, so release ${answering} still answers this session's tool calls.`;
const notMovedNotice = ({ release, reason, answering }) => `Prism could not move this session to release ${release}, because ${reason}, so release ${answering} still answers this session's tool calls.`;
function releaseUnavailable(id, { plugin, release, reason, answering, folder }) {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32603,
      message: `Prism cannot answer this session's tool calls: it could not move this session to release ${release}, because ${reason}, and release ${answering} no longer starts from ${folder}. Start a new session.`,
      data: { code: "release_unavailable", pluginRelease: plugin, release }
    }
  };
}
function movedToolUnavailable(id, tool, { plugin, server }) {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32603,
      message: `This session's Prism plugin is release ${plugin}, and release ${server} of Prism, which answers this session's tool calls, has no tool ${tool}. Start a new session to use the tools of release ${server}.`,
      data: { code: "tool_unavailable", tool, pluginRelease: plugin, serverRelease: server }
    }
  };
}
const serverMovedNotice = ({ from, to, plugin, folder }) => `Prism moved your personal Prism server from release ${from} to release ${to}, which answers this session's tool calls and runs its hooks from now on, while the skills this session loaded at its start stay of release ${plugin}. Before you follow a skill of this session, read its newer text in ${path.join(folder, "skills", "<skill>", "SKILL.md")}, and if a tool that the newer text names is not among this session's tools, start a new session to use it.`;
const serverNotMovedNotice = ({ release, reason, answering }) => `Prism could not move your personal Prism server to release ${release}, because ${reason}, so it stays on release ${answering}.`;
const serverNotRunNotice = ({ release, folder, reason, answering }) => `Prism found release ${release} of its plugin installed in ${folder} but does not run it, because ${reason}, so your personal Prism server stays on release ${answering}.`;
export {
  alignmentSentence,
  compareReleases,
  movedNotice,
  movedToolUnavailable,
  notMovedNotice,
  notRunNotice,
  quotablePluginRoot,
  releaseNotice,
  releaseUnavailable,
  serverMovedNotice,
  serverNotMovedNotice,
  serverNotRunNotice,
  toolUnavailable,
  withNotice
};
