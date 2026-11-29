export {
  createGate,
  due,
  started,
  settled,
  setIntervalMs,
};

// Limits how often a job (one contour update) may start.
// A new job may start only when the previous one has settled
// and at least intervalMs has passed since the previous start.
// Every function returns a new gate object; the input is never changed.

const MIN_INTERVAL_MS = 50;
const MAX_INTERVAL_MS = 100;

function checkInterval(intervalMs, minMs, maxMs) {
    if (!Number.isFinite(intervalMs)) {
        throw new TypeError(`intervalMs must be a finite number, got ${intervalMs}`);
    }
    if (intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS) {
        throw new RangeError(
            `intervalMs must be between ${MIN_INTERVAL_MS} and ${MAX_INTERVAL_MS}, got ${intervalMs}`);
    }
}

function createGate(intervalMs, { minMs = MIN_INTERVAL_MS, maxMs = MAX_INTERVAL_MS}) {
    checkInterval(intervalMs, minMs, maxMs);

    return {
        intervalMs,
        lastStartMs: null,
        inFlightJobId: null,
        nextJobId: 1,
    };
}

function due(gate, nowMs) {
    if (gate.inFlightJobId !== null) return false;

    // Allow the first job immediately.
    if (gate.lastStartMs === null) return true;

    return nowMs - gate.lastStartMs >= gate.intervalMs;
}

// Returns { gate, jobId }. Pass jobId to settled() when the job finishes.
function started(gate, nowMs) {
    if (!due(gate, nowMs)) {
        throw new Error("started() called when the gate is not due");
    }

    const jobId = gate.nextJobId;

    return {
        gate: {
            ...gate,
            lastStartMs: nowMs,
            inFlightJobId: jobId,
            nextJobId: jobId + 1,
        },
        jobId,
    };
}

function settled(gate, jobId) {
    // An old or duplicate completion cannot unlock another job.
    if (jobId !== gate.inFlightJobId) return gate;

    return { ...gate, inFlightJobId: null };
}

// Named setIntervalMs so it doesn't shadow the global setInterval.
function setIntervalMs(gate, intervalMs) {
    checkInterval(intervalMs, gate.minMs, gate.maxMs);

    // Preserve lastStartMs and the current job.
    // This operation has no access to the active clock.
    return { ...gate, intervalMs };
}
