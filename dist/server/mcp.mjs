// Generated from src/server/mcp.mts by scripts/native-build/compile.mjs.
import { personalContext } from "./machine-environment.mjs";
import { reviewAppDisabled } from "./review/review-app-discovery.mjs";
if (personalContext || reviewAppDisabled()) await import("./mcp-server.mjs");
else await import("./mcp-relay.mjs");
