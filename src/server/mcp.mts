// Under the personal server, this takes the store Git settings and the context marker that the server handed a context out of its
// environment before any of its code runs, so nothing the context starts inherits either.
import { personalContext } from "./machine-environment.mjs";
import { reviewAppDisabled } from "./review/review-app-discovery.mjs";
import { nameProcess } from "./process-title.mjs";

// The plugin's MCP server, as the host starts it. It is a relay to the person's one personal server, which runs every session's calls,
// unless it is a context that the personal server itself started, which must run the server code rather than relay back to itself, or
// PRISM_REVIEW_APP=off keeps the development behavior of running the server code in this process with the state folder it is given.
// A process that runs the server code for a session is a session, and one that only passes calls to the personal server is a relay.
const runsServer = personalContext || reviewAppDisabled();
nameProcess(runsServer ? "session" : "relay");
if (runsServer) await import("./mcp-server.mjs");
else await import("./mcp-relay.mjs");
