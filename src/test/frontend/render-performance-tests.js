const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { createEditorHarness } = require('./editor-test-support');
const root = path.resolve(__dirname, '../../main/resources/static');
const load = (name) => import(pathToFileURL(path.join(root, 'contour', name)));
let passed = 0;
async function test(name, action) { await action(); passed++; console.log(`PASS ${name}`); }
const args = { res: 10, levels: 5, scale: 0.5, dampening: 0.25,
    colorlist: [[255, 0, 0], [0, 255, 0]], offcolorlist: [[255, 255, 255], [0, 0, 0]],
    settings: { curve: 'catmullRom', tension: 1, height: 1.5, points: 'interpolate', lineWidth: 1 } };
class Svg {
    constructor(tag = 'svg') { this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.style = {}; this.classList = { add() {} }; }
    set innerHTML(value) {
        this.parts = { '.base': new Svg('g'), '.hi': new Svg('g'), clipPath: new Svg('clipPath'), mask: new Svg('mask') };
        this.parts.clipPath.id = 'clip'; this.parts.mask.id = 'mask';
        this.parts.mask.appendChild(new Svg('rect'));
    }
    setAttribute(key, value) { this.attributes[key] = value; if (key === 'id') this.id = value; }
    querySelector(key) { return this.parts[key]; }
    querySelectorAll() { return this.children.filter((child) => child.tag === 'rect' && child.dataset.area === undefined); }
    appendChild(child) { this.children.push(child); }
    replaceChildren() { this.children = []; }
    cloneNode() { const node = new Svg(this.tag); node.id = this.id; node.attributes = { ...this.attributes }; return node; }
    replaceWith() {}
}
(async () => {
    const { ContourRegionCache, framePainter } = await load('region_cache.js');
    const { buildContourStrings, buildContourPaths } = await load('contour.js');
    const { generatePerlin } = await load('perlin_gen.js');
    await test('contour bounds are independent of timeline length; nearby scroll reuses paths and LRU stays bounded', () => {
        const cache = new ContourRegionCache((field) => field.length * field[0].length);
        const view = { width: 900, height: 600, offsetX: 0, offsetY: 0 };
        const song = { width: 65536 * 38 + 1000, height: 2000 };
        const first = cache.get(view, song, args);
        assert.equal(cache.get({ ...view, offsetX: 100 }, song, args), first);
        for (const steps of [16, 1024, 16384, 65536]) {
            const region = cache.get({ ...view, offsetX: steps * 38, offsetY: 1100 }, song, args);
            assert.ok(region.width <= 1320 && region.height <= 1020);
            assert.ok(cache.regions.length <= 3);
            assert.ok(region.paths < 14000);
        }
    });
    await test('regions are clamped to the song, reused past its end, and null outside it or over budget', () => {
        const cache = new ContourRegionCache((field) => field.length * field[0].length);
        const song = { width: 5000, height: 1000 };
        const view = { width: 900, height: 600, offsetX: 4500, offsetY: 300 };
        const end = cache.get(view, song, args);
        assert.ok(end.x + end.width <= song.width + args.res && end.y + end.height <= song.height + args.res);
        const builds = cache.buildCount;
        assert.equal(cache.get({ ...view, offsetX: 4490 }, song, args), end);
        assert.equal(cache.buildCount, builds);
        assert.equal(cache.get({ ...view, offsetX: 6000 }, song, args), null);
        assert.equal(cache.get(view, null, args), null);
        assert.equal(cache.get({ ...view, width: NaN }, song, args), null);
        const big = { width: 1280, height: 720, offsetX: 0, offsetY: 0 };
        assert.equal(cache.get(big, { width: 1e6, height: 1e6 }, { ...args, res: 1 }), null);
    });
    await test('res 1 builds finite geometry when the cell budget is raised', () => {
        const cache = new ContourRegionCache(buildContourStrings, 3, { maxSamples: 5_000_000 });
        const view = { width: 1280, height: 720, offsetX: 2000, offsetY: 200 };
        const region = cache.get(view, { width: 100000, height: 2000 }, { ...args, res: 1 });
        assert.ok(region);
        assert.ok(region.paths.some((d) => d.length));
        assert.ok(region.paths.every((d) => !/NaN|Infinity/.test(d)));
    });
    await test('global Perlin cell sampling is identical across adjacent windows and the original field', () => {
        const field = Array.from({ length: 100 }, () => new Float64Array(50));
        generatePerlin(field, args.scale, args.dampening, 0, 1.5);
        const offset = Array.from({ length: 20 }, () => new Float64Array(20));
        offset.offsetXCells = 35; offset.offsetYCells = 12;
        generatePerlin(offset, args.scale, args.dampening, 0, 1.5);
        for (let x = 0; x < 20; x++) for (let y = 0; y < 20; y++) assert.equal(offset[x][y], field[x + 35][y + 12]);
    });
    await test('all curve modes generate finite bounded SVG geometry after rapid long-distance scrolling', () => {
        for (const curve of ['segments', 'linear', 'catmullRom', 'bspline', 'natural']) {
            const cache = new ContourRegionCache(buildContourStrings);
            for (const x of [0, 38 * 16384, 50000]) {
                const region = cache.get({ width: 200, height: 100, offsetX: x, offsetY: 300 }, { width: 38 * 16384 + 1000, height: 1000 },
                    { ...args, settings: { ...args.settings, curve } });
                assert.ok(region.paths.some((d) => d.length));
                assert.ok(region.paths.every((d) => !/NaN|Infinity/.test(d)));
            }
        }
    });
    await test('paint requests coalesce and use the latest state without creating a continuous timer', () => {
        const frames = []; let state = 0; const painted = [];
        global.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
        const paint = framePainter(() => painted.push(state));
        paint(); state = 1; paint(); state = 2; paint();
        assert.equal(frames.length, 1);
        frames.shift()(); assert.deepEqual(painted, [2]); assert.equal(frames.length, 0);
    });
    await test('Canvas viewport/DPR/masking and highlight updates share one paint without reading the composition size', async () => {
        const frames = []; const calls = [];
        global.window = { devicePixelRatio: 2 };
        global.document = { getElementById() { throw new Error('Composition size must never be read'); } };
        global.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
        global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} };
        const context = new Proxy({}, { get: (object, key) => object[key] ?? ((...values) => calls.push([key, ...values])) });
        const canvas = { getContext: () => context };
        const { createCanvasContour } = await load('canvas_overlay.js');
        const renderer = createCanvasContour(canvas);
        renderer.build('pianoSpacer', args);
        renderer.setView({ width: 900, height: 600, offsetX: 620000, offsetY: 400,
            songSize: { width: 700000, height: 2000 }, clip: { x: 100, y: 32, width: 800, height: 568 } });
        renderer.setRects([{ x: 620100, y: 450, width: 30, height: 22 }]);
        assert.equal(frames.length, 1); frames.shift()();
        assert.equal(canvas.width, 1800); assert.equal(canvas.height, 1200);
        assert.ok(calls.some((call) => call[0] === 'rect' && call[1] === 100 && call[2] === 32));
        renderer.setRects([{ x: 620100, y: 450, width: 30, height: 22 }]);
        assert.equal(frames.length, 0);
    });
    await test('SVG uses a viewport viewBox and translated cached paths plus local note masks, including reverse scrolling', async () => {
        const frames = [];
        global.SVGSVGElement = Svg;
        global.document = { createElementNS: (ns, tag) => new Svg(tag) };
        global.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
        const { createSvgContour } = await load('svg_overlay.js');
        const svg = new Svg(); const renderer = createSvgContour(svg);
        renderer.build('pianoSpacer', args);
        renderer.setView({ width: 900, height: 600, offsetX: 380000, offsetY: 500 });
        renderer.setRects([{ x: 380100, y: 532, width: 40, height: 22 }]); frames.shift()();
        assert.equal(svg.attributes.viewBox, '0 0 900 600');
        assert.equal(svg.parts['.base'].children.length, args.levels);
        const paths = [...svg.parts['.base'].children];
        renderer.setView({ width: 900, height: 600, offsetX: 379990, offsetY: 490 }); frames.shift()();
        assert.equal(svg.parts['.base'].children[0], paths[0]);
        assert.match(paths[0].attributes.transform, /translate/);
    });
    // Fake 2D context: records every method call by name; property writes (lineWidth, ...) just store.
    const recordingContext = (calls) => new Proxy({}, {
        get: (object, key) => object[key] ?? ((...values) => calls.push([key, ...values])),
        set: (object, key, value) => { object[key] = value; return true; },
    });
    await test('a null region (invalid view, outside the song, over budget) clears the canvas and draws nothing', async () => {
        const { rasterizeEndpoint } = await load('rasterize_endpoint.js');
        const calls = [];
        const canvas = { width: 0, height: 0, getContext: () => recordingContext(calls) };
        rasterizeEndpoint(canvas, { region: null, view: { width: 100, height: 50, offsetX: 0, offsetY: 0 }, args, ratio: 2 });
        assert.equal(canvas.width, 200); assert.equal(canvas.height, 100);
        assert.ok(calls.some((call) => call[0] === 'clearRect'));
        assert.ok(!calls.some((call) => call[0] === 'stroke'));
    });
    // Page side of the worker path. The page keeps its canvas and copies region images;
    // the fake Worker records "build" requests, and `reply(build)` plays the worker's
    // "built" answer with a region planned like the real one and two fake ImageBitmaps.
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    // Fake OffscreenCanvas / ImageBitmap: records draw calls and whether close() was called.
    class FakeImage {
        constructor(width, height) { this.width = width; this.height = height; this.calls = []; this.closed = false; }
        getContext() { return recordingContext(this.calls); }
        transferToImageBitmap() { return new FakeImage(this.width, this.height); }
        close() { this.closed = true; }
    }
    async function workerContour(options = {}, { failStart = false } = {}) {
        const frames = []; const posted = [];
        global.window = { devicePixelRatio: 2 };
        global.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
        global.OffscreenCanvas = FakeImage;
        let instance = null;
        global.Worker = class {
            constructor(url, workerOptions) {
                if (failStart) throw new Error('Worker blocked');
                this.url = String(url); this.options = workerOptions; instance = this;
            }
            postMessage(message, transfer) { posted.push({ message, transfer }); }
            terminate() { this.terminated = true; }
        };
        const calls = [];
        const canvas = { width: 0, height: 0, getContext: () => recordingContext(calls) };
        const { createCanvasContour } = await load('canvas_overlay.js');
        const { planRegion } = await load('geometry.js');
        const renderer = createCanvasContour(canvas, options);
        delete global.Worker;   // only the constructor above needed it
        const song = { width: 90000, height: 3000 };
        const builds = () => posted.filter(({ message }) => message.type === 'build').map(({ message }) => message);
        const frame = () => { while (frames.length) frames.shift()(); };
        const reply = (build, overrides = {}) => {
            const plan = planRegion(build.view, build.songSize, build.args.res);
            const data = { type: 'built', jobId: build.jobId, key: build.key, ratio: build.ratio,
                region: plan && { x: plan.x, y: plan.y, width: plan.width, height: plan.height },
                base: new FakeImage(1, 1), hi: new FakeImage(1, 1), ...overrides };
            instance.onmessage({ data });
            return data;
        };
        const view = (offsetX, offsetY = 1000) => renderer.setView({ width: 900, height: 600, offsetX, offsetY, songSize: song });
        const drewImage = (image) => calls.some((call) => call[0] === 'drawImage' && call[1] === image);
        const done = () => { renderer.destroy(); delete global.OffscreenCanvas; };
        return { renderer, posted, builds, frame, reply, view, calls, canvas, drewImage, worker: () => instance, done };
    }
    await test('canvas contour with a worker: the page keeps its canvas, builds the first region itself, then copies images', async () => {
        const w = await workerContour({ baseAlpha: 0.1, maxSamples: 400000 });
        try {
            assert.deepEqual(w.posted[0].message, { type: 'init', maxSamples: 400000 });
            w.renderer.build('pianoSpacer', args);
            w.view(1500); w.frame();
            assert.equal(w.renderer.stats.renders, 2, 'first paint: base + highlight images made on the page');
            assert.equal(w.canvas.width, 1800, 'the page draws into its own canvas');
            assert.ok(w.calls.some((call) => call[0] === 'drawImage'));
            assert.ok(!w.calls.some((call) => call[0] === 'stroke'), 'the visible canvas is only copied into');
            assert.equal(w.builds().length, 0, 'centred in the region: nothing to prefetch');
            w.view(1520); w.frame();
            assert.equal(w.renderer.stats.renders, 2, 'scrolling inside the region makes no new images');
        } finally { w.done(); }
    });
    await test('prefetch: one build per region; recent bitmaps are retained and duplicate replies closed', async () => {
        const w = await workerContour({ buildIntervalMs: 1 });
        try {
            w.renderer.build('pianoSpacer', args);
            w.view(1500); w.frame();
            const first = w.renderer.stats.region;                      // about 1300..2600
            const edge = first.x + first.width - 900 - 60;              // 60 px from the right edge
            w.view(edge); w.frame();
            w.view(edge + 10); w.frame();
            w.view(edge + 20); w.frame();
            assert.equal(w.builds().length, 1, 'one request for this region, not one per frame');
            const build = w.builds()[0];
            assert.equal(build.view.offsetX, edge, 'built around the view at the moment it was sent');
            assert.doesNotThrow(() => structuredClone(build));
            const reply = w.reply(build);
            assert.deepEqual(w.renderer.stats.region, reply.region, 'the worker region is now the cached one');
            assert.equal(w.renderer.stats.renders, 2, 'no main-thread build');
            w.calls.length = 0; w.frame();
            assert.ok(w.drewImage(reply.base), 'the worker bitmap is what gets drawn');
            const next = w.reply(build);                                 // pretend a second, duplicate reply
            assert.ok(next.base.closed && next.hi.closed, 'a reply for a finished job is closed, not used');
            w.view(reply.region.x + reply.region.width - 900 - 60); w.frame();
            await sleep(5);                                              // the 1 ms interval may not have passed yet
            assert.equal(w.builds().length, 2, 'the new region gets its own prefetch');
            const third = w.reply(w.builds()[1]);
            assert.ok(!reply.base.closed && !reply.hi.closed, 'recent bitmaps remain available for reverse scrolling');
            assert.ok(!third.base.closed);
        } finally { w.done(); }
    });
    await test('worker build slot: stale jobIds and replies for old settings are rejected and closed', async () => {
        const w = await workerContour({ buildIntervalMs: 1 });
        try {
            w.renderer.build('pianoSpacer', args);
            w.view(1500); w.frame();
            const region = w.renderer.stats.region;
            w.view(region.x + region.width - 960); w.frame();
            const build = w.builds()[0];
            const stale = w.reply(build, { jobId: build.jobId + 5 });
            assert.ok(stale.base.closed, 'unknown jobId: closed');
            assert.deepEqual(w.renderer.stats.region, region);
            assert.equal(w.renderer.stats.buildInFlight, true, 'and the real job still holds the slot');
            w.renderer.build('pianoSpacer', { ...args, colorlist: [[0, 0, 255], [255, 255, 0]] });   // new colours
            w.frame();
            assert.equal(w.renderer.stats.renders, 4, 'new settings: rebuilt on the page right away');
            const rejectsBefore = w.renderer.stats.rejects;
            const old = w.reply(build);
            assert.ok(old.base.closed && old.hi.closed, 'made for the old colours: closed');
            assert.equal(w.renderer.stats.rejects, rejectsBefore + 1);
            assert.equal(w.renderer.stats.buildInFlight, false, 'the real jobId freed the slot');
        } finally { w.done(); }
    });
    await test('rapid disjoint scrolling stays off the main thread and catches up to the final viewport', async () => {
        const w = await workerContour({ buildIntervalMs: 1 });
        try {
            w.renderer.build('pianoSpacer', args);
            w.view(1500); w.frame();
            w.calls.length = 0;
            w.view(40000); w.frame();
            const first = w.builds()[0];
            assert.ok(w.calls.some((call) => call[0] === 'clearRect'));
            assert.ok(!w.calls.some((call) => call[0] === 'drawImage'), 'a fully offscreen image is not submitted to the canvas');
            for (let i = 0; i < 100; i++) { w.view(5000 + i * 700); w.frame(); }
            assert.equal(w.builds().length, 1, 'at most one job is in flight');
            assert.equal(w.renderer.stats.mainThreadBuilds, 1, 'only the initial build runs on the page');
            assert.equal(w.renderer.stats.renders, 2, 'no new images rendered on the page during 101 jumps');
            const stale = w.reply(first);
            assert.ok(!w.drewImage(stale.base), 'an offscreen result never replaces the visible region');
            w.frame(); await sleep(5);
            assert.equal(w.builds().length, 2, 'one follow-up, even without another scroll event');
            const latest = w.builds()[1];
            assert.equal(latest.view.offsetX, 74300, 'intermediate positions are skipped');
            const ready = w.reply(latest); w.frame();
            assert.ok(w.drewImage(ready.base));
            assert.ok(ready.region.x <= 74300 && ready.region.x + ready.region.width >= 75200);
            assert.equal(w.renderer.stats.mainThreadBuilds, 1);
        } finally { w.done(); }
    });
    await test('a partially useful worker reply paints immediately and schedules the remaining view without another scroll', async () => {
        const w = await workerContour({ buildIntervalMs: 1 });
        try {
            w.renderer.build('pianoSpacer', args); w.view(1500); w.frame();
            w.view(40000); w.frame();
            const first = w.builds()[0];
            w.view(41500); w.frame();
            const partial = w.reply(first); w.frame(); await sleep(5);
            assert.ok(w.drewImage(partial.base), 'useful overlap is displayed');
            assert.equal(w.builds().length, 2, 'partial coverage still requests the latest missing area');
            const complete = w.reply(w.builds()[1]); w.frame();
            assert.ok(complete.region.x <= 41500 && complete.region.x + complete.region.width >= 42400);
            assert.equal(w.renderer.stats.mainThreadBuilds, 1);
        } finally { w.done(); }
    });
    await test('worker build slot: a request that is not due yet is sent by one wakeup timer', async () => {
        const w = await workerContour({ buildIntervalMs: 40 });
        try {
            w.renderer.build('pianoSpacer', args);
            w.view(1500); w.frame();
            const region = w.renderer.stats.region;
            w.view(region.x + region.width - 960); w.frame();
            assert.equal(w.builds().length, 1);
            w.reply(w.builds()[0], { region: { x: 70000, y: 0, width: 100, height: 100 } });   // doesn't help: dropped
            w.view(region.x + region.width - 950); w.frame();
            assert.equal(w.builds().length, 1, 'too soon after the last build');
            await sleep(70);
            assert.equal(w.builds().length, 2, 'the wakeup sent it');
            assert.equal(w.builds()[1].view.offsetX, region.x + region.width - 950);
        } finally { w.done(); }
    });
    await test('worker failure terminates it and repaints the current view through fallback without more scrolling', async () => {
        const w = await workerContour({ buildIntervalMs: 1 });
        const warn = console.warn; console.warn = () => {};
        try {
            w.renderer.build('pianoSpacer', args);
            w.view(1500); w.frame();
            w.view(40000); w.frame();
            w.worker().onerror({ message: 'boom' });
            w.frame();
            assert.equal(w.renderer.stats.buildInFlight, false);
            assert.equal(w.renderer.stats.worker, false);
            assert.equal(w.worker().terminated, true);
            assert.equal(w.renderer.stats.mainThreadBuilds, 2);
            assert.ok(w.renderer.stats.region.x > 39000);
        } finally { console.warn = warn; w.done(); }
    });
    await test('directional prefetch expands ahead of motion, keeps the actual view, and respects the sample budget', async () => {
        const { planRegion, checkBudget } = await load('geometry.js');
        for (const [destination, maxSamples] of [[40000, 500000], [1000, 500000], [40000, 14000]]) {
            const w = await workerContour({ maxSamples });
            try {
                w.renderer.build('pianoSpacer', args); w.view(1500); w.frame();
                w.view(destination); w.frame();
                const build = w.builds()[0];
                assert.ok(build.view.width > 900 && build.view.width <= 900 + 768);
                assert.ok(build.view.offsetX <= destination);
                assert.ok(build.view.offsetX + build.view.width >= destination + 900);
                if (destination > 1500) assert.equal(build.view.offsetX, destination, 'look ahead to the right');
                else assert.equal(build.view.offsetX + build.view.width, destination + 900, 'look ahead to the left');
                assert.ok(checkBudget(planRegion(build.view, build.songSize, args.res), maxSamples));
            } finally { w.done(); }
        }
    });
    await test('a transient invalid scroll position cannot poison prediction for the next valid view', async () => {
        const w = await workerContour();
        try {
            w.renderer.build('pianoSpacer', args); w.view(1500); w.frame();
            w.view(NaN); w.view(40000); w.frame();
            const build = w.builds()[0];
            assert.equal(build.view.offsetX, 40000);
            assert.equal(build.view.width, 900, 'invalid velocity falls back to the actual viewport');
            w.reply(build); w.frame();
            assert.equal(w.renderer.stats.mainThreadBuilds, 1);
        } finally { w.done(); }
    });
    await test('reverse scrolling reuses the previous region and an obsolete reply cannot replace it', async () => {
        const w = await workerContour({ buildIntervalMs: 1 });
        try {
            w.renderer.build('pianoSpacer', args); w.view(1500); w.frame();
            const first = w.renderer.stats.region;
            w.view(40000); w.frame();
            const distant = w.reply(w.builds()[0]); w.frame();
            w.view(1500); w.frame();
            assert.deepEqual(w.renderer.stats.region, first);
            assert.ok(w.renderer.stats.cacheHits > 0);
            assert.equal(w.renderer.stats.mainThreadBuilds, 1);
            // Returning to the cached center cancels an outstanding desire to fill
            // an intermediate location; late work cannot displace better coverage.
            w.view(70000); w.frame(); await sleep(5);
            const pending = w.builds().at(-1);
            w.view(1500); w.frame();
            const stale = w.reply(pending); w.frame();
            assert.ok(!w.drewImage(stale.base), 'a late result is retained only if the cache has room');
            assert.deepEqual(w.renderer.stats.region, first);
            assert.ok(w.renderer.stats.cacheEntries <= 3 && w.renderer.stats.cachePixels <= 2 * 4096 * 4096);
        } finally { w.done(); }
    });
    await test('stopping at either song edge settles without a continuous prefetch loop', async () => {
        const w = await workerContour({ buildIntervalMs: 1 });
        try {
            w.renderer.build('pianoSpacer', args); w.view(1500); w.frame();
            for (const x of [89100, 0]) {
                w.view(x); w.frame(); await sleep(5);
                w.reply(w.builds().at(-1)); w.frame();
                const count = w.builds().length;
                for (let i = 0; i < 10; i++) { w.renderer.paint(); w.frame(); }
                await sleep(5);
                assert.equal(w.builds().length, count);
                assert.equal(w.renderer.stats.buildInFlight, false);
            }
        } finally { w.done(); }
    });
    await test('timeout, empty reply, malformed region, message failure and posting failure recover without a scroll event', async () => {
        const warn = console.warn; console.warn = () => {};
        try {
            for (const failure of ['timeout', 'empty', 'malformed', 'message', 'post']) {
                const w = await workerContour({ workerTimeoutMs: 30 });
                try {
                    w.renderer.build('pianoSpacer', args); w.view(1500); w.frame();
                    if (failure === 'post') w.worker().postMessage = () => { throw new Error('Cannot post'); };
                    w.view(40000); w.frame();
                    if (failure === 'timeout') await sleep(60);
                    if (failure === 'empty') w.reply(w.builds()[0], { region: null, base: null, hi: null });
                    if (failure === 'malformed') w.reply(w.builds()[0], { region: { x: NaN, y: 0, width: 10, height: 10 } });
                    if (failure === 'message') w.worker().onmessageerror();
                    w.frame();
                    assert.equal(w.renderer.stats.worker, false, failure);
                    assert.equal(w.renderer.stats.buildInFlight, false, failure);
                    assert.equal(w.renderer.stats.mainThreadBuilds, 2, failure);
                    assert.equal(w.renderer.stats.fallbacks, 1, failure);
                    assert.ok(w.renderer.stats.region.x > 39000, failure);
                    if (failure !== 'post') {
                        const late = w.reply(w.builds()[0]);
                        assert.ok(late.base.closed && late.hi.closed, 'late completion is disposed after fallback');
                    }
                } finally { w.done(); }
            }
        } finally { console.warn = warn; }
    });
    await test('a blocked worker constructor leaves a working synchronous renderer', async () => {
        const warn = console.warn; console.warn = () => {};
        const w = await workerContour({}, { failStart: true });
        try {
            w.renderer.build('pianoSpacer', args); w.view(1500); w.frame();
            w.view(40000); w.frame();
            assert.equal(w.renderer.stats.worker, false);
            assert.equal(w.renderer.stats.mainThreadBuilds, 2);
            assert.equal(w.builds().length, 0);
        } finally { w.done(); console.warn = warn; }
    });
    await test('destroy closes retained bitmaps, ignores late replies, and prevents queued paints from rebuilding', async () => {
        const w = await workerContour({ buildIntervalMs: 1 });
        try {
            w.renderer.build('pianoSpacer', args); w.view(1500); w.frame();
            w.view(40000); w.frame();
            const ready = w.reply(w.builds()[0]); w.frame();
            w.view(70000); w.frame(); await sleep(5);
            const pending = w.builds().at(-1);
            w.renderer.paint();
            w.renderer.destroy();
            assert.ok(ready.base.closed && ready.hi.closed);
            const late = w.reply(pending); w.frame();
            assert.ok(late.base.closed && late.hi.closed);
            assert.equal(w.renderer.stats.cacheEntries, 0);
            assert.equal(w.renderer.stats.mainThreadBuilds, 1);
            assert.equal(w.renderer.stats.buildInFlight, false);
        } finally { w.done(); }
    });
    await test('without a worker the image cache still works, rebuilding on the page when the view leaves the region', async () => {
        const w = await workerContour({ useWorker: false });
        try {
            assert.equal(w.posted.length, 0, 'no worker started');
            w.renderer.build('pianoSpacer', args);
            w.view(1500); w.frame();
            const region = w.renderer.stats.region;
            w.view(region.x + region.width - 950); w.frame();
            assert.equal(w.renderer.stats.renders, 2, 'still inside: copied');
            w.view(region.x + region.width - 850); w.frame();
            assert.equal(w.renderer.stats.renders, 4, 'past the edge: rebuilt here');
        } finally { w.done(); }
    });
    await test('contour worker: build replies with the region and two transferred ImageBitmaps, or null, always with the jobId', async () => {
        const replies = [];
        global.self = { postMessage: (message, transfer) => replies.push({ message, transfer }) };   // before the first import
        global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} };
        global.OffscreenCanvas = FakeImage;
        try {
            await load('contour_worker.js');
            self.onmessage({ data: { type: 'init', maxSamples: 500000 } });
            const build = { type: 'build', jobId: 4, key: 'k', args, ratio: 2,
                view: { width: 900, height: 600, offsetX: 1000, offsetY: 100 }, songSize: { width: 50000, height: 2000 } };
            self.onmessage({ data: build });
            const { message, transfer } = replies.at(-1);
            assert.equal(message.type, 'built'); assert.equal(message.jobId, 4); assert.equal(message.key, 'k');
            assert.ok(message.region.x <= 1000 && message.region.x + message.region.width >= 1900);
            assert.equal('paths' in message.region, false, 'only the rectangle is sent back');
            assert.deepEqual(transfer, [message.base, message.hi], 'bitmaps are moved, not copied');
            assert.equal(message.base.width, Math.ceil(message.region.width * 2));
            self.onmessage({ data: { ...build, jobId: 5, view: { ...build.view, width: NaN } } });
            assert.deepEqual([replies.at(-1).message.jobId, replies.at(-1).message.region, replies.at(-1).transfer], [5, null, []]);
            delete global.OffscreenCanvas;
            self.onmessage({ data: { ...build, jobId: 6 } });
            assert.deepEqual([replies.at(-1).message.jobId, replies.at(-1).message.region], [6, null], 'no OffscreenCanvas: replies with nothing');
        } finally { delete global.OffscreenCanvas; }
    });
    // Fake OffscreenCanvas for the image cache: counts images made and records their draw calls.
    function imageFactory() {
        const images = [];
        const createCanvas = (width, height) => {
            const calls = [];
            const image = { width, height, calls, getContext: () => recordingContext(calls) };
            images.push(image);
            return image;
        };
        return { images, createCanvas };
    }
    await test('image LRU evicts by recency and total pixel cost, and clears incompatible settings', async () => {
        const { createRegionRasterizer } = await load('rasterize_endpoint.js');
        const rasterizer = createRegionRasterizer({ capacity: 3, maxCachePixels: 600 });
        const add = (x, key = 'k') => {
            const entry = { key, region: { x, y: 0, width: 10, height: 10 }, ratio: 1,
                base: new FakeImage(10, 10), hi: new FakeImage(10, 10) };
            rasterizer.adopt(entry);
            return entry;
        };
        const a = add(0), b = add(100), c = add(200);
        assert.equal(rasterizer.cachePixels, 600, 'both layers count against the budget');
        rasterizer.select('k', { left: 0, right: 10, top: 0, bottom: 10 });
        const d = add(300);
        assert.ok(b.base.closed && b.hi.closed, 'the least recently used region is evicted');
        assert.ok(!a.base.closed && !c.base.closed && !d.base.closed);
        assert.equal(rasterizer.cacheEntries, 3);
        const changed = add(400, 'new-style');
        assert.ok(a.base.closed && c.base.closed && d.base.closed, 'incompatible cached regions are all released');
        rasterizer.clear();
        assert.ok(changed.base.closed && changed.hi.closed);
        assert.equal(rasterizer.cachePixels, 0);

        const tight = createRegionRasterizer({ capacity: 3, maxCachePixels: 250 });
        tight.adopt({ ...a, base: new FakeImage(10, 10), hi: new FakeImage(10, 10) });
        const first = tight.entry;
        tight.adopt({ ...b, base: new FakeImage(10, 10), hi: new FakeImage(10, 10) });
        assert.equal(tight.cacheEntries, 1, 'pixel budget can evict before the entry limit');
        assert.equal(tight.cachePixels, 200);
        assert.ok(first.base.closed && first.hi.closed);
        tight.clear();
    });
    await test('image cache: scrolling inside a region copies the cached image instead of stroking again', async () => {
        const { createRegionRasterizer } = await load('rasterize_endpoint.js');
        const { ContourRegionCache } = await load('region_cache.js');
        const { buildContourPaths } = await load('contour.js');
        const cache = new ContourRegionCache(buildContourPaths);
        const { images, createCanvas } = imageFactory();
        const rasterizer = createRegionRasterizer({ createCanvas });
        const song = { width: 50000, height: 2000 };
        const calls = [];
        const canvas = { width: 0, height: 0, getContext: () => recordingContext(calls) };
        const paintAt = (offsetX, extra = {}) => {
            const view = { width: 900, height: 600, offsetX, offsetY: 100 };
            rasterizer.paint(canvas, { region: cache.get(view, song, args), view, args, rects: [], ratio: 2, baseAlpha: 0.1, ...extra });
        };
        paintAt(1000);
        assert.equal(rasterizer.renders, 1);
        assert.ok(images[0].calls.some((call) => call[0] === 'stroke'), 'the image is stroked once');
        calls.length = 0;
        paintAt(1050); paintAt(1100);
        assert.equal(rasterizer.renders, 1, 'same region: no new image');
        assert.ok(!calls.some((call) => call[0] === 'stroke'), 'the visible canvas is never stroked');
        assert.ok(calls.some((call) => call[0] === 'drawImage'));
        paintAt(1100, { rects: [{ x: 1200, y: 200, width: 30, height: 20 }] });
        assert.equal(rasterizer.renders, 2, 'the highlight image is made only once a note is pressed');
        paintAt(1120, { rects: [{ x: 1200, y: 200, width: 30, height: 20 }] });
        assert.equal(rasterizer.renders, 2);
        assert.equal(images[0].width, Math.ceil(cache.regions.at(-1).width * 2));
    });
    await test('image cache: rejects images made for another region, pixel ratio or style, and falls back when too big', async () => {
        const { createRegionRasterizer } = await load('rasterize_endpoint.js');
        const { ContourRegionCache } = await load('region_cache.js');
        const { buildContourPaths } = await load('contour.js');
        const cache = new ContourRegionCache(buildContourPaths);
        const { createCanvas } = imageFactory();
        const rasterizer = createRegionRasterizer({ createCanvas });
        const song = { width: 50000, height: 2000 };
        const canvas = { width: 0, height: 0, getContext: () => recordingContext([]) };
        const paintAt = (offsetX, ratio = 2, drawArgs = args) => {
            const view = { width: 900, height: 600, offsetX, offsetY: 100 };
            rasterizer.paint(canvas, { region: cache.get(view, song, drawArgs), view, args: drawArgs, ratio });
        };
        paintAt(1000);
        assert.deepEqual([rasterizer.renders, rasterizer.rejects], [1, 0]);
        paintAt(9000);                               // far away: a new region
        assert.deepEqual([rasterizer.renders, rasterizer.rejects], [2, 1]);
        paintAt(9000, 1.5);                          // zoom: another pixel ratio
        assert.deepEqual([rasterizer.renders, rasterizer.rejects], [3, 2]);
        paintAt(9000, 1.5, { ...args, colorlist: [[0, 0, 255], [255, 255, 0]], offcolorlist: [[9, 9, 9], [1, 1, 1]] });
        assert.deepEqual([rasterizer.renders, rasterizer.rejects], [4, 3], 'new colours: rejected');
        paintAt(9000, 1.5, { ...args, colorlist: [[0, 0, 255], [255, 255, 0]], offcolorlist: [[9, 9, 9], [1, 1, 1]] });
        assert.equal(rasterizer.renders, 4, 'compatible again: reused');
        const small = createRegionRasterizer({ createCanvas, maxPixels: 1000 });
        const calls = [];
        const view = { width: 900, height: 600, offsetX: 1000, offsetY: 100 };
        small.paint({ width: 0, height: 0, getContext: () => recordingContext(calls) },
            { region: cache.get(view, song, args), view, args, ratio: 2 });
        assert.equal(small.renders, 0, 'too big for an image');
        assert.ok(calls.some((call) => call[0] === 'stroke'), 'drawn directly instead');
    });
    await test('interval rendering matches brute-force intersection for long tails, overlaps, pitches and arbitrary PPQ', () => {
        const h = createEditorHarness(); const Index = vm.runInContext('NoteRenderIndex', h.scope);
        for (const ppq of [7, 101, 480]) {
            const sequence = new h.NoteSequence(16384, ppq);
            for (let i = 0; i < 1000; i++) sequence.addNote({ midi: i % 128, ticks: i * 2, durationTicks: i % 3 ? 5 : 3000 });
            const index = new Index(sequence);
            for (const start of [0, 500, 1500, 3000]) {
                const expected = sequence.notes.filter((note) => note.midi >= 40 && note.midi <= 80 && note.ticks <= start + 50 && note.ticks + note.durationTicks >= start);
                assert.deepEqual(Array.from(index.query(start, start + 50, 40, 80), (note) => note.id), Array.from(expected, (note) => note.id));
            }
        }
    });
    await test('render caches refresh after in-place edits, deletion, Undo/Redo and external refresh', () => {
        const h = createEditorHarness(); h.engine.setPatternLength(1024);
        const note = h.engine.sequence.addNote({ midi: 60, ticks: 10000, durationTicks: 120 });
        h.paint(); note.ticks = 0;
        h.readyEvents[0].detail.editor.refresh();
        const key = (value, extra = {}) => h.documentListeners.keydown({ key: value, preventDefault() {}, ...extra });
        key('a', { ctrlKey: true }); key('Delete'); assert.equal(h.engine.sequence.notes.length, 0);
        key('z', { ctrlKey: true }); assert.equal(h.engine.sequence.notes[0].ticks, 0);
        key('z', { ctrlKey: true, shiftKey: true }); assert.equal(h.engine.sequence.notes.length, 0);
    });
    await test('playhead-only frames do not emit unchanged note highlights and scroll bursts use one viewport draw', async () => {
        const h = createEditorHarness(); let events = 0;
        h.documentListeners['jukebox:notes'] = () => { events++; };
        h.engine.sequence.addNote({ midi: 60, ticks: 0, durationTicks: 120 });
        h.readyEvents[0].detail.editor.refresh();
        await h.elements.playButton.onclick();
        const initial = events;
        for (let i = 0; i < 5; i++) { h.engine.audioContext.currentTime += 0.01; h.animate(); }
        assert.equal(events, initial);
        h.engine.stop();
        h.canvasCalls.length = 0;
        for (let i = 0; i < 10; i++) h.elements.pianoViewport.listeners.scroll();
        assert.equal(h.canvasCalls.length, 0);
        h.animate(); assert.ok(h.canvasCalls.length > 0);
    });
    await test('large MIDI worker uses the unchanged parser and restores exact canonical data before any engine mutation', async () => {
        const fs = require('node:fs');
        const h = createEditorHarness();
        const sequence = new h.NoteSequence(32768);
        for (let i = 0; i < 17000; i++) sequence.addNote({ midi: i % 48 + 40, ticks: i * 120, durationTicks: 60 });
        const bytes = h.MidiIO.encode(sequence).bytes;
        assert.ok(bytes.length >= 128 * 1024);
        const workers = [];
        h.scope.Worker = class {
            constructor(url) {
                assert.equal(url, '/js/midi-import-worker.js');
                workers.push(this);
                this.context = vm.createContext({});
                this.context.self = this.context;
                this.context.importScripts = (...urls) => urls.forEach((file) =>
                    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), this.context));
                this.context.postMessage = (data) => this.onmessage({ data: structuredClone(data) });
                vm.runInContext(fs.readFileSync(path.join(root, 'js/midi-import-worker.js'), 'utf8'), this.context);
            }
            postMessage(buffer) { this.context.onmessage({ data: buffer }); }
            terminate() { this.terminated = true; }
        };
        const before = JSON.stringify(h.engine.sequence.toJSON());
        const result = await h.MidiIO.parseAsync(bytes);
        assert.equal(workers.length, 1); assert.equal(workers[0].terminated, true);
        assert.equal(result.sequence.notes.length, 17000);
        assert.equal(result.sequence.notes[16999].ticks, 16999 * 120);
        assert.equal(result.sequence.notes[16999].durationTicks, 60);
        assert.equal(result.sequence.ppq, 480);
        assert.equal(JSON.stringify(h.engine.sequence.toJSON()), before);
    });
    await test('obsolete MIDI workers terminate on abort and small/unsupported-worker imports retain sync validation', async () => {
        const h = createEditorHarness(); let terminated = false;
        h.scope.Worker = class { postMessage() {} terminate() { terminated = true; } };
        const controller = new AbortController();
        const pending = h.MidiIO.parseAsync(new Uint8Array(140000), { signal: controller.signal });
        controller.abort();
        await assert.rejects(pending, { name: 'AbortError' });
        assert.equal(terminated, true);
        h.scope.Worker = class { constructor() { throw new Error('Workers blocked'); } };
        await assert.rejects(h.MidiIO.parseAsync(new Uint8Array(140000)), /MIDI|header|SMF/i);
        const bytes = h.MidiIO.encode(h.engine.sequence).bytes;
        const parsed = await h.MidiIO.parseAsync(bytes);
        assert.equal(parsed.sequence.notes.length, 0);
    });
    console.log(`${passed} render-performance tests passed`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
