// A single-flight polling gate: requests never overlap, and a stopped
// component cannot apply results after it has unmounted.
export function createPollingGate() {
  let inFlight = false;
  let active = true;
  return {
    start() { active = true; },
    stop() { active = false; },
    async run(task) {
      if (!active || inFlight) return false;
      inFlight = true;
      try {
        await task();
        return true;
      } finally {
        inFlight = false;
      }
    }
  };
}
