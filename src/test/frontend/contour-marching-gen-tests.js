// Tests for perlin_gen.js (noise) and contour.js (marching squares and stitch).
// Run from the repository root:  node src/test/frontend/contour-marching-perlin-tests.js
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CONTOUR_DIR = path.resolve(__dirname, '../../main/resources/static/contour');
let passed = 0;
async function test(name, run) {
    await run();
    passed++;
    console.log(`PASS ${name}`);
}

// Seeded random numbers: the same seed gives the same numbers.
function mulberry32(seed) {
    let a = seed;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function withSeed(seed, fn) {
    const real = Math.random;
    Math.random = mulberry32(seed);
    try { return fn(); } finally { Math.random = real; }
}
const SEED = 2026;
let P, C;   // perlin_gen.js and contour.js, loaded in main()

(async () => {
    // perlin_gen.js shuffles its permutation with Math.random when it loads, so seed first.
    // The contour files are ES modules, so load them with import(), not require().
    const realRandom = Math.random;
    Math.random = mulberry32(SEED);
    P = await import(pathToFileURL(path.join(CONTOUR_DIR, 'perlin_gen.js')).href);
    C = await import(pathToFileURL(path.join(CONTOUR_DIR, 'contour.js')).href);
    Math.random = realRandom;

    const field = (cols, rows, value = 0) => Array.from({ length: cols }, () => new Float64Array(rows).fill(value));
    const perlinField = (cols, rows, opts = {}) => {
      const f = field(cols, rows);
      if (opts.offsetXCells !== undefined) f.offsetXCells = opts.offsetXCells;
      return P.generatePerlin(f, opts.scale ?? 0.11, 1, opts.t ?? 0, opts.height ?? 1);
    };

    // ======================= perlin_gen.js =======================
        // ======================= perlin_gen.js =======================
      await test("fade() and lerp() give the known values", () => {
        const p = withSeed(1, () => new P.Perlin());
        assert.equal(p.fade(0), 0);
        assert.equal(p.fade(1), 1);
        assert.equal(p.fade(0.5), 0.5);
        assert.equal(p.lerp(0.25, 10, 20), 12.5);
      });

      await test("the permutation has 512 entries: 0..255 shuffled, then repeated", () => {
        const p = withSeed(1, () => new P.Perlin());
        assert.equal(p.permutation.length, 512);
        assert.deepEqual([...p.permutation.slice(0, 256)].sort((a, b) => a - b), Array.from({ length: 256 }, (_, i) => i));
        assert.deepEqual(p.permutation.slice(256), p.permutation.slice(0, 256));
      });

      await test("the same seed gives the same permutation; another seed does not", () => {
        const a = withSeed(7, () => new P.Perlin()).permutation;
        const b = withSeed(7, () => new P.Perlin()).permutation;
        const c = withSeed(8, () => new P.Perlin()).permutation;
        assert.deepEqual(a, b);
        assert.notDeepEqual(a, c);
      });

      await test("known answer for seed 2026 (detects a change to the shuffle)", () => {
        const p = withSeed(SEED, () => new P.Perlin());
        assert.deepEqual(p.permutation.slice(0, 8), [148, 63, 232, 61, 105, 70, 37, 230]);
      });

      await test("noise() is exactly 0.5 at whole-number points", () => {
        const p = withSeed(3, () => new P.Perlin());
        for (const [x, y, z] of [[0, 0, 0], [1, 2, 3], [-4, 7, 0], [255, 256, 9]]) assert.equal(p.noise(x, y, z), 0.5);
      });

      await test("noise() repeats every 256 units", () => {
        const p = withSeed(3, () => new P.Perlin());
        for (const [x, y, z] of [[0.3, 1.7, 0.2], [12.25, 40.5, 3.9]]) {
          assert.ok(Math.abs(p.noise(x + 256, y, z) - p.noise(x, y, z)) < 1e-9);
          assert.ok(Math.abs(p.noise(x, y + 256, z) - p.noise(x, y, z)) < 1e-9);
        }
      });

      await test("noise() is smooth: a tiny step gives a tiny change", () => {
        const p = withSeed(3, () => new P.Perlin());
        const r = mulberry32(5);
        for (let n = 0; n < 1000; n++) {
          const x = r() * 100, y = r() * 100, z = r() * 5;
          assert.ok(Math.abs(p.noise(x + 1e-6, y, z) - p.noise(x, y, z)) < 1e-4);
        }
      });

      await test("noise() stays between 0 and 1 on 20,000 fixed sample points", () => {
        const p = withSeed(3, () => new P.Perlin());
        const r = mulberry32(99);
        for (let n = 0; n < 20000; n++) {
          const v = p.noise(r() * 300 - 150, r() * 300 - 150, r() * 20);
          assert.ok(v >= 0 && v <= 1, `noise out of range: ${v}`);
        }
      });

      await test("generatePerlin() fills every cell with a value from 0 to 255 and returns the same array", () => {
        const f = field(30, 20);
        const out = P.generatePerlin(f, 0.11, 1, 0, 1);
        assert.equal(out, f);
        for (const col of f) for (const v of col) assert.ok(Number.isFinite(v) && v >= 0 && v <= 255);
      });

      await test("generatePerlin() known answer for seed 2026", () => {
        const f = perlinField(6, 4);
        assert.equal(f[0][0], 127.5);
        assert.ok(Math.abs(f[1][2] - 140.36735770726523) < 1e-9);
        assert.ok(Math.abs(f[5][3] - 137.1533107995772) < 1e-9);
      });

      await test("the same input gives the same field (no hidden state)", () => {
        assert.deepEqual(perlinField(20, 10, { t: 0.4 }), perlinField(20, 10, { t: 0.4 }));
      });

      await test("height 0 gives a flat field at 127.5", () => {
        for (const col of perlinField(10, 10, { height: 0 })) for (const v of col) assert.equal(v, 127.5);
      });

      await test("a large height clamps peaks to 0 and 255 (plateaus)", () => {
        const flat = perlinField(60, 40, { height: 6 }).flatMap((c) => [...c]);
        assert.ok(flat.some((v) => v === 0) && flat.some((v) => v === 255));
      });

      await test("offsetXCells samples the same noise as a larger field (no seams)", () => {
        const big = perlinField(40, 10);
        const part = perlinField(15, 10, { offsetXCells: 20 });
        for (let i = 0; i < 15; i++) assert.deepEqual(part[i], big[i + 20]);
      });

      await test("a different phase t gives a different field", () => {
        assert.notDeepEqual(perlinField(20, 10, { t: 0 }), perlinField(20, 10, { t: 0.5 }));
      });

      await test("setup() makes a zero field one point larger than the element and sets gridRes", () => {
        const realDocument = globalThis.document;
        globalThis.document = { getElementById: () => ({ clientWidth: 95, clientHeight: 41 }) };
        try {
          const f = P.setup(10, "any-id");
          assert.equal(f.length, 11);          // ceil(95 / 10) + 1
          assert.equal(f[0].length, 6);        // ceil(41 / 10) + 1
          assert.equal(f.res, 10);
          assert.equal(P.gridRes, 10);
          assert.ok(f.every((col) => col.every((v) => v === 0)));
        } finally {
          globalThis.document = realDocument;
        }
      });
    // ======================= contour.js: marching squares =======================
    // The tests read edge IDs through edgePoint(), so they still pass after edge IDs become numbers.
    const RES = 10;
    function sideOf([x, y]) {             // midpoint of a cell side -> a (top), b (right), c (bottom), d (left)
      if (y === 0) return "a";
      if (x === RES) return "b";
      if (y === RES) return "c";
      if (x === 0) return "d";
      throw new Error(`not a cell side: ${x},${y}`);
    }
    // Segments of level 1 (threshold 128) for a 2×2 field, as sorted side pairs such as ["ad", "bc"].
    function sidePairs(f, threshold = 128) {
      const segs = C.buildAllSegments(f, 2, 0, threshold)[1];
      return segs.map((s) => s.map((id) => sideOf(C.edgePoint(id, f, threshold, RES, "midpoint"))).sort().join("")).sort();
    }
    // Corner bits: top-left 8, top-right 4, bottom-right 2, bottom-left 1. field[i][j]: i = column, j = row.
    const cellField = (state) => [[state & 8 ? 255 : 0, state & 1 ? 255 : 0], [state & 4 ? 255 : 0, state & 2 ? 255 : 0]];
    // Copy of the CASES table (contour.js:75). A change of a saddle rule makes the test fail.
    const EXPECTED = [[], ["cd"], ["bc"], ["bd"], ["ab"], ["ad", "bc"], ["ac"], ["ad"],
                      ["ad"], ["ac"], ["ab", "cd"], ["ab"], ["bd"], ["bc"], ["cd"], []];

        // ======================= contour.js marching squares =======================
      for (let state = 0; state < 16; state++) {
        await test(`case ${state} gives sides ${JSON.stringify(EXPECTED[state])}`, () => {
          assert.deepEqual(sidePairs(cellField(state)), EXPECTED[state]);
        });
      }

      await test("a corner equal to the level counts as inside (getState uses >=)", () => {
        assert.deepEqual(sidePairs([[128, 0], [0, 0]]), ["ad"]);
      });

      await test("a flat field gives no lines at any level, also exactly on a level", () => {
        for (const v of [100, 127.5]) {
          const lists = C.buildAllSegments(field(5, 5, v), 10, 0, 25.5);
          assert.ok(lists.every((l) => l.length === 0));
        }
      });

      await test("levels outside the cell range give no lines", () => {
        const lists = C.buildAllSegments([[10, 20], [15, 12]], 3, 0, 100);
        assert.ok(lists.every((l) => l.length === 0));
      });

      await test("empty and one-column fields give no lines and no error", () => {
        assert.deepEqual(C.buildAllSegments([], 3, 0, 85), [[], [], []]);
        assert.deepEqual(C.buildAllSegments([Float64Array.from([1, 2, 3])], 3, 0, 85), [[], [], []]);
      });

      await test("interpolated points sit where the value crosses the level", () => {
        const f = [[0, 0], [200, 0]];                       // only the top-right corner is high
        const [seg] = C.buildAllSegments(f, 2, 0, 50)[1];   // level 1 = 50
        const pts = seg.map((id) => C.edgePoint(id, f, 50, RES, "interpolate")).sort((p, q) => p[0] - q[0]);
        assert.deepEqual(pts, [[2.5, 0], [10, 7.5]]);       // top: 50/200 of the way; right: 150/200 down
      });

    // ======================= contour.js: stitch =======================
        // ======================= contour.js stitch =======================
      await test("a single peak gives one closed chain of 4 points", () => {
        const f = field(3, 3); f[1][1] = 255;
        const chains = C.stitch(C.buildAllSegments(f, 2, 0, 128)[1]);
        assert.equal(chains.length, 1);
        assert.equal(chains[0].closed, true);
        assert.equal(chains[0].ids.length, 4);
      });

      await test("a line across the field gives one open chain that starts and ends on the border", () => {
        const f = [Float64Array.from([0, 0, 0]), Float64Array.from([255, 255, 255])];
        const chains = C.stitch(C.buildAllSegments(f, 2, 0, 128)[1]);
        assert.equal(chains.length, 1);
        assert.equal(chains[0].closed, false);
        assert.equal(chains[0].ids.length, 3);
        const ys = [chains[0].ids[0], chains[0].ids.at(-1)].map((id) => C.edgePoint(id, f, 128, RES, "midpoint")[1]).sort((a, b) => a - b);
        assert.deepEqual(ys, [0, 2 * RES]);
      });

      await test("seeded Perlin field: each segment used once, at most 2 segments for each edge, chains are connected", () => {
        const f = perlinField(60, 40);
        const lists = C.buildAllSegments(f, 10, 0, 25.5);
        let checked = 0;
        for (const segs of lists) {
          const key = (a, b) => [a, b].map(String).sort().join("|");
          const segSet = new Set(segs.map(([a, b]) => key(a, b)));
          const degree = new Map();
          for (const [a, b] of segs) for (const id of [a, b]) degree.set(id, (degree.get(id) ?? 0) + 1);
          assert.ok([...degree.values()].every((d) => d <= 2));
          const chains = C.stitch(segs);
          const links = [], ids = [];
          for (const { ids: c, closed } of chains) {
            ids.push(...c);
            for (let n = 1; n < c.length; n++) links.push(key(c[n - 1], c[n]));
            if (closed) links.push(key(c.at(-1), c[0]));
          }
          assert.equal(new Set(ids).size, ids.length, "an edge appears in two chains");
          assert.equal(links.length, segs.length, "link count differs from segment count");
          assert.equal(new Set(links).size, links.length, "a segment is used twice");
          assert.ok(links.every((l) => segSet.has(l)), "a chain step is not a segment");
          checked += segs.length;
        }
        assert.ok(checked > 100, "the field should produce many segments");
      });

    console.log(`${passed} contour marching and perlin tests passed`);
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});