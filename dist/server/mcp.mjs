// Generated from src/server/mcp.mts by scripts/native-build/compile.mjs.
import { personalContext } from "./machine-environment.mjs";
import { reviewAppDisabled } from "./review/review-app-discovery.mjs";
import { nameProcess } from "./process-title.mjs";
const runsServer = personalContext || reviewAppDisabled();
nameProcess(runsServer ? "session" : "relay");
if (runsServer) await import("./mcp-server.mjs");
else await import("./mcp-relay.mjs");
