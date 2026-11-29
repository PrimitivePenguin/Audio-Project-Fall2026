// from https://github.com/PrimitivePenguin/contour
import { gridRes } from "./perlin_gen.js";

// 2025/11/12 - Rebuilt around edge IDs + stitching so curves (Catmull-Rom, B-spline, natural) can be swapped in
// 2025/11/11 - Separated contour.js to make refactoring to include catmull-rom spline easier
// 2025/09/01 - Each level of the Marching Square algorithm is now added by string
// Marching Square Algorithm from The Coding Train

// Default drawing settings. Override any of these by passing settings to draw().
// curve: "segments" | "linear" | "catmullRom" | "bspline" | "natural"
// points: "interpolate" (smooth placement) | "midpoint" (classic blocky marching squares)
// res is left out on purpose: gridRes is only set once setup() runs, so it is read at draw time.
export const DEFAULT_SETTINGS = { curve: "catmullRom", tension: 1, points: "interpolate", lineWidth: 1 };


// ===================== 1. FIELD =====================
// Done with perlin_gen.js


// ===================== 2. LEVELS =====================

// INPUT:  num_color: number of levels, colorStops: array of [r, g, b]
// OUTPUT: { levels: number[], colors: string[], step: number, minVal: number }
// ACTION: spaces levels evenly from minVal to maxVal and blends a colour for each
function levelColors(num_color, colorStops = [[0, 0, 0], [255, 255, 255]]) {
    const minVal = 0;
    const maxVal = 255;
    const levelStep = (maxVal - minVal) / num_color;
    const levels = [];
    const colors = [];

    for (let i = 0; i < num_color; i++) {
        levels.push(minVal + i * levelStep);

        // Find which colorStops we are between
        const t = num_color > 1 ? i / (num_color - 1) : 0; // normalized 0..1
        const scaled = t * (colorStops.length - 1);
        const idx = Math.floor(scaled);
        const frac = scaled - idx;

        const c1 = colorStops[idx];
        const c2 = colorStops[Math.min(idx + 1, colorStops.length - 1)];

        const r = Math.round(lerp(c1[0], c2[0], frac));
        const g = Math.round(lerp(c1[1], c2[1], frac));
        const b = Math.round(lerp(c1[2], c2[2], frac));

        colors.push(`rgb(${r},${g},${b})`);
    }

    return { levels, colors, step: levelStep, minVal };
}

// INPUT:  a, b: numbers, t: number (0..1)
// OUTPUT: number
// ACTION: linear interpolation from a to b
function lerp(a, b, t) {
    return a + (b - a) * t;
}


// ===================== 3. SEGMENTS =====================

// INPUT:  a, b, c, d: corner values (top-left, top-right, bottom-right, bottom-left), threshold: number
// OUTPUT: state: integer 0–15
// ACTION: sets one bit per corner at or above the threshold (8, 4, 2, 1)
function getState(a, b, c, d, threshold) {
    return ((a >= threshold) << 3) | ((b >= threshold) << 2) | ((c >= threshold) << 1) | (d >= threshold);
}

// INPUT:  (constant, indexed by state 0–15)
// OUTPUT: list of side pairs per state, e.g. [["a","d"], ["b","c"]]
// ACTION: lookup table of which cell sides each line connects
//         (a = top, b = right, c = bottom, d = left)
const CASES = [[], [["c","d"]], [["b","c"]], [["b","d"]],
               [["a","b"]], [["a","d"],["b","c"]], [["a","c"]], [["a","d"]],
               [["a","d"]], [["a","c"]], [["a","b"],["c","d"]], [["a","b"]],
               [["b","d"]], [["b","c"]], [["c","d"]], []];

// INPUT:  side: "a" | "b" | "c" | "d", i, j: cell indices
// OUTPUT: edge ID: 2 * ( i * rows + j), + 1 if vertical edge
// ACTION: names the grid edge a point sits on, so both cells sharing
//         that edge produce the same ID
function edgeId(side, i, j, rows) {
    switch (side) {
        case "a": return 2 * (i * rows + j);           // top    = horizontal edge at row j
        case "b": return 2 * ((i + 1) * rows + j) + 1; // right  = vertical edge at column i+1
        case "c": return 2 * (i * rows + j + 1);       // bottom = horizontal edge at row j+1
        case "d": return 2 * (i * rows + j) + 1;       // left   = vertical edge at column i
    }
}

