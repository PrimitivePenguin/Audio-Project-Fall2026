// from https://github.com/PrimitivePenguin/contour
import { draw } from "./contour.js"
import { generatePerlin, getNoise } from "./perlin_gen.js"
import { createClock, phaseAt, pause, resume } from "./active_clock.js"
import { createGate, due, started, settled } from "./rate_gate.js"

const DEFAULT_ID = "background_contour";
// Time between updates. rate_gate allows 50–100 ms.
const UPDATE_INTERVAL_MS = 100;
const TOOLBAR_UPDATE_INTERVAL_MS = 250;
// The old loop added `increment` to t once per second (1 FPS), so the clock
// advances by `increment` per second to keep the same motion speed.
const PHASE_SECONDS_PER_INCREMENT = 1;

// One state object per SVG element id, so several contours can run at once.
// { field, num_color, colorlist, dampening, scale, settings, noise,
//   clock, gate, animationID, isAnimating, stopped }
const animations = new Map();

// Removes the previous frame's paths and draws a new one into the given SVG.
// noise: the Perlin instance to sample (from getNoise(settings.seed)).
function drawInto(elementId, field, num_color, colorlist, offcolorlist, dampening, scale, time, settings = {},
                  noise = getNoise(settings.seed)) {
    const svg = document.getElementById(elementId);
    if (!svg) {
        console.warn(`contour: no element with id "${elementId}"`);
        return false;
    }
    // An SVG set up by createContourOverlay has .base/.hi layers: the base gets
    // offcolorlist (not pressed) and the hi layer gets colorlist (pressed).
    // A plain SVG is drawn into directly with colorlist.
    const base = svg.querySelector(":scope > g.base");
    const hi = svg.querySelector(":scope > g.hi");
    const target = base ? { base, hi } : { base: svg };
    const baseColors = base ? (offcolorlist ?? colorlist) : colorlist;
    const modulatedField = generatePerlin(field, scale, dampening, time, settings.height ?? 1, noise);
    draw(target, modulatedField, num_color, baseColors, settings, colorlist);
    return true;
}

function animateLoop(timestamp, elementId) {
    const a = animations.get(elementId);
    if (!a || !a.isAnimating) return;

    if (due(a.gate, timestamp)) {
        let jobId;
        ({ gate: a.gate, jobId } = started(a.gate, timestamp));
        // The phase comes from real elapsed time, so a slow update doesn't slow the motion.
        const t = phaseAt(a.clock, timestamp);
        let ok;
        try {
            ok = drawInto(elementId, a.field, a.num_color, a.colorlist, a.colorlist, a.dampening, a.scale, t, a.settings, a.noise);
        } finally {
            // draw() is synchronous today, so the job settles right away.
            a.gate = settled(a.gate, jobId);
        }
        if (!ok) {
            stopAnimation(elementId);
            return;
        }
    }

    a.animationID = requestAnimationFrame(ts => animateLoop(ts, elementId));
}

// Pauses the clock and cancels the pending frame. Doesn't change `stopped`.
function halt(a) {
    if (a.isAnimating) a.clock = pause(a.clock, performance.now());
    a.isAnimating = false;
    if (a.animationID) cancelAnimationFrame(a.animationID);
    a.animationID = null;
}

// Starts (or restarts with new settings) the animation in the SVG with this id.
// Note: field must come from its own setup() call; generatePerlin overwrites it every frame.
// settings.seed picks the noise (default DEFAULT_SEED in perlin_gen.js).
export function startAnimation(field, colors, colorlist, increment, dampening, scale, settings = {}, elementId = DEFAULT_ID) {
    const prev = animations.get(elementId);
    // Keep the phase on restart so it doesn't jump.
    const phase = prev ? phaseAt(prev.clock, performance.now()) : 0;
    stopAnimation(elementId);
    animations.set(elementId, {
        field, num_color: colors, colorlist, dampening, scale, settings,
        noise: getNoise(settings.seed),
        clock: createClock(phase, increment / PHASE_SECONDS_PER_INCREMENT),
        gate: createGate(UPDATE_INTERVAL_MS, { maxMs: 1000}),
        animationID: null, isAnimating: false, stopped: false,
    });
    resumeAnimation(elementId);
}

// Swaps in a new field (e.g. after the SVG was resized) without changing whether
// the animation is running; the next frame uses it. Returns false if the id was never started.
export function setAnimationField(elementId, field) {
    const a = animations.get(elementId);
    if (!a) return false;
    a.field = field;
    return true;
}

// Stops one animation by id. stopAnimation() with no id stops every animation.
export function stopAnimation(elementId) {
    const ids = elementId === undefined ? [...animations.keys()] : [elementId];
    for (const id of ids) {
        const a = animations.get(id);
        if (!a) continue;
        halt(a);
        a.stopped = true;
    }
}

// Resumes one animation by id, or every animation when called with no id.
// Does nothing for ids that were never started, or that are already running.
export function resumeAnimation(elementId) {
    const ids = elementId === undefined ? [...animations.keys()] : [elementId];
    for (const id of ids) {
        const a = animations.get(id);
        if (!a || a.isAnimating) continue;
        a.isAnimating = true;
        a.stopped = false;
        a.clock = resume(a.clock, performance.now());
        a.animationID = requestAnimationFrame(ts => animateLoop(ts, id));
    }
}

// Draws a single still frame into the SVG with this id.
export function renderFrame(elementId, field, num_color, colorlist, offcolorlist, dampening, scale, time = 0, settings = {}) {
    drawInto(elementId, field, num_color, colorlist, offcolorlist, dampening, scale, time, settings);
}

// Pause everything while the tab is hidden; on return, resume only the
// animations that were running (not ones the page stopped on purpose).
// The clock is paused too, so the motion continues where it left off.
document.addEventListener("visibilitychange", () => {
    for (const [id, a] of animations) {
        if (document.hidden) {
            halt(a);
        } else if (!a.stopped) {
            resumeAnimation(id);
        }
    }
});
