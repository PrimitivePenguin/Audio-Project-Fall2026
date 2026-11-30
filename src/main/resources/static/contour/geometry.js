import { generatePerlin, getNoise } from "./perlin_gen.js";
import { buildContourStrings } from "./contour.js";

const MAX_VIEW_PX = 16384;
const MIN_RES = 1;
const MAX_SAMPLES = 500000;

export { getViewBounds, checkInputs, planRegion, checkBudget, allocateField, buildFromPlan, MAX_SAMPLES };

function getViewBounds(view) {
    const left = view.offsetX;
    const top = view.offsetY;
    const right = left + view.width;
    const bottom = top + view.height;

    return { left, top, right, bottom };
}

function checkInputs(view, res) {
    if (view == null) return false;

    const { width, height, offsetX, offsetY } = view;

    const finite = [width, height, offsetX, offsetY].every(Number.isFinite);

    if (!finite) return false;
    if (width <= 0 || height <= 0) return false;
    if (width > MAX_VIEW_PX || height > MAX_VIEW_PX) return false;
    if (!Number.isFinite(res) || res < MIN_RES) {
        return false;
    }

    const bounds = getViewBounds(view);

    return Number.isFinite(bounds.right) && Number.isFinite(bounds.bottom);
}

function planRegion(view, songSize, res, marginX = 192, marginY = 192) {
    if (!checkInputs(view, res)) return null;

    if (!songSize ||
        !Number.isFinite(songSize.width) || !Number.isFinite(songSize.height) ||
        songSize.width <= 0 || songSize.height <= 0)  {return null; }

    if (![marginX, marginY].every((m) => Number.isFinite(m) && m >= 0)) return null;

    const bounds = getViewBounds(view);

    // If view is outside songSize, reject it
    if (bounds.right <= 0 || bounds.bottom <= 0 || bounds.left >= songSize.width || bounds.top >= songSize.height) return null;

    const marginCellsX = Math.ceil(marginX / res);
    const marginCellsY = Math.ceil(marginY / res);

    const maxX = Math.ceil(songSize.width / res);
    const maxY = Math.ceil(songSize.height / res);

    const leftCell = Math.max(0, Math.floor(bounds.left / res) - marginCellsX);
    const topCell = Math.max(0, Math.floor(bounds.top / res) - marginCellsY);
    const rightCell = Math.min(maxX, Math.ceil(bounds.right / res) + marginCellsX);
    const bottomCell = Math.min(maxY, Math.ceil(bounds.bottom / res) + marginCellsY);

    if (![leftCell, topCell, rightCell, bottomCell].every(Number.isSafeInteger)) return null;

    if (rightCell <= leftCell || bottomCell <= topCell) return null;

    const cellsX = rightCell - leftCell;
    const cellsY = bottomCell - topCell;

    return { x: leftCell * res,
        y: topCell * res,
        width: cellsX * res,
        height: cellsY * res,
        cols: cellsX + 1,
        rows: cellsY + 1,
        offsetXCells: leftCell,
        offsetYCells: topCell,
        res: res
    };
}

// maxSamples: the most grid samples (cols * rows) one region may have.
// The default suits the app (res 5–20); tests and benchmarks at res 1–2 pass a larger value.
function checkBudget(plan, maxSamples = MAX_SAMPLES) {
    if (plan == null) return false;
    const { cols, rows } = plan;

    if (!Number.isSafeInteger(cols) || !Number.isSafeInteger(rows)) return false;
    if (cols <= 0 || rows <= 0) return false;

    const samples = cols * rows;

    return Number.isSafeInteger(samples) && samples <= maxSamples;
}


// Creates the noise field for a plan: one Float64Array per column, plus the grid
// spacing and global cell offset the noise and contour builders read.
function allocateField(plan) {
    const field = Array.from({ length: plan.cols }, () => new Float64Array(plan.rows));
    field.res = plan.res;
    field.offsetXCells = plan.offsetXCells;
    field.offsetYCells = plan.offsetYCells;
    return field;
}

// Entry point for callers with no plan yet (e.g. a worker): validates and plans,
// then builds. Returns null for invalid input, a view outside the song, or over budget.
// request: { view, songSize, res, levels, scale, dampening, settings,
//            phase?, marginX?, marginY?, maxSamples? }
// buildPaths defaults to SVG strings, which (unlike Path2D) can be sent with postMessage.
export function buildRegionGeometry(request, buildPaths = buildContourStrings) {
    const { view, songSize, res, marginX = 192, marginY = 192, maxSamples = MAX_SAMPLES } = request;

    // 1-2. Validate + plan (planRegion runs checkInputs and checks songSize and margins)
    const plan = planRegion(view, songSize, res, marginX, marginY);

    // 3. Validate workload
    if (!plan || !checkBudget(plan, maxSamples)) return null;

    return buildFromPlan(plan, request, buildPaths);
}

// The work itself, for a plan that planRegion + checkBudget already accepted
// (the cache calls this directly, so it doesn't validate a second time).
// settings.seed picks the noise (default DEFAULT_SEED in perlin_gen.js).
function buildFromPlan(plan, { levels, scale, dampening, settings = {}, phase = 0 }, buildPaths) {
    // 4. Allocate numerical field
    const field = allocateField(plan);

    // 5-6. Fill it with seeded noise (one shared instance per seed)
    generatePerlin(field, scale, dampening, phase, settings.height ?? 1, getNoise(settings.seed));

    // 7. Build contour geometry, at the same res the region was planned with
    const paths = buildPaths(field, levels, { ...settings, res: plan.res });

    // 8. Return completed geometry
    return { x: plan.x, y: plan.y, width: plan.width, height: plan.height, phase, paths };
}