// INPUT:  field: 2D array, nLevels: number, minVal: number, step: number
// OUTPUT: segsByLevel: array (one per level) of [edgeIdA, edgeIdB] pairs
// ACTION: one pass over all cells; uses the cell's min/max to find only
//         the levels that cross it, then adds that level's segments
function buildAllSegments(field, nLevels, minVal, step) {
    const segsByLevel = Array.from({ length: nLevels }, () => []);
    const cols = field.length;
    const rows = cols ? field[0].length : 0;   // 0-size element: no cells, no segments

    for (let i = 0; i < cols - 1; i++) {
        for (let j = 0; j < rows - 1; j++) {
            const v0 = field[i][j];         // top-left
            const v1 = field[i + 1][j];     // top-right
            const v2 = field[i + 1][j + 1]; // bottom-right
            const v3 = field[i][j + 1];     // bottom-left

            const lo = Math.min(v0, v1, v2, v3);
            const hi = Math.max(v0, v1, v2, v3);

            // Levels are minVal + k * step. Only levels with lo < level <= hi cross this cell.
            const kStart = Math.max(0, Math.floor((lo - minVal) / step) + 1);
            const kEnd = Math.min(nLevels - 1, Math.floor((hi - minVal) / step));

            for (let k = kStart; k <= kEnd; k++) {
                const state = getState(v0, v1, v2, v3, minVal + k * step);
                for (const [s1, s2] of CASES[state]) {
                    segsByLevel[k].push([edgeId(s1, i, j, rows), edgeId(s2, i, j, rows)]);
                }
            }
        }
    }
    return segsByLevel;
}


// ===================== 4. STITCH THE EDGES TOGETHER INTO A SHAPE =====================

// Neighbor tables
let neighborIds = new Int32Array(0); // two slots per edgeID
let neighborCount = new Uint8Array(0); // 0, 1, or 2
let visited = new Uint8Array(0); // 1 already in a chain

// INPUT:  segs: array of [edgeIdA, edgeIdB] pairs (one level)
// OUTPUT: chains: array of { ids: edgeId[] (in order), closed: boolean }
// ACTION: builds a neighbour map, walks open lines from their dead ends
//         first, then walks the remaining closed loops
function stitch(segs) {
    // 1. Build neighbor table: edge ID -> neighbouring edge IDs (at most 2) + every other ID seen
    let maxId = -1;
    for (const [a, b] of segs) maxId = Math.max(maxId, a, b);
    if (neighborCount.length <= maxId) {          // grow only when needed
        neighborIds = new Int32Array(2 * (maxId + 1));
        neighborCount = new Uint8Array(maxId + 1);
        visited = new Uint8Array(maxId + 1);
    }
    const order = [];                              // = the Map's insertion order
    for (const [a, b] of segs) {
        if (neighborCount[a] === 2 || neighborCount[b] === 2) {
            for (const id of order) neighborCount[id] = 0;   // leave the tables clean for the next call
            throw new Error("stitch: an edge has more than two segments");
        }
        if (neighborCount[a] === 0) order.push(a);
        if (neighborCount[b] === 0) order.push(b);
        neighborIds[2 * a + neighborCount[a]++] = b;
        neighborIds[2 * b + neighborCount[b]++] = a;
    }


    // 2. Walk from a starting point until there is no unvisited neighbour
    function traverse(start) {
        const ids = [start];
        let current = start;
        visited[start] = 1;

        while (true) {
            const first = neighborIds[2 * current];
            const second = neighborIds[2 *  current + 1];
            const next = !visited[first] ? first : neighborCount[current] === 2 && !visited[second] ? second : -1;
            // no unvisited neighbor left
            if (next === -1) break;
            ids.push(next);
            visited[next] = 1;
            current = next;
        }
        // Closed if the last point connects back to the first
        const closed = ids.length > 2 && (neighborIds[2 * current] === start || (neighborCount[current] === 2 && neighborIds[2 * current + 1] === start));
        return { ids, closed };
    }

    const chains = [];

    // 3a. Open lines first, starting from dead ends (points with one neighbour)
    // Start with nothing as visited, mark those with dead-ends aka adjacent to only one
    for (const id of order) {
        if (neighborCount[id] === 1 && !visited[id]) {
            chains.push(traverse(id));
        }
    }

    // 3b. Everything left over is a closed loop
    // Everything else must be in a closed loop
    for (const id of order) {
        if (!visited[id]) {
            chains.push(traverse(id));
        }
    }

    // 4. Reset entries this call used so that it is ready for next call
    for (const id of order) {
        neighborCount[id] = 0;
        visited[id] = 0;
    }
    return chains;
}


