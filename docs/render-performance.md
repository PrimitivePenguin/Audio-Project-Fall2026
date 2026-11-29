# Contour performance

Goal: the full contour animation runs smoothly on a slow laptop.

Details for each part, with every measurement, are in [render-performance/](render-performance/). How to run the tests and benchmarks: [How to measure](render-performance/how-to-measure.md).

| Part | What it changes | Status | Result |
|---|---|---|---|
| [Baseline](render-performance/baseline.md) | nothing, measured before any change | done | worst case 23.3 ms per update (VS Code browser), 64.5 ms (Firefox) |
| [Part 1: Optimizing contour](render-performance/part-1-optimizing-contour.md) | the contour maths in `contour.js` | done | build time −63–76% in Node, same output; Firefox frame time almost unchanged |
| [Part 2: Clock and rate](render-performance/part-2-clock-and-rate.md) | when and how often `contour_animation.js` updates | next | |

## Where things stand

- Part 1 made the contour maths 2–4 times faster: building the lines for a 1280x720 view went from 6.06 to 1.47 ms (res 8) and from 270.82 to 99.41 ms (res 1).
- In Firefox, one update in the worst case (1280x720, res 5) still takes about 63 ms. Most of it is now the browser painting the SVG (about 39 ms), not the maths.
- So the next parts work on how often updates run (Part 2) and how the lines are drawn (Part 3).
