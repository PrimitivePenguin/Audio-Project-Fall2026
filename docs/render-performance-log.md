## Contour performance log

Goal: the full contour animation runs smoothly on a slow laptop. Each entry records one code change and its measured effect.

### How to measure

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
- Browser: Firefox Developer Edition 162.0b3 (check: the frame numbers below have decimals, and Firefox gives whole ms, so this run was probably in another browser)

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
- Before edgeId was being created twice due to each cell creating each adjacent edge -> x2
- Changed edgeId to being a list of arrays instead to prevent it from creating the same edge twice
- Checksums unchanged: yes (all 4 match)

Geometry, 1280x720 view, median ms, baseline → 1.1:

| res | stitchMs | buildMs | svgMs |
|---|---|---|---|
| 8 | 1.65 → 1.03 (−38%) | 6.06 → 3.97 (−34%) | 12.11 → 9.52 (−21%) |
| 4 | 9.75 → 5.69 (−42%) | 21.03 → 12.78 (−39%) | 43.19 → 34.43 (−20%) |
| 2 | 36.11 → 30.45 (−16%) | 86.82 → 54.97 (−37%) | 180.70 → 147.26 (−19%) |
| 1 | 101.20 → 84.43 (−17%) | 270.82 → 184.17 (−32%) | 532.46 → 438.70 (−18%) |

Frame, 10 levels, median ms per update, baseline → 1.1, VS Code's built-in browser (Chrome 150 / Electron 43):

| view | res | perlinMs | drawMs | renderMs | totalMs | totalP95Ms |
|---|---|---|---|---|---|---|
| 1280x200 | 10 | 0.1 → 0.1 | 1.9 → 1.4 (−26%) | 0.4 → 0.4 | 2.4 → 1.8 (−25%) | 3.0 → 2.8 |
| 1280x200 | 5 | 0.2 → 0.2 | 5.6 → 3.8 (−32%) | 0.7 → 0.7 | 6.7 → 4.7 (−30%) | 9.0 → 5.3 |
| 1280x720 | 10 | 0.2 → 0.2 | 5.1 → 3.6 (−29%) | 0.6 → 0.7 | 6.0 → 4.6 (−23%) | 7.4 → 7.0 |
| 1280x720 | 5 | 0.8 → 0.7 | 20.0 → 13.6 (−32%) | 1.9 → 1.8 | 23.3 → 16.5 (−29%) | 36.5 → 28.6 |

