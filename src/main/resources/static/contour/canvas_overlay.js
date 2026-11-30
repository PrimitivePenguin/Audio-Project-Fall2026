import { buildContourPaths } from "./contour.js";
import { ContourRegionCache, framePainter, songSizeOf } from "./region_cache.js";
import { rasterizeEndpoint } from "./rasterize_endpoint.js";

// options.maxSamples: cell budget per cached region (see geometry.js checkBudget).
export function createCanvasContour(canvas, { baseAlpha = 1, maxSamples } = {}) {
    const cache = new ContourRegionCache(buildContourPaths, 3, { maxSamples });
    
    let args = null;
    let rects = [];
    let rectsKey = "[]";
    let viewKey = "";
    let view = { width: 0, height: 0, offsetX: 0, offsetY: 0, clip: null, songSize: null };
    
    const paint = framePainter(() => {
        if (!args || !view.width || !view.height) return;

        // region is null for an invalid view, outside the song, or over budget;
        // rasterizeEndpoint then just clears the canvas so old lines don't stay on screen.
        const region = cache.get(view, songSizeOf(view), args);

        const ratio = window.devicePixelRatio || 1;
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
        paint
    };
}
