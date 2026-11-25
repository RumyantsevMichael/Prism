import path from "node:path";

// A session's plugin release against the personal server's: which is newer, how the person aligns them, and the sentence that tells a
// session of another release that the server answers its calls and runs its hooks while its skills are of its own release.

export type Starter = "plugin" | "desktop" | string;

const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// A plugin folder that the sentence quotes after node: an absolute path of reasonable length that no control character or quote can break.
const QUOTABLE = /^[^\u0000-\u001f\u007f"]{1,4096}$/;

/** -1, 0, or 1 when both releases have the form major.minor.patch, and null when they are unordered. */
export function compareReleases(a: string, b: string): -1 | 0 | 1 | null {
  const left = RELEASE.exec(a), right = RELEASE.exec(b);
  if (!left || !right) return null;
  for (let index = 1; index <= 3; index += 1) {
    const difference = BigInt(left[index]) - BigInt(right[index]);
    if (difference !== 0n) return difference < 0n ? -1 : 1;
  }
  return 0;
}

/** A hello's plugin folder as the sentence may quote it, or null for one that is not an absolute path it can quote whole. */
export function quotablePluginRoot(value: string | null) {
  return value !== null && QUOTABLE.test(value) && path.isAbsolute(value) ? value : null;
}

/** How the person aligns a session of release `plugin` with a server of release `server` that `startedBy` started. */
export function alignmentSentence({ plugin, server, startedBy, pluginRoot }: { plugin: string; server: string; startedBy: Starter; pluginRoot: string | null }) {
  if (compareReleases(plugin, server) === -1) {
    return `To align them, update the Prism plugin of this harness to release ${server} and start a new session: in Claude Code run /plugin marketplace update prism and then /plugin update prism@prism, and in Codex run codex plugin marketplace upgrade prism.`;
  }
  if (startedBy === "desktop") return `To align them, update the Prism desktop app, which started your personal Prism server, to release ${plugin}.`;
  const root = quotablePluginRoot(pluginRoot);
  const command = root === null ? `the restart-server command of bin/prism in the Prism plugin of release ${plugin}` : `node "${path.join(root, "bin", "prism")}" restart-server`;
  return `To align them, run ${command}, which restarts your personal Prism server at release ${plugin} once its calls in progress end, and update the Prism plugin of your other harnesses to release ${plugin}.`;
}

type Releases = { plugin: string; server: string; startedBy: Starter; pluginRoot: string | null };

/** The sentence that a session of another release gets once, in its first tool result and at its start. */
export function releaseNotice(releases: Releases) {
  return `This session's Prism plugin is release ${releases.plugin}, and your personal Prism server runs release ${releases.server}, which answers this session's tool calls and runs its hooks, while the skills this session loaded are of release ${releases.plugin}. ${alignmentSentence(releases)}`;
}

/** The refusal of a call from a session of another release for a tool that the server's release does not list. */
export function toolUnavailable(id: unknown, tool: string, releases: Releases) {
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

/** A tool result with the notice as its last text item and, when its structured content is an object, as the last of its notes. */
export function withNotice(result: any, notice: string) {
  const content = [...(Array.isArray(result?.content) ? result.content : []), { type: "text", text: notice }];
  const structured = result?.structuredContent;
  if (!structured || typeof structured !== "object" || Array.isArray(structured)) return { ...result, content };
  return { ...result, content, structuredContent: { ...structured, notes: [...(Array.isArray(structured.notes) ? structured.notes : []), notice] } };
}
