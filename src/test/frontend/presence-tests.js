const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEditorHarness } = require('./editor-test-support');

test('clock offset uses a bounded round trip and reports rolling percentile statistics', () => {
    const diagnosticsSource = fs.readFileSync(path.join(__dirname, '../../main/resources/static/js/SyncDiagnostics.js'), 'utf8');
    const Diagnostics = vm.runInNewContext(diagnosticsSource + '\nSyncDiagnostics');
    let mono = 10;
    let wall = 10000;
    const diagnostics = new Diagnostics(true, () => mono, () => wall);
    const start = diagnostics.begin();
    mono += 40;
    diagnostics.calibrate(start, 12015, 12025);
    assert.equal(diagnostics.clock.offset, 2000);
    assert.equal(diagnostics.clock.uncertainty, 15);
    wall += 100000; // Wall clock changes do not skew subsequent elapsed measurements.
    mono += 10;
    assert.equal(diagnostics.serverNow(), 12050);
    diagnostics.sinceServer('propagation', 12020);
    assert.equal(diagnostics.summary().propagation.median, 30);
    for (let i = 1; i <= 130; i++) diagnostics.record('rolling', i);
    assert.equal(diagnostics.summary().rolling.count, 120);
    assert.equal(diagnostics.summary().rolling.p95, 124);
    mono += 61000;
    assert.equal(diagnostics.serverNow(), null);
});

