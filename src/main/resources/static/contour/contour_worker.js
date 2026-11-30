import { buildContourPaths } from "./contour.js";
import { buildRegionGeometry, MAX_SAMPLES } from "./geometry.js";
import { renderLayer, imageSize, MAX_BITMAP_PIXELS } from "./rasterize_endpoint.js";

// Builds contour regions off the main thread and returns them as images.
// The page (canvas_overlay.js) keeps the canvas and copies these images every frame.
//
// Messages from the page:
//   { type: "init", maxSamples }
//   { type: "build", jobId, key, view, songSize, args, ratio }
// Reply to every build, even one that made nothing:
//   { type: "built", jobId, key, region: { x, y, width, height } | null, ratio, base, hi }
//   base / hi are ImageBitmaps in the transfer list (moved, not copied); null when region is.

let maxSamples = MAX_SAMPLES;

const canMakeImages = () => typeof OffscreenCanvas !== "undefined";
const createCanvas = (width, height) => new OffscreenCanvas(width, height);
const toBitmap = (layer) => (typeof layer.transferToImageBitmap === "function" ? layer.transferToImageBitmap() : layer);

self.onmessage = ({ data }) => {
    if (data.type === "init") {
        maxSamples = data.maxSamples ?? MAX_SAMPLES;
        return;
    }
    if (data.type !== "build") return;

    const { jobId, key, view, songSize, args, ratio } = data;
    let reply = { type: "built", jobId, key, region: null, ratio, base: null, hi: null };
    const transfer = [];
    try {
        if (!canMakeImages()) return;
        // Plan + noise + contour paths for a region centred on the view.
        const region = buildRegionGeometry({ ...args, view, songSize, maxSamples }, buildContourPaths);
        if (!region) return;   // invalid view, outside the song, or over the cell budget
        const { width, height } = imageSize(region, ratio);
        if (width * height > MAX_BITMAP_PIXELS) return;   // too big: the page draws directly

        const base = toBitmap(renderLayer(createCanvas, region, ratio, args.offcolorlist, args));
        const hi = toBitmap(renderLayer(createCanvas, region, ratio, args.colorlist, args));
        reply = { ...reply, region: { x: region.x, y: region.y, width: region.width, height: region.height }, base, hi };
        transfer.push(base, hi);
    } finally {
        // Always answer, so the page's build slot is freed even when nothing was made.
        self.postMessage(reply, transfer);
    }
};
