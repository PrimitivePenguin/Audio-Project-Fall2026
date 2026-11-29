export {
  createClock,
  phaseAt,
  start,
  pause,
  resume,
};

// Animation phase driven by real elapsed time, so a slow update
// doesn't slow down the motion itself.
// While running: phase = phase0 + speed * (seconds since anchorMs).
// While paused:  phase = frozenPhase.
// Every function returns a new clock object; the input is never changed.


// Create the clock, returning the start phase as well as creating parameters
function createClock(initialPhase, speed) {
    if (!Number.isFinite(initialPhase)) {
        throw new TypeError(`initialPhase must be a finite number, got ${initialPhase}`);
    }
    if (!Number.isFinite(speed) || speed < 0) {
        throw new RangeError(`speed must be a finite number >= 0, got ${speed}`);
    }

    return {
        phase0: initialPhase,
        frozenPhase: initialPhase,
        anchorMs: null,
        speed,
        running: false,
    };
}


// calculate current phase
function phaseAt(clock, nowMs) {
    if (!clock.running) return clock.frozenPhase;

    const elapsedSeconds = Math.max(0,(nowMs - clock.anchorMs)) / 1000;

    return clock.phase0 + clock.speed * elapsedSeconds;
}

// start
function start(clock, nowMs) {
    // Repeated Play notifications must not reset the anchor.
    if (clock.running) return clock;

    // Start from the initial phase, or the last frozen phase.
    return {
        ...clock,
        phase0: clock.frozenPhase,
        anchorMs: nowMs,
        running: true,
    };
}

function pause(clock, nowMs) {
    // Pausing twice must preserve the first frozen phase.
    if (!clock.running) return clock;

    return {
        ...clock,
        frozenPhase: phaseAt(clock, nowMs),
        running: false,
    };
}

function resume(clock, nowMs) {
    // start() already preserves the frozen phase and ignores duplicate calls.
    return start(clock, nowMs);
}