test('project presence preserves a group, paints one tag, respects view changes and leaves project writes alone', async () => {
    const sockets = [];
    const StompJs = { Client: class {
        constructor(options) { this.options = options; this.subscriptions = new Map(); this.sent = []; sockets.push(this); }
        activate() {}
        deactivate() {}
        subscribe(destination, listener) { this.subscriptions.set(destination, listener); }
        publish(packet) { this.sent.push({ destination: packet.destination, body: JSON.parse(packet.body) }); }
    } };
    const projectId = '11111111-1111-1111-1111-111111111111';
    const snapshot = {
        name: 'Song', ppq: 480, stepCount: 16,
        tracks: [{ id: 'piano', name: 'Piano', channel: 0, program: 0 },
            { id: 'other', name: 'Other', channel: 1, program: 0 }],
        notes: ['early', 'late'].map((id, i) => ({ id, trackId: 'piano', ticks: 240 + i * 120, durationTicks: 120, midi: 60 + i })),
        tempos: [{ ticks: 0, bpm: 120 }], timeSignatures: [{ ticks: 0, timeSignature: [4, 4] }],
        loopStart: 0, loopEnd: 16
    };
    const h = createEditorHarness(1, { StompJs, queueAnimationFrames: true, pathname: `/project/${projectId}`,
        fetch: async () => ({ ok: true, json: async () => ({
            id: projectId, role: 'VIEWER', name: 'Song', version: 1, projectData: snapshot
        }) })
    });
    await h.ready;
    const socket = sockets[0];
    socket.options.onConnect();
    const endpoint = `/app/projects/${projectId}/presence`;
    const join = socket.sent.find((item) => item.destination === endpoint).body;
    assert.equal(join.type, 'JOIN');
    const receive = (state) => socket.subscriptions.get(`/topic/projects/${projectId}/presence`)({ body: JSON.stringify(state) });
    const peer = { session: 'peer', user: 8, username: 'Peer', color: '#ff6d89', workspace: 'piano',
        track: 'piano', notes: ['late', 'early'], clips: [], lane: null, pointer: { tick: 300, pitch: 60 }, sequence: 1 };
    receive({ type: 'ROSTER', session: 'local', nonce: join.nonce, roster: [peer,
        { ...peer, session: 'local', user: 10, username: 'Viewer', color: '#57f4cc' }] });
    h.canvasCalls.length = 0;
    h.animate(10);
    assert.equal(h.elements.presenceAvatars.children.length, 2);
    assert.equal(h.canvasCalls.filter((item) => item.method === 'strokeRect' && item.strokeStyle === peer.color).length, 2);
    assert.equal(h.canvasCalls.filter((item) => item.method === 'fillText' && item.args[0] === 'Peer').length, 1);

    // The same peer tick must be reprojected using this browser's zoom and scroll.
    h.elements.zoom.value = '150';
    h.elements.zoom.oninput();
    h.animate(11);
    h.elements.pianoViewport.scrollLeft = 32;
    h.elements.pianoViewport.listeners.scroll();
    h.animate(12);
    h.animate(12.5);
    h.canvasCalls.length = 0;
    receive({ type: 'POINTER', session: 'peer', participant: { session: 'peer', pointer: peer.pointer, sequence: 2 } });
    h.animate(13);
    const view = h.view();
    const expectedX = h.PianoRollEditor.geometry.keyboardWidth +
        h.engine.sequence.tickToStep(peer.pointer.tick) * h.PianoRollEditor.geometry.stepWidth - view.scrollLeft;
    assert.ok(h.canvasCalls.some(({ method, args }) => method === 'moveTo' && args[0] === expectedX));
    assert.equal(h.canvasCalls.some(({ method, args }) => method === 'fillRect' &&
        args[0] === 0 && args[1] === 0 && args[2] === view.width && args[3] === view.height), false);

    const canvas = h.elements.pianoCanvas;
    await h.engine.play(0);
    const anchor = h.engine.playbackAnchorTime;
    for (let i = 0; i < 100; i++) canvas.listeners.pointermove(h.pointer(180 + i, 300));
    await new Promise((resolve) => setTimeout(resolve, 75));
    const pointers = socket.sent.filter((item) => item.body.type === 'POINTER');
    assert.equal(pointers.length, 1);
    assert.equal(pointers[0].body.notes, undefined);
    assert.ok(pointers[0].body.pointer.tick > 0);
    assert.equal(h.engine.playbackAnchorTime, anchor);
    const editor = h.readyEvents[0].detail.editor;
    editor.setWorkspace('piano', 'other');
    h.canvasCalls.length = 0;
    h.animate(20);
    assert.equal(h.canvasCalls.filter((item) => item.method === 'strokeRect' && item.strokeStyle === peer.color).length, 0);
    assert.equal(h.elements.presenceAvatars.children.length, 2);
    const audio = h.engine.arrangement.addTrack('Audio');
    const assetId = 'a'.repeat(64);
    h.engine.arrangement.assets.set(assetId, { id: assetId, name: 'Tone', duration: 0.2 });
    const clips = [480, 240].map((tick) => h.engine.arrangement.createClip(assetId, audio.id, tick).id);
    editor.setWorkspace('tracks', null);
    receive({ type: 'STATE', session: 'peer', participant: { ...peer, workspace: 'tracks',
        notes: [], clips, lane: null, track: null, pointer: { tick: 480, lane: audio.id, fraction: 0.5 }, sequence: 3 } });
    h.canvasCalls.length = 0;
    h.animate(30);
    assert.equal(h.canvasCalls.filter((item) => item.method === 'strokeRect' && item.strokeStyle === peer.color).length, 2);
    assert.equal(h.canvasCalls.filter((item) => item.method === 'fillText' && item.args[0] === 'Peer').length, 1);
    receive({ type: 'STATE', session: 'peer', participant: { ...peer, workspace: 'tracks', clips: [], notes: [],
        lane: 'piano', pointer: null, sequence: 4 } });
    h.canvasCalls.length = 0;
    h.animate(40);
    assert.equal(h.canvasCalls.filter((item) => item.method === 'strokeRect' && item.strokeStyle === peer.color).length, 1);
    receive({ type: 'LEFT', session: 'peer' });
    assert.equal(h.elements.presenceAvatars.children.length, 1);
    socket.options.onWebSocketClose();
    assert.equal(h.elements.presenceAvatars.children.length, 0);
    assert.equal(h.engine.isPlaying, true);
    h.engine.stop();
    assert.equal(socket.sent.filter((item) => item.destination.endsWith('/sync')).length, 1);
    assert.equal(socket.sent.filter((item) => item.body.snapshot != null).length, 0);
});
