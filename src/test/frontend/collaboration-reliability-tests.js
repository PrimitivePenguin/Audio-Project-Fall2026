const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createEditorHarness } = require('./editor-test-support');

const source = fs.readFileSync(require('node:path').join(__dirname,
    '../../main/resources/static/js/ProjectCollabClient.js'), 'utf8');
const projectId = '11111111-1111-1111-1111-111111111111';
function storage() {
    const data = new Map();
    return { getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
}

function transport() {
    const sockets = [];
    class Client {
        constructor(options) {
            this.options = options;
            this.sent = [];
            this.subscriptions = new Map();
            sockets.push(this);
        }
        activate() {}
        deactivate() {}
        subscribe(topic, fn) { this.subscriptions.set(topic, fn); }
        publish(message) { this.sent.push(JSON.parse(message.body)); }
        event(event, privateReply = false) {
            const topic = privateReply ? '/user/queue/sync' : `/topic/projects/${projectId}`;
            this.subscriptions.get(topic)({ body: JSON.stringify({ projectId, ...event }) });
        }
    }
    return { Client, sockets };
}

test('reconnect reconciles an accepted in-flight snapshot and preserves a newer local draft on conflict', () => {
    const StompJs = transport();
    const localStorage = storage();
    const sessionStorage = storage();
    const scope = vm.createContext({ crypto, localStorage, sessionStorage, setTimeout, clearTimeout, console,
        window: { StompJs, location: { protocol: 'https:', host: 'jukebox.test' } } });
    const Collab = vm.runInContext(source + '\nProjectCollabClient', scope);
    const project = { id: projectId, version: 1, role: 'EDITOR' };
    let snapshot = { notes: ['one'] };
    const applied = [];
    const conflicts = [];
    const presence = [];
    const presenceConnections = [];
    const presenceTopic = `/topic/projects/${projectId}/presence`;
    const options = { getProject: () => project, getSnapshot: () => snapshot,
        onRemoteEvent: (event) => applied.push(event), onConflict: (message) => conflicts.push(message),
        onPresence: (frame) => presence.push(frame.type),
        onPresenceConnection: (publish) => {
            presenceConnections.push(publish);
            publish?.('{"type":"JOIN"}');
        } };
    const client = new Collab(options);
    client.connect(projectId);
    const ws = StompJs.sockets.at(-1);
    ws.options.onConnect();
    assert.deepEqual([...ws.subscriptions.keys()], ['/user/queue/sync', `/topic/projects/${projectId}`, presenceTopic]);
    const oldPresence = ws.subscriptions.get(presenceTopic);
    oldPresence({ body: '{"type":"ROSTER"}' });
    assert.deepEqual(presence, ['ROSTER']);
    ws.event({ type: 'STATE_SNAPSHOT', clientId: client.clientId, revision: 1 }, true);
    client.publish('NOTES_SYNC');
    const first = ws.sent.at(-1);
    assert.equal(first.baseRevision, 1);
    ws.options.onWebSocketClose();
    assert.equal(presenceConnections.at(-1), null);
    snapshot = { notes: ['one', 'offline'] };
    client.publish('NOTES_SYNC');
    ws.options.onConnect();
    assert.equal(ws.sent.at(-1).type, 'REQUEST_STATE');
    assert.equal(ws.sent.at(-2).type, 'JOIN');
    assert.deepEqual([...ws.subscriptions.keys()], ['/user/queue/sync', `/topic/projects/${projectId}`, presenceTopic]);
    oldPresence({ body: '{"type":"LEFT"}' });
    ws.subscriptions.get(presenceTopic)({ body: '{"type":"ROSTER"}' });
    assert.deepEqual(presence, ['ROSTER', 'ROSTER']);
    ws.event({ type: 'STATE_SNAPSHOT', clientId: client.clientId, revision: 2, snapshot: first.snapshot }, true);
    const next = ws.sent.at(-1);
    assert.equal(next.baseRevision, 2);
    assert.match(next.snapshot, /offline/);
    ws.event({ type: 'CONFLICT', clientId: 'other-tab', revision: 3 }, true);
    assert.equal(client.blocked, false);
    ws.event({ type: 'CONFLICT', clientId: client.clientId, revision: 3, snapshot: '{"notes":[]}' }, true);
    assert.equal(client.blocked, true);
    assert.equal(applied.length, 0);
    assert.match(client.readDraft().snapshot, /offline/);
    client.disconnect();
    const reopened = new Collab(options);
    reopened.connect(projectId);
    assert.equal(reopened.blocked, true);
    assert.match(reopened.draft.snapshot, /offline/);
    assert.equal(conflicts.length, 2);
});

test('remote snapshots validate first and restore mute, instruments, master mix and tempo', async () => {
    const StompJs = transport();
    const snapshot = {
        name: 'Original', ppq: 480, stepCount: 16, tracks: [{ id: 'piano', name: 'Piano', channel: 0, program: 0 }],
        notes: [], tempos: [{ ticks: 0, bpm: 120 }], timeSignatures: [{ ticks: 0, timeSignature: [4, 4] }],
        loopStart: 0, loopEnd: 16
    };
    const h = createEditorHarness(1, {
        StompJs, scripts: ['instruments/DrumMachine.js'], pathname: `/project/${projectId}`,
        fetch: async () => ({ ok: true, json: async () => ({
            id: projectId, name: snapshot.name, role: 'EDITOR', version: 1, projectData: snapshot
        }) })
    });
    await h.ready;
    const ws = StompJs.sockets[0];
    ws.options.onConnect();
    const invalid = { ...snapshot, notes: [{ id: 'invalid', midi: 200, ticks: 0, durationTicks: 120 }] };
    ws.event({ type: 'NOTES_SYNC', revision: 2, name: 'Invalid', snapshot: JSON.stringify(invalid) });
    assert.equal(h.engine.sequence.name, 'Original');
    assert.equal(h.engine.sequence.notes.length, 0);
    const output = h.engine.laneOutput('piano');
    const valid = { ...snapshot, stepCount: 24, loopEnd: 24, mutedLanes: ['piano'],
        tempos: [{ ticks: 0, bpm: 90 }],
        instruments: { version: 1,
            drums: { tracks: [{ id: 'drum-kick', volume: 0.4, pan: -0.5, steps: [true] }] },
            mixer: { master: { volume: 0.45, pan: -0.25, limThreshold: -6 }, tracks: [{ trackId: 'piano', delaySend: 0.3, distMix: 0.5 }] },
            automation: { version: 1, baseBpm: 120, lanes: [
                { channelId: 'master', key: 'tempo', points: [{ tick: 0, value: 90 }] },
                { channelId: 'master', key: 'pan', points: [{ tick: 0, value: 0.5 }] }
            ] }
        },
        notes: [{ id: 'note', midi: 60, ticks: 0, durationTicks: 120, noteOffVelocity: 77 }] };
    ws.event({ type: 'REST_SYNC', revision: 3, name: 'Changed', snapshot: JSON.stringify(valid) });
    assert.equal(h.engine.sequence.name, 'Changed');
    assert.equal(h.engine.totalSteps, 24);
    assert.equal(h.engine.sequence.notes[0].noteOffVelocity, 77);
    assert.equal(h.scope.window.jukeboxDrums.getVolume('drum-kick'), 0.4);
    assert.equal(h.scope.window.jukeboxDrums.getPan('drum-kick'), -0.5);
    assert.equal(h.engine.laneGains.get('piano').gain.value, 0);
    assert.equal(h.engine.masterGain.gain.value, 0.45);
    assert.equal(h.engine.getChannelMix('piano').delaySend, 0.3);
    assert.equal(h.engine.getChannelMix('piano').distMix, 0.5);
    assert.equal(h.engine.getChannelMix('master').limThreshold, -6);
    assert.equal(h.engine.automationValueAt('master', 'pan', 0), 0.5);
    assert.equal(h.engine.bpm, 90);
    assert.equal(h.elements.bpm.disabled, true);
    assert.ok(output);
    ws.event({ type: 'REST_SYNC', revision: 2, name: 'Stale', snapshot: JSON.stringify(snapshot) });
    assert.equal(h.engine.sequence.name, 'Changed');
    ws.event({ type: 'REST_SYNC', revision: 4, name: 'Legacy mix', snapshot: JSON.stringify(snapshot) });
    assert.equal(h.engine.getChannelMix('master').limThreshold, 0);
    assert.equal(h.engine.getChannelMix('piano').distMix, 0);
    assert.equal(h.engine.effectActive('master', 'limiter'), false);
    assert.equal(h.engine.effectActive('piano', 'distortion'), false);
});

test('a conflicting REST save keeps a reviewable draft and requires confirmation to submit it', async () => {
    const attempts = [];
    let stale = true;
    const h = createEditorHarness(1, {
        pathname: `/project/${projectId}`,
        fetch: async (_url, options = {}) => {
            if (options.method === 'PUT') {
                attempts.push(JSON.parse(options.body));
                return stale
                    ? { ok: false, status: 409, json: async () => ({ error: 'Stale project revision' }) }
                    : { ok: true, status: 200, json: async () => ({ version: 2 }) };
            }
            return { ok: true, json: async () => ({ id: projectId, role: 'EDITOR', version: 1,
                projectData: { stepCount: 16 } }) };
        }
    });
    await h.ready;
    h.engine.sequence.addNote({ midi: 61, ticks: 10, durationTicks: 120, noteOffVelocity: 34 });
    await h.elements.saveProject.onclick();
    assert.equal(h.elements.reviewCollabDraft.hidden, false);
    assert.match(h.elements.status.textContent, /Stale project revision/);
    await h.elements.saveProject.onclick();
    assert.equal(attempts.length, 1);

    h.elements.reviewCollabDraft.onclick();
    assert.equal(h.engine.sequence.notes[0].noteOffVelocity, 34);
    stale = false;
    h.setConfirmation(false);
    await h.elements.saveProject.onclick();
    assert.equal(attempts.length, 1);
    h.setConfirmation(true);
    await h.elements.saveProject.onclick();
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1].version, 1);
    assert.deepEqual(JSON.parse(attempts[1].projectData).notes, JSON.parse(attempts[0].projectData).notes);
    assert.equal(h.elements.reviewCollabDraft.hidden, true);
    assert.match(h.elements.status.textContent, /Saved/);
});

