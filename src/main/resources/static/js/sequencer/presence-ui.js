// Transient collaborator state, in musical coordinates, rendered on its own surface.
function createPresenceUI(editorState, actions) {
    const { engine, getElement, pianoCanvas, KEYBOARD_WIDTH, RULER_HEIGHT, selectedIds } = editorState;
    const overlay = getElement('presenceOverlay');
    const ctx = overlay.getContext('2d');
    const avatars = getElement('presenceAvatars');
    const participants = new Map();
    const departed = new Set();
    const clock = new SyncDiagnostics(window.location?.search?.includes('syncDiagnostics=1'));
    if (clock.enabled) window.jukeboxSyncDiagnostics = () => {
        console.table(clock.summary());
        console.table(clock.mutations);
    };
    let sender;
    let self;
    let currentUsername = window.jukeboxUsername;
    let pointer = null;
    let pointerTimer;
    let heartbeat;
    let framePending = false;
    let stateKey = '';
    let avatarKey = '';
    let viewCache;
    let pendingPresence;
    const nonces = new Map();
    const colorPattern = /^#[a-f0-9]{6}$/i;
    const isDiagnostic = () => clock.enabled;

    function state() {
        const workspace = editorState.workspaceMode;
        const track = editorState.activeTrackId;
        const clips = workspace === 'tracks' ? bounded(editorState.arrangement.selected) : [];
        return {
            workspace, track,
            notes: workspace === 'piano' ? bounded(selectedIds) : [],
            clips,
            lane: workspace === 'tracks' && !clips.length ? track ?? editorState.arrangement.trackId : null
        };
    }

    function bounded(ids) {
        const result = [];
        for (const id of ids) {
            if (typeof id === 'string' && id.length <= 96) result.push(id);
            if (result.length === 96) break;
        }
        return result;
    }

    function send(type, data = {}) {
        if (!sender) return;
        const probe = clock.begin();
        const nonce = type === 'JOIN' || (probe && type === 'STATE') ? crypto.randomUUID() : undefined;
        if (nonce) {
            nonces.set(nonce, probe);
            if (nonces.size > 8) nonces.delete(nonces.keys().next().value);
        }
        const packet = JSON.stringify({ type, nonce, pointer, ...data,
            estimatedServerStart: clock.serverNow() ?? undefined });
        if (isDiagnostic()) clock.record('presence send bytes', new TextEncoder().encode(packet).length);
        try { sender(packet); } catch { /* The STOMP connection lifecycle owns retry. */ }
    }

    function publishState() {
        if (!sender) return;
        const next = state();
        const key = JSON.stringify(next);
        if (key === stateKey) return;
        stateKey = key;
        clearTimeout(pointerTimer);
        pointerTimer = null;
        // A pointer from another workspace must not briefly appear in the new workspace.
        pointer = null;
        send(self ? 'STATE' : 'JOIN', next);
    }

    function avatarsChanged() {
        const users = new Map();
        const me = participants.get(self);
        if (me) users.set(me.user, { ...me, local: true, count: 0 });
        else if (currentUsername) users.set('local', { username: currentUsername, local: true, color: '#a3c8ff', count: 1 });
        for (const entry of participants.values()) {
            const row = users.get(entry.user) ?? { ...entry, count: 0 };
            row.count++;
            users.set(entry.user, row);
        }
        const list = [...users.values()];
        const key = JSON.stringify(list.map(({ username, color, local, count }) => [username, color, local, count]));
        if (key === avatarKey) return;
        avatarKey = key;
        const buttons = list.slice(0, 5).map(({ username, color, local, count }) => {
            const label = `${username}${local ? ' (you)' : ''} · ${self ? 'Connected' : 'Local'}${count > 1 ? ` in ${count} tabs` : ''}`;
            return avatar(label, Array.from(username).slice(0, 2).join('').toUpperCase(), color);
        });
        if (list.length > 5) buttons.push(avatar(list.slice(5).map((row) => row.username).join(', '), `+${list.length - 5}`, '#d5deed'));
        avatars.replaceChildren(...buttons);
        avatars.hidden = !buttons.length;
    }

    function avatar(label, initials, color) {
        const item = document.createElement('span');
        item.className = 'presence-avatar';
        item.tabIndex = 0;
        item.setAttribute('role', 'img');
        item.setAttribute('aria-label', label);
        item.style.backgroundColor = color;
        const text = document.createElement('span');
        text.textContent = initials;
        text.setAttribute('aria-hidden', 'true');
        const tip = document.createElement('span');
        tip.className = 'presence-tip';
        tip.textContent = label;
        tip.setAttribute('aria-hidden', 'true');
        item.append(text, tip);
        return item;
    }

    function queueDraw() {
        if (framePending) return;
        framePending = true;
        requestAnimationFrame(() => {
            framePending = false;
            draw();
        });
    }

    function presenceModelChanged() {
        viewCache = null;
        publishState();
        if (participants.size > (self ? 1 : 0)) queueDraw();
    }

    function geometry() {
        if (viewCache) return viewCache;
        const view = actions.currentView();
        const { width, height, scrollLeft, scrollTop } = view;
        const notes = new Map();
        const tracks = new Map();
        if (editorState.workspaceMode === 'piano') {
            const visibleTracks = new Set(engine.sequence.tracks.filter((track) => !track.hidden && track.visible !== false &&
                (!editorState.activeTrackId || editorState.activeTrackId === track.id)).map(({ id }) => id));
            for (const note of actions.visibleRenderNotes(width, height, scrollLeft, scrollTop)) {
                if (visibleTracks.has(note.trackId)) notes.set(note.id, note);
            }
        } else {
            actions.overviewTracks().forEach((track, index) => tracks.set(track.id, index));
        }
        return viewCache = { ...view, notes, tracks };
    }

    function draw() {
        const start = clock.begin();
        const view = geometry();
        const { width, height, scrollLeft, scrollTop, tracks, notes } = view;
        const ratio = window.devicePixelRatio || 1;
        if (overlay.width !== Math.round(width * ratio) || overlay.height !== Math.round(height * ratio)) {
            overlay.width = Math.round(width * ratio);
            overlay.height = Math.round(height * ratio);
            overlay.style.width = `${width}px`;
            overlay.style.height = `${height}px`;
        }
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);
        const at = (tick) => KEYBOARD_WIDTH + engine.sequence.tickToStep(tick) * editorState.STEP_WIDTH - scrollLeft;
        const laneY = (id) => RULER_HEIGHT + tracks.get(id) * TrackOverview.laneHeight - scrollTop;
        const pitchY = (pitch) => RULER_HEIGHT + (editorState.highestPitch - pitch) * editorState.ROW_HEIGHT - scrollTop;
        function outline(box) {
            const left = Math.max(KEYBOARD_WIDTH, box.x);
            const right = Math.min(width - 1, box.x + box.width);
            const top = Math.max(RULER_HEIGHT, box.y);
            const bottom = Math.min(height - 1, box.y + box.height);
            if (left >= right || top >= bottom) return false;
            ctx.strokeRect(left, top, right - left, bottom - top);
            return true;
        }
        function label(name, x, y, color) {
            ctx.font = '600 11px system-ui';
            const textWidth = Math.min(160, Math.max(32, name.length * 8 + 10));
            const left = Math.max(KEYBOARD_WIDTH, Math.min(x, width - textWidth - 1));
            const top = Math.max(RULER_HEIGHT, Math.min(height - 16, y - 15));
            ctx.fillStyle = color;
            ctx.fillRect(left, top, textWidth, 15);
            ctx.fillStyle = '#111a29';
            ctx.fillText(name, left + 4, top + 11, textWidth - 8);
        }
        ctx.lineWidth = 2;
        for (const [id, peer] of participants) {
            if (id === self || peer.workspace !== editorState.workspaceMode) continue;
            const localTrack = editorState.activeTrackId;
            if (peer.workspace === 'piano' && localTrack && peer.track && localTrack !== peer.track) continue;
            ctx.strokeStyle = peer.color;
            let first;
            if (peer.workspace === 'piano') {
                for (const id of peer.notes) {
                    const note = notes.get(id);
                    if (!note || (peer.track && note.trackId !== peer.track)) continue;
                    const rect = PianoRollEditor.rectangle(note, view);
                    const box = { x: rect.x + 1, y: rect.y + 1, width: rect.hitWidth - 2, height: rect.height - 2 };
                    if (outline(box) && (!first || note.ticks < first.tick)) first = { ...box, tick: note.ticks };
                }
            } else {
                if (tracks.has(peer.lane)) {
                    const y = laneY(peer.lane);
                    if (outline({ x: KEYBOARD_WIDTH, y, width: width - KEYBOARD_WIDTH, height: TrackOverview.laneHeight - 1 })) {
                        label(peer.username, KEYBOARD_WIDTH, y, peer.color);
                    }
                }
                for (const id of peer.clips) {
                    const clip = engine.arrangement.clips.get(id);
                    if (!clip || !tracks.has(clip.trackId)) continue;
                    const bounds = AudioArrangement.bounds(clip, engine.sequence);
                    const box = { x: at(clip.startTick), y: laneY(clip.trackId) + 7,
                        width: Math.max(8, at(bounds.endTick) - at(clip.startTick)), height: TrackOverview.laneHeight - 14 };
                    if (outline(box) && (!first || clip.startTick < first.tick)) first = { ...box, tick: clip.startTick };
                }
            }
            if (first) label(peer.username, first.x, first.y, peer.color);
            if (peer.pointer) {
                const { tick, pitch, lane, fraction } = peer.pointer;
                const x = at(tick);
                const y = peer.workspace === 'piano' ? (pitch == null ? NaN : pitchY(pitch) + editorState.ROW_HEIGHT / 2)
                    : laneY(lane) + fraction * TrackOverview.laneHeight;
                if (x >= KEYBOARD_WIDTH && x < width && y >= RULER_HEIGHT && y < height) {
                    ctx.fillStyle = peer.color;
                    ctx.beginPath();
                    ctx.moveTo(x, y);
                    ctx.lineTo(x + 3, y + 13);
                    ctx.lineTo(x + 11, y + 6);
                    ctx.fill();
                    if (!first && !peer.lane) label(peer.username, x + 7, y, peer.color);
                }
            }
        }
        if (start) clock.record('presence render ms', clock.monotonic() - start.time);
        if (pendingPresence) {
            clock.sinceServer('presence server to overlay ms', pendingPresence.received);
            clock.sinceServer('presence end to overlay ms', pendingPresence.estimatedServerStart);
            pendingPresence = null;
        }
    }

    function presenceFrame(frame, bytes) {
        if (!sender || !frame || typeof frame !== 'object') return;
        if (isDiagnostic()) clock.record('presence receive bytes', bytes);
        clock.sinceServer('presence server send to browser ms', frame.sent);
        if (nonces.has(frame.nonce)) {
            clock.calibrate(nonces.get(frame.nonce), frame.received, frame.sent);
            nonces.delete(frame.nonce);
            if (frame.type === 'ROSTER') self = frame.session;
        }
        if (frame.type === 'LEFT') {
            departed.add(frame.session);
            if (departed.size > 192) departed.delete(departed.values().next().value);
            participants.delete(frame.session);
            if (self === frame.session) self = null;
        }
        const incoming = frame.type === 'ROSTER' ? frame.roster : [frame.participant];
        if (Array.isArray(incoming)) for (const peer of incoming) {
            if (!peer?.session || departed.has(peer.session)) continue;
            const old = participants.get(peer.session);
            if (old?.sequence >= peer.sequence) continue;
            if (frame.type === 'POINTER') {
                if (old) participants.set(peer.session, { ...old, pointer: peer.pointer, sequence: peer.sequence, seen: Date.now() });
            } else if (colorPattern.test(peer.color) && typeof peer.username === 'string') {
                participants.set(peer.session, { ...peer, seen: Date.now() });
            }
        }
        if (frame.type !== 'POINTER') avatarsChanged();
        if (frame.type === 'ROSTER' || frame.type === 'LEFT' || frame.session !== self) {
            pendingPresence = frame;
            queueDraw();
        }
    }

    function presenceConnection(publish) {
        clearTimeout(heartbeat);
        clearTimeout(pointerTimer);
        pointerTimer = null;
        participants.clear();
        departed.clear();
        nonces.clear();
        sender = publish;
        self = null;
        pointer = null;
        stateKey = '';
        avatarsChanged();
        if (!publish && overlay.width) ctx.clearRect(0, 0, overlay.width, overlay.height);
        if (!publish) return;
        publishState();
        function pulse() {
            for (const [id, peer] of participants) {
                if (Date.now() - peer.seen > 32000) {
                    participants.delete(id);
                    if (self === id) self = null;
                }
            }
            avatarsChanged();
            queueDraw();
            send(self ? 'STATE' : 'JOIN', state());
            heartbeat = setTimeout(pulse, self ? 10000 : 2000);
            heartbeat?.unref?.();
        }
        heartbeat = setTimeout(pulse, 2000);
        heartbeat?.unref?.();
    }

    function pointerChanged(event) {
        if (!sender || !self) return;
        const point = event ? actions.canvasPoint(event) : null;
        const view = actions.currentView();
        pointer = null;
        if (point && point.x >= KEYBOARD_WIDTH && point.x < view.width && point.y >= RULER_HEIGHT && point.y < view.height) {
            const tick = PianoRollEditor.cursorTick(engine.sequence, point.x, view.scrollLeft);
            const row = point.y + view.scrollTop - RULER_HEIGHT;
            if (editorState.workspaceMode === 'piano') {
                const pitch = editorState.highestPitch - Math.floor(row / editorState.ROW_HEIGHT);
                if (pitch >= 0 && pitch <= 127) pointer = { tick, pitch };
            } else {
                const lane = actions.overviewTrackAt(point);
                if (lane) pointer = { tick, lane: lane.id, fraction: (row % TrackOverview.laneHeight) / TrackOverview.laneHeight };
            }
        }
        if (pointerTimer) return;
        pointerTimer = setTimeout(() => {
            pointerTimer = null;
            if (self) send('POINTER');
        }, 55);
        pointerTimer?.unref?.();
    }

    function bind() {
        avatarsChanged();
        pianoCanvas.addEventListener('pointermove', pointerChanged);
        pianoCanvas.addEventListener('pointerleave', () => pointerChanged(null));
        document.addEventListener('jukebox:identity', () => {
            currentUsername = window.jukeboxUsername;
            avatarsChanged();
        });
    }

    return { bind, presenceConnection, presenceFrame, presenceModelChanged, syncDiagnostics: clock };
}
