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
- Prefetch: when the view comes within `prefetchPx` (default 96, half the margin) of the cached region's edge, one build is sent for a region around the current view. It is sent once per cached region.
- Until the bitmaps arrive, the old images keep being drawn (the margin still covers the view). Only if the view leaves the old region completely is the region built once on the page.
- Request identity: each build carries a `jobId` from the rate gate; only the reply with the running `jobId` frees the slot, and only its bitmaps can be used.
- Newest only + interval + wakeup: a build always uses the view at the moment it's sent; builds are `buildIntervalMs` apart (default 16 ms), and a request that isn't due yet is sent by one timer.
- Reject incompatible images: a reply for another `key` (settings, song size or zoom changed meanwhile), or one that covers less of the view than the current images, is closed and dropped.
- Free memory: replaced and rejected bitmaps are closed (`ImageBitmap.close()`).

### Automated (Node)

`render-performance-tests.js` covers what can run without a browser:

| Test | What it checks |
|---|---|
| a null region … clears the canvas and draws nothing | `rasterizeEndpoint` with `region: null` resizes for the pixel ratio and clears, with no `stroke` |
| canvas contour with a worker: the page keeps its canvas … | `init` is sent; the first region is built on the page (base + highlight); the visible canvas is only copied into (`drawImage`, never `stroke`); scrolling inside the region makes no new images |
| prefetch: near the region edge one build is sent … | one `build` per region, not per frame, with the view at send time; the reply's region becomes the cached one and its bitmap is drawn; a duplicate reply is closed; replaced bitmaps are closed |
| worker build slot: stale jobIds and replies for old settings … | an unknown `jobId` is closed and doesn't free the slot; after a colour change, the old reply is closed and counted as rejected |
| a view that leaves the cached region completely … | a jump far away builds once on the page, then copies again |
| worker build slot: a request that is not due yet … | interval + wakeup: a request inside the interval is sent by the timer, with the latest view |
| worker build slot: a worker error frees the slot … | `onerror` frees the slot and allows a new request |
| without a worker the image cache still works … | `useWorker: false`: no worker; copied while inside the region, rebuilt on the page past its edge |
| contour worker: build replies with the region and two transferred ImageBitmaps … | the worker's `onmessage` called directly: a `built` reply with the region rectangle (no paths), bitmaps in the transfer list at the right size; `region: null` for an invalid view or without `OffscreenCanvas`; always the `jobId` |
| image cache: scrolling inside a region copies … | with a fake `OffscreenCanvas`: lines are stroked into an image once per region; later paints only `drawImage`; the highlight image is made only once a note is pressed |
| image cache: rejects images made for another region … | a new region, pixel ratio or colours makes a new image; matching requests reuse it; regions over the size limit are drawn directly |
| Canvas viewport/DPR/masking … (existing) | without any offscreen canvas (plain Node), everything is drawn directly |

These don't start a real thread or make real ImageBitmaps. That part needs the browser checks below.

How the tests fake the browser: they set globals before importing a module (`window`, `requestAnimationFrame`, `Worker`, `Path2D`, `self`), use a recording 2D context (a `Proxy` that logs each method call), and remove `global.Worker` afterwards. Node loads each module once, so `global.self` must exist before `contour_worker.js` is first imported: it assigns `self.onmessage` at load time.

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
