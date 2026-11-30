import { buildContourPaths } from "./contour.js";
import { rasterizeEndpoint } from "./rasterize_endpoint.js";
import { ContourRegionCache } from "./region_cache.js";

let canvas = null;
let cache = null;

self.onmessage = ({ data }) => {
    if (data.type === "init") {
        canvas = data.canvas;
        cache = new ContourRegionCache(buildContourPaths, 3, { maxSamples: data.maxSamples });
        return;
    }
    if (data.type !== "paint" || !canvas) return;

    const { view, songSize, args, rects, ratio, baseAlpha } = data;
    const region = cache.get(view, songSize, args);   // null → rasterizeEndpoint just clears
    rasterizeEndpoint(canvas, { region, view, args, rects, ratio, baseAlpha });
};