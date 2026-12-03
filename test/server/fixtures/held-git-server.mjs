import { spawn } from "node:child_process";
import http from "node:http";

// A smart-HTTP Git server over the bare repositories in root that holds each request while held is set, until release is called, and counts the requests it took.
export async function heldServer(context, root) {
  const state = { requests: 0, held: false, waiting: [] };
  const server = http.createServer((request, response) => {
    state.requests += 1;
    const answer = () => {
      const url = new URL(request.url, "http://127.0.0.1");
      const child = spawn("git", ["http-backend"], { env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] ?? "", HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "", GIT_PROTOCOL: request.headers["git-protocol"] ?? "", REMOTE_ADDR: "127.0.0.1" } });
      request.pipe(child.stdin);
      const chunks = [];
      child.stdout.on("data", (chunk) => chunks.push(chunk));
      child.on("close", () => {
        const output = Buffer.concat(chunks);
        const end = output.indexOf("\r\n\r\n");
        const headers = {};
        let status = 200;
        for (const line of output.subarray(0, end).toString("latin1").split("\r\n")) {
          const [name, ...value] = line.split(":");
          if (name.toLowerCase() === "status") status = Number.parseInt(value.join(":"), 10);
          else headers[name] = value.join(":").trim();
        }
        response.writeHead(status, headers);
        response.end(output.subarray(end + 4));
      });
    };
    if (state.held) state.waiting.push(answer);
    else answer();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state,
    hold() { state.held = true; },
    release() {
      state.held = false;
      for (const answer of state.waiting.splice(0)) answer();
    }
  };
}
