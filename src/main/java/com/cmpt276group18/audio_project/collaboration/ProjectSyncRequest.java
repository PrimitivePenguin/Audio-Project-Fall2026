package com.cmpt276group18.audio_project.collaboration;

public record ProjectSyncRequest(
        String clientId,
        String type,
        String targetId,
        Long baseRevision,
        String name,
        Object payload,
        String snapshot, Trace trace
) {
    public record Trace(String id, Double estimatedServerStart) {}

    public ProjectSyncRequest(String clientId, String type, String targetId, Long baseRevision,
                              String name, Object payload, String snapshot) {
        this(clientId, type, targetId, baseRevision, name, payload, snapshot, null);
    }
}