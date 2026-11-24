// Under the personal server, this takes the store Git settings the server handed a context out of its environment before any of its code runs.
import "./machine-environment.mjs";
import { reviewAppDisabled } from "./review/review-app-discovery.mjs";

// The plugin's MCP server, as the host starts it. It is a relay to the person's one personal server, which runs every session's calls,
// unless it is a context that the personal server itself started, which must run the server code rather than relay back to itself, or
// PRISM_REVIEW_APP=off keeps the development behavior of running the server code in this process with the state folder it is given.
if (process.env.PRISM_PERSONAL_CONTEXT === "1" || reviewAppDisabled()) await import("./mcp-server.mjs");
else await import("./mcp-relay.mjs");
