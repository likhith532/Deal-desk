// A single-flight polling gate: requests never overlap. The callback receives
// an isActive predicate so it can discard a response after its component unmounts.
export function createPollingGate() {
  let inFlight = false;
  let active = true;
  return {
    start() { active = true; },
    stop() { active = false; },
    isActive() { return active; },
    async run(task) {
      if (!active || inFlight) return false;
      inFlight = true;
      try {
        await task(() => active);
        return true;
      } finally {
        inFlight = false;
      }
    }
  };
}