test('three clients recover a missed reply and missed revision, ignoring stale and duplicate broadcasts', () => {
    const StompJs = transport();
    const sessions = Array.from({ length: 3 }, () => {
        const timers = new Map();
        let ticket = 0;
        const project = { id: projectId, version: 1, role: 'EDITOR' };
        const applied = [];
        const scope = vm.createContext({ crypto, localStorage: storage(), sessionStorage: storage(),
            console: { warn() {} },
            setTimeout(fn, delay) { timers.set(++ticket, { fn, delay }); return ticket; },
            clearTimeout(id) { timers.delete(id); },
            window: { StompJs, location: { protocol: 'https:', host: 'jukebox.test' } } });
        const Collab = vm.runInContext(source + '\nProjectCollabClient', scope);
        const client = new Collab({ getProject: () => project, getSnapshot: () => ({ name: 'Editing' }),
            onRemoteEvent(event) { applied.push(event.revision); return true; },
            onConflict() { assert.fail('Unexpected conflict'); } });
        client.connect(project.id);
        const ws = StompJs.sockets.at(-1);
        ws.options.onConnect();
        return { ws, project, client, applied, timers };
    });
    const [a, b, c] = sessions;
    const state = (session, revision, snapshot = null) => session.ws.event({
        type: 'STATE_SNAPSHOT', clientId: session.client.clientId,
        targetId: session.ws.sent.at(-1).targetId, revision, snapshot
    }, true);
    state(a, 1);
    state(b, 1);
    const oldRequest = c.ws.sent.at(-1);
    [...c.timers.values()].find(({ delay }) => delay === 5000).fn();
    assert.notEqual(c.ws.sent.at(-1).targetId, oldRequest.targetId);
    c.ws.event({ ...oldRequest, type: 'STATE_SNAPSHOT', revision: 1 }, true);
    assert.equal(c.client.awaitingState, true);
    state(c, 1);
    a.client.publish('TRACKS_SYNC', 'new');
    const update = a.ws.sent.at(-1);
    for (const session of [a, b]) session.ws.event({ ...update, revision: 2 });
    assert.equal(a.project.version, 2);
    assert.deepEqual(b.applied, [2]);
    [...c.timers.values()].find(({ delay }) => delay === 45000).fn();
    state(c, 2, update.snapshot);
    assert.deepEqual(c.applied, [2]);
    b.client.publish('AUDIO_SYNC', 'clip');
    const second = b.ws.sent.at(-1);
    for (const session of sessions) session.ws.event({ ...second, revision: 3 });
    c.ws.event({ ...update, revision: 2 });
    c.ws.event({ ...second, revision: 3 });
    assert.deepEqual(c.applied, [2, 3]);
    assert.equal(a.project.version, 3);
    assert.equal(b.project.version, 3);
});

