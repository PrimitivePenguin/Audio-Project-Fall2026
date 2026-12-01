# How to measure

Shared setup, rules and definitions for every part. Back to the [summary](../render-performance.md).

Run from the repo root. Close other apps. Use the same power settings (plugged in) for every run.

- Tests: check that perlin_gen.js and contour.js behaves correctly, all tests must pass before changing anything.
  ```
  node src/test/frontend/contour-marching-gen-tests.js
  ```
- Geometry: How long does it take for JS to turn noise fields into contour lines, fixed 1280x720 window with varying levels of resolutions from 8px between points, to 1 pixel. Also prints checksum to make sure the only thing that changes is the way to calculate it
  ```
  node --expose-gc src/test/frontend/contour-geometry-benchmark.cjs
  ```
- Frame rate: How long does one animation take to update between frames; run in a browser, opening the printed URL, closing DevTools and keeping the tab in front
  ```
  node src/test/frontend/contour-frame-benchmark.cjs
  ```
- Rendering: in Node. In part 1, only the first 5 lines (contour) change. `RES=1` (PowerShell: `$env:RES=1;` first) runs it at another grid size.
  ```
  node --expose-gc src/test/performance/render-benchmark.cjs
  ```
- Render and worker tests: the piano-roll contour (region cache, canvas and SVG overlays, `rasterize_endpoint.js`, `contour_worker.js`), all must pass.
  ```
  node src/test/frontend/render-performance-tests.js
  ```

## Contour worker

The page owns the contour canvas and paints it every frame by copying cached region images (`createRegionRasterizer` in `rasterize_endpoint.js`). Only building new regions moves to `contour_worker.js`, when the browser supports it (`Worker` and an offscreen canvas). `createCanvasContour(canvas, { useWorker: false })` builds every region on the page instead.

How the page and worker talk (`canvas_overlay.js` and `contour_worker.js`):

- `build` (page → worker): `{ type: "build", jobId, key, view, songSize, args, ratio }`. The worker plans the region, fills the noise, builds the paths, strokes a base and a highlight image and turns them into ImageBitmaps.
- `built` (worker → page): `{ type: "built", jobId, key, region: { x, y, width, height } | null, ratio, base, hi }`, with the bitmaps in the transfer list (moved, not copied). Sent for every build, also when nothing was made.
- Prefetch: the normal edge threshold is `prefetchPx` (96 px). Motion extends the threshold and requested region in the direction of travel. Lookahead is horizontal speed times (smoothed worker round-trip time + build interval), capped at 768 px; it expires after 150 ms without horizontal movement. The actual viewport remains included. Expansion is reduced until it fits the geometry and device-pixel budgets.
- Until the bitmaps arrive, compatible images are copied at their correct song coordinates. Uncovered areas stay clear. Even completely disjoint scroll jumps stay asynchronous with a healthy worker. Initial paint, changed settings/DPR, unsupported workers, and oversized-image fallback still use the page.
- Request identity: each build carries a `jobId` from the rate gate; only the reply with the running `jobId` frees the slot, and only its bitmaps can be used.
- Newest only + interval + wakeup: one running build and one pending desire to update, never a queue of old viewports. Requests use the latest view when sent and are at least `buildIntervalMs` apart (16 ms). Each completion schedules a paint to recheck coverage, so the final view finishes after scrolling stops. Identical prefetch is suppressed only if the visible area is covered.
- Reject incompatible images: unknown/duplicate job IDs and replies for another pixel key (geometry settings, colors, song size, or DPR) are closed. A compatible result replaces the active region only if it gives at least as much visible coverage; otherwise it can remain in the bounded cache for a reverse scroll.
- Image cache: up to three regions including the active one, with a total budget of `2 * 4096 * 4096` pixels counting base and highlight separately (128 MiB of raw RGBA pixels). Large regions reduce the effective capacity. This is a retained-image estimate, not total browser/GPU memory or worker temporaries. Evicted, incompatible, duplicate, and destroyed bitmaps are closed.
- Recovery: constructor/posting errors, worker errors, message decoding errors, unusable replies, or a build exceeding `workerTimeoutMs` (2 seconds) terminate the worker and schedule synchronous fallback. Destruction cancels timers and prevents queued paints/late replies from recreating resources.

### Automated (Node)

