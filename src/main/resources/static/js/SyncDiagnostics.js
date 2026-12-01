// Opt-in, bounded telemetry. No snapshot, identity, or network address is retained.
class SyncDiagnostics {
    constructor(enabled = false, monotonic = () => performance.now(), wall = () => Date.now()) {
        this.enabled = enabled;
        this.monotonic = monotonic;
        this.wall = wall;
        this.samples = new Map();
        this.mutations = [];
        this.probes = [];
        this.clock = null;
    }

    record(key, value) {
        if (!this.enabled || !Number.isFinite(value) || value < 0) return;
        const values = this.samples.get(key) ?? [];
        values.push(value);
        if (values.length > 120) values.shift();
        this.samples.set(key, values);
    }

    begin() {
        return this.enabled ? { time: this.monotonic(), wall: this.wall() } : null;
    }

    trace(id, phase, revision) {
        if (!this.enabled || !id) return;
        this.mutations.push({ id, phase, revision, ms: Math.round(this.monotonic()) });
        if (this.mutations.length > 120) this.mutations.shift();
    }

    calibrate(probe, received, sent) {
        if (!probe || !Number.isFinite(received) || !Number.isFinite(sent) || sent < received) return;
        const roundTrip = this.monotonic() - probe.time;
        const transit = roundTrip - (sent - received);
        if (transit < 0 || transit > 1000) return;
        const offset = (received + sent - 2 * probe.wall - roundTrip) / 2;
        this.probes.push({ offset, server: probe.wall + offset + roundTrip, uncertainty: transit / 2, time: this.monotonic() });
        this.probes = this.probes.filter((sample) => this.monotonic() - sample.time < 60000).slice(-8);
        this.clock = this.probes.reduce((best, sample) => sample.uncertainty < best.uncertainty ? sample : best);
        this.record('clock rtt ms', roundTrip);
        this.record('clock uncertainty ms', transit / 2);
    }

    serverNow() {
        return this.clock && this.monotonic() - this.clock.time < 60000 ? this.clock.server + this.monotonic() - this.clock.time : null;
    }

    sinceServer(key, timestamp) {
        const now = this.serverNow();
        if (now !== null && Number.isFinite(timestamp) && now - timestamp >= -this.clock.uncertainty) {
            this.record(key, Math.max(0, now - timestamp));
        }
    }

    summary() {
        return Object.fromEntries([...this.samples].map(([key, values]) => {
            const sorted = [...values].sort((a, b) => a - b);
            const quantile = (q) => sorted[Math.ceil(q * sorted.length) - 1];
            return [key, { median: quantile(0.5), p95: quantile(0.95), max: sorted.at(-1), count: sorted.length }];
        }));
    }
}