test('a remote clip move replaces only its source and retains the running transport', async () => {
    const StompJs = transport();
    const assetId = 'a'.repeat(64);
    const clip = { id: 'clip', assetId, trackId: 'audio-one', startTick: 0, sourceOffsetSeconds: 0, playDurationSeconds: 0.5 };
    const snapshot = {
        name: 'Song', ppq: 480, stepCount: 16, tracks: [{ id: 'piano', name: 'Piano', channel: 0, program: 0 }],
        notes: [], tempos: [{ ticks: 0, bpm: 120 }], timeSignatures: [{ ticks: 0, timeSignature: [4, 4] }],
        loopStart: 0, loopEnd: 16,
        arrangement: { version: 1, laneOrder: ['piano', 'audio-one', 'audio-two'],
            tracks: [{ id: 'audio-one', name: 'One' }, { id: 'audio-two', name: 'Two' }],
            assets: [{ id: assetId, name: 'Sound', duration: 1 }], clips: [clip] }
    };
    const h = createEditorHarness(1, { StompJs, pathname: `/project/${projectId}`,
        fetch: async () => ({ ok: true, json: async () => ({
            id: projectId, name: snapshot.name, role: 'EDITOR', version: 1, projectData: snapshot
        }) })
    });
    await h.ready;
    const ws = StompJs.sockets[0];
    ws.options.onConnect();
    const engine = h.engine;
    engine.initContext();
    engine.arrangement.assets.get(assetId).buffer = engine.audioContext.createBuffer(1, 48000, 48000);
    await engine.play(0);
    const anchor = engine.playbackAnchorTime;
    const run = engine.runId;
    engine.audioContext.currentTime = anchor + 0.03;
    const original = engine.audioContext.sources.at(-1);
    const update = { ...snapshot, arrangement: { ...snapshot.arrangement, clips: [{ ...clip, trackId: 'audio-two' }] } };
    ws.event({ type: 'AUDIO_SYNC', revision: 2, snapshot: JSON.stringify(update) });
    const replacement = engine.audioContext.sources.at(-1);
    assert.equal(engine.isPlaying, true);
    assert.equal(engine.runId, run);
    assert.equal(engine.playbackAnchorTime, anchor);
    assert.ok(original.stopTime > engine.audioContext.currentTime);
    assert.notEqual(replacement, original);
    assert.equal(replacement.destination.destination, engine.laneOutput('audio-two'));
    assert.ok(Math.abs(replacement.offset - 0.03) < 1e-8);
    const copyId = 'copy-clip';
    const duplicateSnapshot = { ...update, arrangement: { ...update.arrangement,
        tracks: [...update.arrangement.tracks, { id: 'audio-copy', name: 'Two Copy' }],
        laneOrder: [...update.arrangement.laneOrder, 'audio-copy'],
        clips: [...update.arrangement.clips, { ...clip, id: copyId, trackId: 'audio-copy' }]
    } };
    ws.event({ type: 'FULL_SYNC', revision: 3, snapshot: JSON.stringify(duplicateSnapshot) });
    assert.equal(engine.arrangement.clips.get(copyId).trackId, 'audio-copy');
    assert.equal(engine.arrangement.assets.size, 1);
    assert.equal(engine.runId, run);
    engine.stop();
});

