import { buildContourPaths } from "./contour.js";
import { ContourRegionCache, framePainter, songSizeOf } from "./region_cache.js";
import { createRegionRasterizer, rasterizeEndpoint, styleKeyOf } from "./rasterize_endpoint.js";
import { getViewBounds } from "./geometry.js";
import { createGate, due, started, settled } from "./rate_gate.js";

// Shortest time between two build requests to the worker.
const BUILD_INTERVAL_MS = 16;
// Ask the worker for the next region when the view is this close (px) to the cached
// region's edge: half the 192 px margin, so it usually arrives before the view gets there.
const PREFETCH_PX = 96;

// Everything that decides which images are valid: region shape (geometry inputs and song
// size), look (styleKeyOf) and pixel ratio. Images made for another key are rejected.
function imageKey(args, songSize, ratio) {
    return JSON.stringify([args.res, args.levels, args.scale, args.dampening, args.settings, args.phase ?? 0,
        songSize.width, songSize.height, styleKeyOf(args), ratio]);
}

// The view's edges, with right/bottom clamped to the song (regions stop there too).
function visibleBounds(view, songSize) {
    const v = getViewBounds(view);
    return { ...v, right: Math.min(v.right, songSize.width), bottom: Math.min(v.bottom, songSize.height) };
}
const covers = (r, v) => r.x <= v.left && r.y <= v.top && r.x + r.width >= v.right && r.y + r.height >= v.bottom;
const overlaps = (r, v) => r.x < v.right && r.x + r.width > v.left && r.y < v.bottom && r.y + r.height > v.top;
// Share of the visible area a region covers (0..1): decides whether a worker reply helps.
function coverage(r, v) {
    const w = Math.min(r.x + r.width, v.right) - Math.max(r.x, v.left);
    const h = Math.min(r.y + r.height, v.bottom) - Math.max(r.y, v.top);
    const area = (v.right - v.left) * (v.bottom - v.top);
    return w > 0 && h > 0 && area > 0 ? (w * h) / area : 0;
}
// Is the view within `px` of an edge of the region that isn't also the song's edge?
function nearEdge(r, v, songSize, px) {
    return (r.x > 0 && v.left - r.x < px) ||
        (r.y > 0 && v.top - r.y < px) ||
        (r.x + r.width < songSize.width && r.x + r.width - v.right < px) ||
        (r.y + r.height < songSize.height && r.y + r.height - v.bottom < px);
}

