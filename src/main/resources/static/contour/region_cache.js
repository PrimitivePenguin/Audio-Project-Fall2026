import { generatePerlin, getNoise } from "./perlin_gen.js";
import { getViewBounds, checkInputs, planRegion, checkBudget, MAX_SAMPLES } from "./geometry.js"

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
        // 1. check whether inputs are valid (planRegion also checks songSize)
        if (!checkInputs(view, args.res)) return null;

        // 2. plan + budget
        const plan = planRegion(view, songSize, args.res);
        if (!plan || !checkBudget(plan, this.maxSamples)) return null;

        // 3. Verify whether stored settings is still up to date.
        // songSize is in the key: a region clamped to the old song end would be too short.
        const key = JSON.stringify([args.res, args.levels, args.scale, args.dampening, args.settings,
            songSize.width, songSize.height]);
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

        // 4. Create Perlin noise
        const field = Array.from({ length: plan.cols }, () => new Float64Array(plan.rows));
        field.res = args.res;
        field.offsetXCells = plan.offsetXCells;
        field.offsetYCells = plan.offsetYCells;

        // settings.seed picks the noise; settings is in the key, so a new seed clears the cache.
        generatePerlin(field, args.scale, args.dampening, 0, args.settings.height ?? 1, getNoise(args.settings.seed));

        // 5. build contours
        const region = { x: plan.x, y: plan.y, width: plan.width, height: plan.height, paths: this.buildPaths(field, args.levels, args.settings) };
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