test('an active gesture defers remote state and committing it preserves a conflict draft', () => {
    const StompJs = transport();
    const project = { id: projectId, version: 1, role: 'EDITOR' };
    const timers = new Map();
    let key = 0;
    let busy = true;
    let draft;
    const scope = vm.createContext({ crypto, localStorage: storage(), sessionStorage: storage(), console,
        setTimeout(fn, delay) { timers.set(++key, { fn, delay }); return key; },
        clearTimeout(id) { timers.delete(id); },
        window: { StompJs, location: { protocol: 'https:', host: 'jukebox.test' } } });
    const Collab = vm.runInContext(source + '\nProjectCollabClient', scope);
    const client = new Collab({ getProject: () => project, getSnapshot: () => ({ name: 'Local edit' }),
        onRemoteEvent() { return busy ? 'deferred' : true; },
        onConflict(_message, saved) { draft = saved; } });
    client.connect(project.id);
    const ws = StompJs.sockets.at(-1);
    ws.options.onConnect();
    ws.event({ type: 'STATE_SNAPSHOT', clientId: client.clientId, revision: 1 }, true);
    ws.event({ type: 'AUDIO_SYNC', revision: 2, snapshot: '{}' });
    assert.equal(client.blocked, false);
    assert.equal(project.version, 1);
    busy = false;
    [...timers.values()].find(({ delay }) => delay === 250).fn();
    assert.equal(project.version, 2);
    busy = true;
    ws.event({ type: 'AUDIO_SYNC', revision: 3, snapshot: '{}' });
    client.publish('AUDIO_SYNC', 'local-clip');
    assert.equal(client.blocked, true);
    assert.equal(project.version, 2);
    assert.equal(draft.snapshot, '{"name":"Local edit"}');
    assert.equal(ws.sent.length, 1);
});

