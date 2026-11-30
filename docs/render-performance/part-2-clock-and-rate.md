# Part 2: Clock and rate

[Back to the summary](../render-performance.md)

Planned. File: `contour_animation.js`.

Goal: control when the animation updates and how much work each update does, so a slow update can't make the page stutter.

Before:
- Today a `requestAnimationFrame` loop checks the time on every frame and runs a full update once per interval (`targetFPS`). Each update recomputes the whole field and redraws every line, however slow that is.

After:

- Ideas to measure, one at a time:
  - drive the animation from a clock (real elapsed time) instead of a fixed `t` step per update, so slow updates don't slow down the motion itself
  - pick the update rate from the measured update cost, so a slow laptop updates less often instead of stuttering
  - skip updates when nothing is visible (contour off-screen or hidden behind other panels)
  - stop work that has already been replaced before it is drawn
- Measure: frame benchmark (`totalMs`, `totalP95Ms`) and, new for this part, how long the page is blocked per second.

