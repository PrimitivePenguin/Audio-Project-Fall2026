class ProjectCollabClient {
    constructor({ getProject, getSnapshot, onRemoteEvent, onConflict, onStatus, onConnection, canPublish = () => true }) {
        Object.assign(this, { getProject, getSnapshot, onRemoteEvent, onConflict, canPublish, onStatus: onStatus ?? (() => {}) });
        this.onConnection = onConnection ?? (() => {});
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

    keepDraft() {
        const project = this.getProject();
        const draft = this.pending ?? this.inFlight;
        if (!project || !draft) return;
        this.draft = { ...draft, baseRevision: project.id === this.activeProjectId ? project.version : draft.baseRevision };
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
        if (this.draft) this.conflict('A local draft is available. Download it to recover your previous edits.');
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
            onConnect: () => {
                if (this.client !== client) return;
                if (this.connected) return;
                this.connected = true;
                this.misses = 0;
                client.subscribe('/user/queue/sync', (frame) => this.handleFrame(client, frame));
                client.subscribe(`/topic/projects/${projectId}`, (frame) => this.handleFrame(client, frame));
                this.requestState();
                this.scheduleCheck();
            },
            onWebSocketClose: () => {
                if (this.client !== client) return;
                this.connected = false;
                this.cancelStateRequest();
                clearTimeout(this.checkTimer);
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
        this.connected = this.blocked = false;
        this.pending = this.inFlight = null;
        this.draft = null;
        client?.deactivate();
    }

    status(state) {
        this.onConnection(this.blocked ? 'Conflict — local changes preserved' : state);
    }

    scheduleCheck() {
        clearTimeout(this.checkTimer);
        if (!this.connected || this.blocked) return;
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
        if (!this.connected || this.blocked || this.awaitingState) return;
        this.awaitingState = true;
        const targetId = this.stateRequest = `state-${++this.requestNumber}`;
        this.status('Synchronizing');
        this.stateTimer = setTimeout(() => {
            this.cancelStateRequest();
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
            baseRevision: this.inFlight ? null : this.getProject()?.version });
    }

    send(message) {
        try {
            this.client.publish({
                destination: `/app/projects/${this.activeProjectId}/sync`,
                body: JSON.stringify(message)
            });
        } catch {
            console.warn('JukeBox collaboration: socket write failed');
            this.connected = false;
            this.cancelStateRequest();
            this.keepDraft();
            this.status('Reconnecting');
            this.client?.forceDisconnect?.();
        }
    }

    applyRemote(event, full) {
        let result;
        try {
            result = event.snapshot && this.onRemoteEvent(event, full);
        } catch {
            result = false;
        }
        if (result === true) {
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
            if (!this.connected || this.blocked || this.deferred?.event !== event) return;
            if (busy) this.applyRemote(event, full);
            else this.requestState();
        }, busy ? (result === 'timeline-deferred' ? 1000 : 250) : attempts * 1000);
        this.retryTimer?.unref?.();
    }

    publish(type, targetId, payload) {
        const project = this.getProject();
        if (!project || project.role === 'VIEWER') return;
        const data = this.getSnapshot();
        this.pending = { type, targetId, payload, name: data.name, snapshot: JSON.stringify(data) };
        this.keepDraft();
        if (this.deferred?.event.revision > project.version) {
            this.conflict('A collaborator saved during a local edit.');
            return;
        }
        if (this.blocked) this.onConflict(this.conflictMessage, this.draft);
        this.flush();
    }

    flush() {
        if (!this.connected || this.awaitingState || this.blocked || this.inFlight || !this.pending || !this.canPublish()) return;
        this.inFlight = { ...this.pending, baseRevision: this.getProject().version };
        this.pending = null;
        this.send({ ...this.inFlight, clientId: this.clientId });
        clearTimeout(this.ackTimer);
        if (this.inFlight && this.connected) {
            this.ackTimer = setTimeout(() => this.requestState(), 6000);
            this.ackTimer?.unref?.();
        }
    }

    conflict(message) {
        this.blocked = true;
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
        if (client !== this.client || this.blocked) return;
        let event;
        try { event = JSON.parse(frame.body); } catch { return; }
        const project = this.getProject();
        if (!event || !project || event.projectId !== project.id) return;
        const privateReply = ['STATE_SNAPSHOT', 'CONFLICT', 'ERROR'].includes(event.type);
        if (!privateReply && !['NOTES_SYNC', 'TRACKS_SYNC', 'AUDIO_SYNC', 'SETTINGS_SYNC',
            'INSTRUMENTS_SYNC', 'FULL_SYNC', 'REST_SYNC'].includes(event.type)) return;
        if (privateReply && event.clientId !== this.clientId) return;
        if (event.type === 'STATE_SNAPSHOT' && (!this.awaitingState ||
            ((typeof event.targetId === 'string' && event.targetId.startsWith('state-')) && event.targetId !== this.stateRequest))) return;
        if (event.type === 'ERROR' && (typeof event.targetId === 'string' && event.targetId.startsWith('state-'))) {
            if (event.targetId !== this.stateRequest) return;
            this.cancelStateRequest();
            if (this.pending || this.inFlight) this.conflict('Project access changed while local edits were pending.');
            else this.status('Disconnected');
            return;
        }
        if (event.type === 'ERROR' || event.type === 'CONFLICT') {
            this.conflict(event.type === 'CONFLICT' ? 'The server has a newer project revision.' : 'The server rejected an edit.');
            return;
        }
        if (!Number.isSafeInteger(event.revision)) return;
        if (event.revision < project.version) {
            if (event.type === 'STATE_SNAPSHOT') {
                this.cancelStateRequest();
                this.status(this.deferred ? 'Synchronizing' : 'Connected');
                this.flush();
            }
            return;
        }
        if (event.type === 'REST_SYNC' && event.clientId === this.clientId) return;
        if (event.type === 'STATE_SNAPSHOT') {
            this.cancelStateRequest();
            this.misses = 0;
            clearTimeout(this.ackTimer);
            if (this.inFlight && event.snapshot === this.inFlight.snapshot && event.revision > project.version) {
                this.inFlight = null;
                project.version = event.revision;
                if (!this.pending) this.clearDraft();
            } else if ((this.inFlight || this.pending) && event.revision > project.version) {
                this.conflict('The project changed while local edits were pending.');
                return;
            } else if (this.inFlight) {
                this.pending ??= this.inFlight;
                this.inFlight = null;
            }
            if (!this.pending && event.revision > project.version &&
                (!this.deferred || event.revision >= this.deferred.event.revision)) this.applyRemote(event, true);
            else this.status(this.deferred ? 'Synchronizing' : 'Connected');
            this.flush();
            return;
        }
        if (event.clientId === this.clientId && this.inFlight && event.snapshot === this.inFlight.snapshot) {
            project.version = event.revision;
            clearTimeout(this.ackTimer);
            this.inFlight = null;
            if (this.pending) this.keepDraft();
            else {
                this.clearDraft();
                this.onStatus(`Project saved at revision ${event.revision}.`);
            }
            this.flush();
        } else if (event.revision <= project.version) {
            return;
        } else if (this.pending || this.inFlight) {
            this.conflict('A collaborator saved while local edits were pending.');
        } else if (!this.deferred || event.revision >= this.deferred.event.revision) {
            // Broadcasts are full snapshots, so the newest valid event can bridge a revision gap.
            this.applyRemote(event, false);
        }
    }
}