test('a conflicted editor can resume from authoritative state and retain the local draft', () => {
    const StompJs = transport();
    const localStorage = storage();
    const project = { id: projectId, version: 1, role: 'EDITOR' };
    let snapshot = { notes: ['editor'] };
    const scope = vm.createContext({ crypto, localStorage, sessionStorage: storage(), setTimeout, clearTimeout,
        console, window: { StompJs, location: { protocol: 'https:', host: 'jukebox.test' } } });
    const Collab = vm.runInContext(source + '\nProjectCollabClient', scope);
    const client = new Collab({ getProject: () => project, getSnapshot: () => snapshot,
        onRemoteEvent(event) { snapshot = JSON.parse(event.snapshot); return true; }, onConflict() {} });
    client.connect(project.id);
    const ws = StompJs.sockets[0];
    ws.options.onConnect();
    const state = (revision, notes) => ws.event({ type: 'STATE_SNAPSHOT', clientId: client.clientId,
        targetId: ws.sent.at(-1).targetId, revision, snapshot: JSON.stringify({ notes }) }, true);
    state(1, []);
    client.publish('NOTES_SYNC', 'editor');
    ws.event({ type: 'CONFLICT', clientId: client.clientId, revision: 2,
        snapshot: '{"notes":["owner"]}' }, true);
    client.requestState();
    assert.equal(ws.sent.at(-1).type, 'REQUEST_STATE');
    state(3, ['owner', 'later']);
    client.resumeFromServer();
    state(3, ['owner', 'later']);
    assert.equal(client.blocked, false);
    assert.equal(project.version, 3);
    assert.deepEqual(snapshot.notes, ['owner', 'later']);
    assert.equal(client.readArchivedDrafts()[0].snapshot, '{"notes":["editor"]}');
    snapshot.notes.push(...JSON.parse(client.readArchivedDrafts()[0].snapshot).notes);
    client.publish('NOTES_SYNC', 'new');
    assert.equal(ws.sent.at(-1).baseRevision, 3);
    assert.deepEqual(JSON.parse(ws.sent.at(-1).snapshot).notes, ['owner', 'later', 'editor']);
    client.disconnect();
});

