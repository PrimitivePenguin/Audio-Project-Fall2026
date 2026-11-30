const MAX_VIEW_PX = 16384;
const MIN_RES = 1;
const MAX_SAMPLES = 500000;

export { getViewBounds, checkInputs, planRegion, checkBudget, MAX_SAMPLES };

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
        offsetYCells: topCell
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