// ===================== 5. POINTS =====================

// INPUT:  id: edge ID, field: 2D array, threshold: number, res: number,
//         points: "interpolate" | "midpoint"
// OUTPUT: [x, y] in pixels
// ACTION: "interpolate" places the point where the value crosses the threshold
//         along that edge; "midpoint" always uses the middle of the edge
//         (classic blocky marching squares look)
function edgePoint(id, field, threshold, res, points = "interpolate") {
    const rows = field[0].length;
    const dir = id % 2 ? "v" : "h"; // odd = vertical edge
    const cell = Math.floor(id / 2); // i * rows + j
    const i = Math.floor(cell/rows), j = cell % rows;
    
    if (points === "midpoint") {
        return dir === "h" ? [(i + 0.5) * res, j * res] : [i * res, (j + 0.5) * res];
    }
    // Instaed of at midpoint, set it at whatever the midpoint is based on where it is, resulting in a more curved look
    if (dir === "h") {                       // between (i,j) and (i+1,j)
        const v0 = field[i][j], v1 = field[i + 1][j];
        return [(i + (threshold - v0) / (v1 - v0)) * res, j * res];
    } else {                                 // between (i,j) and (i,j+1), vertical
        const v0 = field[i][j], v1 = field[i][j + 1];
        return [i * res, (j + (threshold - v0) / (v1 - v0)) * res];
    }
}


// ===================== 6. CURVES =====================

// INPUT:  p: flat array [x0, y0, x1, y1, ...], closed: boolean
// OUTPUT: { n, x(i), y(i) }
// ACTION: safe neighbour lookup; wraps around for closed shapes,
//         repeats the end point for open ones
function accessor(p, closed) {
    const n = p.length / 2;
    const at = i => closed ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i));
    return {
        n,
        x: i => p[2 * at(i)],
        y: i => p[2 * at(i) + 1],
    };
}

// All curve functions share this shape:
// INPUT:  p: flat point array, closed: boolean, o: settings { tension, ... }, pen
// OUTPUT: none (writes commands to pen)
const CURVES = {};

// ACTION: straight lines between points (jagged look)
CURVES.linear = function (p, closed, o, pen) {
    const n = p.length / 2;
    if (n < 2) return;
    pen.M(p[0], p[1]);
    for (let i = 1; i < n; i++) pen.L(p[2 * i], p[2 * i + 1]);
    if (closed) pen.Z();
};

// ACTION: smooth curve through every point; o.tension 0 = straight, 1 = standard
CURVES.catmullRom = function (p, closed, o, pen) {
    const n = p.length / 2;
    if (n < 2) return;
    const k = o.tension ?? 1;
    pen.M(p[0], p[1]);
    const segs = closed ? n : n - 1; // closed has one extra segment back to the start
    for (let i = 0; i < segs; i++) {
        // Array index of points i-1, i, i+1, i+2: wrap for closed chains, clamp for open chains
        const a = 2 * (i === 0 ? (closed ? n - 1 : 0) : i - 1);
        const b = 2 * i;
        const c = 2 * (i + 1 < n ? i + 1 : (closed ? i + 1 - n : n - 1));
        const d = 2 * (i + 2 < n ? i + 2 : (closed ? i + 2 - n : n - 1));
        pen.C( // Curve using Bezier curve
            p[b] + (p[c] - p[a]) / 6 * k,
            p[b + 1] + (p[c + 1] - p[a + 1]) / 6 * k,
            p[c] - (p[d] - p[b]) / 6 * k,
            p[c + 1] - (p[d + 1] - p[b + 1]) / 6 * k,
            p[c], p[c + 1]
        );
    }
    if (closed) pen.Z();
};

