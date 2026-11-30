import { buildContourPaths } from "./contour.js";
import { ContourRegionCache, framePainter, songSizeOf } from "./region_cache.js";
import { createRegionRasterizer, rasterizeEndpoint, styleKeyOf } from "./rasterize_endpoint.js";
import { getViewBounds, planRegion, checkBudget } from "./geometry.js";
import { createGate, due, started, settled } from "./rate_gate.js";

const BUILD_INTERVAL_MS = 16;
const PREFETCH_PX = 96;
const MAX_LOOKAHEAD_PX = 768;
const MOTION_IDLE_MS = 150;
const WORKER_TIMEOUT_MS = 2000;

function imageKey(args, songSize, ratio) {
    return JSON.stringify([args.res, args.levels, args.scale, args.dampening, args.settings, args.phase ?? 0,
        songSize.width, songSize.height, styleKeyOf(args), ratio]);
}

function visibleBounds(view, songSize) {
    const v = getViewBounds(view);
    return { left: Math.max(0, v.left), top: Math.max(0, v.top),
        right: Math.min(v.right, songSize.width), bottom: Math.min(v.bottom, songSize.height) };
}
const covers = (r, v) => r.x <= v.left && r.y <= v.top && r.x + r.width >= v.right && r.y + r.height >= v.bottom;
function coverage(r, v) {
    return Math.max(0, Math.min(r.x + r.width, v.right) - Math.max(r.x, v.left)) *
        Math.max(0, Math.min(r.y + r.height, v.bottom) - Math.max(r.y, v.top));
}
function nearEdge(r, v, songSize, px, lead) {
    return (r.x > 0 && v.left - r.x < px + Math.max(0, -lead)) ||
        (r.y > 0 && v.top - r.y < px) ||
        (r.x + r.width < songSize.width && r.x + r.width - v.right < px + Math.max(0, lead)) ||
        (r.y + r.height < songSize.height && r.y + r.height - v.bottom < px);
}

