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