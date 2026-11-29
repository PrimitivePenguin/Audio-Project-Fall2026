## Contour performance log

Goal: the full contour animation runs smoothly on a slow laptop. Each entry records one code change and its measured effect.

### How to measure

Run from the repo root. Close other apps. Use the same power settings (plugged in) for every run.

Tests: check that perlin_gen.js and contour.js behaves correctly, all tests must pass before changing anything.
  ```
  node src/test/frontend/contour-marching-perlin-tests.js
  ```
Geometry: How long does it take for JS to turn noise fields into contour lines, fixed 1280x720 window with varying levels of resolutions from 8px between points, to 1 pixel. Also prints checksum to make sure the only thing that changes is the way to calculate it
  ```
  node --expose-gc src/test/frontend/benchmark/contour-geometry-benchmark.cjs
  ```
- Frame rate: How long does one animation take to update between frames; run in a browser, opening the printed URL, closing DevTools and keeping the tab in front
  ```
  node src/test/frontend/benchmark/contour-frame-benchmark.cjs
  ```
- Rendering: in Node. In part 1, only the first 5 lines (contour) change.
  ```
  node --expose-gc src/test/frontend/benchmark/render-benchmark.cjs
  ```

### Rules

- The checksums must not change. A different checksum means the change altered the drawn output.
- Only one thing is changed each time, with the tests and the geometry benchmark run for each change.
- Run the frame and render benchmarks after each part.
- Only compare results from the same machine and browser; otherwise the results can change.

### Definitions

- `buildMs`: time to build the canvas paths for one view (`buildContourPaths`).
- `svgMs`: the same for SVG path strings (`buildContourStrings`).
- `stitchMs`: time to join segments into lines (`stitch()`).
- `perlinMs`: time to fill the noise field (`generatePerlin()`) in one browser update.
- `drawMs`: time for `draw()` in one browser update.
- `renderMs`: the browser's own style, layout and paint after `draw()`.
- `totalMs` / `totalP95Ms`: one animation update in the browser, median / 95th percentile.
- `res`: grid cell size in px. A smaller value gives more cells and more work.

### Expected checksums (default curve, catmullRom)

| res | levels | checksum |
|---|---|---|
| 8 | 12 | `df908d73a945e855` |
| 4 | 24 | `9400841fbb7088c4` |
| 2 | 48 | `db4e9efa1f453d05` |
| 1 | 64 | `4b7e7cd6036891c7` |

## Entries

### 0. Baseline
- Machine: Intel(R) Core(TM) i9-14900HX (2.20 GHz), 16GB RAM, plugged in
- Browser: Firefox Developer Edition 162.0b3

Geometry, 1280x720 view, median ms:

| res | levels | stitchMs | buildMs | svgMs |
|---|---|---|---|---|
| 8 | 12 | 1.65 | 6.06 | 12.11 |
| 4 | 24 | 9.75 | 21.03 | 43.19 |
| 2 | 48 | 36.11 | 86.82 | 180.70 |
| 1 | 64 | 101.20 | 270.82 | 532.46 |

Frame, 10 levels, median ms per update:

| view | res | perlinMs | drawMs | renderMs | totalMs | totalP95Ms |
|---|---|---|---|---|---|---|
| 1280x200 | 10 | 0.1 | 1.9 | 0.4 | 2.4 | 3.0 |
| 1280x200 | 5 | 0.2 | 5.6 | 0.7 | 6.7 | 9.0 |
| 1280x720 | 10 | 0.2 | 5.1 | 0.6 | 6.0 | 7.4 |
| 1280x720 | 5 | 0.8 | 20.0 | 1.9 | 23.3 | 36.5 |

`totalMs` ≈ `perlinMs` + `drawMs` + `renderMs` (`renderMs` = the browser's style, layout and paint). Each column is its own median, so they don't add up exactly.

Render (contour lines only):

- Whole song, 1024 steps: 270.73 ms
- Bounded canvas, cold: 12.81 ms
- Bounded svg, cold: 19.16 ms

Findings:

- `draw()` uses most of each update. Perlin noise uses less than 1 ms.
- Worst case: 1280x720 at res 5. A laptop 4 times slower than this one would need about 90–150 ms per update.
- Not contour: a 50,000-note MIDI parse takes 5,826 ms (10,000 notes take 120 ms). This is a separate issue for later.

In Part 1, calculations to contour will be optimized.

### 1.1 Improving integer edge IDs
- Change: `contour.js` `edgeId()`, its call in `buildAllSegments()`, `edgePoint()`.
- Checksums unchanged: <yes / no>

| res | stitchMs | buildMs | svgMs | buildMs change |
|---|---|---|---|---|
| 8 | | | | |
| 4 | | | | |
| 2 | | | | |
| 1 | | | | |

Findings:

- <one line per finding>

### 1.2 Improving typed-array stitch()
- Change: `contour.js` `stitch()`.
- Checksums unchanged: <yes / no>
- Expected buildMs (estimate, not measured): about 3.7 / 9 / 41 / 130 ms for res 8 / 4 / 2 / 1.

| res | stitchMs | buildMs | svgMs | buildMs change |
|---|---|---|---|---|
| 8 | | | | |
| 4 | | | | |
| 2 | | | | |
| 1 | | | | |

Findings:

- <one line per finding>

Frame and render: <paste the results after this part>

## Entry template

```markdown
### Part.step <short description>
- Change: <file and function>
- Checksums unchanged: <yes / no>

| res | stitchMs | buildMs | svgMs | buildMs change |
|---|---|---|---|---|
| 8 | | | | |

Findings:

- <one line per finding>
```
