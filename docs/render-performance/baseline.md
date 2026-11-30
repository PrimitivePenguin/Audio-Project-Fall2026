# Baseline

[Back to the summary](../render-performance.md)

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
