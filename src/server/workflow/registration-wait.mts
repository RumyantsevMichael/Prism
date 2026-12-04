// A tool call whose project's repository name is decided by a registration that another check is still confirming waits for that check before the tool runs,
// so no tool does any work while the repository is unconfirmed, and no tool runs twice for one call.

export const REGISTRATION_POLL_MS = 250;

// The refusal of a repository name check that a registration still being confirmed would decide, which settles once that confirmation ends.
export const pendingRegistration = (error: any) => error?.code === "repository_unconfirmed" && error?.pending === true;

/**
 * Run a call once its repository name check is settled: check runs the check, and run does the call's whole work.
 * A check refused because a registration is still pending is checked again every pollMs until it is not, and run starts only after that.
 * A check that fails for any other reason leaves run to report the failure as its own, since the tool raises it before any work of its own.
 * The pending refusal stands, and run never starts, once stopped says the call ended or the next check would pass the deadline.
 * Run starts at most once: a pending refusal that run itself raises stands, because the work it did before the refusal could not be undone by running it again.
 */
export async function runOnceRegistrationSettles<T>({ check, run, deadline, stopped = () => false, pollMs = REGISTRATION_POLL_MS }: { check: () => Promise<unknown>; run: () => Promise<T>; deadline: number; stopped?: () => boolean; pollMs?: number }): Promise<T> {
  for (;;) {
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