`render-performance-tests.js` covers what can run without a browser:

| Test | What it checks |
|---|---|
| a null region … clears the canvas and draws nothing | `rasterizeEndpoint` with `region: null` resizes for the pixel ratio and clears, with no `stroke` |
| canvas contour with a worker: the page keeps its canvas … | `init` is sent; the first region is built on the page (base + highlight); the visible canvas is only copied into (`drawImage`, never `stroke`); scrolling inside the region makes no new images |
| prefetch and directional lookahead | bounded forward/backward expansion includes the real viewport; sample limits are respected; duplicates close; recent compatible images are retained |
| worker build slot: stale jobIds and replies for old settings … | an unknown `jobId` is closed and doesn't free the slot; after a colour change, the old reply is closed and counted as rejected |
| rapid disjoint scrolling | 101 jumps cause zero additional main-thread builds; one in-flight request is followed by the final viewport, skipping intermediate positions |
| worker build slot: a request that is not due yet … | interval + wakeup: a request inside the interval is sent by the timer, with the latest view |
| worker failure and cleanup | errors, empty/malformed replies, timeout and blocked startup recover without another scroll; destruction releases images and ignores late replies |
| reverse scrolling, partial replies and boundaries | cached images are reused; partial coverage triggers catch-up; resting at song edges does not cause endless prefetch |
| image LRU | entry and pixel budgets evict older images; recently reused regions survive; changed styles release incompatible entries |
| without a worker the image cache still works … | `useWorker: false`: no worker; copied while inside the region, rebuilt on the page past its edge |
| contour worker: build replies with the region and two transferred ImageBitmaps … | the worker's `onmessage` called directly: a `built` reply with the region rectangle (no paths), bitmaps in the transfer list at the right size; `region: null` for an invalid view or without `OffscreenCanvas`; always the `jobId` |
| image cache: scrolling inside a region copies … | with a fake `OffscreenCanvas`: lines are stroked into an image once per region; later paints only `drawImage`; the highlight image is made only once a note is pressed |
| image cache: rejects images made for another region … | a new region, pixel ratio or colours makes a new image; matching requests reuse it; regions over the size limit are drawn directly |
| Canvas viewport/DPR/masking … (existing) | without any offscreen canvas (plain Node), everything is drawn directly |

These don't start a real thread or make real ImageBitmaps. That part needs the browser checks below.

How the tests fake the browser: they set globals before importing a module (`window`, `requestAnimationFrame`, `Worker`, `Path2D`, `self`), use a recording 2D context (a `Proxy` that logs each method call), and remove `global.Worker` afterwards. Node loads each module once, so `global.self` must exist before `contour_worker.js` is first imported: it assigns `self.onmessage` at load time.

### Repeatable horizontal-scroll benchmark

Run from the repository root:

```powershell
node src/test/frontend/contour-frame-benchmark.cjs --scenario=scroll --baseline
```

Open the printed URL, keep the tab foreground, and close DevTools. This serves local
static files and needs neither the Java server nor database/R2 credentials. It runs
120 frames moving right, reversing, and jumping between distant positions. With
`--baseline`, it first reads the committed HEAD modules using `git show`, without
changing the checkout. It then runs the working tree with the worker disabled and
enabled. All modes use the same seeded contour and sequence of positions.

Optional arguments: `--w=1280 --h=720 --res=5 --levels=10 --updates=240`.
Without `--baseline`, only the two working-tree modes run. The original animation
benchmark remains the default without `--scenario=scroll`. HEAD is a useful
before-change baseline only while these changes are uncommitted.

The JSON reports median/p95 frame intervals, long tasks if supported, main-thread
geometry builds during scrolling, worker requests, cache hits, peak retained image
pixels converted to MiB, and time to finish the last viewport. Older revisions use
their two-images-per-build render counter and report unavailable metrics as null.
A healthy enabled worker should report zero main-thread scroll builds, no fallback,
and `complete: true`. Judge frame times independently: worker/GPU transfer and
compositing still cost time, so moving geometry off the page does not guarantee FPS.

Repeat runs on the same machine/browser/display and power settings. The older
geometry and animation benchmarks do not exercise this scrolling path. Test the
actual editor during audio playback separately; this isolated benchmark contains
neither notes nor the audio engine.

#### Local verification, 2026-11-30

