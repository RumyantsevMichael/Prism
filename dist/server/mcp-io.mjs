// Generated from src/server/mcp-io.mts by scripts/native-build/compile.mjs.
let io = { input: process.stdin, write: (text, done) => {
  process.stdout.write(text, done);
} };
const mcpIo = () => io;
function setMcpIo(next) {
  io = next;
}
export {
  mcpIo,
  setMcpIo
};
