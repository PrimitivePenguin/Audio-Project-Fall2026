function createChord(editorState, actions) {
    const { engine, selectedIds } = editorState;

    const CHORD_FORMS = {
        // Form 1: Root-position major triad
        1: [0, 4, 7],
        // Form 2: 1st inversion major triad
        2: [0, 3, 8],
        // Form 3: 2nd inversion major triad
        3: [0, 5, 9],
        //Form 4: Octave (not a chord)
        4: [0, 12]
    };

    function getSelectedAnchorNote() {
        const notes = engine.sequence?.notes ?? [];
        if (selectedIds?.size) {
            for (const note of notes) {
                if (selectedIds.has(note.id)) {
                    return note;
                }
            }
        }
        return null;
    }

    function clampPitch(midi) {
        const minPitch = editorState.lowestPitch ?? 0;
        const maxPitch = editorState.highestPitch ?? 127;
        return Math.max(minPitch, Math.min(maxPitch, midi));
    }

    function resolveTrackId(anchor) {
        return (
            anchor.trackId ??
            editorState.activeTrackId ??
            engine.sequence?.tracks?.[0]?.id ??
            null
        );
    }

    function hasDuplicateNote(notes, midi, ticks, durationTicks, trackId) {
        return notes.some(
            (n) =>
                n.midi === midi &&
                n.ticks === ticks &&
                n.durationTicks === durationTicks &&
                (n.trackId ?? null) === trackId
        );
    }

    function fillChordForSelectedNote(form = 1) {
        const intervals = CHORD_FORMS[form];
        if (!intervals) return;

        const sequence = engine.sequence;
        if (!sequence || !Array.isArray(sequence.notes)) return;

        const anchor = getSelectedAnchorNote();
        if (!anchor) {
            actions.showStatus?.('Select a note first to fill a chord.');
            return;
        }

        const baseMidi = anchor.midi;
        if (typeof baseMidi !== 'number') return;

        const before = actions.snapshotNotes ? actions.snapshotNotes() : null;
        const ticks = anchor.ticks ?? 0;
        const durationTicks = anchor.durationTicks ?? anchor.duration ?? 1;
        const trackId = resolveTrackId(anchor);
        const velocity = anchor.velocity ?? 100;
        const addedNotes = [];

        for (const semitones of intervals) {
            const targetMidi = clampPitch(baseMidi + semitones);
            if (targetMidi === baseMidi) continue;
            if (hasDuplicateNote(sequence.notes, targetMidi, ticks, durationTicks, trackId)) continue;

            const newNote = {
                id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                midi: targetMidi,
                ticks,
                durationTicks,
                velocity,
                ...(trackId !== null ? { trackId } : {})
            };

            if (typeof sequence.addNote === 'function') {
                sequence.addNote(newNote);
            } else {
                sequence.notes.push(newNote);
            }
            addedNotes.push(newNote);
        }

        if (!addedNotes.length) {
            actions.showStatus?.('No new chord notes to add.');
            return;
        }

        if (before && actions.recordEdit) {
            actions.recordEdit(before);
        } else {
            actions.invalidateRenderIndex?.();
        }

        actions.renderPianoRoll?.();
        actions.updateCompositionSummary?.();
        actions.showStatus?.(`Filled chord (form ${form}) with ${addedNotes.length} note(s).`);
    }

    const BLOCKED_CTRL_KEYS = new Set(['j', 'k', 'l', 'p']);

document.addEventListener(
    'keydown',
    (event) => {
        const hasModifier = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();

        if (hasModifier && !event.altKey && BLOCKED_CTRL_KEYS.has(key)) {
            event.preventDefault();
        }
    },
    true
);

    return {
        fillChordForSelectedNote
    };
}