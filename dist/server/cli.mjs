// Generated from src/server/cli.mts by scripts/native-build/compile.mjs.
import { startStandaloneReview, startWorkspacesReview } from "./review/review-server-pool.mjs";
import { restartServer } from "./restart-server.mjs";
import { nameProcess } from "./process-title.mjs";
const USAGE = "Usage: prism review [artifact-path]\n       prism review --workspaces\n       prism restart-server\n\nOpens the Prism review browser for the project in the current directory.\nWithout an artifact path, the browser opens on Attention.\nWith --workspaces, it opens the review app's list of workspaces from any folder.\nrestart-server restarts your personal Prism server at the release of this plugin once its calls in progress end.\n";
const OPEN_FAILED = "prism review: Prism could not open a browser on this machine, so no tab that can make changes opened; the URL above opens a tab that can only read, and the Prism log names each opener that failed.\n";
const [command = "review", artifactPath, ...extra] = process.argv.slice(2);
if (command === "review" || command === "restart-server") nameProcess(command);
if (["-h", "--help", "help"].includes(command) || ["-h", "--help"].includes(artifactPath)) {
  process.stdout.write(USAGE);
} else if (command === "restart-server" && artifactPath === void 0) {
  const [stream, text, code] = await restartServer().then((line) => [process.stdout, `${line}
`, 0], (error) => [process.stderr, `prism restart-server: ${error.message}
`, 1]);
  await new Promise((resolve) => stream.write(text, resolve));
  process.exit(code);
} else if (command !== "review" || extra.length) {
  process.stderr.write(USAGE);
  process.exitCode = 2;
} else if (artifactPath === "--workspaces") {
  let result;
  try {
    result = await startWorkspacesReview();
  } catch (error) {
    process.stderr.write(`prism review: ${error.message}
`);
    process.exit(1);
  }
  process.stdout.write(`${result.url}
`);
  if (result.openFailed) process.stderr.write(OPEN_FAILED);
  else if (!result.opened) process.stderr.write("prism review: no new browser tab opened; an open review tab can switch workspaces; the URL above opens a tab that can only read.\n");
} else {
  let result;
  try {
    result = await startStandaloneReview({ artifactPath });
  } catch (error) {
    process.stderr.write(`prism review: ${error.message}
`);
    process.exit(1);
  }
  process.stdout.write(`${result.url}
`);
  if (result.openFailed) process.stderr.write(OPEN_FAILED);
  if (result.held) {
    const close = async () => {
      await result.held.close();
      process.exit(0);
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  } else if (!result.opened && !result.openFailed) {
    process.stderr.write("prism review: no new browser tab opened; a review tab that is open or opening shows this project or a notice with its link and can make changes; the URL above opens a tab that can only read.\n");
  }
}
