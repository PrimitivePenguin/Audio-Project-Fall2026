# Mixer effects

The lane mixer has volume, pan and a resonant low-pass or high-pass filter on
every MIDI and audio lane. Delay and Reverb open separately under each lane.
The Master row has its own volume, pan and filter. It controls the combined
output, including the wet returns and drum audition. Master volume defaults to
70% for headroom. Distortion, Compressor and Limiter are available per lane
and on Master. Delay and Reverb are channel effects.

| Control | Behavior |
| --- | --- |
| Volume | 0 to 150%, with unity gain for arrangement lanes |
| Pan | Left to right, with a center mark |
| Filter cutoff and resonance | 20 Hz to 20 kHz and 0 to 15 dB |
| Distortion | Drive feeds a soft clipper, Tone filters the wet signal, and Mix blends wet and dry. Zero Mix bypasses the insert. |
| Compressor | Threshold and Ratio control gain reduction. Attack and Release control response time. Makeup adjusts output gain in addition to the native compressor’s automatic makeup. Ratio 1 bypasses the insert. |
| Limiter | Ceiling sets the threshold of a fast, hard-knee 20:1 compressor. Release controls recovery. A 0 dB setting bypasses the insert. Output compensation offsets the native automatic makeup. The threshold is approximate and does not guarantee a true-peak ceiling. |
| Delay Send | 0 to 100% of the post-pan signal feeds the delay |
| Delay Time | 1/8 to 2 beats, capped at four seconds |
| Delay Feedback | 0 to 90%, with a low-pass filter in the feedback path |
| Reverb Send | 0 to 100% into a deterministic, two-second stereo impulse |

Double-click a slider to reset it. The mixer is read-only for project viewers.
[Automation](automation.md) covers the parameters that can follow a curve.

## Registry and routing

The classic scripts in `index.html` load `EffectRegistry.js` and all five effect modules before creating the engine. Register modules with
`window.JukeBoxEffects.register({ id, label, kind, order, scopes, params,
isActive, create })`. The registry rejects duplicate IDs and parameter keys,
reserved core keys, invalid ranges and unsupported scopes or formats.

`SequencerEngine.buildStrip()` builds the same graph inside the live or offline
context. The dry path is gain → filter → Distortion → Compressor → Limiter → pan → output. Only active or automated inserts enter the chain. Send
effects tap the panner and return to the strip output in parallel. For a live
arrangement lane, the output is its mute gain, which silences both dry and wet
paths before they enter Master. Offline rendering omits muted lanes. The Master
strip feeds the destination. Disconnected strips release their effects and
routing without disconnecting the shared destination.

An effect creates its nodes in `env.context`. Use `env.shared` only for
context-local resources. Return `{ input, output, nodes, targets }`, where
`targets(key)` supplies AudioParams and optional value mappings. A target can
request an exponential ramp when a linear control maps to exponential gain. Optional
`dispose()` releases other resources. The default `apply` initializes every
target and changes only the requested parameter on mixer edits. An optional
`scheduleTempo(mix, fromTick, toTick, timeMap, offset)` schedules tempo-dependent
changes in both render paths. Export uses an optional module
`tailSeconds(mix, peak, slowestBpm)` to reserve decay time. Delay caps that
estimate at 20 seconds and reverb reserves two seconds when used. Export
adds a short allowance for each active dynamics insert’s processing latency.

Effects are created on demand when used by a mix or an automation curve.
Inactive inserts bypass the signal unless they have automation. A send at zero
stops feeding the effect, allowing existing tails to drain naturally.

## Save, collaboration and export

The instrument snapshot stores `mixer: { master, tracks }`. Older snapshots
without Master or newer fields use defaults. REST save and collaboration use
the same snapshot. Master and lane automation use the existing automation
envelope. WAV and MP3 share one offline stereo PCM render, including fades,
effects and tails. Export runs the whole arrangement from tick zero at the
stored tempo map. The live loop and cursor do not set export boundaries.