// ACTION: softest curve; cuts inside corners and never overshoots;
//         open lines keep their exact endpoints
CURVES.bspline = function (p, closed, o, pen) {
    const { n, x, y } = accessor(p, closed);
    if (n < 3) return CURVES.linear(p, closed, o, pen);
    // Where the curve passes near point i: (prev + 4 * current + next) / 6
    const isEnd = i => !closed && (i === 0 || i === n - 1);
    const sx = i => isEnd(i) ? x(i) : (x(i - 1) + 4 * x(i) + x(i + 1)) / 6;
    const sy = i => isEnd(i) ? y(i) : (y(i - 1) + 4 * y(i) + y(i + 1)) / 6;

    pen.M(sx(0), sy(0));
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
        // control points sit at 1/3 and 2/3 of the original segment
        pen.C(
            (2 * x(i) + x(i + 1)) / 3, (2 * y(i) + y(i + 1)) / 3,
            (x(i) + 2 * x(i + 1)) / 3, (y(i) + 2 * y(i + 1)) / 3,
            sx(i + 1), sy(i + 1)
        );
    }
    if (closed) pen.Z();
};

// ACTION: smooth curve through every point with continuous curvature;
//         closed shapes are padded with wrapped points and solved as open
CURVES.natural = function (p, closed, o, pen) {
    const n = p.length / 2;
    if (n < 3) return CURVES.linear(p, closed, o, pen);

    const pad = closed ? Math.min(3, n) : 0;
    const m = closed ? n + 2 * pad + 1 : n; // closed: extra point to return to the start
    const xs = new Float64Array(m), ys = new Float64Array(m);
    for (let j = 0; j < m; j++) {
        const i = (((j - pad) % n) + n) % n;
        xs[j] = p[2 * i];
        ys[j] = p[2 * i + 1];
    }
    const dx = solveNatural(xs), dy = solveNatural(ys);

    pen.M(xs[pad], ys[pad]);
    const end = closed ? pad + n : n - 1;
    for (let i = pad; i < end; i++) {
        pen.C(
            xs[i] + dx[i] / 3,         ys[i] + dy[i] / 3,
            xs[i + 1] - dx[i + 1] / 3, ys[i + 1] - dy[i + 1] / 3,
            xs[i + 1], ys[i + 1]
        );
    }
    if (closed) pen.Z();
};

// INPUT:  v: Float64Array of one coordinate (all x values, or all y values)
// OUTPUT: Float64Array of slopes at each point
// ACTION: solves the natural spline's tridiagonal system (Thomas algorithm)
//         [2 1        ] [D0]   [3(v1 - v0)  ]
//         [1 4 1      ] [D1] = [3(v2 - v0)  ]
//         [  ...      ] [..]   [...         ]
//         [      1 2  ] [Dn]   [3(vn - vn-1)]
function solveNatural(v) {
    const m = v.length;
    const c = new Float64Array(m); // modified upper diagonal
    const d = new Float64Array(m); // modified right-hand side, becomes the answer

    c[0] = 1 / 2;
    d[0] = 3 * (v[1] - v[0]) / 2;
    for (let i = 1; i < m; i++) {
        const last = i === m - 1;
        const diag = last ? 2 : 4;
        const upper = last ? 0 : 1;
        const rhs = last ? 3 * (v[i] - v[i - 1]) : 3 * (v[i + 1] - v[i - 1]);
        const denom = diag - c[i - 1];
        c[i] = upper / denom;
        d[i] = (rhs - d[i - 1]) / denom;
    }
    // back substitution
    for (let i = m - 2; i >= 0; i--) d[i] -= c[i] * d[i + 1];
    return d;
}


// ===================== 7. DRAW =====================

// INPUT:  v: number
// OUTPUT: number rounded to 2 decimals
// ACTION: keeps SVG path strings short
const r2 = v => Math.round(v * 100) / 100;

