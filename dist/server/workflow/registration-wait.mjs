// Generated from src/server/workflow/registration-wait.mts by scripts/native-build/compile.mjs.
const REGISTRATION_POLL_MS = 250;
const pendingRegistration = (error) => error?.code === "repository_unconfirmed" && error?.pending === true;
async function runOnceRegistrationSettles({ check, run, deadline, stopped = () => false, pollMs = REGISTRATION_POLL_MS }) {
  for (; ; ) {
    try {
      await check();
      break;
    } catch (error) {
      if (!pendingRegistration(error)) break;
      if (stopped() || Date.now() + pollMs > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
  return run();
}
export {
  REGISTRATION_POLL_MS,
  pendingRegistration,
  runOnceRegistrationSettles
};
