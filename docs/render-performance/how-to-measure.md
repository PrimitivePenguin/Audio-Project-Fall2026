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
- Rendering: in Node. In part 1, only the first 5 lines (contour) change.
  ```
  node --expose-gc src/test/performance/render-benchmark.cjs
  ```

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
