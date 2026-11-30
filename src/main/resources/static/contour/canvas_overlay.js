import { buildContourPaths } from "./contour.js";
import { ContourRegionCache, framePainter, songSizeOf } from "./region_cache.js";
import { rasterizeEndpoint } from "./rasterize_endpoint.js";

const canUseWorker = (canvas) =>
    typeof Worker !== "undefined" && typeof canvas.transferControlToOffscreen === "function";


// options.maxSamples: cell budget per cached region (see geometry.js checkBudget).
// options.useWorker: build and draw in contour_worker.js when the browser supports it
//                    (false forces the main-thread path).
export function createCanvasContour(canvas, { baseAlpha = 1, maxSamples, useWorker = true } = {}) {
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
    
    const paint = framePainter(() => {
        if (!args || !view.width || !view.height) return;
        // Both paths need it; workers have no window, so the page sends it.
        const ratio = window.devicePixelRatio || 1;

        // worker
        if (worker) {
            worker.postMessage( { type: "paint", view, songSize: songSizeOf(view), args, rects, ratio, baseAlpha });
            return;
        }

        // region is null for an invalid view, outside the song, or over budget;
        // rasterizeEndpoint then just clears the canvas so old lines don't stay on screen.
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
        destroy() { worker?.terminate();},
    };
}