test('a correlated acknowledgement settles an edit even when a newer peer broadcast arrives first', () => {
    const StompJs = transport();
    const project = { id: projectId, version: 1, role: 'EDITOR' };
    const applied = [];
    const scope = vm.createContext({ crypto, localStorage: storage(), sessionStorage: storage(),
        setTimeout, clearTimeout, console, window: { StompJs, location: { protocol: 'https:', host: 'jukebox.test' } } });
    const Collab = vm.runInContext(source + '\nProjectCollabClient', scope);
    const client = new Collab({ getProject: () => project, getSnapshot: () => ({ notes: ['editor'] }),
        onRemoteEvent(event) { applied.push(event.revision); return true; },
        onConflict() { assert.fail('An acknowledged edit does not require conflict recovery'); } });
    client.connect(project.id);
    const ws = StompJs.sockets[0];
    ws.options.onConnect();
    const deliverState = (revision, snapshot) => ws.event({ type: 'STATE_SNAPSHOT', revision, snapshot,
        clientId: client.clientId, targetId: ws.sent.at(-1).targetId }, true);
    deliverState(1);
    client.publish('NOTES_SYNC', 'editor');
    const request = ws.sent.at(-1);
    ws.event({ type: 'NOTES_SYNC', revision: 3, snapshot: '{"notes":["editor","owner"]}' });
    assert.equal(ws.sent.at(-1).type, 'REQUEST_STATE');
    ws.event({ type: 'ACK', clientId: client.clientId, revision: 2, timing: { id: 'different' } }, true);
    assert.equal(client.inFlight.snapshot, request.snapshot);
    ws.event({ type: 'ACK', clientId: client.clientId, revision: 2, timing: { id: request.trace.id } }, true);
    assert.equal(client.inFlight, null);
    assert.equal(client.readDraft(), null);
    assert.deepEqual(applied, [3]);
    deliverState(2, request.snapshot);
    assert.equal(project.version, 3);
    assert.deepEqual(applied, [3]);
    client.disconnect();
});

test('editor downgrade preserves local work and resumes read-only from the saved revision', () => {
    const StompJs = transport();
    const project = { id: projectId, version: 1, role: 'EDITOR' };
    const status = [];
    const scope = vm.createContext({ crypto, localStorage: storage(), sessionStorage: storage(),
        setTimeout, clearTimeout, console, window: { StompJs, location: { protocol: 'https:', host: 'jukebox.test' } } });
    const Collab = vm.runInContext(source + '\nProjectCollabClient', scope);
    const client = new Collab({ getProject: () => project, getSnapshot: () => ({ notes: ['local'] }),
        onConnection: (message) => status.push(message), onRemoteEvent: () => true, onConflict() {} });
    client.connect(project.id);
    const ws = StompJs.sockets[0];
    ws.options.onConnect();
    const state = (payload, revision) => ws.event({ type: 'STATE_SNAPSHOT', clientId: client.clientId,
        targetId: ws.sent.at(-1).targetId, revision, payload, snapshot: '{"notes":["owner"]}' }, true);
    state('EDITOR', 1);
    client.publish('NOTES_SYNC', 'local');
    client.requestState();
    state('VIEWER', 2);
    assert.equal(project.role, 'VIEWER');
    assert.equal(client.blocked, true);
    client.resumeFromServer();
    state('VIEWER', 2);
    assert.equal(client.blocked, false);
    assert.equal(project.version, 2);
    assert.match(status.at(-1), /Read-only/);
    const sends = ws.sent.length;
    client.publish('NOTES_SYNC', 'blocked');
    assert.equal(ws.sent.length, sends);
    assert.equal(client.readArchivedDrafts()[0].snapshot, '{"notes":["local"]}');
    client.disconnect();
});
