// A fast, hard-ratio compressor for lanes and Master. The ceiling control sets its threshold.
window.JukeBoxEffects.register({
    id: 'limiter',
    label: 'Limiter',
    kind: 'insert',
    order: 100, // last insert, before pan and send taps
    scopes: ['channel', 'master'],
    params: {
        limThreshold: { label: 'Ceiling', min: -24, max: 0, def: 0, step: 0.1, format: 'db', automatable: true }, // 0 = off
        limRelease: { label: 'Release', min: 0.01, max: 1, def: 0.1, format: 'seconds', log: true }
    },
    isActive: (mix) => mix.limThreshold < 0,
    tailSeconds: (mix, _peak, _bpm, automated) => mix.limThreshold < 0 || automated ? 0.02 : 0,
    create({ context }) {
        const limiter = context.createDynamicsCompressor();
        const output = context.createGain();
        const ratio = 20;
        limiter.ratio.value = ratio;
        limiter.knee.value = 0;
        limiter.attack.value = 0.001;
        limiter.connect(output);
        // Invert the Web Audio makeup gain for a hard knee at 0 dBFS input.
        // Map the same automated threshold to both params so quiet signals are not boosted.
        const makeupCompensation = (db) => 10 ** (0.6 * db * (1 - 1 / ratio) / 20);
        return {
            input: limiter, output, nodes: [limiter, output],
            targets(key) {
                switch (key) {
                    case 'limThreshold': return [{ param: limiter.threshold }, { param: output.gain, map: makeupCompensation, exponential: true }];
                    case 'limRelease': return [{ param: limiter.release }];
                    default: return [];
                }
            }
        };
    }
});
