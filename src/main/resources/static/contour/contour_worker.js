import { buildContourPaths } from "./contour.js";
import { rasterizeEndpoint, createRegionRasterizer } from "./rasterize_endpoint.js";
import { ContourRegionCache } from "./region_cache.js";

// Builds and draws the piano-roll contour off the main thread.
// Messages from the page (canvas_overlay.js):
//   { type: "init", canvas: OffscreenCanvas, maxSamples }
//   { type: "paint", jobId, view, songSize, args, rects, ratio, baseAlpha }
// Reply after every paint, even one that drew nothing:
//   { type: "painted", jobId }   (the page frees its single paint slot only for this jobId)

let canvas = null;
let cache = null;
let rasterizer = null;   // cached images per region; null → draw directly every paint

self.onmessage = ({ data }) => {
    if (data.type === "init") {
        canvas = data.canvas;
        cache = new ContourRegionCache(buildContourPaths, 3, { maxSamples: data.maxSamples });
        rasterizer = typeof OffscreenCanvas !== "undefined" ? createRegionRasterizer() : null;
        return;
    }
    if (data.type !== "paint") return;

    try {
        if (!canvas) return;   // paint before init: nothing to draw into
        const { view, songSize, args, rects, ratio, baseAlpha } = data;
        const region = cache.get(view, songSize, args);   // null → just clears
        const options = { region, view, args, rects, ratio, baseAlpha };
        if (rasterizer) rasterizer.paint(canvas, options);
        else rasterizeEndpoint(canvas, options);
    } finally {
        // Always answer, so a failed or skipped paint can't block the page's paint slot.
        self.postMessage({ type: "painted", jobId: data.jobId });
    }
};
