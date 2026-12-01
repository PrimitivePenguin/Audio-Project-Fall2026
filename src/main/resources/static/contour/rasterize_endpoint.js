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


// ===================== CACHED IMAGES =====================

// Largest cached image (device px). A 1280x720 view at res 10 and ratio 2 is about 7M px;
// bigger regions (e.g. 4K screens) draw directly with rasterizeEndpoint instead.
export const MAX_BITMAP_PIXELS = 4096 * 4096;

// The settings that change how the lines look (not where they are: that's the region).
export function styleKeyOf(args) {
    return JSON.stringify([args.levels, args.offcolorlist, args.colorlist, args.settings?.lineWidth ?? 1]);
}

// The default image factory: OffscreenCanvas where it exists (workers and modern pages),
// else a <canvas> element, else none (Node tests): then everything draws directly.
function defaultCreateCanvas() {
    if (typeof OffscreenCanvas !== "undefined") return (width, height) => new OffscreenCanvas(width, height);
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
        return (width, height) => Object.assign(document.createElement("canvas"), { width, height });
    }
    return null;
}

// Device-pixel size of a region's images.
export function imageSize(region, ratio) {
    return { width: Math.ceil(region.width * ratio), height: Math.ceil(region.height * ratio) };
}

// Strokes every level of a region (with its paths) into one new image, in region coordinates.
// stops: the colour stops for this layer (offcolorlist for base, colorlist for highlight).
export function renderLayer(createCanvas, region, ratio, stops, args) {
    const { width, height } = imageSize(region, ratio);
    const layer = createCanvas(width, height);
    const ctx = layer.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    paintContour(ctx, region.paths, args.levels, stops, stops, { lineWidth: args.settings?.lineWidth ?? 1 });
    return layer;
}

// Frees an image's memory now instead of at garbage collection (ImageBitmap.close()).
function release(image) {
    if (image && typeof image.close === "function") image.close();
}

