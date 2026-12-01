class ProjectCollabClient {
    constructor({ getProject, getSnapshot, onRemoteEvent, onConflict, onStatus, onConnection, onPresence,
        onPresenceConnection, onRecovered, onReadOnly, diagnostics, canPublish = () => true }) {
        Object.assign(this, { getProject, getSnapshot, onRemoteEvent, onConflict, canPublish, onStatus: onStatus ?? (() => {}) });
        Object.assign(this, { onPresence, onPresenceConnection, onRecovered, onReadOnly, diagnostics });
        this.onConnection = onConnection ?? (() => {});
        this.connectionCount = 0;
        this.connectionEpoch = 0;
        this.clientId = crypto.randomUUID();
        this.requestNumber = 0;
        this.checkConnection = () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            this.requestState();
        };
        this.draftId = this.clientId;
        try {
            this.draftId = sessionStorage.getItem('jukebox:draft-tab') ?? this.clientId;
            sessionStorage.setItem('jukebox:draft-tab', this.draftId);
        } catch {}
        this.client = null;
        this.connected = false;
        this.activeProjectId = null;
        this.pending = null;
        this.inFlight = null;
        this.blocked = false;
        this.awaitingState = false;
    }

    get draftKey() { return `jukebox:collaboration-draft:${this.activeProjectId ?? this.getProject()?.id}:${this.draftId}`; }

    readDraft() {
        try { return JSON.parse(localStorage.getItem(this.draftKey)); } catch { return null; }
    }

    readArchivedDrafts() {
        try { return JSON.parse(localStorage.getItem(`${this.draftKey}:archive`)) ?? []; }
        catch { return []; }
    }

    resumeFromServer() {
        if (!this.blocked) return;
        if (!this.connected) {
            this.onStatus('Waiting for the collaboration connection. Your local draft is available to download.');
            return;
        }
        this.resuming = true;
        this.recoveryReady = false;
        this.cancelStateRequest();
        this.requestState();
    }

    archiveDraft() {
        if (this.archivedDraft === this.draft) return true;
        try {
            if (this.draft) {
                const key = `${this.draftKey}:archive`;
                const drafts = this.readArchivedDrafts();
                localStorage.setItem(key, JSON.stringify([...drafts, this.draft]));
                this.archivedDraft = this.draft;
            }
        } catch {
            this.onStatus('The draft could not be archived. Download it before resuming.');
            return false;
        }
        return true;
    }

    finishRecovery() {
        this.pending = this.inFlight = null;
        this.clearDraft();
        this.blocked = this.resuming = false;
        this.archivedDraft = null;
        this.onRecovered?.();
    }

    keepDraft() {
        const project = this.getProject();
        const draft = this.pending ?? this.inFlight;
        if (!project || !draft) return;
        this.draft = { ...draft, baseRevision: draft.baseRevision ?? project.version };
        try { localStorage.setItem(this.draftKey, JSON.stringify(this.draft)); }
        catch { this.onStatus('The local draft is in memory only. Download it before leaving this page.'); }
    }

    clearDraft() {
        try { localStorage.removeItem(this.draftKey); } catch {}
        this.draft = null;
    }

    connect(projectId) {
        this.disconnect();
        this.activeProjectId = projectId;
        this.draft = this.readDraft();
        if (this.draft) this.conflict('A local draft is available.');
        else if (this.readArchivedDrafts().length) this.onRecovered?.();
        if (!projectId || !window.StompJs?.Client) {
            this.status('Disconnected');
            return;
        }
        this.status('Reconnecting');
        window.addEventListener?.('online', this.checkConnection);
        if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', this.checkConnection);
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const client = new window.StompJs.Client({
            brokerURL: `${protocol}//${window.location.host}/ws`,
            reconnectDelay: 2000,
            heartbeatIncoming: 10000,
            heartbeatOutgoing: 10000,
            connectionTimeout: 12000,
            onConnect: () => {
                if (this.client !== client) return;
                if (this.connected) return;
                this.connected = true;
                this.misses = 0;
                const epoch = ++this.connectionEpoch;
                const current = () => this.client === client && this.connected && this.connectionEpoch === epoch;
                const sync = (frame) => { if (current()) this.handleFrame(client, frame); };
                client.subscribe('/user/queue/sync', sync);
                client.subscribe(`/topic/projects/${projectId}`, sync);
                if (this.connectionCount++) this.diagnostics?.record('reconnect', 1);
                if (this.onPresence) {
                    try {
                        client.subscribe(`/topic/projects/${projectId}/presence`, (frame) => {
                            if (!current()) return;
                            try {
                                this.onPresence(JSON.parse(frame.body), this.frameBytes(frame.body));
                            } catch { /* Malformed presence cannot interrupt project sync. */ }
                        });
                        this.onPresenceConnection?.((body) => {
                            if (current()) client.publish({ destination: `/app/projects/${projectId}/presence`, body });
                        });
                    } catch {
                        console.warn('JukeBox collaboration: presence subscription unavailable');
                    }
                }
                this.requestState();
                this.scheduleCheck();
            },
            onWebSocketClose: () => {
                if (this.client !== client) return;
                this.connected = false;
                this.diagnostics?.record('websocket closed', 1);
                this.cancelStateRequest();
                clearTimeout(this.checkTimer);
                clearTimeout(this.ackTimer);
                clearTimeout(this.retryTimer);
                this.onPresenceConnection?.(null);
                this.keepDraft();
                this.status('Reconnecting');
            },
            onStompError: () => {
                if (this.client !== client) return;
                this.keepDraft();
                this.status('Reconnecting');
                console.warn('JukeBox collaboration: STOMP connection error');
            }
        });
        this.client = client;
        client.activate();
    }

    disconnect() {
        this.keepDraft();
        if (this.connected && this.onPresence) {
            try {
                this.client.publish({ destination: `/app/projects/${this.activeProjectId}/presence`,
                    body: '{"type":"LEAVE"}' });
            } catch { /* Disconnect events and leases also remove the participant. */ }
        }
        this.onPresenceConnection?.(null);
        const client = this.client;
        this.client = null;
        this.activeProjectId = null;
        window.removeEventListener?.('online', this.checkConnection);
        if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', this.checkConnection);
        this.cancelStateRequest();
        clearTimeout(this.checkTimer);
        clearTimeout(this.retryTimer);
        clearTimeout(this.ackTimer);
        this.deferred = null;
        this.connected = this.blocked = this.resuming = this.permissionDenied = this.permissionDowngraded = false;
        this.pending = this.inFlight = null;
        this.draft = this.archivedDraft = null;
        client?.deactivate();
    }

    status(state) {
        this.onConnection(this.permissionDenied ? 'Project access changed' :
            this.blocked && !this.resuming ? 'Conflict — local draft preserved' :
                this.permissionDowngraded ? 'Read-only — editing access changed' : state);
    }

    scheduleCheck() {
        clearTimeout(this.checkTimer);
        if (!this.connected) return;
        this.checkTimer = setTimeout(() => {
            this.checkConnection();
            this.scheduleCheck();
        }, 45000);
        this.checkTimer?.unref?.();
    }

    cancelStateRequest() {
        this.awaitingState = false;
        this.stateRequest = null;
        clearTimeout(this.stateTimer);
    }

    requestState() {
        if (!this.connected || this.awaitingState) return;
        this.awaitingState = true;
        const targetId = this.stateRequest = `state-${++this.requestNumber}`;
        this.status('Synchronizing');
        this.stateProbe = this.diagnostics?.begin();
        this.stateTimer = setTimeout(() => {
            this.cancelStateRequest();
            this.diagnostics?.record('state reply timeout', 1);
            console.warn('JukeBox collaboration: state response timed out');
            if (++this.misses >= 3 && typeof this.client?.forceDisconnect === 'function') {
                this.status('Reconnecting');
                this.client.forceDisconnect();
            } else {
                this.requestState();
            }
        }, 5000);
        this.stateTimer?.unref?.();
        this.send({ clientId: this.clientId, type: 'REQUEST_STATE', targetId,
            baseRevision: this.inFlight || this.blocked || this.deferred ? null : this.getProject()?.version });
    }

    frameBytes(body) {
        return this.diagnostics?.enabled ? new TextEncoder().encode(body).length : 0;
    }

    applySnapshot(event, full) {
        const diagnostics = this.diagnostics;
        const start = diagnostics?.begin();
        if (!start) return this.onRemoteEvent(event, full);
        const phase = { renderMs: 0 };
        diagnostics.applying = phase;
        let applied;
        try {
            applied = this.onRemoteEvent(event, full);
        } finally {
            diagnostics.applying = null;
            diagnostics.record('snapshot apply excluding canvas ms', Math.max(0, diagnostics.monotonic() - start.time - phase.renderMs));
        }
        if (applied === true) requestAnimationFrame(() => {
            diagnostics.record('snapshot apply to animation frame ms', diagnostics.monotonic() - start.time);
            diagnostics.sinceServer('edit server to animation frame ms', event.timing?.received ?? event.timestamp);
            diagnostics.sinceServer('edit end to animation frame ms', event.timing?.estimatedServerStart);
        });
        return applied;
    }

    send(message) {
        try {
            const body = JSON.stringify(message);
            if (this.diagnostics?.enabled) this.diagnostics.record('sync send bytes', this.frameBytes(body));
            this.client.publish({
                destination: `/app/projects/${this.activeProjectId}/sync`,
                body
            });
        } catch {
            console.warn('JukeBox collaboration: socket write failed');
            this.connected = false;
            this.cancelStateRequest();
            this.onPresenceConnection?.(null);
            this.keepDraft();
            this.status('Reconnecting');
            this.client?.forceDisconnect?.();
        }
    }

    applyRemote(event, full) {
        if (event.revision < this.getProject()?.version) {
            if (this.deferred?.event === event) this.deferred = null;
            return;
        }
        if (this.resuming && !this.archiveDraft()) {
            this.resuming = false;
            this.status('Synchronizing');
            return;
        }
        let result;
        try {
            result = event.snapshot && this.applySnapshot(event, full);
        } catch {
            result = false;
        }
        if (result === true) {
            this.diagnostics?.trace?.(event.timing?.id, 'applied', event.revision);
            if (this.resuming) this.finishRecovery();
            this.getProject().version = event.revision;
            this.deferred = null;
            this.status(this.awaitingState ? 'Synchronizing' : 'Connected');
            return;
        }
        const busy = result === 'deferred' || result === 'timeline-deferred';
        const previous = this.deferred;
        const attempts = busy ? 0 : (previous?.event.revision === event.revision ? previous.attempts + 1 : 1);
        this.deferred = { event, full, attempts };
        this.status('Synchronizing');
        clearTimeout(this.retryTimer);
        if (!busy) console.warn('JukeBox collaboration: remote state could not be applied', { revision: event.revision, attempts });
        if (attempts >= 3) return; // The periodic check or a newer event retries authoritative state.
        this.retryTimer = setTimeout(() => {
            if (!this.connected || (this.blocked && !this.resuming) || this.deferred?.event !== event) return;
            if (busy) this.applyRemote(event, full);
            else this.requestState();
        }, busy ? (result === 'timeline-deferred' ? 1000 : 250) : attempts * 1000);
        this.retryTimer?.unref?.();
    }

    publish(type, targetId, payload) {
        const project = this.getProject();
        if (!project || project.role === 'VIEWER') return;
        const start = this.diagnostics?.begin();
        this.pendingServerStart = start ? this.diagnostics.serverNow() : null;
        const data = this.getSnapshot();
        this.pending = { type, targetId, payload, name: data.name, snapshot: JSON.stringify(data) };
        if (start) this.diagnostics.record('snapshot encode ms', this.diagnostics.monotonic() - start.time);
        this.keepDraft();
        if (!this.blocked && this.deferred?.event.revision > project.version) {
            this.conflict('A collaborator saved during a local edit.');
            return;
        }
        if (this.blocked) {
            this.resuming = false;
            this.onConflict(this.conflictMessage, this.draft);
        }
        this.flush();
    }

    flush() {
        if (!this.connected || this.awaitingState || this.blocked || this.permissionDenied ||
            this.getProject()?.role === 'VIEWER' || this.inFlight || !this.pending || !this.canPublish()) return;
        if (this.deferred?.event.revision > this.getProject().version) {
            this.conflict('The project changed while local edits were pending.');
            return;
        }
        this.inFlight = { ...this.pending, baseRevision: this.getProject().version };
        this.pending = null;
        this.editProbe = this.diagnostics?.begin();
        const trace = { id: crypto.randomUUID(), estimatedServerStart: this.pendingServerStart ?? this.diagnostics?.serverNow() };
        this.editTrace = trace.id;
        this.diagnostics?.trace?.(trace.id, 'sent', this.inFlight.baseRevision);
        this.pendingServerStart = null;
        this.status('Waiting for server acknowledgement');
        this.send({ ...this.inFlight, clientId: this.clientId, trace });
        clearTimeout(this.ackTimer);
        if (this.inFlight && this.connected) {
            this.ackTimer = setTimeout(() => this.requestState(), 6000);
            this.ackTimer?.unref?.();
        }
    }

    conflict(message) {
        this.blocked = true;
        this.resuming = false;
        this.conflictMessage = message;
        this.cancelStateRequest();
        clearTimeout(this.ackTimer);
        this.status('Disconnected');
        this.pending ??= this.inFlight;
        this.inFlight = null;
        this.keepDraft();
        this.onConflict(message, this.draft);
    }

    handleFrame(client, frame) {
        if (client !== this.client) return;
        let event;
        try { event = JSON.parse(frame.body); } catch { return; }
        const project = this.getProject();
        if (!event || !project || event.projectId !== project.id) return;
        if (this.diagnostics?.enabled) {
            this.diagnostics.record('sync receive bytes', this.frameBytes(frame.body));
            if (event.revision > project.version + 1) this.diagnostics.record('revision gap', event.revision - project.version - 1);
            this.diagnostics.record('database transaction ms', event.timing?.databaseMs);
            this.diagnostics.record('server before broadcast ms', event.timing?.serverMs);
            this.diagnostics.trace?.(event.timing?.id, event.type === 'ACK' ? 'ack received' : 'frame received', event.revision);
        }
        const privateReply = ['STATE_SNAPSHOT', 'ACK', 'CONFLICT', 'ERROR'].includes(event.type);
        if (!privateReply && !['NOTES_SYNC', 'TRACKS_SYNC', 'AUDIO_SYNC', 'SETTINGS_SYNC',
            'INSTRUMENTS_SYNC', 'FULL_SYNC', 'REST_SYNC'].includes(event.type)) return;
        if (privateReply && event.clientId !== this.clientId) return;
        if (event.type === 'STATE_SNAPSHOT' && (!this.awaitingState ||
            ((typeof event.targetId === 'string' && event.targetId.startsWith('state-')) && event.targetId !== this.stateRequest))) return;
        if (event.type === 'ERROR' && !event.timing?.id &&
            typeof event.targetId === 'string' && event.targetId.startsWith('state-')) {
            if (event.targetId !== this.stateRequest) return;
            this.cancelStateRequest();
            this.permissionDenied = true;
            this.resuming = this.recoveryReady = false;
            if (this.pending || this.inFlight) this.conflict('Project access changed while local edits were pending.');
            else this.status('Disconnected');
            return;
        }
        if (['ACK', 'ERROR', 'CONFLICT'].includes(event.type) && event.timing?.id &&
            (!this.inFlight || this.editTrace !== event.timing.id)) return;
        if (event.type === 'STATE_SNAPSHOT') {
            this.cancelStateRequest();
            this.misses = 0;
            this.permissionDenied = false;
            if (this.stateProbe) this.diagnostics.record('state request rtt ms', this.diagnostics.monotonic() - this.stateProbe.time);
            if (event.payload === 'VIEWER' && project.role !== 'VIEWER') {
                project.role = 'VIEWER';
                this.permissionDowngraded = true;
                this.onReadOnly?.();
                if (!this.blocked && (this.pending || this.inFlight)) this.conflict('Project editing access changed.');
            }
            this.recoveryReady = this.resuming;
        }
        if (this.blocked) {
            if (event.snapshot && Number.isSafeInteger(event.revision) && event.revision >= project.version &&
                (!this.deferred || event.revision >= this.deferred.event.revision)) {
                this.deferred = { event, full: true, attempts: 0 };
            }
            if (this.resuming && this.recoveryReady && this.deferred && (this.deferred.event === event || event.type === 'STATE_SNAPSHOT')) {
                this.applyRemote(this.deferred.event, true);
            }
            return;
        }
        if (event.type === 'ERROR' || event.type === 'CONFLICT') {
            if (event.type === 'ERROR' && event.payload === 'ACCESS_DENIED') this.permissionDenied = true;
            if (event.type === 'CONFLICT' && event.snapshot &&
                (!this.deferred || event.revision >= this.deferred.event.revision)) {
                this.deferred = { event, full: true, attempts: 0 };
            }
            this.conflict(event.type === 'CONFLICT' ? 'The server has a newer project revision.' :
                this.permissionDenied ? 'Project editing access changed.' : 'Save failed. The server rejected the edit.');
            return;
        }
        if (!Number.isSafeInteger(event.revision)) return;
        if (event.revision < project.version) {
            if (event.type === 'STATE_SNAPSHOT') {
                this.status(this.deferred ? 'Synchronizing' : 'Connected');
                this.flush();
            }
            return;
        }
        if (event.type === 'REST_SYNC' && event.clientId === this.clientId) return;
        if (event.type === 'STATE_SNAPSHOT') {
            clearTimeout(this.ackTimer);
            if (this.inFlight && event.snapshot === this.inFlight.snapshot &&
                (this.inFlight.name == null || event.name === this.inFlight.name) &&
                (event.revision === this.inFlight.baseRevision || event.revision === this.inFlight.baseRevision + 1)) {
                this.inFlight = null;
                project.version = event.revision;
                if (!this.pending) {
                    this.clearDraft();
                    this.onStatus(`Project saved at revision ${event.revision}.`);
                } else this.keepDraft();
            } else if ((this.inFlight || this.pending) && event.revision > project.version) {
                this.conflict('The project changed while local edits were pending.');
                return;
            } else if (this.inFlight) {
                this.pending ??= this.inFlight;
                this.inFlight = null;
            }
            const latest = this.deferred?.event.revision > event.revision ? this.deferred.event : event;
            if (!this.pending && latest.revision > project.version) this.applyRemote(latest, true);
            else this.status(this.deferred ? 'Synchronizing' : 'Connected');
            this.flush();
            return;
        }
        if (event.clientId === this.clientId && this.inFlight &&
            (event.timing?.id ? event.timing.id === this.editTrace :
                event.type !== 'ACK' && event.snapshot === this.inFlight.snapshot)) {
            if (this.editTrace && this.editTrace === event.timing?.id && this.editProbe) {
                this.diagnostics?.record('edit durable acknowledgement rtt ms', this.diagnostics.monotonic() - this.editProbe.time);
                this.editTrace = this.editProbe = null;
            }
            this.diagnostics?.trace?.(event.timing?.id, 'save confirmed', event.revision);
            project.version = event.revision;
            clearTimeout(this.ackTimer);
            this.inFlight = null;
            if (this.pending) this.keepDraft();
            else {
                this.clearDraft();
                this.onStatus(`Project saved at revision ${event.revision}.`);
            }
            this.status(this.pending ? 'Sending changes' : `Saved at revision ${event.revision}`);
            const deferred = this.deferred;
            if (!this.pending && deferred?.event.revision > project.version) this.applyRemote(deferred.event, deferred.full);
            this.flush();
        } else if (event.type === 'ACK' || event.revision <= project.version) {
            return;
        } else if (this.pending || this.inFlight) {
            if (!this.deferred || event.revision >= this.deferred.event.revision) {
                this.deferred = { event, full: true, attempts: 0 };
            }
            if (this.inFlight) this.requestState();
            else this.conflict('A collaborator saved while local edits were pending.');
        } else if (!this.deferred || event.revision >= this.deferred.event.revision) {
            // Broadcasts are full snapshots, so the newest valid event can bridge a revision gap.
            this.applyRemote(event, false);
        }
    }
}
