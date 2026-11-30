import { paintContour } from "./contour.js";

// canvas: the <canvas> to draw into
// options: { region: from ContourRegionCache.get, or null to only clear, view: { width, height, offsetX, offsetY, clip? },
//            args: from toContourArgs, rects: note masks in song px (default []),
//            ratio: devicePixelRatio (default 1), baseAlpha: opacity outside the masks (default 1) }
export function rasterizeEndpoint(canvas, { region, view, args, rects = [], ratio = 1, baseAlpha = 1 }) {
    const ctx = canvas.getContext("2d");

    // 1. Calculate backing pixel dimensions
    const width = Math.max(
        1, Math.round(view.width * ratio)
    );

    const height = Math.max(
        1, Math.round(view.height * ratio)
    );

    // 2. Resize canvas if necessary
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    // 3. Reset and clear previous image
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // No region (invalid view, outside the song, or over budget): leave it cleared.
    if (!region) return canvas;

    // 4. Apply device pixel ratio
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    ctx.save();

    try {
        // 5. Clip to permitted drawing area
        if (view.clip) {
            ctx.beginPath();
            ctx.rect(view.clip.x, view.clip.y, view.clip.width, view.clip.height);
            ctx.clip();
        }

        // 6. Align region with viewport
        ctx.translate(region.x - view.offsetX, region.y - view.offsetY);

        // 7. Convert masks to region coordinates
        const localRects = rects.map(rect => ({
            ...rect,
            x: rect.x - region.x,
            y: rect.y - region.y
        }));

        // 8. Rasterize existing contour paths
        paintContour(
            ctx,
            region.paths,
            args.levels,
            args.offcolorlist,
            args.colorlist,
            {
                rects: localRects.filter(
                    rect => !rect.opaque
                ),
                baseAlpha,
                lineWidth: args.settings.lineWidth
            }
        );

        // 9. Clear opaque areas
        for (const rect of localRects) {
            if (rect.opaque) {
                ctx.clearRect(rect.x, rect.y, rect.width, rect.height);
            }
        }
    } finally {
        // 10. Restore drawing state
        ctx.restore();
    }
    return canvas;
}


// ===================== CACHED IMAGES (worker) =====================

// Largest cached image (device px). A 1280x720 view at res 10 and ratio 2 is about 7M px;
// bigger regions (e.g. 4K screens) draw directly with rasterizeEndpoint instead.
const MAX_BITMAP_PIXELS = 4096 * 4096;

// The settings that change how the lines look (not where they are: that's the region).
function styleKeyOf(args) {
    return JSON.stringify([args.levels, args.offcolorlist, args.colorlist, args.settings?.lineWidth ?? 1]);
}

// Same output as rasterizeEndpoint, but the lines are stroked once per region into cached
// images (one for the base colours, one for the highlight colours), and each paint only
// copies them into place. Scrolling inside a region then costs a drawImage, not a re-stroke.
//
// A cached image is reused only if it is compatible with the request: the same region
// object (from ContourRegionCache), pixel ratio, style and size. Anything else is rejected
// and drawn again, so an image made for old settings or another zoom is never shown.
//
// options.createCanvas(width, height): makes an image to draw into (default OffscreenCanvas)
// options.maxPixels: images larger than this fall back to rasterizeEndpoint
export function createRegionRasterizer({
    createCanvas = (width, height) => new OffscreenCanvas(width, height),
    maxPixels = MAX_BITMAP_PIXELS,
} = {}) {
    let cached = null;   // { region, ratio, styleKey, width, height, base, hi }
    let renders = 0;     // images drawn (for tests and benchmarks)
    let rejects = 0;     // cached images thrown away as incompatible

    function compatible(image, region, ratio, styleKey, width, height) {
        return image !== null && image.region === region && image.ratio === ratio &&
            image.styleKey === styleKey && image.width === width && image.height === height;
    }

    // Strokes every level of the region into a new image, in region coordinates.
    function renderLayer(region, ratio, width, height, stops, args) {
        const layer = createCanvas(width, height);
        const ctx = layer.getContext("2d");
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        paintContour(ctx, region.paths, args.levels, stops, stops, { lineWidth: args.settings?.lineWidth ?? 1 });
        renders++;
        return layer;
    }

    function paint(canvas, options) {
        const { region, view, args, rects = [], ratio = 1, baseAlpha = 1 } = options;
        if (!region) return rasterizeEndpoint(canvas, options);   // only clears

        const width = Math.ceil(region.width * ratio);
        const height = Math.ceil(region.height * ratio);
        if (width * height > maxPixels) {
            cached = null;                                        // too big to keep as an image
            return rasterizeEndpoint(canvas, options);
        }

        // Reject an incompatible image; draw the base layer again.
        const styleKey = styleKeyOf(args);
        if (!compatible(cached, region, ratio, styleKey, width, height)) {
            if (cached) rejects++;
            cached = { region, ratio, styleKey, width, height,
                base: renderLayer(region, ratio, width, height, args.offcolorlist, args), hi: null };
        }

        const localRects = rects.map((rect) => ({ ...rect, x: rect.x - region.x, y: rect.y - region.y }));
        const masks = localRects.filter((rect) => !rect.opaque);
        // The highlight layer is only needed once a note is pressed.
        if (masks.length && !cached.hi) {
            cached.hi = renderLayer(region, ratio, width, height, args.colorlist, args);
        }

        // Size and clear the visible canvas, as rasterizeEndpoint does.
        const ctx = canvas.getContext("2d");
        const canvasWidth = Math.max(1, Math.round(view.width * ratio));
        const canvasHeight = Math.max(1, Math.round(view.height * ratio));
        if (canvas.width !== canvasWidth) canvas.width = canvasWidth;
        if (canvas.height !== canvasHeight) canvas.height = canvasHeight;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvasWidth, canvasHeight);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

        ctx.save();
        try {
            if (view.clip) {
                ctx.beginPath();
                ctx.rect(view.clip.x, view.clip.y, view.clip.width, view.clip.height);
                ctx.clip();
            }
            // Snap the offset to whole device pixels so the copied image stays sharp.
            const dx = Math.round((region.x - view.offsetX) * ratio) / ratio;
            const dy = Math.round((region.y - view.offsetY) * ratio) / ratio;
            ctx.translate(dx, dy);

            // Base colours everywhere (at baseAlpha) ...
            ctx.globalAlpha = baseAlpha;
            ctx.drawImage(cached.base, 0, 0, region.width, region.height);
            ctx.globalAlpha = 1;

            // ... then, inside pressed notes, the highlight colours instead.
            if (masks.length) {
                let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
                ctx.save();
                ctx.beginPath();
                for (const { x, y, width: w, height: h } of masks) {
                    ctx.rect(x, y, w, h);
                    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
                    x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h);
                }
                ctx.clip();
                ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
                ctx.drawImage(cached.hi, 0, 0, region.width, region.height);
                ctx.restore();
            }

            // Opaque notes are cut out.
            for (const rect of localRects) {
                if (rect.opaque) ctx.clearRect(rect.x, rect.y, rect.width, rect.height);
            }
        } finally {
            ctx.restore();
        }
        return canvas;
    }

    return {
        paint,
        get renders() { return renders; },
        get rejects() { return rejects; },
        // Drops the cached images (e.g. to free memory).
        clear() { cached = null; },
    };
}