// Same output as rasterizeEndpoint, but the lines are stroked once per region into cached
// images (one for the base colours, one for the highlight colours), and each paint only
// copies them into place. Scrolling inside a region then costs a drawImage, not a re-stroke.
//
// The images can be made here (render, or paint for a main-thread region) or come from a
// worker as ImageBitmaps (adopt). drawImage takes either the same way.
//
// A cached image is reused only if it is compatible with the request (see paint and the
// overlay's key): anything else is rejected and replaced, so an image made for old
// settings or another zoom is never shown. Evicted/incompatible images are closed.
//
// options.createCanvas(width, height): makes an image to draw into (default: see above)
// options.maxPixels: regions with images larger than this are drawn directly instead
// options.capacity: number of recent regions retained (default 1 for existing callers)
// options.maxCachePixels: total retained pixels, counting base and highlight separately
export function createRegionRasterizer({
    createCanvas = defaultCreateCanvas(),
    maxPixels = MAX_BITMAP_PIXELS,
    capacity = 1,
    maxCachePixels = 2 * MAX_BITMAP_PIXELS,
} = {}) {
    // { key, region: { x, y, width, height }, ratio, width, height, base, hi, source }
    // source: the region object the images were made from (paint's compatibility check)
    let cached = null;
    let entries = [];  // least recently used first; includes the active entry
    let hits = 0;
    let renders = 0;     // images stroked here (for tests and benchmarks)
    let rejects = 0;     // cached images thrown away as incompatible

    // Can this region be kept as images at this ratio?
    function canHold(region, ratio) {
        if (!createCanvas || !region) return false;
        const { width, height } = imageSize(region, ratio);
        return width * height <= maxPixels;
    }

    // Strokes base and (optionally) highlight images for a region that has paths.
    function render(region, ratio, args, { hi = true } = {}) {
        const base = renderLayer(createCanvas, region, ratio, args.offcolorlist, args);
        renders++;
        let highlight = null;
        if (hi) { highlight = renderLayer(createCanvas, region, ratio, args.colorlist, args); renders++; }
        return { base, hi: highlight };
    }

    const pixelsOf = (entry) => entry.width * entry.height * (entry.hi ? 2 : 1);
    const cachePixels = () => entries.reduce((total, entry) => total + pixelsOf(entry), 0);
    function trim() {
        // Keep the active region even if a caller sets a budget smaller than one pair.
        while (entries.length > 1 && (entries.length > capacity || cachePixels() > maxCachePixels)) {
            const old = entries.shift();
            release(old.base); release(old.hi);
        }
    }

    // Takes images made elsewhere (e.g. the worker's ImageBitmaps). Recent compatible
    // regions stay available for reverse scrolling, subject to both count and pixel limits.
    // entry: { key, region: { x, y, width, height }, ratio, base, hi }
    function adopt({ key, region, ratio, base, hi = null, source = null, activate = true }) {
        const previous = cached;
        entries = entries.filter((old) => {
            const sameRegion = ['x', 'y', 'width', 'height'].every((k) => old.region[k] === region[k]);
            if (old.key === key && old.ratio === ratio && !sameRegion) return true;
            if (old.base !== base) release(old.base);
            if (old.hi !== hi) release(old.hi);
            return false;
        });
        const { width, height } = imageSize(region, ratio);
        const entry = { key, region: { x: region.x, y: region.y, width: region.width, height: region.height },
            ratio, width, height, base, hi, source };
        entries.push(entry);
        if (!activate && entries.includes(previous)) {
            // Keep the currently displayed image most recent, even when a late
            // worker result is worth retaining for a future reverse scroll.
            entries.splice(entries.indexOf(previous), 1);
            entries.push(previous);
            cached = previous;
        } else cached = entry;
        trim();
    }

    // Select the cached region with the best visible coverage. Prefer the active entry
    // on ties so overlapping regions do not alternate on every frame.
    function select(key, bounds) {
        const overlap = ({ region: r }) => Math.max(0, Math.min(r.x + r.width, bounds.right) - Math.max(r.x, bounds.left)) *
            Math.max(0, Math.min(r.y + r.height, bounds.bottom) - Math.max(r.y, bounds.top));
        let best = cached?.key === key ? cached : null;
        for (const entry of entries) {
            if (entry.key === key && (!best || overlap(entry) > overlap(best))) best = entry;
        }
        if (best && best !== cached) {
            hits++;
            entries.splice(entries.indexOf(best), 1);
            entries.push(best);
            cached = best;
        }
        return best;
    }

    // Drops (and closes) the cached images.
    function clear() {
        for (const entry of entries) { release(entry.base); release(entry.hi); }
        entries = [];
        cached = null;
    }

    // Copies the cached images into the canvas for this view. Returns false (and only
    // clears) when there is nothing cached. Missing highlight image: masks show base only.
    function blit(canvas, { view, rects = [], ratio = 1, baseAlpha = 1 }) {
        const ctx = canvas.getContext("2d");
        const canvasWidth = Math.max(1, Math.round(view.width * ratio));
        const canvasHeight = Math.max(1, Math.round(view.height * ratio));
        if (canvas.width !== canvasWidth) canvas.width = canvasWidth;
        if (canvas.height !== canvasHeight) canvas.height = canvasHeight;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvasWidth, canvasHeight);
        if (!cached) return false;
        const { region, base, hi } = cached;
        // A disjoint jump may keep this entry for a reverse scroll while the worker
        // catches up. The canvas is already clear; avoid submitting invisible images.
        if (region.x + region.width <= view.offsetX || region.x >= view.offsetX + view.width ||
            region.y + region.height <= view.offsetY || region.y >= view.offsetY + view.height) return false;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

        const localRects = rects.map((rect) => ({ ...rect, x: rect.x - region.x, y: rect.y - region.y }));
        const masks = localRects.filter((rect) => !rect.opaque);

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
            ctx.drawImage(base, 0, 0, region.width, region.height);
            ctx.globalAlpha = 1;

            // ... then, inside pressed notes, the highlight colours instead.
            if (masks.length && hi) {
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
                ctx.drawImage(hi, 0, 0, region.width, region.height);
                ctx.restore();
            }

            // Opaque notes are cut out.
            for (const rect of localRects) {
                if (rect.opaque) ctx.clearRect(rect.x, rect.y, rect.width, rect.height);
            }
        } finally {
            ctx.restore();
        }
        return true;
    }

    // One-call version for a region built on this thread (from ContourRegionCache):
    // reuses the cached images when they were made from this same region object at this
    // ratio and style, else rejects them and strokes new ones (highlight only once a note
    // is pressed). Falls back to rasterizeEndpoint for no region or images over maxPixels.
    function paint(canvas, options) {
        const { region, args, rects = [], ratio = 1 } = options;
        if (!region || !canHold(region, ratio)) {
            clear();
            return rasterizeEndpoint(canvas, options);
        }
        const key = styleKeyOf(args);
        const { width, height } = imageSize(region, ratio);
        const compatible = cached !== null && cached.source === region && cached.ratio === ratio &&
            cached.key === key && cached.width === width && cached.height === height;
        if (!compatible) {
            if (cached) rejects++;
            const { base } = render(region, ratio, args, { hi: false });
            adopt({ key, region, ratio, base, hi: null, source: region });
        }
        if (!cached.hi && rects.some((rect) => !rect.opaque)) {
            cached.hi = renderLayer(createCanvas, region, ratio, args.colorlist, args);
            renders++;
            trim();
        }
        blit(canvas, options);
        return canvas;
    }

    return {
        paint, render, adopt, select, blit, clear, canHold,
        // The cached entry (read-only use): { key, region, ratio, width, height, base, hi }
        get entry() { return cached; },
        get renders() { return renders; },
        get rejects() { return rejects; },
        get cacheEntries() { return entries.length; },
        get cachePixels() { return cachePixels(); },
        get cacheHits() { return hits; },
        // Counts an image the caller threw away as incompatible (e.g. a stale worker reply).
        countReject() { rejects++; },
    };
}