Frame, 10 levels, median ms per update, Firefox 162 (timer rounded to 1 ms, so small values are not exact; no Firefox baseline yet; not cross-origin isolated, so don't compare with isolated runs, see 1.2 for a precise re-run of this code):

| view | res | perlinMs | drawMs | renderMs | totalMs | totalP95Ms |
|---|---|---|---|---|---|---|
| 1280x200 | 10 | 0 | 3 | 1 | 4 | 5 |
| 1280x200 | 5 | 1 | 6 | 1 | 8 | 9 |
| 1280x720 | 10 | 0 | 6 | 2 | 8 | 11 |
| 1280x720 | 5 | 2 | 23 | 5 | 32 | 41 |

Render (contour lines only):

- Whole song, 1024 steps: 191.52 ms (−29%, was 270.73)
- Bounded canvas, cold: 8.94 ms (−30%, was 12.81)
- Bounded svg, cold: 14.33 ms (−25%, was 19.16)

Findings:

- `buildMs` dropped 32–39% at every res, with the same output (checksums unchanged).
- `stitchMs` dropped about 40% at res 8 and 4, but only about 16% at res 2 and 1. At large grids the `Map`/`Set` work in `stitch()` is still the biggest step, which step 1.2 targets.
- `svgMs` dropped less (18–21%), because building the SVG strings takes time this change doesn't touch.
- Frame, VS Code browser: the worst case (1280x720, res 5) went from 23.3 to 16.5 ms (p95 36.5 → 28.6). This is only a fair comparison if the baseline ran in the same browser (see the note on the baseline).
- Frame, Firefox: much slower than the VS Code browser (worst case 32 ms, p95 41 ms), mostly in `draw()` and paint. Firefox is the slower browser to aim for.
- Render: the contour parts dropped 25–30%. The rest (note lanes, MIDI parse) didn't change, as expected.

### 1.2 Improving typed-array stitch()
- Change: `contour.js` `stitch()`
- Hash maps were the right tool before, because edge IDs were strings and a Map accepts any key.
- Every edge ID is now an integer with a known maximum, so the ID can be the array index.
- array[id] replaces map.get(id) and map.has(id). This removes the hash and the key compare from each lookup.
- Typed arrays are allocated once and reused, so stitch() no longer makes an object and an array for each edge. This reduces garbage collection.
- This increases memory consumption, will be capped later
- Checksums unchanged: yes (all 4 match, 40 tests pass)
- Expected buildMs (estimate, not measured): about 3.7 / 9 / 41 / 130 ms for res 8 / 4 / 2 / 1.

Geometry, 1280x720 view, median ms, 1.1 → 1.2 (3 runs agreed within about 5%, except `stitchMs` at res 1: 44.7–54.2 ms):

| res | stitchMs | buildMs | svgMs |
|---|---|---|---|
| 8 | 1.03 → 0.30 (−71%) | 3.97 → 3.20 (−19%) | 9.52 → 8.74 (−8%) |
| 4 | 5.69 → 1.38 (−76%) | 12.78 → 7.94 (−38%) | 34.43 → 30.85 (−10%) |
| 2 | 30.45 → 14.98 (−51%) | 54.97 → 37.10 (−33%) | 147.26 → 120.06 (−18%) |
| 1 | 84.43 → 44.73 (−47%) | 184.17 → 118.22 (−36%) | 438.70 → 354.73 (−19%) |

`buildMs` against the baseline: 6.06 → 3.20 (−47%), 21.03 → 7.94 (−62%), 86.82 → 37.10 (−57%), 270.82 → 118.22 (−56%).

Render (contour lines only), 1.1 → 1.2:

- Whole song, 1024 steps: 191.52 → 119.46 ms (−38%; baseline 270.73, −56%)
- Bounded canvas, cold: 8.94 → 8.49 ms (−5%; baseline 12.81, −34%)
- Bounded svg, cold: 14.33 → 11.03 ms (−23%; baseline 19.16, −42%)

Frame, 10 levels, median ms per update, 1.1 → 1.2, Firefox 162, cross-origin isolated (precise timers). The 1.1 code was re-run with the same setup for this comparison:

| view | res | perlinMs | drawMs | renderMs | totalMs | totalP95Ms |
|---|---|---|---|---|---|---|
| 1280x200 | 10 | 0.20 → 0.20 | 2.60 → 2.22 (−15%) | 1.30 → 1.32 | 4.58 → 4.18 (−9%) | 5.64 → 6.70 |
| 1280x200 | 5 | 0.46 → 0.46 | 5.92 → 5.06 (−15%) | 8.18 → 8.18 | 14.56 → 13.92 (−4%) | 17.38 → 16.42 |
| 1280x720 | 10 | 0.42 → 0.44 | 5.54 → 5.30 (−4%) | 8.68 → 8.66 | 14.68 → 14.78 (+1%) | 20.48 → 17.66 |
| 1280x720 | 5 | 2.84 → 1.80 | 23.16 → 21.44 (−7%) | 37.58 → 37.30 | 64.52 → 61.76 (−4%) | 75.80 → 70.12 |

Findings:

- `buildMs` beat the estimate at every res (3.20 / 7.94 / 37.10 / 118.22 against 3.7 / 9 / 41 / 130).
- `stitchMs` dropped 47–76%. At res 1 it is still the biggest step (45 ms), but no longer far ahead: segments 34 ms, curves 27 ms, points 23 ms.
- At res 8, `stitch()` is now only 0.30 ms of 3.20 ms; curves (2.1 ms) are the biggest step for small grids.
- `svgMs` dropped less (8–19%), because most of its time is building the SVG strings, which this change doesn't touch.
- Frame, Firefox: `drawMs` dropped 4–15%, less than in Node, because `draw()` also builds the SVG strings and `<path>` elements, which this change doesn't touch. `totalMs` dropped only 0–9%.
- Frame, Firefox: `renderMs` is the same for 1.1 and 1.2 (37.58 vs 37.30 ms in the worst case), so 1.2 did not cause the higher paint times. They come from the setup: the earlier 1.1 Firefox run (5 ms) had no cross-origin isolation and 1 ms timers. Only compare isolated runs with isolated runs.
- In Firefox the browser's paint is now the biggest cost: in the worst case `renderMs` (37 ms) is larger than `drawMs` (21 ms). Faster contour math alone won't fix the frame time there; the SVG paint (path count, `d` size, the mask and clip layers) is the next thing to look at.
- Render: the whole-song contour dropped the most (−38%), since it has the biggest grid. Bounded canvas barely changed (−5%), because its small region was already quick to stitch.

### 1.3 Faster catmullRom curve (P1-D)
- Change: `contour.js` `CURVES.catmullRom`
- catmullRom is the UI default curve (`ui_model.js`), so most users run it.
- Before, every point was read through `accessor()`: each `x(i)` / `y(i)` called `at(i)`, which wrapped with `%` (closed chains) or clamped with `Math.max` / `Math.min` (open chains) -> 12 reads, 24 function calls and 12 wraps or clamps per curve segment.
- SOLUTION: the array positions of the 4 points (i−1, i, i+1, i+2) are worked out once per segment with plain comparisons, and the values are read straight from the flat array. Only the first and last segments need wrapping or clamping.
- Checksums unchanged: yes (all 4 match, 40 tests pass)

Geometry, 1280x720 view, median ms, 1.2 → 1.3:

| res | curvesMs | buildMs | svgMs |
|---|---|---|---|
| 8 | 2.13 → 1.23 (−42%) | 3.20 → 1.47 (−54%) | 8.74 → 7.11 (−19%) |
| 4 | 7.36 → 2.32 (−68%) | 7.94 → 6.04 (−24%) | 30.85 → 26.95 (−13%) |
| 2 | 13.45 → 3.96 (−71%) | 37.10 → 32.29 (−13%) | 120.06 → 111.04 (−8%) |
| 1 | 26.93 → 6.93 (−74%) | 118.22 → 99.41 (−16%) | 354.73 → 321.08 (−9%) |

`buildMs` against the baseline: 6.06 → 1.47 (−76%), 21.03 → 6.04 (−71%), 86.82 → 32.29 (−63%), 270.82 → 99.41 (−63%).

Run-to-run variation (5 runs): `curvesMs` 1.23–1.28 at res 8, 2.32–2.48 at res 4, 3.90–4.38 at res 2. The gain is 10 to 20 times larger than that. At res 1, 2 of the 5 runs were slowed down by something else on the machine (every step got slower, including Perlin, which this change doesn't touch: 148 ms instead of 45 ms), so the table uses a clean run.

Findings:

- `curvesMs` dropped 42–74%, the most on big grids, which have the most curve segments.
- At res 8, the closest to the UI default, the whole build is about twice as fast (3.20 → 1.47 ms).
- `svgMs` dropped less (8–19%): its curves got faster too, but most of its time is building the SVG strings.
- `stitch()` is now the biggest step at res 2 and 1 again (17 and 52 ms), followed by segments (6.6 and 35 ms) and points (8.7 and 24 ms). Curves are no longer a big cost at any res.
- Frame and render: not run for this step. They run once at the end of Phase 1.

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