// INPUT:  (none)
// OUTPUT: pen with M, L, C, Z methods; toString() returns an SVG "d" string
// ACTION: collects drawing commands as text, with coordinates rounded to 2 decimals
class SvgPen {
    constructor() { this.d = []; }
    M(x, y) { this.d.push(`M${r2(x)},${r2(y)}`); }
    L(x, y) { this.d.push(`L${r2(x)},${r2(y)}`); }
    C(x1, y1, x2, y2, x, y) { this.d.push(`C${r2(x1)},${r2(y1)} ${r2(x2)},${r2(y2)} ${r2(x)},${r2(y)}`); }
    Z() { this.d.push("Z"); }
    toString() { return this.d.join(""); }
}

// INPUT:  ctx: CanvasRenderingContext2D
// OUTPUT: pen with M, L, C, Z methods
// ACTION: sends the same commands straight to canvas (moveTo, lineTo, bezierCurveTo, closePath)
function canvasPen(ctx) {
    return {
        M: (x, y) => ctx.moveTo(x, y),
        L: (x, y) => ctx.lineTo(x, y),
        C: (x1, y1, x2, y2, x, y) => ctx.bezierCurveTo(x1, y1, x2, y2, x, y),
        Z: () => ctx.closePath(),
    };
}

// INPUT:  segs: one level's segments, th: threshold, field, res,
//         settings: { curve, tension }, pen
// OUTPUT: none (writes to pen)
// ACTION: "segments" mode draws raw segments with no stitching;
//         any other mode stitches, converts to points and calls CURVES[settings.curve]
function drawLevel(segs, th, field, res, settings, pen) {
    const point = id => edgePoint(id, field, th, res, settings.points);

    if (settings.curve === "segments") {
        for (const [a, b] of segs) {
            const p = point(a), q = point(b);
            pen.M(p[0], p[1]);
            pen.L(q[0], q[1]);
        }
        return;
    }

    const curve = CURVES[settings.curve] || CURVES.linear;
    for (const chain of stitch(segs)) {
        const flat = chain.ids.flatMap(point); // [x0, y0, x1, y1, ...]
        curve(flat, chain.closed, settings, pen);
    }
}

// INPUT:  svg: SVG element, pathString: string, color: string
// OUTPUT: none
// ACTION: adds one <path> element (SVG output only)
function drawPath(svg, pathString, color = "black", lineWidth = 1) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathString);
    path.setAttribute("stroke", color);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke-width", lineWidth);
    svg.appendChild(path);
}

// INPUT:  target: { base, hi? } from createContourOverlay, or { base: anySvgOrGroup }
//         field, num_color, colorStops: colours for the base layer,
//         settings (plus settings.highlight: one CSS colour for the whole hi layer),
//         hiColorStops: colours for the hi layer (defaults to colorStops)
// OUTPUT: none
// ACTION: draws each level into target.base; also into target.hi
//         when a highlight layer exists
export function draw(target, field, num_color, colorStops = [[0, 0, 0], [255, 255, 255]], settings = {}, hiColorStops = colorStops) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  s.res = settings.res ?? field.res ?? gridRes;
  const { levels, colors, step, minVal } = levelColors(num_color, colorStops);
  const hiColors = levelColors(num_color, hiColorStops).colors;
  const segsByLevel = buildAllSegments(field, levels.length, minVal, step);

  // only remove our own paths: base may be the <svg> itself, which also holds <defs>
  const clear = layer => layer?.querySelectorAll(":scope > path").forEach(p => p.remove());
  clear(target.base);
  clear(target.hi);

  for (let k = 0; k < levels.length; k++) {
    if (segsByLevel[k].length === 0) continue;
    const pen = new SvgPen();
    drawLevel(segsByLevel[k], levels[k], field, s.res, s, pen);
    const d = pen.toString();
    drawPath(target.base, d, colors[k], s.lineWidth);
    if (target.hi) drawPath(target.hi, d, s.highlight ?? hiColors[k], s.lineWidth);
  }
}


