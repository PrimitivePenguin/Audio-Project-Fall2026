// Node contour geometry benchmark, not browser frame timing. Run with node --expose-gc.
// Times each step of one contour build on the real files in static/contour, and prints a checksum
// of the output. A speed change (Phase 1) must keep every checksum the same.
//   node --expose-gc src/test/frontend/contour-geometry-benchmark.cjs
// Optional: --curve=linear|catmullRom|bspline|natural (default catmullRom, the app's default)
const { performance } = require('node:perf_hooks');
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../../main/resources/static');
global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} quadraticCurveTo() {} closePath() {} };

// perlin_gen.js shuffles its permutation with Math.random when it loads: seed it so every run gets the same field
function mulberry32(a) {
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const ms = (x) => +x.toFixed(2);

(async () => {
    const realRandom = Math.random;
    Math.random = mulberry32(2026);
    const { generatePerlin } = await import(pathToFileURL(path.join(root, 'contour/perlin_gen.js')));
    Math.random = realRandom;
    const C = await import(pathToFileURL(path.join(root, 'contour/contour.js')));

    // The same region and field that ContourRegionCache.get() builds on a cache miss
    function makeField(view, res, scale, dampening, height) {
        const margin = Math.ceil(192 / res) * res;
        const x = Math.max(0, Math.floor((view.offsetX - margin) / res) * res);
        const y = Math.max(0, Math.floor((view.offsetY - margin) / res) * res);
        const width = Math.ceil((view.offsetX + view.width + margin - x) / res) * res;
        const h = Math.ceil((view.offsetY + view.height + margin - y) / res) * res;
        const field = Array.from({ length: width / res + 1 }, () => new Float64Array(h / res + 1));
        field.res = res;
        field.offsetXCells = x / res;
        field.offsetYCells = y / res;
        return generatePerlin(field, scale, dampening, 0, height);
    }

    // One build split into the steps of buildContourPaths(): 5c segments, 5d stitch, 5e points, 5f curves
    function steps(field, levels, settings) {
        const s = { ...C.DEFAULT_SETTINGS, ...settings, res: field.res };
        const { levels: thresholds, step, minVal } = C.levelColors(levels);
        const t0 = performance.now();
        const segs = C.buildAllSegments(field, thresholds.length, minVal, step);
        const t1 = performance.now();
        const chains = segs.map((sg) => C.stitch(sg));
        const t2 = performance.now();
        const points = chains.map((cs, k) => cs.map((c) => c.ids.flatMap((id) => C.edgePoint(id, field, thresholds[k], s.res, s.points))));
        const t3 = performance.now();
        const pen = { M() {}, L() {}, C() {}, Z() {} };
        chains.forEach((cs, k) => cs.forEach((c, n) => C.CURVES[s.curve](points[k][n], c.closed, s, pen)));
        const t4 = performance.now();
        return { segmentsMs: t1 - t0, stitchMs: t2 - t1, pointsMs: t3 - t2, curvesMs: t4 - t3,
            segments: segs.reduce((n, sg) => n + sg.length, 0) };
    }

    const view = { offsetX: 4800, offsetY: 600, width: 1280, height: 720 };   // a 1280x720 view mid-song
    const configs = [
        { res: 8, levels: 12, runs: 21 },
        { res: 4, levels: 24, runs: 15 },
        { res: 2, levels: 48, runs: 9 },
        { res: 1, levels: 64, runs: 7 },
    ];
    const curve = (process.argv.find((a) => a.startsWith('--curve=')) ?? '--curve=catmullRom').slice(8);
    if (!C.CURVES[curve]) throw new Error(`unknown curve "${curve}": use ${Object.keys(C.CURVES).join(', ')}`);
    {
        for (const c of configs) {
            const settings = { curve };
            const field = makeField(view, c.res, c.res / 200, 1, 1);
            const out = {};
            const add = (k, v) => (out[k] ??= []).push(v);
            let segments = 0;
            for (let r = 0; r < c.runs + 2; r++) {         // the first 2 runs warm up the JIT
                global.gc?.();
                let t = performance.now();
                makeField(view, c.res, c.res / 200, 1, 1);
                const perlinMs = performance.now() - t;
                global.gc?.();
                const st = steps(field, c.levels, settings);
                global.gc?.();
                t = performance.now();
                C.buildContourPaths(field, c.levels, settings);
                const buildMs = performance.now() - t;
                global.gc?.();
                t = performance.now();
                C.buildContourStrings(field, c.levels, settings);
                const svgMs = performance.now() - t;
                segments = st.segments;
                if (r < 2) continue;
                for (const [k, v] of Object.entries({ perlinMs, ...st, buildMs, svgMs })) if (k !== 'segments') add(k, v);
            }
            // Checksum of every SVG path string: the same code output gives the same checksum
            const checksum = crypto.createHash('sha256').update(C.buildContourStrings(field, c.levels, settings).join('|'))
                .digest('hex').slice(0, 16);
            console.log(JSON.stringify({ view: `${view.width}x${view.height}`, curve, res: c.res, levels: c.levels,
                grid: `${field.length}x${field[0].length}`, segments, runs: c.runs,
                perlinMs: ms(median(out.perlinMs)), segmentsMs: ms(median(out.segmentsMs)), stitchMs: ms(median(out.stitchMs)),
                pointsMs: ms(median(out.pointsMs)), curvesMs: ms(median(out.curvesMs)),
                buildMs: ms(median(out.buildMs)), svgMs: ms(median(out.svgMs)), checksum }));
        }
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
