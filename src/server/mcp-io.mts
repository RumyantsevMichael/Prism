import type { Readable } from "node:stream";

// Where a Prism MCP server of this release reads its host's messages and writes its answers: the process's standard input and output,
// unless the plugin's relay serves its session apart and runs the server in its own process, reading and writing through the relay.

export interface McpIo {
  input: Readable;
  write(text: string, done?: (error?: Error | null) => void): void;
}

let io: McpIo = { input: process.stdin, write: (text, done) => { process.stdout.write(text, done); } };

export const mcpIo = () => io;

/** Gives the server its input and output, before the server module loads. */
export function setMcpIo(next: McpIo) {
  io = next;
}
