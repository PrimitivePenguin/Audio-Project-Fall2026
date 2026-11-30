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

The canvas contour builds and draws in `contour_worker.js` when the browser supports it (`Worker` and `canvas.transferControlToOffscreen`); otherwise it falls back to the main thread. `createCanvasContour(canvas, { useWorker: false })` forces the fallback.

### Automated (Node)

`render-performance-tests.js` covers what can run without a browser:

| Test | What it checks |
|---|---|
| a null region … clears the canvas and draws nothing | `rasterizeEndpoint` with `region: null` resizes for the pixel ratio and clears, with no `stroke` |
| canvas contour with a worker … | with a fake `Worker`: creating the contour sends `init` and transfers the canvas; one `paint` message per frame with `ratio`, `songSize`, `baseAlpha`; the message can be copied by `postMessage`; the page never calls `getContext` after the transfer |
| contour worker ignores paints before init … | the worker's `onmessage` called directly: a paint before `init` does nothing, then it resizes and draws on the canvas it was given |
| Canvas viewport/DPR/masking … (existing) | the main-thread fallback (its fake canvas has no `transferControlToOffscreen`) |

These don't start a real thread or transfer a real canvas. That part needs the browser checks below.

How the tests fake the browser: they set globals before importing a module (`window`, `requestAnimationFrame`, `Worker`, `Path2D`, `self`), use a recording 2D context (a `Proxy` that logs each method call), and remove `global.Worker` afterwards. Node loads each module once, so `global.self` must exist before `contour_worker.js` is first imported: it assigns `self.onmessage` at load time.

### Manual (browser)

1. Start the app: `./mvnw spring-boot:run` (PowerShell: `.\mvnw.cmd spring-boot:run`), then open `http://localhost:8080` with the canvas renderer selected.
2. DevTools:
   - Console: no errors. A 404 or `SyntaxError` naming `contour_worker.js` means the worker didn't load; `InvalidStateError` means the page touched the canvas after transferring it.
   - Network: `contour_worker.js`, `contour.js`, `region_cache.js`, `rasterize_endpoint.js`, `geometry.js` and `perlin_gen.js` all load with 200.
   - Sources → Threads (Chrome) or Debugger → Threads (Firefox): `contour_worker.js` is listed. A breakpoint in its `onmessage` is hit when you scroll.
3. Behaviour:
   - [ ] the piano contour draws and follows scrolling, forwards and back
   - [ ] it stays sharp after browser zoom (devicePixelRatio changes)
   - [ ] pressed notes show the highlight colours; opaque notes stay cut out
   - [ ] nothing is drawn past the end of the song
   - [ ] the settings preview still redraws while dragging its sliders (it has its own worker)
4. Effect: record a Performance profile while scrolling quickly, once as is and once with `useWorker: false` in `index.html`. With the worker, contour building and drawing should be on the worker's track and the main thread should show short `postMessage` calls.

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
