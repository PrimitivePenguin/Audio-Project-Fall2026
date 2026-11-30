import { buildContourPaths } from "./contour.js";
import { ContourRegionCache, framePainter, songSizeOf } from "./region_cache.js";
import { rasterizeEndpoint } from "./rasterize_endpoint.js";
import { createGate, due, started, settled } from "./rate_gate.js";

const canUseWorker = (canvas) =>
    typeof Worker !== "undefined" && typeof canvas.transferControlToOffscreen === "function";

// Shortest time between two paint requests to the worker: about one frame at 60 Hz.
const PAINT_INTERVAL_MS = 16;


// options.maxSamples: cell budget per cached region (see geometry.js checkBudget).
// options.useWorker: build and draw in contour_worker.js when the browser supports it
//                    (false forces the main-thread path).
// options.paintIntervalMs: shortest time between paints sent to the worker (default 16).
export function createCanvasContour(canvas, {
    baseAlpha = 1, maxSamples, useWorker = true, paintIntervalMs = PAINT_INTERVAL_MS,
} = {}) {
    let worker = null;
    if (useWorker && canUseWorker(canvas)) {
        const offscreen = canvas.transferControlToOffscreen();
        worker = new Worker(new URL("./contour_worker.js", import.meta.url), { type: "module"});
        worker.postMessage({ type: "init", canvas: offscreen, maxSamples}, [offscreen]);
    }

    const cache = worker ? null: new ContourRegionCache(buildContourPaths, 3, { maxSamples });

    let args = null;
    let rects = [];
    let rectsKey = "[]";
    let viewKey = "";
    let view = { width: 0, height: 0, offsetX: 0, offsetY: 0, clip: null, songSize: null };

    // ---- Worker paint slot -------------------------------------------------------------
    // At most one paint is with the worker at a time (the gate's single in-flight job).
    // - Request identity: each paint carries the jobId from started(); only the worker's
    //   "painted" reply with that same jobId frees the slot (settled ignores others).
    // - Newest only: changes while a paint runs just set `pending`; when the slot frees,
    //   one paint goes out with the latest state, so old scroll positions are never queued.
    // - Interval + wakeup: a paint may start only paintIntervalMs after the previous one;
    //   if it isn't due yet, one timer fires when it is, so the last change is never lost.
    let gate = createGate(paintIntervalMs, { minMs: 1, maxMs: 1000 });
    let pending = false;
    let wakeTimer = null;

    function sendLatest() {
        if (!pending || !args || !view.width || !view.height) return;
        const now = performance.now();
        if (!due(gate, now)) {
            // Busy: the "painted" reply calls sendLatest again.
            // Too soon: wake up when the interval has passed (one timer at a time).
            if (gate.inFlightJobId === null && wakeTimer === null) {
                const wait = Math.max(0, gate.intervalMs - (now - gate.lastStartMs));
                wakeTimer = setTimeout(() => { wakeTimer = null; sendLatest(); }, wait);
            }
            return;
        }
        pending = false;
        let jobId;
        ({ gate, jobId } = started(gate, now));
        worker.postMessage({ type: "paint", jobId, view, songSize: songSizeOf(view), args, rects,
            ratio: window.devicePixelRatio || 1, baseAlpha });
    }

    if (worker) {
        worker.onmessage = ({ data }) => {
            if (data?.type !== "painted") return;
            gate = settled(gate, data.jobId);   // a stale or duplicate jobId changes nothing
            sendLatest();
        };
        // If the worker fails, free the slot so the page isn't stuck waiting forever.
        worker.onerror = (event) => {
            console.warn("contour worker error:", event.message ?? event);
            if (gate.inFlightJobId !== null) gate = settled(gate, gate.inFlightJobId);
        };
    }
    // ------------------------------------------------------------------------------------

    const paint = framePainter(() => {
        if (!args || !view.width || !view.height) return;

        // worker: mark the state as changed and send it when the slot and interval allow
        if (worker) {
            pending = true;
            sendLatest();
            return;
        }

        // region is null for an invalid view, outside the song, or over budget;
        // rasterizeEndpoint then just clears the canvas so old lines don't stay on screen.
        const ratio = window.devicePixelRatio || 1;
        const region = cache.get(view, songSizeOf(view), args);
        rasterizeEndpoint(canvas, { region, view, args, rects, ratio, baseAlpha });
    })
    return {
        // Retain the public API; composition size is deliberately never read here.
        build(sizeElementId, contourArgs) {
            args = contourArgs;
            paint();
        },
        // songSize: { width, height } of the whole song in px; the region is clamped to it.
        // Without it the region has no right/bottom limit.
        setView({ width, height, offsetX = 0, offsetY = 0, clip = null, songSize = null }) {
            const next = { width, height, offsetX, offsetY, clip, songSize };
            const key = JSON.stringify([next, window.devicePixelRatio || 1]);
            if (key === viewKey) return;
            viewKey = key;
            view = next;
            paint();
        },
        setRects(next) {
            const key = JSON.stringify(next);
            if (key === rectsKey) return;
            rectsKey = key;
            rects = next;
            paint();
        },
        paint,
        destroy() {
            if (wakeTimer !== null) clearTimeout(wakeTimer);
            wakeTimer = null;
            worker?.terminate();
        },
    };
}