// The page owns the canvas and paints it every frame by copying cached region images.
// New regions are built:
// - in contour_worker.js (useWorker, default): requested ahead of time when the view nears
//   the cached region's edge; until the images arrive the old ones keep being drawn;
// - on this thread: on the first paint, after a settings or zoom change, when the view has
//   left the cached region completely, or when there's no worker.
//
// options.maxSamples: cell budget per region (see geometry.js checkBudget)
// options.useWorker: build regions in a worker when the browser supports it (false: never)
// options.buildIntervalMs: shortest time between build requests (default 16)
// options.prefetchPx: how close to a region edge the next region is requested (default 96)
export function createCanvasContour(canvas, {
    baseAlpha = 1, maxSamples, useWorker = true, buildIntervalMs = BUILD_INTERVAL_MS, prefetchPx = PREFETCH_PX,
} = {}) {
    const cache = new ContourRegionCache(buildContourPaths, 3, { maxSamples });   // main-thread builds
    const rasterizer = createRegionRasterizer();

    let worker = null;
    if (useWorker && typeof Worker !== "undefined" && rasterizer.canHold({ width: 1, height: 1 }, 1)) {
        worker = new Worker(new URL("./contour_worker.js", import.meta.url), { type: "module" });
        worker.postMessage({ type: "init", maxSamples });
    }

    let args = null;
    let rects = [];
    let rectsKey = "[]";
    let viewKey = "";
    let view = { width: 0, height: 0, offsetX: 0, offsetY: 0, clip: null, songSize: null };

    // ---- Worker build slot -------------------------------------------------------------
    // - Request identity: each build carries the jobId from started(); only the reply with
    //   the running jobId frees the slot, and only its images can be adopted.
    // - Newest only: a build always uses the view at the moment it is sent; requests made
    //   while one runs just set `wanted`, and the reply sends at most one more.
    // - Interval + wakeup: builds are buildIntervalMs apart; one timer sends a due request.
    // - Once per region: a prefetch is sent once for each cached region (`requestedFor`).
    // - Reject incompatible images: a reply for another key (settings, song size, zoom
    //   changed meanwhile) or one that covers less of the view than the current images
    //   is closed and dropped.
    let gate = createGate(buildIntervalMs, { minMs: 1, maxMs: 1000 });
    let wanted = false;
    let wakeTimer = null;
    let requestedFor = null;   // the cached entry a prefetch was already sent for

    function sendBuild() {
        if (!worker || !wanted || !args || !view.width || !view.height) return;
        const now = performance.now();
        if (!due(gate, now)) {
            if (gate.inFlightJobId === null && wakeTimer === null) {
                const wait = Math.max(0, gate.intervalMs - (now - gate.lastStartMs));
                wakeTimer = setTimeout(() => { wakeTimer = null; sendBuild(); }, wait);
            }
            return;   // busy: the reply calls sendBuild again
        }
        wanted = false;
        const ratio = window.devicePixelRatio || 1;
        const songSize = songSizeOf(view);
        let jobId;
        ({ gate, jobId } = started(gate, now));
        worker.postMessage({ type: "build", jobId, key: imageKey(args, songSize, ratio),
            view: { width: view.width, height: view.height, offsetX: view.offsetX, offsetY: view.offsetY },
            songSize, args, ratio });
    }

    function onBuilt(data) {
        const current = data.jobId === gate.inFlightJobId;
        gate = settled(gate, data.jobId);   // a stale or duplicate jobId changes nothing
        const drop = () => {
            data.base?.close?.(); data.hi?.close?.();
            if (data.region) rasterizer.countReject();
        };
        if (!current || !data.region || !args) { drop(); sendBuild(); return; }

        const songSize = songSizeOf(view);
        const ratio = window.devicePixelRatio || 1;
        const v = visibleBounds(view, songSize);
        const entry = rasterizer.entry;
        const compatible = data.key === imageKey(args, songSize, ratio);
        const helps = !entry || entry.key !== data.key || coverage(data.region, v) >= coverage(entry.region, v);
        if (compatible && helps) {
            rasterizer.adopt({ key: data.key, region: data.region, ratio: data.ratio, base: data.base, hi: data.hi });
            paint();
        } else {
            drop();
            requestedFor = null;   // outdated by the time it arrived: allow a fresh request
        }
        sendBuild();
    }

    if (worker) {
        worker.onmessage = ({ data }) => { if (data?.type === "built") onBuilt(data); };
        // If the worker fails, free the slot; main-thread builds keep the contour working.
        worker.onerror = (event) => {
            console.warn("contour worker error:", event.message ?? event);
            if (gate.inFlightJobId !== null) gate = settled(gate, gate.inFlightJobId);
            requestedFor = null;   // let the next paint ask again
        };
    }
    // ------------------------------------------------------------------------------------

    const paint = framePainter(() => {
        if (!args || !view.width || !view.height) return;
        const ratio = window.devicePixelRatio || 1;
        const songSize = songSizeOf(view);
        const key = imageKey(args, songSize, ratio);
        const v = visibleBounds(view, songSize);

        let entry = rasterizer.entry;
        if (entry && entry.key !== key) entry = null;   // settings or zoom changed: incompatible
        if (entry) {
            if (worker) {
                if (!overlaps(entry.region, v)) entry = null;   // left it completely: build here
                else if (!covers(entry.region, v) || nearEdge(entry.region, v, songSize, prefetchPx)) {
                    if (requestedFor !== entry) { requestedFor = entry; wanted = true; sendBuild(); }
                }
            } else if (!covers(entry.region, v)) {
                entry = null;                                     // no worker: build here
            }
        }

        if (!entry) {
            // Main-thread build: plan, noise, paths (cached), then the images.
            const region = cache.get(view, songSize, args);
            if (!region || !rasterizer.canHold(region, ratio)) {
                // Nothing to show, or too big for images: draw directly (clears for no region).
                rasterizer.clear();
                rasterizeEndpoint(canvas, { region, view, args, rects, ratio, baseAlpha });
                return;
            }
            const { base, hi } = rasterizer.render(region, ratio, args);
            rasterizer.adopt({ key, region, ratio, base, hi });
        }
        rasterizer.blit(canvas, { view, rects, ratio, baseAlpha });
    });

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
        // For tests and the debug log: which images are cached and how many were made.
        get stats() {
            const entry = rasterizer.entry;
            return { region: entry?.region ?? null, renders: rasterizer.renders, rejects: rasterizer.rejects,
                worker: worker !== null, buildInFlight: gate.inFlightJobId !== null };
        },
        destroy() {
            if (wakeTimer !== null) clearTimeout(wakeTimer);
            wakeTimer = null;
            worker?.terminate();
            rasterizer.clear();
        },
    };
}
