import { getViewBounds, planRegion, checkBudget, buildFromPlan, MAX_SAMPLES } from "./geometry.js"

// A small LRU of overscanned, grid-aligned windows. No composition-sized allocation.
// Global cell coordinates sample the same noise as the original whole-song field.
// options.maxSamples: cell budget per region (see checkBudget); raise it to test res 1–2.
export class ContourRegionCache {
    constructor(buildPaths, capacity = 3, { maxSamples = MAX_SAMPLES } = {}) {
        this.buildPaths = buildPaths;
        this.capacity = capacity;
        this.maxSamples = maxSamples;
        this.regions = [];
        this.key = null;
        this.buildCount = 0;
    }

    // view: { width, height, offsetX, offsetY } in px, from the overlay's setView
    // songSize: { width, height } of the whole song in px (the region is clamped to it)
    // args: drawing settings from toContourArgs
    // Returns a region { x, y, width, height, paths }, or null if the inputs are invalid,
    // the view is outside the song, or the region is over the cell budget.
    get(view, songSize, args) {
        // 1. Validate + plan once. planRegion checks view, res and songSize; the plan is
        // needed for the lookup below and reused for the build on a miss.
        const plan = planRegion(view, songSize, args.res);
        if (!plan || !checkBudget(plan, this.maxSamples)) return null;
        const phase = args.phase ?? 0;

        // 2. Verify whether stored settings is still up to date.
        // songSize is in the key: a region clamped to the old song end would be too short.
        // phase is in the key: noise at another time gives different lines.
        const key = JSON.stringify([args.res, args.levels, args.scale, args.dampening, args.settings,
            songSize.width, songSize.height, phase]);
        if (this.key !== key) {
            this.key = key;
            this.regions.length = 0;
        }

        // Look up whether a cached region already covers the view, clamped to the song
        // (the same edges the plan was clamped to, so a region at the song end can still hit).
        const v = getViewBounds(view);
        const right = Math.min(v.right, plan.x + plan.width);
        const bottom = Math.min(v.bottom, plan.y + plan.height);
        const found = this.regions.findIndex((region) => region.x <= v.left && region.y <= v.top &&
            region.x + region.width >= right && region.y + region.height >= bottom);
        if (found >= 0) {
            const [region] = this.regions.splice(found, 1);
            this.regions.push(region);
            return region;
        }

        // 3. Miss: build from the same plan (noise + contours, see geometry.js).
        // A worker would call buildRegionGeometry instead, which plans for itself.
        const region = buildFromPlan(plan, { ...args, phase }, this.buildPaths);

        this.buildCount++;
        this.regions.push(region);
        
        // 6. Package returns geometry = cache whatever is useful
        if (this.regions.length > this.capacity) this.regions.shift();
        return region;
    }
}

// The song size the overlays pass to get(): view.songSize when the page gives one,
// otherwise no right/bottom limit (the old behaviour). A fixed value, not one derived
// from the view, so scrolling doesn't change the cache key and wipe the cache.
const UNBOUNDED = Object.freeze({ width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER });
export function songSizeOf(view) {
    return view.songSize ?? UNBOUNDED;
}

// Latest state wins: setters, scrolls and note events share one paint per frame.
export function framePainter(paint) {
    let pending = null;
    return () => {
        if (pending !== null) return;
        pending = requestAnimationFrame(() => {
            pending = null;
            paint();
        });
    };
}