// The page copies cached images. With a healthy worker, scrolling never builds geometry
// on the page, even after a disjoint jump. Uncovered decorative areas stay clear until
// the worker catches up. First paint, changed settings, and fallback still build here.
// maxSamples bounds geometry; cached base + highlight images share a bounded LRU.
export function createCanvasContour(canvas, {
    baseAlpha = 1, maxSamples, useWorker = true, buildIntervalMs = BUILD_INTERVAL_MS,
    prefetchPx = PREFETCH_PX, workerTimeoutMs = WORKER_TIMEOUT_MS,
} = {}) {
    const cache = new ContourRegionCache(buildContourPaths, 3, { maxSamples });
    const rasterizer = createRegionRasterizer({ capacity: 3 });
    let worker = null;
    let destroyed = false;
    let args = null;
    let rects = [];
    let rectsKey = "[]";
    let viewKey = "";
    let view = { width: 0, height: 0, offsetX: 0, offsetY: 0, clip: null, songSize: null };
    let velocityX = 0;
    let lastViewMs = null;
    let lastMotionMs = -Infinity;
    let buildMs = 32;  // smoothed worker round trip, including transfer
    let gate = createGate(buildIntervalMs, { minMs: 1, maxMs: 1000 });
    let wanted = false;
    let wakeTimer = null;
    let timeoutTimer = null;
    let requestedFor = null;
    let lastRequest = null;
    let workerBuilds = 0;
    let fallbacks = 0;

    function lookahead(now) {
        if (!Number.isFinite(velocityX) || now - lastMotionMs > MOTION_IDLE_MS) return 0;
        return Math.sign(velocityX) * Math.min(MAX_LOOKAHEAD_PX, Math.abs(velocityX) * (buildMs + gate.intervalMs));
    }

    // Expand in the direction of travel, retaining the entire real viewport. Reduce
    // prediction when needed to respect the existing geometry and device-pixel budgets.
    function buildView(songSize, ratio, now) {
        let lead = lookahead(now);
        for (;;) {
            const left = Math.max(0, view.offsetX + Math.min(0, lead));
            const right = Math.min(songSize.width, view.offsetX + view.width + Math.max(0, lead));
            const candidate = { width: right - left, height: view.height, offsetX: left, offsetY: view.offsetY };
            const plan = planRegion(candidate, songSize, args.res);
            if (plan && checkBudget(plan, maxSamples) && rasterizer.canHold(plan, ratio)) return { candidate, plan };
            if (lead === 0) return null;
            lead = Math.abs(lead) < 2 ? 0 : lead / 2;
        }
    }

    function clearTimers() {
        if (wakeTimer !== null) clearTimeout(wakeTimer);
        if (timeoutTimer !== null) clearTimeout(timeoutTimer);
        wakeTimer = timeoutTimer = null;
    }

    function disableWorker(reason) {
        if (destroyed) return;
        console.warn("contour worker fallback:", reason);
        clearTimers();
        worker?.terminate();
        worker = null;
        if (gate.inFlightJobId !== null) gate = settled(gate, gate.inFlightJobId);
        wanted = false;
        requestedFor = null;
        fallbacks++;
        paint();  // recover even when the user has already stopped scrolling
    }

    function sendBuild() {
        if (destroyed || !worker || !wanted || !args || !view.width || !view.height) return;
        const now = performance.now();
        const ratio = window.devicePixelRatio || 1;
        const songSize = songSizeOf(view);
        const key = imageKey(args, songSize, ratio);
        const v = visibleBounds(view, songSize);
        const entry = rasterizer.select(key, v);
        // A reversal may have returned to an already-cached region while we waited.
        if (entry && covers(entry.region, v) && !nearEdge(entry.region, v, songSize, prefetchPx, lookahead(now))) {
            wanted = false;
            return;
        }
        if (!due(gate, now)) {
            if (gate.inFlightJobId === null && wakeTimer === null) {
                wakeTimer = setTimeout(() => { wakeTimer = null; sendBuild(); },
                    Math.max(0, gate.intervalMs - (now - gate.lastStartMs)));
            }
            return;  // one running job; completion rechecks the latest viewport
        }
        wanted = false;
        const planned = buildView(songSize, ratio, now);
        if (!planned) return;
        const { candidate, plan } = planned;
        const signature = JSON.stringify([key, plan.x, plan.y, plan.width, plan.height]);
        // Suppress redundant prefetch, but never suppress a missing viewport after
        // an older result was discarded or evicted from the image cache.
        if (signature === lastRequest && entry && covers(entry.region, v)) return;
        lastRequest = signature;
        let jobId;
        ({ gate, jobId } = started(gate, now));
        workerBuilds++;
        timeoutTimer = setTimeout(() => {
            if (gate.inFlightJobId === jobId) disableWorker("build timed out");
        }, workerTimeoutMs);
        try {
            worker.postMessage({ type: "build", jobId, key, view: candidate, songSize, args, ratio });
        } catch (error) {
            disableWorker(error.message ?? error);
        }
    }

    function onBuilt(data) {
        const drop = () => {
            data.base?.close?.(); data.hi?.close?.();
            if (data.region) rasterizer.countReject();
        };
        if (destroyed || !worker || data.jobId !== gate.inFlightJobId) { drop(); return; }
        if (timeoutTimer !== null) clearTimeout(timeoutTimer);
        timeoutTimer = null;
        buildMs = 0.75 * buildMs + 0.25 * Math.min(500, performance.now() - gate.lastStartMs);
        gate = settled(gate, data.jobId);
        const songSize = songSizeOf(view);
        const ratio = window.devicePixelRatio || 1;
        const key = imageKey(args, songSize, ratio);
        const v = visibleBounds(view, songSize);
        const entry = rasterizer.select(key, v);
        if (data.key !== key) { drop(); lastRequest = null; paint(); return; }
        const validRegion = data.region && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(data.region[k])) &&
            data.region.width > 0 && data.region.height > 0 && data.ratio === ratio && rasterizer.canHold(data.region, ratio);
        if (!validRegion || !data.base || !data.hi) {
            // Requests are preflighted against the same limits as the worker. A null
            // reply for these inputs means this worker cannot supply usable images.
            drop(); disableWorker("no usable images returned"); return;
        }
        const helps = coverage(data.region, v) > 0 &&
            (!entry || coverage(data.region, v) >= coverage(entry.region, v));
        // A completed offscreen region can still be useful when the user reverses.
        // Retain it within the LRU budget without replacing better visible coverage.
        rasterizer.adopt({ ...data, activate: helps });
        if (!helps) lastRequest = null;
        // A stale result must cause catch-up even if scrolling has stopped. The next
        // paint reevaluates coverage and submits at most one request for the newest view.
        requestedFor = null;
        paint();
    }

    const paint = framePainter(() => {
        if (destroyed || !args || !view.width || !view.height) return;
        const ratio = window.devicePixelRatio || 1;
        const songSize = songSizeOf(view);
        const key = imageKey(args, songSize, ratio);
        const v = visibleBounds(view, songSize);
        const plan = planRegion(view, songSize, args.res);
        const canCache = plan && checkBudget(plan, maxSamples) && rasterizer.canHold(plan, ratio);
        const previous = rasterizer.entry;
        let entry = rasterizer.select(key, v);

        if (entry && worker && canCache) {
            const missing = !covers(entry.region, v);
            const prefetch = entry === previous && nearEdge(entry.region, v, songSize, prefetchPx, lookahead(performance.now()));
            if (missing || (prefetch && requestedFor !== entry)) {
                requestedFor = entry;
                wanted = true;
                sendBuild();
            } else if (!prefetch) wanted = false;
        } else if (!entry || !canCache || !covers(entry.region, v)) {
            // Bootstrap/settings/fallback only. A healthy worker scroll miss above
            // retains compatible images and never reaches this synchronous branch.
            wanted = false;
            requestedFor = null;
            const region = cache.get(view, songSize, args);
            if (!region || !rasterizer.canHold(region, ratio)) {
                rasterizer.clear();
                rasterizeEndpoint(canvas, { region, view, args, rects, ratio, baseAlpha });
                return;
            }
            const { base, hi } = rasterizer.render(region, ratio, args);
            rasterizer.adopt({ key, region, ratio, base, hi });
        }
        rasterizer.blit(canvas, { view, rects, ratio, baseAlpha });
    });

    if (useWorker && typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined") {
        try {
            worker = new Worker(new URL("./contour_worker.js", import.meta.url), { type: "module" });
            worker.onmessage = ({ data }) => { if (data?.type === "built") onBuilt(data); };
            worker.onerror = (event) => disableWorker(event.message ?? event);
            worker.onmessageerror = () => disableWorker("message could not be decoded");
            worker.postMessage({ type: "init", maxSamples });
        } catch (error) {
            disableWorker(error.message ?? error);
        }
    }

    return {
        build(sizeElementId, contourArgs) { args = contourArgs; paint(); },
        setView({ width, height, offsetX = 0, offsetY = 0, clip = null, songSize = null }) {
            const next = { width, height, offsetX, offsetY, clip, songSize };
            const key = JSON.stringify([next, window.devicePixelRatio || 1]);
            if (key === viewKey) return;
            const now = performance.now();
            const elapsed = lastViewMs === null ? Infinity : now - lastViewMs;
            const dx = offsetX - view.offsetX;
            if (width === view.width && height === view.height && elapsed <= MOTION_IDLE_MS) {
                if (dx) { velocityX = dx / Math.max(16, elapsed); lastMotionMs = now; }
            } else velocityX = 0;
            lastViewMs = now;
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
        get stats() {
            const entry = rasterizer.entry;
            return { region: entry?.region ?? null, renders: rasterizer.renders, rejects: rasterizer.rejects,
                worker: worker !== null, buildInFlight: gate.inFlightJobId !== null, workerBuilds, fallbacks,
                mainThreadBuilds: cache.buildCount, cacheHits: rasterizer.cacheHits,
                cacheEntries: rasterizer.cacheEntries, cachePixels: rasterizer.cachePixels,
                workerBuildMs: buildMs };
        },
        destroy() {
            destroyed = true;
            clearTimers();
            worker?.terminate();
            worker = null;
            if (gate.inFlightJobId !== null) gate = settled(gate, gate.inFlightJobId);
            wanted = false;
            requestedFor = null;
            rasterizer.clear();
        },
    };
}