Baseline: committed `579a6de`, worker enabled. Same 120-position sequence at
1280x720, res 10, 10 levels, DPR 1.5, in VS Code's integrated Chromium browser
(Chrome 150 / Electron 43). Final run:

| Metric | Original worker | Current, worker off | Current, worker on |
|---|---:|---:|---:|
| Main-thread builds during scrolling | 40 | 80 | 0 |
| Median frame interval (ms) | 133.47 | 66.74 | 149.97 |
| p95 frame interval (ms) | 250.34 | 199.98 | 249.72 |
| Final viewport catch-up (ms) | 73.83 | 32.95 | 33.22 |
| Fully completed | yes | yes | yes |

The current worker run had no fallback, 38 image-cache hits and an estimated
119.78 MiB peak of retained RGBA image pixels. The useful verified improvement is
eliminating synchronous scroll builds and reusing completed images. Frame timings
varied between runs and this final run did not improve median/p95 overall; it does
not establish an FPS gain. Test in the target standalone browser before drawing a
broader performance conclusion. This run did not measure audio playback or input
latency.

Automated verification: 33 render-performance tests and 40 contour/Perlin tests
passed. All four geometry benchmark checksums matched the values below, and the
existing Node render benchmark completed. Node's pre-existing typeless-module
warning remains unrelated to these changes.

### Manual (browser)

1. Start the app: `./mvnw spring-boot:run` (PowerShell: `.\mvnw.cmd spring-boot:run`), then open `http://localhost:8080` with the canvas renderer selected.
2. DevTools:
   - Console: no errors. A 404 or `SyntaxError` naming `contour_worker.js` means the worker didn't load (the contour still works, built on the page).
   - Network: `contour_worker.js`, `contour.js`, `region_cache.js`, `rasterize_endpoint.js`, `geometry.js` and `perlin_gen.js` all load with 200.
   - Sources → Threads (Chrome) or Debugger → Threads (Firefox): `contour_worker.js` is listed. A breakpoint in its `onmessage` is hit when you scroll near the edge of the cached region, not on every frame.
3. Behaviour:
   - [ ] the piano contour draws and follows scrolling, forwards and back
   - [ ] it stays sharp after browser zoom (devicePixelRatio changes)
   - [ ] pressed notes show the highlight colours; opaque notes stay cut out
   - [ ] nothing is drawn past the end of the song
   - [ ] the settings preview still redraws while dragging its sliders (it has its own worker)
4. Effect: record a Performance profile while scrolling quickly, once as is and once with `useWorker: false` in `index.html`. Both should show a short `drawImage` on the main thread every frame. Without the worker, there's also a long task each time the view crosses into a new region (noise + contour + stroking the images); with it, that work is on the worker's track and the main thread only adopts the bitmaps.

## Rules

- The checksums must not change. A different checksum means the change altered the drawn output.
- Only one thing is changed each time, with the tests and the geometry benchmark run for each change.
- Run the frame and render benchmarks after each part.
- Only compare results from the same machine and browser; otherwise the results can change.

## Definitions

- `buildMs`: time to build the canvas paths for one view (`buildContourPaths`).
- `svgMs`: the same for SVG path strings (`buildContourStrings`).
- `stitchMs`: time to join segments into lines (`stitch()`).
- `perlinMs`: time to fill the noise field (`generatePerlin()`) in one browser update.
- `drawMs`: time for `draw()` in one browser update.
- `renderMs`: the browser's own style, layout and paint after `draw()`.
- `totalMs` / `totalP95Ms`: one animation update in the browser, median / 95th percentile.
- `res`: grid cell size in px. A smaller value gives more cells and more work.

## Expected checksums (default curve, catmullRom)

| res | levels | checksum |
|---|---|---|
| 8 | 12 | `df908d73a945e855` |
| 4 | 24 | `9400841fbb7088c4` |
| 2 | 48 | `db4e9efa1f453d05` |
| 1 | 64 | `4b7e7cd6036891c7` |


## Entry template

```markdown
### Part.step <short description>
- Change: <file and function>
- Checksums unchanged: <yes / no>

Geometry, 1280x720 view, median ms, before → after:

| res | stitchMs | buildMs | svgMs |
|---|---|---|---|
| 8 | <before> → <after> (<change>%) | | |

Findings:

- <one line per finding>
```
