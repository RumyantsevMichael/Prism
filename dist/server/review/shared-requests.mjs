// Generated from src/server/review/shared-requests.mts by scripts/native-build/compile.mjs.
function canonicalJson(value) {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
}
function capturedResponse() {
  let status = 200;
  let headersSent = false;
  let ended = false;
  let destroyed = false;
  const headers = {};
  const chunks = [];
  const bytes = (chunk) => Buffer.isBuffer(chunk) ? chunk : Buffer.from(typeof chunk === "string" ? chunk : chunk instanceof Uint8Array ? chunk : String(chunk));
  const capture = {
    get statusCode() {
      return status;
    },
    set statusCode(value) {
      status = value;
    },
    get headersSent() {
      return headersSent;
    },
    get writableEnded() {
      return ended;
    },
    setHeader(name, value) {
      headers[name] = value;
      return capture;
    },
    getHeader(name) {
      return headers[name];
    },
    writeHead(statusCode, extra) {
      status = statusCode;
      if (extra) Object.assign(headers, extra);
      headersSent = true;
      return capture;
    },
    write(chunk) {
      headersSent = true;
      chunks.push(bytes(chunk));
      return true;
    },
    end(chunk) {
      if (chunk !== void 0 && chunk !== null && typeof chunk !== "function") chunks.push(bytes(chunk));
      headersSent = true;
      ended = true;
      return capture;
    },
    destroy() {
      destroyed = true;
      return capture;
    },
    on() {
      return capture;
    },
    once() {
      return capture;
    },
    answer() {
      return { status, headers: { ...headers }, body: Buffer.concat(chunks), ended, destroyed };
    }
  };
  return capture;
}
function replay(response, answer) {
  if (answer.destroyed && !answer.ended) {
    response.destroy();
    return;
  }
  response.writeHead(answer.status, answer.headers);
  response.end(answer.body);
}
function sharedRequests(runner = null) {
  const inFlight = /* @__PURE__ */ new Map();
  function run(key, compute) {
    if (runner) return runner(key, compute);
    const found = inFlight.get(key);
    if (found) return found;
    const running = Promise.resolve().then(compute).finally(() => {
      if (inFlight.get(key) === running) inFlight.delete(key);
    });
    inFlight.set(key, running);
    return running;
  }
  async function answer(response, key, write) {
    const outcome = await run(key, async () => {
      const recorded = capturedResponse();
      try {
        await write(recorded);
        return { answer: recorded.answer() };
      } catch (error) {
        return { error, begun: recorded.headersSent };
      }
    });
    if (outcome.answer) {
      replay(response, outcome.answer);
      return;
    }
    if (outcome.begun) {
      response.destroy();
      return;
    }
    throw outcome.error;
  }
  return {
    run,
    answer,
    /** Stops sharing every computation in flight: the requests that already share one still get its answer, and a request that arrives afterwards computes afresh. */
    forget() {
      inFlight.clear();
    },
    /** The number of computations in flight. */
    get size() {
      return inFlight.size;
    }
  };
}
export {
  canonicalJson,
  sharedRequests
};
