// Registry-driven channel and master mixer.
function createMixerUI(editorState, actions) {
    const { engine, mixerPanel } = editorState;
    let mixerRows = [];
    let mixerKey = '';

    const FORMATS = {
        percent: (v) => `${Math.round(v * 100)}%`,
        pan: (v) => (Math.abs(v) < 0.005 ? 'C' : `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`),
        hz: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v))),
        db: (v) => `${v.toFixed(1)} dB`,
        seconds: (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`),
        ratio: (v) => `${v.toFixed(1)}:1`,
        beats: (v) => `${Number(v.toFixed(3))} beat`,
        bpm: (v) => `${v.toFixed(1)} BPM`,
        number: (v) => v.toFixed(2)
    };

    // Log params use a 0..1 slider; the rest use their own range.
    function sliderMap(param) {
        return param.log
            ? { min: 0, max: 1, step: 0.001,
                to: (v) => Math.log(v / param.min) / Math.log(param.max / param.min),
                from: (p) => param.min * (param.max / param.min) ** p }
            : { min: param.min, max: param.max, step: param.step, to: (v) => v, from: (p) => p };
    }

    function createMixRow({ id, name }) {
        const row = document.createElement('div');
        row.className = 'mix-row';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', name);
        row.dataset.trackId = id;
        // Opts into the "release focus after pointer use" policy so Space still controls transport.
        row.setAttribute('data-daw-pointer-inputs', '');
        row.addEventListener('change', () => actions.broadcastSync('SETTINGS_SYNC', id));

        const heading = document.createElement('span');
        heading.className = 'mix-title';
        heading.textContent = name;
        const core = document.createElement('div');
        core.className = 'mix-core';
        row.append(heading, core);

        const sliders = [];
        const sections = [];
        let typeSelect = null;

        function addSlider(host, param) {
            const map = sliderMap(param);
            const wrapper = document.createElement('label');
            const text = document.createElement('span');
            text.textContent = param.label;
            const input = document.createElement('input');
            input.type = 'range';
            input.min = String(map.min);
            input.max = String(map.max);
            input.step = String(map.step);
            input.title = 'Double-click to reset';
            const readout = document.createElement('output');
            wrapper.append(text, input, readout);
            host.append(wrapper);
            input.addEventListener('input', () => {
                if (!input.disabled) engine.setChannelParam(id, param.key, map.from(input.valueAsNumber));
                refresh();
            });
            input.addEventListener('dblclick', () => {
                if (!input.disabled && engine.resetChannelParam(id, param.key)) actions.broadcastSync('SETTINGS_SYNC', id);
                refresh();
            });
            sliders.push({ param, input, readout, map });
        }

        for (const group of engine.paramCatalog(id)) {
            let host = core;
            if (group.id !== 'mix' && group.id !== 'filter') {
                const details = document.createElement('details');
                details.className = 'mix-fx';
                const summary = document.createElement('summary');
                summary.textContent = group.label;
                host = document.createElement('div');
                host.className = 'mix-fx-body';
                details.append(summary, host);
                row.append(details);
                sections.push({ group, details });
            }
            if (group.id === 'filter') {
                const wrapper = document.createElement('label');
                const text = document.createElement('span');
                text.textContent = 'Filter';
                typeSelect = document.createElement('select');
                for (const [value, label] of [['lowpass', 'Low-pass'], ['highpass', 'High-pass']]) {
                    typeSelect.append(new Option(label, value));
                }
                wrapper.append(text, typeSelect);
                host.append(wrapper);
                typeSelect.addEventListener('change', () => {
                    if (!typeSelect.disabled) engine.setChannelFilterType(id, typeSelect.value);
                    refresh();
                });
            }
            for (const param of group.params) addSlider(host, param);
        }

        function refresh() {
            const locked = !engine.hasChannel(id) || editorState.databaseProject?.role === 'VIEWER';
            const mix = engine.getChannelMix(id);
            if (typeSelect) {
                typeSelect.disabled = locked;
                if (document.activeElement !== typeSelect) typeSelect.value = mix.filterType;
            }
            for (const { param, input, readout, map } of sliders) {
                input.disabled = locked;
                // Don't fight the user's thumb while they're dragging.
                if (document.activeElement !== input) input.value = String(map.to(mix[param.key]));
                readout.textContent = FORMATS[param.format](mix[param.key]);
            }
            for (const { group, details } of sections) {
                details.classList.toggle('is-active', engine.effectActive(id, group.id));
            }
        }

        return { row, refresh };
    }

    // Rebuilds rows only when channels are added, removed, renamed or reordered.
    function syncMixer() {
        const channels = [{ id: 'master', name: 'Master' },
            ...actions.overviewTracks().map((track) => ({ id: track.id, name: track.name }))];
        const key = JSON.stringify(channels);
        if (key !== mixerKey) {
            mixerKey = key;
            mixerRows = channels.map(createMixRow);
            mixerPanel.replaceChildren(...mixerRows.map((mix) => mix.row));
        }
        mixerRows.forEach((mix) => mix.refresh());
    }
    function formatMixerValue(key, value, channelId) {
        const spec = engine.automationParams(channelId).find((param) => param.key === key);
        return (FORMATS[spec?.format] ?? FORMATS.number)(value);
    }

    return { syncMixer, formatMixerValue };
}
