import http from "node:http";
import { WAIT_MS } from "./wait.mjs";

/**
 * Opens a review app's viewer stream as a connected tab does, and resolves once the server has registered the tab, which the session event
 * that it sends first shows, so a change the test makes next reaches the tab. Its `events` resolves with the first `count` events named
 * `name`, or rejects with what it saw after `timeout`.
 */
export function viewerEvents(context, url, name, count, { timeout = WAIT_MS } = {}) {
  return new Promise((connected, failed) => {
    const seen = [];
    let resolve;
    let reject;
    const events = new Promise((done, refused) => { resolve = done; reject = refused; });
    events.catch(() => {});
    const request = http.get(url, (response) => {
      context.after(() => response.destroy());
      let buffer = "";
      response.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let end;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event === "session") connected({ events });
          if (event === name) {
            seen.push(JSON.parse(data));
            if (seen.length === count) resolve(seen);
          }
        }
      });
    });
    request.once("error", (error) => { failed(error); reject(error); });
    setTimeout(() => {
      const error = new Error(`Saw ${seen.length} ${name} events.`);
      failed(error);
      reject(error);
    }, timeout).unref();
  });
}