// INPUT:  ctx: CanvasRenderingContext2D, then the same as draw()
// OUTPUT: none
// ACTION: canvas output (faster at higher fps). Clears the canvas, then
//         strokes one path per level
export function drawCanvas(ctx, field, num_color, colorStops = [[0, 0, 0], [255, 255, 255]], settings = {}) {
    const s = { ...DEFAULT_SETTINGS, res: gridRes, ...settings };
    const { levels, colors, step, minVal } = levelColors(num_color, colorStops);
    const segsByLevel = buildAllSegments(field, levels.length, minVal, step);

    s.res = settings.res ?? field.res ?? gridRes;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.lineWidth = s.lineWidth;
    for (let k = 0; k < levels.length; k++) {
        if (segsByLevel[k].length === 0) continue;
        ctx.beginPath();
        drawLevel(segsByLevel[k], levels[k], field, s.res, s, canvasPen(ctx));
        ctx.strokeStyle = colors[k];
        ctx.stroke();
    }
}


// INPUT:  field, num_color, settings: the same as draw()
// OUTPUT: array with one Path2D per level (null for a level with no lines)
// ACTION: canvas output in two steps, so the expensive part runs once:
//         the paths are built here, then paintContour() strokes them as often
//         as needed (scrolling, notes changing) without redoing the contour.
export function buildContourPaths(field, num_color, settings = {}) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    s.res = settings.res ?? field.res ?? gridRes;
    const { levels, step, minVal } = levelColors(num_color);
    const segsByLevel = buildAllSegments(field, levels.length, minVal, step);
    return levels.map((th, k) => {
        if (segsByLevel[k].length === 0) return null;
        const path = new Path2D();
        drawLevel(segsByLevel[k], th, field, s.res, s, canvasPen(path));
        return path;
    });
}

// Geometry-only SVG output also supports bounded viewport caches without DOM allocation.
export function buildContourStrings(field, numColor, settings = {}) {
    const s = { ...DEFAULT_SETTINGS, ...settings, res: settings.res ?? field.res ?? gridRes };
    const { levels, step, minVal } = levelColors(numColor);
    const segments = buildAllSegments(field, levels.length, minVal, step);
    return levels.map((threshold, index) => {
        const pen = new SvgPen();
        drawLevel(segments[index], threshold, field, s.res, s, pen);
        return pen.toString();
    });
}

// INPUT:  ctx: CanvasRenderingContext2D (already cleared and transformed by the caller),
//         paths: from buildContourPaths, num_color,
//         baseStops: colours outside the rects, hiStops: colours inside the rects,
//         options { rects: [{ x, y, width, height }], baseAlpha, lineWidth }
// OUTPUT: none
// ACTION: canvas version of the SVG overlay's base/hi layers: the base contour is
//         drawn everywhere, then inside the rects it is erased and the hi contour
//         is drawn instead (clearRect respects the clip, so overlapping rects are fine).
export function paintContour(ctx, paths, num_color, baseStops, hiStops = baseStops,
                             { rects = [], baseAlpha = 1, lineWidth = 1 } = {}) {
    const baseColors = levelColors(num_color, baseStops).colors;
    const stroke = colors => {
        for (let k = 0; k < paths.length; k++) {
            if (!paths[k]) continue;
            ctx.strokeStyle = colors[k];
            ctx.stroke(paths[k]);
        }
    };

    ctx.lineWidth = lineWidth;
    ctx.save();
    ctx.globalAlpha = baseAlpha;
    stroke(baseColors);
    ctx.restore();

    if (rects.length === 0) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    ctx.save();
    ctx.beginPath();
    for (const { x, y, width, height } of rects) {
        ctx.rect(x, y, width, height);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + width); y1 = Math.max(y1, y + height);
    }
    ctx.clip();
    ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
    stroke(levelColors(num_color, hiStops).colors);
    ctx.restore();
}


// ===================== EXTRA =====================

// INPUT:  p0, p3: end points {x, y}, p1, p2: control points {x, y},
//         t: number (0..1), pFinal: optional object to write into
// OUTPUT: {x, y} point on the curve at t
// ACTION: evaluates a cubic Bézier; useful for moving things along a contour
export function cubicBezier(p0, p1, p2, p3, t, pFinal) {
    pFinal = pFinal || {};
    const mt = 1 - t;
    const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
    pFinal.x = a * p0.x + b * p1.x + c * p2.x + d * p3.x;
    pFinal.y = a * p0.y + b * p1.y + c * p2.y + d * p3.y;
    return pFinal;
}

// Exposed for testing
export { levelColors, buildAllSegments, stitch, edgePoint, CURVES, SvgPen, drawLevel };
